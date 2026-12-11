// ウォレットのサービス層: Vault の作成・復元・取り込み・解錠・アカウント管理・エクスポート・送金・署名。
// 画面から呼ぶ唯一の入口で、各操作の入口で文脈ゲート（`assertAllowed`。08 章 2.1）を確かめる。
//
// - Vault は暗号化して `VaultStore` に保存する。復号した中身（シード・WIF）は、操作の間だけメモリに置き、保持しない。
//   中身を変える操作（追加・名前変更・削除）と、秘密の表示は、**Vault のパスワードを毎回受け取る**（06 章 6.1）。
// - 解錠すると、秘密鍵だけを `UnlockSession` に渡す（最後の操作から 10 分で自動ロック）。送金・署名は `withKey` 経由。
// - ロック中の送金・署名は `unlock: locked`。画面はパスワードを入力させて `unlock` してから、もう一度呼ぶ（Q31 ④）。

import {
  buildSend,
  estimateSendFee,
  calibrateIterations,
  findMaxSendAmount,
  countUsedAccounts,
  decryptVault,
  encryptVault,
  generateBip39Mnemonic,
  generateElectrum1Mnemonic,
  generateVaultId,
  address as addressOf,
  accountKey,
  seedBytes,
  sendAsset,
  signMessage,
  decodeAddress,
  inspectRaw,
  sendInspected,
  signInspected,
  broadcastSweepStep,
  buildSweepStep,
  loadSweepState,
  planSweep,
  signSweepStep,
  blockHeight,
  txConfirmations,
  type SweepContext,
  type SweepPlan,
  type SweepState,
  BIP39_WORDLISTS,
  defaultBip39Path,
  ELECTRUM1_PATH,
  type AccountType,
  type Bip39Language,
  type Counterblock,
  type Inspected,
  type NetworkName,
  type PrevOutCache,
  type SeedSpec,
  type SendOptions,
  type SendParams,
  type TransferBundle,
  type VaultPlain,
  type VaultRecord,
} from '@pseudo-mpurse/core';
import {
  accountEntries,
  accountInfos,
  addDerived,
  addSegwitDerived,
  addWif,
  newHdVault,
  removeAccount,
  renameAccount,
  reseedVault,
  seedSpecOf,
  transferAccounts,
  vaultFromBundle,
  wifOfAccount,
  type AccountInfo,
} from './accounts.ts';
import { assertAllowed, type GateState } from './gate.ts';
import { SWEEP_MIN_MONA_SAT, type SweepDeps, type SweepJob } from './sweep-job.ts';
import type { BundleInput } from './transfer-session.ts';
import type { UnlockSession } from './unlock.ts';
import { parseVaultFile, serializeVaultFile, type VaultStore } from './vault-store.ts';

export interface WalletDeps {
  readonly store: VaultStore;
  readonly session: UnlockSession;
  readonly network: NetworkName;
  /** 呼ぶたびに、現在の文脈ゲートの状態を返す（判定のたびに評価する。キャッシュしない）。 */
  readonly gate: () => GateState;
  readonly cb: Counterblock;
  /** もう一方のネットワークの Vault の保存先（mainnet ⇄ testnet。シードを引き継ぐ。`deriveFromOtherNetwork`）。 */
  readonly other?: { readonly network: NetworkName; readonly store: VaultStore };
  /** Vault を保存した直後に呼ぶ（ストレージの永続化の要求。失敗しても続ける）。 */
  readonly persist?: () => Promise<unknown>;
  /** Vault を保存した直後に呼ぶ（別のタブで待つ、サイトからの要求のポップアップへ知らせる。秘密は含めない。04 章）。 */
  readonly announce?: () => void;
  /** Vault の反復回数（保存のたびの再暗号化では、既存の回数を使う）。テストでは固定値を渡す。 */
  readonly iterations?: () => Promise<number>;
  /** 以前に見たアセットの分割の可否（保存したアセットの情報。知らなければ undefined）。送金で、今回の応答と食い違えば送らない。 */
  readonly knownDivisible?: (asset: string) => boolean | undefined;
}

export type VaultStatus = 'none' | 'locked' | 'unlocked';

export interface SeedChoice {
  readonly seedVersion: 'Bip39' | 'Electrum1';
  /** BIP39 の言語（既定 english）。 */
  readonly language?: Bip39Language;
  /** 既定の基本パスを変える（上級者。06 章 1）。 */
  readonly basePath?: string;
}

const fail = (reason: string): never => {
  throw new Error(`wallet: ${reason}`);
};

export class WalletService {
  /** 解錠中のアカウントの一覧（秘密ではない。ロックで空になる）。 */
  private infos: readonly AccountInfo[] = [];
  /** 送金の検証で取った前の出力（公開情報）。確認の画面（見積もり）と送金で、同じ入力を取り直さない。 */
  private readonly prevouts: PrevOutCache = new Map();

  private readonly deps: WalletDeps;

  constructor(deps: WalletDeps) {
    this.deps = deps;
  }

  // ---- 状態

  async status(): Promise<VaultStatus> {
    if ((await this.deps.store.load()) === null) return 'none';
    return this.deps.session.check() ? 'unlocked' : 'locked';
  }

  /** 解錠中のアカウント。ロック中は空（自動ロックも反映する）。 */
  accounts(): readonly AccountInfo[] {
    return this.deps.session.check() ? this.infos : [];
  }

  lock(): void {
    this.deps.session.lock();
    this.infos = [];
  }

  /** Vault のメタ情報（復号しない）。 */
  async record(): Promise<VaultRecord | null> {
    return this.deps.store.load();
  }

  // ---- 作成・復元・取り込み

  /** 新しいシードフレーズを生成する（アプリだけ。生成の時点で拒否する）。非準拠導出の影響を受けないものだけを返す。 */
  generateSeed(choice: SeedChoice): SeedSpec {
    assertAllowed('generate-seed', this.deps.gate());
    const { network } = this.deps;
    if (choice.seedVersion === 'Electrum1') {
      return { seedVersion: 'Electrum1', mnemonic: generateElectrum1Mnemonic(), basePath: choice.basePath ?? ELECTRUM1_PATH };
    }
    const list = BIP39_WORDLISTS[choice.language ?? 'english'];
    return { seedVersion: 'Bip39', mnemonic: generateBip39Mnemonic(list, network), basePath: choice.basePath ?? defaultBip39Path(network) };
  }

  /** 生成したシードで Vault を作る（アプリだけ）。アカウントは 1 つ。 */
  async createVault(spec: SeedSpec, password: string): Promise<readonly AccountInfo[]> {
    assertAllowed('generate-seed', this.deps.gate());
    await this.mustBeEmpty();
    return this.save(newHdVault(spec, generateVaultId(), 1), password, await this.newIterations());
  }

  /**
   * 既存のシードから復元する（どちらの文脈でも可）。取引のあるアカウントを探索して、その数だけ作る（最低 1 つ。06 章 3）。
   * 戻り値の `differsFromBip32` が true なら、画面で穏やかに通知する（06 章 2.5）。
   */
  async restoreFromSeed(spec: SeedSpec, password: string): Promise<{ accounts: readonly AccountInfo[]; differsFromBip32: boolean }> {
    assertAllowed('restore', this.deps.gate());
    await this.mustBeEmpty();
    const { network, cb } = this.deps;
    const seed = seedBytes(spec);
    let count: number;
    try {
      count = Math.max(1, await countUsedAccounts(cb, (i) => addressOf(accountKey(seed, spec.basePath, i), network)));
    } finally {
      seed.fill(0);
    }
    const plain = newHdVault(spec, generateVaultId(), count);
    return { accounts: await this.save(plain, password, await this.newIterations()), differsFromBip32: plain.meta.differsFromBip32 === true };
  }

  /** もう一方のネットワークに Vault があるか（シードを引き継げる可能性。中身は復号しない）。 */
  async hasOtherNetworkVault(): Promise<boolean> {
    return (await this.deps.other?.store.load()) != null;
  }

  /**
   * もう一方のネットワークの Vault のシードから、このネットワークの Vault を作る（アプリだけ）。
   * 同じシード・同じアカウント数・同じパスワード。BIP39 の既定の導出パスは、このネットワークの既定に替える（mainnet は coin 22、testnet は 1）。
   * 導出パスを自分で変えていたときは、そのまま使う。
   */
  async deriveFromOtherNetwork(password: string): Promise<{ accounts: readonly AccountInfo[]; differsFromBip32: boolean }> {
    assertAllowed('generate-seed', this.deps.gate());
    await this.mustBeEmpty();
    const { other, network } = this.deps;
    const record = (await other?.store.load()) ?? null;
    if (!other || record === null) return fail('no vault on the other network');
    const source = await decryptVault(record, password, other.network);
    const hd = source.hdkey;
    if (!hd) return fail('no seed in this vault');
    const basePath = hd.seedVersion === 'Bip39' && hd.basePath === defaultBip39Path(other.network) ? defaultBip39Path(network) : hd.basePath;
    const plain = newHdVault({ seedVersion: hd.seedVersion, mnemonic: hd.mnemonic, basePath }, generateVaultId(), hd.numberOfAccounts);
    // アカウントの名前を引き継ぐ（導出したものだけ。WIF のアカウントは別のネットワークの鍵なので引き継がない）
    // segwit のアカウント（type あり）は別のネットワークの鍵なので引き継がない（index も BIP84 の番号で、P2PKH の番号とは別）
    const names = new Map(source.meta.accounts.filter((a) => a.source === 'hd' && a.type === undefined).map((a) => [a.index, a.name]));
    const named: VaultPlain = {
      ...plain,
      meta: { ...plain.meta, accounts: plain.meta.accounts.map((a) => ({ ...a, name: names.get(a.index) ?? a.name })) },
    };
    return { accounts: await this.save(named, password, await this.newIterations()), differsFromBip32: plain.meta.differsFromBip32 === true };
  }

  /** WIF 1 つから Vault を作る（シードなし。どちらの文脈でも可）。`type` はアドレスの種類（既定は P2PKH）。 */
  async restoreFromWif(wifText: string, password: string, type: AccountType = 'p2pkh'): Promise<readonly AccountInfo[]> {
    assertAllowed('restore', this.deps.gate());
    await this.mustBeEmpty();
    const empty: VaultPlain = { hdkey: null, privatekeys: [], vaultId: generateVaultId(), meta: { accounts: [] } };
    return this.save(addWif(empty, wifText, undefined, this.deps.network, type), password, await this.newIterations());
  }

  /**
   * バックアップファイルの Vault を取り込む（どちらの文脈でも可）。パスワードで復号できることを確かめてから保存する。
   * 保存するのはファイルの暗号文そのもの（パスワードは変えない）。
   */
  async importVaultFile(text: string, password: string): Promise<readonly AccountInfo[]> {
    assertAllowed('restore', this.deps.gate());
    await this.mustBeEmpty();
    const record = parseVaultFile(text);
    if (record.network !== this.deps.network) return fail('network mismatch');
    const plain = await decryptVault(record, password, this.deps.network);
    await this.deps.store.save(record);
    this.requestPersistence();
    try {
      this.deps.announce?.();
    } catch {
      // 知らせられなくても、保存は成功している（待つ側は定期的に確かめる）
    }
    return this.unlockWith(plain);
  }

  /**
   * 転送バンドルを取り込む（ブラウザ。`password` はブラウザ側のロック解除パスワード。Q20）。
   * Vault が無ければ作る。同じ `vaultId` の Vault があれば、そのパスワードで復号して、まだ無いアカウントを足す。
   */
  async importTransfer(bundle: TransferBundle, password: string): Promise<readonly AccountInfo[]> {
    assertAllowed('import-transfer', this.deps.gate());
    const { network } = this.deps;
    if (bundle.network !== network) return fail('network mismatch');
    const record = await this.deps.store.load();
    if (record === null) return this.save(vaultFromBundle(bundle), password, await this.newIterations());
    let plain = await decryptVault(record, password, network);
    if (plain.vaultId !== bundle.vaultId) return fail('a different vault already exists');
    const have = new Set(accountInfos(plain, network).map((a) => a.address));
    for (const a of bundle.accounts) {
      if (!have.has(a.address)) plain = addWif(plain, a.wif, a.name, network, a.type ?? 'p2pkh');
    }
    return this.save(plain, password, record.kdf.iterations);
  }

  // ---- 解錠

  /** Vault のパスワードで解錠する。パスワード違いは `vault: decryption failed`。 */
  async unlock(password: string): Promise<readonly AccountInfo[]> {
    return this.unlockWith(await this.open(password));
  }

  // ---- アカウント管理（パスワードを毎回受け取る）

  /** シードから次のアカウントを導出して追加する。`type: 'p2wpkh'` は segwit のアカウント（BIP84。BIP39 のシードだけ）。 */
  async addAccount(password: string, name?: string, type: AccountType = 'p2pkh'): Promise<readonly AccountInfo[]> {
    return this.mutate(password, (p) => (type === 'p2wpkh' ? addSegwitDerived(p, this.deps.network, name) : addDerived(p, name)));
  }

  async importWif(password: string, wifText: string, name?: string, type: AccountType = 'p2pkh'): Promise<readonly AccountInfo[]> {
    return this.mutate(password, (p) => addWif(p, wifText, name, this.deps.network, type));
  }

  async rename(password: string, address: string, name: string): Promise<readonly AccountInfo[]> {
    return this.mutate(password, (p) => renameAccount(p, address, name, this.deps.network));
  }

  async remove(password: string, address: string): Promise<readonly AccountInfo[]> {
    assertAllowed('delete-account', this.deps.gate());
    return this.mutate(password, (p) => removeAccount(p, address, this.deps.network));
  }

  /** Vault を削除する（初期化）。バックアップ・シードの控えが無いと戻せない。 */
  async deleteVault(): Promise<void> {
    assertAllowed('delete-account', this.deps.gate());
    this.lock();
    await this.deps.store.clear();
  }

  // ---- 秘密の表示・エクスポート（アプリだけ。パスワードを再入力）

  async revealSeed(password: string): Promise<SeedSpec> {
    assertAllowed('show-seed', this.deps.gate());
    const spec = seedSpecOf(await this.open(password));
    return spec ?? fail('no seed in this vault');
  }

  async revealWif(password: string, address: string): Promise<string> {
    assertAllowed('show-wif', this.deps.gate());
    return wifOfAccount(await this.open(password), this.deps.network, address);
  }

  /** バックアップファイル（暗号化された Vault の JSON）。復号はしない（再入力したパスワードで確かめる）。 */
  async exportVaultFile(password: string): Promise<string> {
    assertAllowed('export-vault', this.deps.gate());
    await this.open(password);
    const record = await this.deps.store.load();
    return record ? serializeVaultFile(record) : fail('no vault');
  }

  /** 転送バンドルに入れるデータ。`AppTransfer.choose` の `makeBundle` に渡す（確認コードが合ったあとに呼ばれる）。 */
  async bundleInput(password: string, addresses: readonly string[]): Promise<BundleInput> {
    assertAllowed('create-transfer-bundle', this.deps.gate());
    const plain = await this.open(password);
    return { vaultId: plain.vaultId, network: this.deps.network, accounts: transferAccounts(plain, this.deps.network, addresses) };
  }

  // ---- 送金・署名（解錠状態の鍵を使う）

  /** 送金する。txid と手数料を返す。ロック中は `unlock: locked`。 */
  async send(params: Omit<SendParams, 'network'>): Promise<{ txHash: string; fee: number }> {
    assertAllowed('spend', this.deps.gate());
    const full: SendParams = { ...params, network: this.deps.network };
    return this.deps.session.withKey(params.source, (key) => sendAsset(this.deps.cb, full, key, this.sendOptions()));
  }

  /**
   * 送金の確認（`create_send` で試しの tx を作り、署名するときと同じ検証を通す。UTXO はロックしない）。鍵は使わない。
   * 手数料は、tx の入力と出力から計算した値（サーバーの申告ではない）。
   */
  async estimate(params: Omit<SendParams, 'network'>): Promise<{ fee: number }> {
    assertAllowed('spend', this.deps.gate());
    const built = await buildSend(this.deps.cb, { ...params, network: this.deps.network }, true, this.sendOptions());
    return { fee: built.fee };
  }

  /** 送金の検証の追加の指定: 前の出力の保存先（増えすぎたら捨てる）と、以前に見た分割の可否。 */
  private sendOptions(): SendOptions {
    if (this.prevouts.size > 1000) this.prevouts.clear();
    const known = this.deps.knownDivisible;
    const height = () => blockHeight(this.deps.cb); // 宛先が P2TR のときだけ呼ばれる（Taproot の有効化の確認）
    return known ? { prevouts: this.prevouts, knownDivisible: known, height } : { prevouts: this.prevouts, height };
  }

  /** MONA を、手数料を払って最大いくら送れるか（satoshi）。`balanceSat` は MONA の残高。 */
  async maxMona(params: Omit<SendParams, 'network' | 'asset' | 'amount'>, balanceSat: number): Promise<number> {
    assertAllowed('spend', this.deps.gate());
    const rate = Number(params.feeRate);
    return findMaxSendAmount(balanceSat, rate, async (sat) => {
      const amount = `${Math.floor(sat / 1e8)}.${String(sat % 1e8).padStart(8, '0')}`;
      // 探索は見積もりだけ（何度も試すので、前の出力は取らない）。選んだ額は、確認の画面で `estimate` が検証する
      return estimateSendFee(this.deps.cb, { ...params, asset: 'MONA', amount, network: this.deps.network }, { height: () => blockHeight(this.deps.cb) });
    });
  }

  /** メッセージに署名する（Bitcoin 方式の compact 署名の Base64。segwit のアカウントは BIP137 の header）。ロック中は `unlock: locked`。 */
  async sign(address: string, message: string): Promise<string> {
    assertAllowed('spend', this.deps.gate());
    const type = decodeAddress(address)?.type === 'p2wpkh' ? 'p2wpkh' : 'p2pkh'; // 知らないアドレスは withKey が拒否する
    return this.deps.session.withKey(address, (key) => signMessage(key, message, type));
  }

  /** 生の取引を読んで判定する（署名しない。鍵は使わない）。判定は署名の直前にもう一度行う。 */
  async inspectRaw(address: string, txHex: string): Promise<Inspected> {
    assertAllowed('spend', this.deps.gate());
    return inspectRaw(this.deps.cb, txHex, this.verifyOptions(address), () => blockHeight(this.deps.cb));
  }

  /** 生の取引に署名する（署名済み hex を返す）。判定が不可なら例外。 */
  async signRaw(address: string, txHex: string): Promise<string> {
    assertAllowed('spend', this.deps.gate());
    const options = this.verifyOptions(address);
    const inspected = await inspectRaw(this.deps.cb, txHex, options, () => blockHeight(this.deps.cb));
    return this.deps.session.withKey(address, (key) => signInspected(inspected, key, options).hex);
  }

  /** 生の取引に署名して送る。返るのは `{ tx_hash }`（参照実装と同じ）。判定が不可なら例外。 */
  async sendRaw(address: string, txHex: string): Promise<{ tx_hash: string }> {
    assertAllowed('spend', this.deps.gate());
    const options = this.verifyOptions(address);
    const inspected = await inspectRaw(this.deps.cb, txHex, options, () => blockHeight(this.deps.cb));
    return this.deps.session.withKey(address, (key) => sendInspected(this.deps.cb, inspected, key, options));
  }

  // ---- 引っ越し（13 章。アプリだけ）

  /**
   * 新しいシードへの引っ越しのために、Vault を作り替える（13 章 5）。新しいシード + 旧のアカウントの WIF。パスワードは同じ。
   * `pairs` は旧の導出アカウント → 同じ番号の新しいアカウント。
   */
  async reseed(password: string, spec: SeedSpec, suffix: string): Promise<{ accounts: readonly AccountInfo[]; pairs: { from: string; to: string }[] }> {
    assertAllowed('generate-seed', this.deps.gate());
    const record = await this.deps.store.load();
    if (record === null) return fail('no vault');
    const old = await decryptVault(record, password, this.deps.network);
    const { plain, pairs } = reseedVault(old, spec, generateVaultId(), this.deps.network, suffix);
    return { accounts: await this.save(plain, password, record.kdf.iterations), pairs };
  }

  /** 引っ越しの計画（チェーンの状態から）。鍵は使わない。 */
  async sweepPlan(source: string): Promise<{ state: SweepState; plan: SweepPlan }> {
    assertAllowed('sweep', this.deps.gate());
    const state = await loadSweepState(this.deps.cb, source);
    return { state, plan: planSweep(state, SWEEP_MIN_MONA_SAT) };
  }

  /** パスワードを確かめる（引っ越しの開始。Vault を復号できるか）。 */
  async checkPassword(password: string): Promise<void> {
    await this.open(password);
  }

  /** 引っ越しの 1 回分の処理に渡す依存（`advance`）。署名は解錠中の鍵で行う（ロック中は例外）。 */
  sweepDeps(job: SweepJob, save: (job: SweepJob) => void, now: () => number = Date.now): SweepDeps {
    assertAllowed('sweep', this.deps.gate());
    const { cb, network } = this.deps;
    const ctx: SweepContext = { network, source: job.source, destination: job.destination, feeRate: job.feeRate };
    return {
      height: () => blockHeight(cb),
      confirmations: (txid) => txConfirmations(cb, txid),
      rebroadcast: async (hex) => {
        await cb.sendTx(hex);
      },
      plan: async () => {
        const state = await loadSweepState(cb, job.source);
        return { plan: planSweep(state, SWEEP_MIN_MONA_SAT), monaSat: state.monaSat };
      },
      build: (step, monaSat) => buildSweepStep(cb, step, ctx, monaSat),
      sign: (built) => this.deps.session.withKey(job.source, (key) => signSweepStep(built, key, ctx)),
      broadcast: (signed) => broadcastSweepStep(cb, signed),
      save,
      now,
    };
  }

  private verifyOptions(address: string): { network: NetworkName; selfHash: Uint8Array; selfType: AccountType } {
    const decoded = decodeAddress(address);
    if (decoded === null || (decoded.type !== 'p2pkh' && decoded.type !== 'p2wpkh') || decoded.network !== this.deps.network) return fail('invalid address');
    return { network: this.deps.network, selfHash: decoded.hash, selfType: decoded.type };
  }

  // ---- 内部

  private async mustBeEmpty(): Promise<void> {
    if ((await this.deps.store.load()) !== null) fail('a vault already exists');
  }

  private newIterations(): Promise<number> {
    return (this.deps.iterations ?? calibrateIterations)();
  }

  private async open(password: string): Promise<VaultPlain> {
    const record = await this.deps.store.load();
    if (record === null) return fail('no vault');
    return decryptVault(record, password, this.deps.network);
  }

  /** 暗号化して保存し、解錠する。 */
  private async save(plain: VaultPlain, password: string, iterations: number): Promise<readonly AccountInfo[]> {
    await this.deps.store.save(await encryptVault(plain, password, this.deps.network, iterations));
    this.requestPersistence();
    try {
      this.deps.announce?.();
    } catch {
      // 知らせられなくても、保存は成功している（待つ側は定期的に確かめる）
    }
    return this.unlockWith(plain);
  }

  private requestPersistence(): void {
    try {
      void Promise.resolve(this.deps.persist?.()).catch(() => {});
    } catch {
      // 永続化できなくても、保存は成功している
    }
  }

  private async mutate(password: string, change: (plain: VaultPlain) => VaultPlain): Promise<readonly AccountInfo[]> {
    const record = await this.deps.store.load();
    if (record === null) return fail('no vault');
    const next = change(await decryptVault(record, password, this.deps.network));
    return this.save(next, password, record.kdf.iterations);
  }

  private unlockWith(plain: VaultPlain): readonly AccountInfo[] {
    const entries = accountEntries(plain, this.deps.network);
    this.deps.session.unlock(new Map(entries.map((e) => [e.info.address, e.key])));
    this.infos = entries.map((e) => e.info);
    return this.infos;
  }
}

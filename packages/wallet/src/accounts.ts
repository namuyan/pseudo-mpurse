// Vault の中身（`VaultPlain`）の操作。画面にも暗号にも依存しない純関数（06 章 6.1、08 章 1）。
//
// アカウントの並び: `meta.accounts` は位置で対応する。`hdkey` があれば、先頭の `numberOfAccounts` 個がシードから導出した
// アカウント（index = 導出の位置）で、その後ろが `privatekeys`（WIF）の順。`hdkey` が無い Vault（転送で取り込んだもの）は、
// すべて `privatekeys` の順。`meta` の `source`・`index` は表示用で、鍵の復元には使わない。
//
// segwit（P2WPKH、`mona1q…`）のアカウント（06 章 2.6）は、`meta.type: 'p2wpkh'` を持ち、`privatekeys` の側に置く。シードから作るときは
// BIP84 のパス（`m/84'/22'/0'/0/i`）を **BIP32 どおり（準拠）** に導出し、鍵を WIF として保存する（`source: 'hd'`、`index` = i）。
// 導出アカウントの数（`numberOfAccounts`）は P2PKH だけを数えるので、並びの規則は変わらない（古い版でも Vault を開ける）。

import {
  accountKey,
  address as addressOf,
  defaultBip84Path,
  derive,
  differsFromBip32,
  privateKeyFromWif,
  seedBytes,
  wif as wifOf,
  type AccountType,
  type NetworkName,
  type SeedSpec,
  type TransferAccount,
  type TransferBundle,
  type VaultAccountMeta,
  type VaultPlain,
} from '@pseudo-mpurse/core';

export interface AccountInfo {
  readonly address: string;
  readonly name: string;
  readonly source: 'hd' | 'wif';
  readonly index: number;
  /** シードから導出したアカウントか（削除できない）。 */
  readonly derived: boolean;
  /** 導出パス（`m/44'/22'/0'/0/3`。秘密ではない）。秘密鍵（WIF）から取り込んだアカウントは null。 */
  readonly path: string | null;
  /** アドレスの種類（従来の P2PKH か、segwit の P2WPKH）。 */
  readonly type: AccountType;
}

export const MAX_NAME_LENGTH = 40;

const fail = (reason: string): never => {
  throw new Error(`accounts: ${reason}`);
};

/** 名前を整える（前後の空白を削る）。空・長すぎるときは例外。 */
export function cleanName(name: string): string {
  const n = name.trim();
  if (n === '' || Array.from(n).length > MAX_NAME_LENGTH) return fail('invalid name');
  return n;
}

const derivedCount = (plain: VaultPlain): number => plain.hdkey?.numberOfAccounts ?? 0;

/** 整合を確かめる（`meta.accounts` の数が、導出したアカウント + WIF の数と一致すること）。 */
function check(plain: VaultPlain): void {
  if (plain.meta.accounts.length !== derivedCount(plain) + plain.privatekeys.length) fail('inconsistent vault');
}

export function seedSpecOf(plain: VaultPlain): SeedSpec | null {
  const h = plain.hdkey;
  return h ? { seedVersion: h.seedVersion, mnemonic: h.mnemonic, basePath: h.basePath } : null;
}

/** すべてのアカウントの秘密鍵（アドレス → 鍵）と表示情報。**鍵は呼び出し側が使い終えたら 0 で上書きする。** */
export function accountEntries(plain: VaultPlain, network: NetworkName): { info: AccountInfo; key: Uint8Array }[] {
  check(plain);
  const out: { info: AccountInfo; key: Uint8Array }[] = [];
  const n = derivedCount(plain);
  const hd = plain.hdkey;
  if (hd) {
    const seed = seedBytes(hd);
    try {
      for (let i = 0; i < n; i++) {
        const key = accountKey(seed, hd.basePath, i);
        out.push({ info: { address: addressOf(key, network), name: plain.meta.accounts[i]!.name, source: 'hd', index: i, derived: true, path: `${hd.basePath}${i}`, type: 'p2pkh' }, key });
      }
    } finally {
      seed.fill(0);
    }
  }
  plain.privatekeys.forEach((text, j) => {
    const key = privateKeyFromWif(text, network);
    const m = plain.meta.accounts[n + j]!;
    const type = typeOf(m);
    const path = type === 'p2wpkh' && m.source === 'hd' ? `${defaultBip84Path(network)}${m.index}` : null;
    out.push({ info: { address: addressOf(key, network, type), name: m.name, source: m.source, index: m.index, derived: false, path, type }, key });
  });
  return out;
}

/** 表示用の一覧だけ（鍵は作ってすぐ 0 で上書きする）。 */
export function accountInfos(plain: VaultPlain, network: NetworkName): AccountInfo[] {
  const entries = accountEntries(plain, network);
  entries.forEach((e) => e.key.fill(0));
  return entries.map((e) => e.info);
}

const typeOf = (m: VaultAccountMeta): AccountType => (m.type === 'p2wpkh' ? 'p2wpkh' : 'p2pkh');

/** WIF の側のメタデータ（P2PKH は `type` を付けない。古い形と同じ）。 */
const wifMeta = (name: string, source: 'hd' | 'wif', index: number, type: AccountType): VaultAccountMeta =>
  type === 'p2wpkh' ? { name, source, index, type } : { name, source, index };

const withMeta = (plain: VaultPlain, accounts: readonly VaultAccountMeta[], rest: Partial<VaultPlain> = {}): VaultPlain => ({
  ...plain,
  ...rest,
  meta: { ...plain.meta, accounts },
});

/** 新しい HD の Vault（シードから）。`count` 個のアカウントを作る。`differsFromBip32` を調べて保存する（06 章 2.5）。 */
export function newHdVault(spec: SeedSpec, vaultId: string, count: number): VaultPlain {
  if (!Number.isInteger(count) || count < 1) return fail('invalid account count');
  const seed = seedBytes(spec);
  let differs: boolean;
  try {
    differs = differsFromBip32(seed, `${spec.basePath}0`);
  } finally {
    seed.fill(0);
  }
  return {
    hdkey: { seedVersion: spec.seedVersion, basePath: spec.basePath, mnemonic: spec.mnemonic, numberOfAccounts: count },
    privatekeys: [],
    vaultId,
    meta: {
      accounts: Array.from({ length: count }, (_, i) => ({ name: `Account ${i + 1}`, source: 'hd' as const, index: i })),
      differsFromBip32: differs,
    },
  };
}

/**
 * 新しいシードへの引っ越し（13 章 5）: 新しいシード（導出アカウントの数は旧と同じ。名前を引き継ぐ）と、旧のアカウントの WIF
 * （導出したもの → 名前の末尾に `suffix`、取り込み済みのもの → そのまま）を持つ Vault を作る。旧のシードは残らないが、鍵は WIF として残る。
 * 戻り値の `pairs` は、旧の導出アカウントと、同じ番号の新しいアカウントの組（引っ越しの送り元と送り先）。
 */
export function reseedVault(
  old: VaultPlain,
  spec: SeedSpec,
  vaultId: string,
  network: NetworkName,
  suffix: string,
): { plain: VaultPlain; pairs: { from: string; to: string }[] } {
  check(old);
  const n = derivedCount(old);
  if (n === 0) return fail('no seed in this vault');
  const fresh = newHdVault(spec, vaultId, n);
  const entries = accountEntries(old, network);
  try {
    const derived = entries.slice(0, n);
    const oldName = (name: string): string => Array.from(name).slice(0, MAX_NAME_LENGTH - Array.from(suffix).length).join('') + suffix;
    const plain: VaultPlain = {
      ...fresh,
      privatekeys: [...derived.map((e) => wifOf(e.key, network)), ...old.privatekeys],
      meta: {
        ...fresh.meta,
        accounts: [
          ...derived.map((e, i) => ({ name: e.info.name, source: 'hd' as const, index: i })),
          ...derived.map((e, j) => ({ name: oldName(e.info.name), source: 'wif' as const, index: j })),
          // 旧のシードから導出した segwit のアカウントも、新しいシードからは導出できないので、取り込んだ鍵（wif）として残す
          ...old.meta.accounts.slice(n).map((m, j) => ({ ...m, source: m.type === 'p2wpkh' ? ('wif' as const) : m.source, index: n + j })),
        ],
      },
    };
    const infos = accountInfos(plain, network);
    return { plain, pairs: derived.map((e, i) => ({ from: e.info.address, to: infos[i]!.address })) };
  } finally {
    entries.forEach((e) => e.key.fill(0));
  }
}

/** 転送バンドルから、シードを持たない Vault を作る（06 章 6.2）。 */
export function vaultFromBundle(bundle: TransferBundle): VaultPlain {
  return {
    hdkey: null,
    privatekeys: bundle.accounts.map((a) => a.wif),
    vaultId: bundle.vaultId,
    meta: { accounts: bundle.accounts.map((a) => wifMeta(a.name, a.source, a.index, a.type ?? 'p2pkh')) },
  };
}

/** 選んだアカウントの転送用データ（WIF とメタデータ）。順序は `addresses` のとおり。 */
export function transferAccounts(plain: VaultPlain, network: NetworkName, addresses: readonly string[]): TransferAccount[] {
  const entries = accountEntries(plain, network);
  try {
    return addresses.map((a) => {
      const e = entries.find((x) => x.info.address === a);
      if (!e) return fail('account not found');
      const base: TransferAccount = { address: a, wif: wifOf(e!.key, network), name: e!.info.name, source: e!.info.source, index: e!.info.index };
      return e!.info.type === 'p2wpkh' ? { ...base, type: 'p2wpkh' } : base;
    });
  } finally {
    entries.forEach((e) => e.key.fill(0));
  }
}

/** シードから次のアカウントを導出して追加する。シードを持たない Vault は例外。 */
export function addDerived(plain: VaultPlain, name?: string): VaultPlain {
  check(plain);
  const hd = plain.hdkey;
  if (!hd) return fail('no seed in this vault');
  const n = hd.numberOfAccounts;
  const meta = [...plain.meta.accounts];
  meta.splice(n, 0, { name: name === undefined ? `Account ${n + 1}` : cleanName(name), source: 'hd', index: n });
  return withMeta(plain, meta, { hdkey: { ...hd, numberOfAccounts: n + 1 } });
}

/**
 * シードから次の segwit（P2WPKH）のアカウントを導出して追加する（BIP84、BIP32 どおりの導出）。番号は、シードから作った segwit の
 * アカウントが使っていない最小の番号（削除したものを追加し直すと、同じアドレスに戻る）。BIP39 のシードだけ（BIP84 は BIP39 の
 * シードの規則。Electrum1 は不可）。
 */
export function addSegwitDerived(plain: VaultPlain, network: NetworkName, name?: string): VaultPlain {
  check(plain);
  const hd = plain.hdkey;
  if (!hd) return fail('no seed in this vault');
  if (hd.seedVersion !== 'Bip39') return fail('segwit accounts need a BIP39 seed');
  const used = new Set(plain.meta.accounts.filter((m) => m.type === 'p2wpkh' && m.source === 'hd').map((m) => m.index));
  let index = 0;
  while (used.has(index)) index++;
  const seed = seedBytes(hd);
  let key: Uint8Array;
  try {
    key = derive(seed, `${defaultBip84Path(network)}${index}`, { compliant: true }).key;
  } finally {
    seed.fill(0);
  }
  try {
    const text = wifOf(key, network);
    const addr = addressOf(key, network, 'p2wpkh');
    if (accountInfos(plain, network).some((a) => a.address === addr)) return fail('already exists');
    const label = name === undefined ? `SegWit ${index + 1}` : cleanName(name);
    return withMeta(plain, [...plain.meta.accounts, wifMeta(label, 'hd', index, 'p2wpkh')], { privatekeys: [...plain.privatekeys, text] });
  } finally {
    key.fill(0);
  }
}

/** WIF のアカウントを追加する（`type` はアドレスの種類。既定は P2PKH）。同じアドレスが既にあれば例外。 */
export function addWif(plain: VaultPlain, wifText: string, name: string | undefined, network: NetworkName, type: AccountType = 'p2pkh'): VaultPlain {
  check(plain);
  const key = privateKeyFromWif(wifText.trim(), network); // 不正な WIF・別のネットワークは例外
  const addr = addressOf(key, network, type);
  key.fill(0);
  if (accountInfos(plain, network).some((a) => a.address === addr)) return fail('already exists');
  const j = plain.privatekeys.length;
  const label = name === undefined || name.trim() === '' ? `Imported ${j + 1}` : cleanName(name);
  return withMeta(plain, [...plain.meta.accounts, wifMeta(label, 'wif', j, type)], {
    privatekeys: [...plain.privatekeys, wifText.trim()],
  });
}

const positionOf = (plain: VaultPlain, network: NetworkName, address: string): number => {
  const i = accountInfos(plain, network).findIndex((a) => a.address === address);
  return i >= 0 ? i : fail('account not found');
};

export function renameAccount(plain: VaultPlain, address: string, name: string, network: NetworkName): VaultPlain {
  const i = positionOf(plain, network, address);
  const meta = plain.meta.accounts.map((m, k) => (k === i ? { ...m, name: cleanName(name) } : m));
  return withMeta(plain, meta);
}

/** WIF のアカウントを削除する。シードから導出したアカウントは削除できない（シードを消さない限り再導出される）。 */
export function removeAccount(plain: VaultPlain, address: string, network: NetworkName): VaultPlain {
  const i = positionOf(plain, network, address);
  const n = derivedCount(plain);
  if (i < n) return fail('cannot remove a derived account');
  const j = i - n;
  return withMeta(plain, plain.meta.accounts.filter((_, k) => k !== i), {
    privatekeys: plain.privatekeys.filter((_, k) => k !== j),
  });
}

/** WIF（表示用。`show-wif` のゲートを通ったあとだけ呼ぶ）。 */
export function wifOfAccount(plain: VaultPlain, network: NetworkName, address: string): string {
  const entries = accountEntries(plain, network);
  try {
    const e = entries.find((x) => x.info.address === address);
    return e ? wifOf(e.key, network) : fail('account not found');
  } finally {
    entries.forEach((x) => x.key.fill(0));
  }
}

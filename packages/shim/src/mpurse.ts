// `window.mpurse` の PseudoMpurse（05 章）。
//
// - 本物（拡張機能）が後から現れても動くよう、**各メソッドは呼び出し時に本物の有無を確かめ、あれば委譲する**（03 章 1）。
// - 承認・署名の系は、ウォレットのポップアップへ取り次ぐ（`WalletClient`）。鍵・シード・パスワードは扱わない。
// - 読み取り系（`mpchain`・`counterBlock`・`counterParty`・`counterPartyV2`）は、鍵が不要なので、サイトのオリジンから API へ直接つなぐ。

import type { Counterblock } from '@pseudo-mpurse/core';
import type { Method, Network } from '@pseudo-mpurse/protocol';
import type { AddressCache } from './address-cache.ts';
import type { WalletClient } from './client.ts';
import type { ForceFlag, Log } from './debug.ts';
import type { CounterpartyV2 } from './v2.ts';
import { UpdateEmitter } from './emitter.ts';

/** `pseudoInfo` の固定の部分（ビルド時の値と <script> の属性）。 */
export interface StaticInfo {
  readonly protocol: number;
  readonly network: Network;
  readonly walletOrigin: string;
  readonly debug: boolean;
}

/** `pseudoInfo` の値（開発者が状態を確かめる。問い合わせのときに貼ってもらう）。 */
export interface PseudoInfo extends StaticInfo {
  readonly version: string;
  /** いま `window.mpurse` として働いているもの。 */
  readonly mode: 'pseudo' | 'extension';
  /** 拡張機能（本物）が居るか（強制とは無関係）。 */
  readonly extension: boolean;
  /** `pseudoForce(true)` が有効か。 */
  readonly forced: boolean;
  /** 承認済みのアドレスを保存しているか。 */
  readonly addressSaved: boolean;
}

export interface PseudoDeps {
  readonly client: Pick<WalletClient, 'request'>;
  readonly cache: AddressCache;
  readonly cb: Pick<Counterblock, 'cb' | 'cp' | 'mp'>;
  readonly v2: Pick<CounterpartyV2, 'call'>;
  readonly version: string;
  /** 使うべき本物の `window.mpurse`（拡張機能）。無いとき・強制中は undefined。呼び出しのたびに評価する。 */
  readonly real: () => any;
  /** いま利用者の操作（クリックなど）の中か。`getAddress()` を保存したアドレスで即答せず、ウォレットへ問い合わせる。無ければ常に即答。 */
  readonly userActive?: () => boolean;
  /** 以下は開発者向け（無ければ、強制なし・ログなし）。 */
  readonly info?: StaticInfo;
  readonly detected?: () => boolean;
  readonly force?: ForceFlag;
  readonly log?: Log;
}

export class PseudoMpurse {
  readonly isPseudo = true;
  readonly pseudoVersion: string;
  private readonly emitter = new UpdateEmitter();
  private readonly deps: PseudoDeps;

  constructor(deps: PseudoDeps) {
    this.deps = deps;
    this.pseudoVersion = deps.version;
  }

  /** 本物があれば、その `updateEmitter`（サイトが古い参照を持っていても、本物のイベントを受ける）。 */
  get updateEmitter(): unknown {
    return this.deps.real()?.updateEmitter ?? this.emitter;
  }

  /** 状態（読み取り専用）。PseudoMpurse だけの追加。 */
  get pseudoInfo(): PseudoInfo {
    const info = this.deps.info ?? { protocol: 0, network: 'mainnet', walletOrigin: '', debug: false };
    return Object.freeze({
      ...info,
      version: this.pseudoVersion,
      mode: this.deps.real() ? 'extension' : 'pseudo',
      extension: this.deps.detected?.() ?? false,
      forced: this.deps.force?.get() ?? false,
      addressSaved: this.deps.cache.get() !== null,
    });
  }

  /**
   * 拡張機能があっても PseudoMpurse を使う（`true`）か、戻す（`false`）。開発者がコンソールで使う。PseudoMpurse だけの追加。
   * サイトのオリジンに保存され、読み込み直しても続く。サイトが本物の参照を持っていることがあるので、切り替えたら読み込み直す。戻り値: 設定後の値。
   */
  pseudoForce(on: boolean): boolean {
    const force = this.deps.force;
    if (force === undefined) return false;
    force.set(on === true);
    const now = force.get();
    console.info('[pseudo-mpurse]', `pseudoForce: ${now}（ページを読み込み直してください）`);
    return now;
  }

  getAddress(): Promise<string> {
    const real = this.deps.real();
    if (real) return real.getAddress();
    const cached = this.deps.cache.get();
    // 利用者の操作の中（ログインのボタンなど）は、ウォレットで選び直したアカウントを反映するため、問い合わせる。
    // それ以外（ページの読み込み時など）は、ポップアップを開けないので、保存したアドレスで即答する（Q5）。
    if (cached !== null && this.deps.userActive?.() !== true) {
      this.deps.log?.('getAddress: 保存したアドレスで即答', cached);
      return Promise.resolve(cached);
    }
    return this.ask('getAddress', {}).then((r) => r as string);
  }

  sendAsset(to: string, asset: string, amount: number, memoType: string, memoValue: string): Promise<string> {
    const real = this.deps.real();
    if (real) return real.sendAsset(to, asset, amount, memoType, memoValue);
    return this.ask('sendAsset', { to, asset, amount, memoType, memoValue }) as Promise<string>;
  }

  signMessage(message: string): Promise<string> {
    const real = this.deps.real();
    if (real) return real.signMessage(message);
    return this.ask('signMessage', { message }) as Promise<string>;
  }

  signRawTransaction(tx: string): Promise<string> {
    const real = this.deps.real();
    if (real) return real.signRawTransaction(tx);
    return this.ask('signRawTransaction', { tx }) as Promise<string>;
  }

  sendRawTransaction(tx: string): Promise<string> {
    const real = this.deps.real();
    if (real) return real.sendRawTransaction(tx);
    return this.ask('sendRawTransaction', { tx }) as Promise<string>;
  }

  mpchain(method: string, params: unknown): Promise<any> {
    const real = this.deps.real();
    return real ? real.mpchain(method, params) : this.deps.cb.mp(method, params);
  }

  counterBlock(method: string, params: unknown): Promise<any> {
    const real = this.deps.real();
    return real ? real.counterBlock(method, params) : this.deps.cb.cb(method, params);
  }

  counterParty(method: string, params: unknown): Promise<any> {
    const real = this.deps.real();
    return real ? real.counterParty(method, params) : this.deps.cb.cp(method, params);
  }

  /**
   * Counterparty の API v2（`<API のオリジン>/v2<path>`）を GET で呼び、応答の JSON（`{ result, next_cursor?, … }`）を返す。
   * PseudoMpurse だけの追加。**拡張機能が居ても委譲しない**（拡張機能版には無い。`window.pseudoMpurse.counterPartyV2` で常に使える）。
   * レート制限（HTTP 429）は、待ってやり直す（v2.ts）。
   */
  counterPartyV2(path: string, params?: Record<string, unknown>): Promise<any> {
    return this.deps.v2.call(path, params);
  }

  /**
   * 保存したアドレスを消す（次の `getAddress()` は、ウォレットへ問い合わせる）。PseudoMpurse だけの追加。
   * ウォレット側の承認は残るので、アカウントが同じなら、確認なしで答える。承認の取り消しは、ウォレットの設定で行う。
   */
  pseudoDisconnect(): void {
    this.deps.cache.clear();
  }

  /** ウォレットへ取り次ぐ。応答のアドレスで、キャッシュを更新する。**呼び出しの同期部分でポップアップを開く。** */
  private ask(method: Method, params: unknown): Promise<unknown> {
    return this.deps.client.request(method, params).then((reply) => {
      if (typeof reply.address === 'string' && reply.address !== this.deps.cache.get()) {
        this.deps.log?.('アドレスを保存', reply.address);
        this.deps.cache.set(reply.address);
        this.emitter.emit('addressChanged', reply.address);
        this.emitter.emit('stateChanged', true);
      }
      return reply.result;
    });
  }
}

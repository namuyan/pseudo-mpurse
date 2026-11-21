// `window.mpurse` の PseudoMpurse（05 章）。
//
// - 本物（拡張機能）が後から現れても動くよう、**各メソッドは呼び出し時に本物の有無を確かめ、あれば委譲する**（03 章 1）。
// - 承認・署名の系は、ウォレットのポップアップへ取り次ぐ（`WalletClient`）。鍵・シード・パスワードは扱わない。
// - 読み取り系（`mpchain`・`counterBlock`・`counterParty`）は、鍵が不要なので、サイトのオリジンから API へ直接つなぐ。

import type { Counterblock } from '@pseudo-mpurse/core';
import { type Method } from '@pseudo-mpurse/protocol';
import type { AddressCache } from './address-cache.ts';
import type { WalletClient } from './client.ts';
import { UpdateEmitter } from './emitter.ts';

export interface PseudoDeps {
  readonly client: Pick<WalletClient, 'request'>;
  readonly cache: AddressCache;
  readonly cb: Pick<Counterblock, 'cb' | 'cp' | 'mp'>;
  readonly version: string;
  /** 本物の `window.mpurse`（拡張機能）。無ければ undefined。呼び出しのたびに評価する。 */
  readonly real: () => any;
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

  getAddress(): Promise<string> {
    const real = this.deps.real();
    if (real) return real.getAddress();
    const cached = this.deps.cache.get();
    if (cached !== null) return Promise.resolve(cached); // 承認済み: ポップアップを開かずに即答（Q5）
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

  /** 保存したアドレスを消す（次の `getAddress()` で、もう一度ウォレットの承認を求める）。PseudoMpurse だけの追加。 */
  pseudoDisconnect(): void {
    this.deps.cache.clear();
  }

  /** ウォレットへ取り次ぐ。応答のアドレスで、キャッシュを更新する。**呼び出しの同期部分でポップアップを開く。** */
  private ask(method: Method, params: unknown): Promise<unknown> {
    return this.deps.client.request(method, params).then((reply) => {
      if (typeof reply.address === 'string' && reply.address !== this.deps.cache.get()) {
        this.deps.cache.set(reply.address);
        this.emitter.emit('addressChanged', reply.address);
        this.emitter.emit('stateChanged', true);
      }
      return reply.result;
    });
  }
}

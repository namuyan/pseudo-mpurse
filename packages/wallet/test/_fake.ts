// テスト用の部品: 偽の API のサーバー（counterblock 互換の JSON-RPC と API v2）と、サービスの組み立て。
import { Counterblock, type FetchLike, type NetworkName } from '@pseudo-mpurse/core';
import { WalletService } from '../src/wallet-service.ts';
import type { GateState } from '../src/gate.ts';
import { UnlockSession } from '../src/unlock.ts';
import { MemoryVaultStore } from '../src/vault-store.ts';

export const APP: GateState = { context: 'app', request: false };
export const BROWSER: GateState = { context: 'browser', request: false };

/**
 * `used` に含まれるアドレスだけ、取引があることにする（`get_chain_address_info`）。他の呼び出しは `handler`。
 * API v2（GET）は、`compose/<kind>`（params は問い合わせ + `source`）・`transaction`（params は `{ txid }`）・それ以外は v2 の中のパスで渡す。
 */
export function fakeCb(used: ReadonlySet<string> = new Set(), handler?: (method: string, params: any) => unknown): { cb: Counterblock; calls: string[] } {
  const calls: string[] = [];
  const f: FetchLike = async (url, init) => {
    if (init === undefined) {
      const u = new URL(url);
      const parts = u.pathname.replace(/^\/v2\//u, '').split('/');
      const query = Object.fromEntries(u.searchParams);
      const [method, params] =
        parts[0] === 'addresses' && parts[2] === 'compose' ? [`compose/${parts[3]}`, { source: parts[1], ...query }]
        : parts[0] === 'bitcoin' && parts[1] === 'transactions' ? ['transaction', { txid: parts[2] }]
        : [parts.join('/'), query];
      calls.push(method);
      return { json: async () => ({ result: handler?.(method, params) }) };
    }
    const body = JSON.parse(init.body);
    calls.push(body.method);
    let result: unknown;
    if (body.method === 'get_chain_address_info') {
      result = (body.params.addresses as string[]).map((addr) => ({ addr, last_txns: used.has(addr) ? ['aa'] : [] }));
    } else if (handler) {
      result = handler(body.method, body.params);
    }
    return { json: async () => ({ jsonrpc: '2.0', id: 0, result }) };
  };
  return { cb: new Counterblock('http://fake', f), calls };
}

export function setup(
  opts: {
    gate?: GateState;
    network?: NetworkName;
    store?: MemoryVaultStore;
    cb?: Counterblock;
    persist?: () => Promise<unknown>;
    other?: { network: NetworkName; store: MemoryVaultStore };
    knownDivisible?: (asset: string) => boolean | undefined;
  } = {},
) {
  const state = { gate: opts.gate ?? APP };
  const store = opts.store ?? new MemoryVaultStore();
  const session = new UnlockSession();
  const service = new WalletService({
    store,
    session,
    network: opts.network ?? 'mainnet',
    gate: () => state.gate,
    cb: opts.cb ?? fakeCb().cb,
    iterations: async () => 600_000,
    ...(opts.other ? { other: opts.other } : {}),
    ...(opts.persist ? { persist: opts.persist } : {}),
    ...(opts.knownDivisible ? { knownDivisible: opts.knownDivisible } : {}),
  });
  return { service, store, session, state };
}

export const PASSWORD = 'Passw0rd-test';

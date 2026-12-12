// テスト用の偽のサーバー: counterblock の JSON-RPC（POST `http://fake/api`）と、API v2（GET `http://fake/v2/…`）。
// 呼び出しは `Call` にそろえて `handler` に渡す:
//   JSON-RPC                              → method: メソッド名、params: 引数（`proxy_to_counterpartyd` は中のメソッド名と引数）
//   /v2/addresses/<a>/compose/<kind>?…    → method: `compose/<kind>`、params: { source: <a>, …問い合わせ（文字列） }
//   /v2/addresses/<a>/<rest>?…            → method: `addresses/<rest>`、params: { address: <a>, … }
//   /v2/bitcoin/transactions/<txid>       → method: `transaction`、params: { txid }
//   それ以外の /v2/<path>?…               → method: `<path>`、params: 問い合わせ
// `handler` が `new ApiError(…)` を返すと、エラーの応答（JSON-RPC は `{ error: { message } }`、v2 は `{ error }`）にする。
import { Counterblock, type FetchLike } from '../src/counterblock.ts';

export interface Call {
  readonly method: string;
  readonly params: any;
}

export class ApiError {
  readonly message: string;
  constructor(message: string) {
    this.message = message;
  }
}

/** v2 の URL を `Call` に直す。 */
export function v2Call(url: string): Call {
  const u = new URL(url);
  const path = u.pathname.replace(/^\/v2\//u, '');
  const query = Object.fromEntries(u.searchParams);
  const parts = path.split('/').map(decodeURIComponent);
  if (parts[0] === 'addresses' && parts[2] === 'compose') return { method: `compose/${parts[3]}`, params: { source: parts[1], ...query } };
  if (parts[0] === 'addresses' && parts.length > 2) return { method: `addresses/${parts.slice(2).join('/')}`, params: { address: parts[1], ...query } };
  if (parts[0] === 'bitcoin' && parts[1] === 'transactions') return { method: 'transaction', params: { txid: parts[2] } };
  return { method: path, params: query };
}

/** `handler` で答える fetch。`log` に呼び出しを記録する。 */
export function fakeFetch(handler: (call: Call) => unknown, log: Call[] = []): FetchLike {
  return async (url, init) => {
    const body = init === undefined ? undefined : JSON.parse(init.body);
    const call: Call =
      body === undefined ? v2Call(url) : body.method === 'proxy_to_counterpartyd' ? { method: body.params.method, params: body.params.params } : { method: body.method, params: body.params };
    log.push(call);
    const result = await handler(call);
    const reply =
      result instanceof ApiError
        ? init === undefined
          ? { error: result.message }
          : { jsonrpc: '2.0', id: 0, error: { code: -32000, message: 'Server error', data: { message: result.message } } }
        : init === undefined
          ? { result }
          : { jsonrpc: '2.0', id: 0, result };
    return { json: async () => reply };
  };
}

/** `handler` で答える偽のサーバーのクライアント。`version` の API を使う（判定は省く）。 */
export function fakeServer(handler: (call: Call) => unknown, log: Call[] = [], version: 'v1' | 'v2' = 'v2'): Counterblock {
  return new Counterblock('http://fake/api', fakeFetch(handler, log), { version });
}

/** `transaction`（生の取引）の答え: `txs` にあれば `{ hex }`、無ければエラー（実サーバーと同じ「No result returned」）。 */
export function rawTx(txs: ReadonlyMap<string, string>, id: string): unknown {
  const hex = txs.get(id);
  return hex === undefined ? new ApiError('No result returned') : { txid: id, hex };
}

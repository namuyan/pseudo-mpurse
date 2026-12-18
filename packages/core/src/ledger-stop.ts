// monapablock の v9 との照合による停止（02 章）。`counterblock.ts` に置くと、シムの束の最小化の結果（変数名）が変わり、
// 公開済みのシム（released/0.2.0）と一致しなくなる（`build:site` が止まる）ので、別のモジュールに置く。

const isObject = (value: unknown): value is Record<string, unknown> => Object.prototype.toString.call(value) === '[object Object]';

/**
 * monapablock の v9 との照合（`MB_V9_URL`）で、台帳を使う API が止まっているときのエラーか。
 * JSON-RPC は `{ error: { data: { v9_guard } } }`、API v2 は `{ error, v9_guard }`（HTTP 503）。
 * 止まっている間も、MONA だけのメソッド（`get_chain_*`・`broadcast_tx`）・`/v2/`・`/v2/bitcoin/*`・MONA の compose/send は動く。
 */
export function isLedgerStopped(e: unknown): boolean {
  if (!isObject(e)) return false;
  if (isObject(e['v9_guard'])) return true;
  const err = e['error'];
  const data = isObject(err) ? err['data'] : undefined;
  return isObject(data) && isObject(data['v9_guard']);
}

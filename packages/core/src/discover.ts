// アカウント探索（復元時。06 章 3）。取引のあるアドレスが最後に現れた位置まで、アカウントがあるとみなす。
//
// モバイル版 `getLastTxIndex` と同じ: `GAP_LIMIT`（20）個ずつアドレスを調べ（1 回の呼び出しで 20 個）、
// 最後に取引があった index + 1 をアカウント数にする。取引のないアドレスが 20 個続いたら終わる。
// 取引の有無は `get_chain_address_info`（`with_last_txn_hashes`）の `last_txns` で見る。

import type { Counterblock } from './counterblock.ts';

export const GAP_LIMIT = 20;
/** 探索するアドレスの数の上限（サーバーへの呼び出しは `MAX_SCAN / GAP_LIMIT` 回まで）。 */
export const MAX_SCAN = 1000;

/**
 * 取引のあったアドレスの最後の index + 1（なければ 0）。`addressAt(i)` は index i のアドレス。
 * 呼び出し側は、0 のときも 1 つめのアカウントを作る。
 */
export async function countUsedAccounts(
  cb: Counterblock,
  addressAt: (index: number) => string,
  gap: number = GAP_LIMIT,
  maxScan: number = MAX_SCAN,
): Promise<number> {
  let lastUsed = -1;
  for (let start = 0; start < maxScan; start += gap) {
    const addresses = Array.from({ length: gap }, (_, i) => addressAt(start + i));
    const result: unknown = await cb.cb('get_chain_address_info', { addresses, with_uxtos: false, with_last_txn_hashes: 1 });
    const used = new Set<string>();
    if (Array.isArray(result)) {
      for (const entry of result as { addr?: unknown; last_txns?: unknown }[]) {
        if (entry && typeof entry.addr === 'string' && Array.isArray(entry.last_txns) && entry.last_txns.length > 0) used.add(entry.addr);
      }
    }
    addresses.forEach((a, i) => {
      if (used.has(a)) lastUsed = start + i;
    });
    if (start + gap - 1 - lastUsed >= gap) break; // 最後に使われた位置から、gap 個続けて未使用
  }
  return lastUsed + 1;
}

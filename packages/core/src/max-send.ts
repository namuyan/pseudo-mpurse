// MONA を、同じ残高から手数料を払いつつ、最大いくら送れるかを探す（参照実装 `max-send.ts` の移植。ロジックは同じ）。
//
// 手数料は tx の大きさ（入力の数）で決まり、サーバーが tx を組み立てて初めて分かる。そこで、試しの tx で探す:
//  1. 残高より少し小さい額から始める（小さい tx の手数料の分だけ余裕を取る）。
//  2. サーバーが組み立てられなければ、入力 1 つ分ずつ下げる（失敗のたびに幅を 2 倍にする。小さい UTXO が多い財布向け）。
//  3. 組み立てられたら、返ってきた手数料で `残高 - 手数料` を試す。額が増えなくなるまで繰り返す。
//
// 値はすべて satoshi。`attempt` は、額を受け取って試しの tx を作り、その手数料で resolve する（作れなければ reject）。

const TYPICAL_SMALL_TX_BYTES = 250;
const ONE_MORE_INPUT_BYTES = 150;
const MAX_ATTEMPTS = 12;

export async function findMaxSendAmount(
  balanceSat: number,
  feeRateSatPerByte: number,
  attempt: (amountSat: number) => Promise<number>,
): Promise<number> {
  let amount = balanceSat - Math.ceil(feeRateSatPerByte * TYPICAL_SMALL_TX_BYTES);
  let step = Math.ceil(feeRateSatPerByte * ONE_MORE_INPUT_BYTES);
  let best = 0;

  for (let tries = 0; tries < MAX_ATTEMPTS && amount > 0; tries++) {
    let fee: number;
    try {
      fee = await attempt(amount);
    } catch {
      if (best > 0) break; // 額を増やす試しが失敗した: それまでの最良を使う
      amount -= step;
      step *= 2;
      continue;
    }
    if (amount + fee > balanceSat) {
      amount = balanceSat - fee;
      continue;
    }
    best = Math.max(best, amount);
    const next = balanceSat - fee;
    if (next <= amount) break;
    amount = next;
  }

  if (best <= 0) throw new Error('Could not build a transaction that spends the full balance');
  return best;
}

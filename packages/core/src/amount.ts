// 送金の数量の扱い（参照実装 `src/app/components/send/amount.ts` の移植。decimal.js の代わりに `decimal.ts`）。
//
// 数量は、数値・文字列のどちらでも届く（クエリ、サイトからの要求、API の残高）。文字列のまま `<=` で比べると
// 文字の大小になる（"9" <= "10.0" は false）ので、必ず 10 進数に読んでから比べる。

import { addDecimal, compareDecimal, parseDecimal, shiftDecimal, toBigInt, type Decimal } from './decimal.ts';

/** 1 MONA（1 単位の divisible なアセット）の最小単位の数。 */
export const SATOSHI = 100_000_000;

/** 数値・文字列を 10 進数に読む。空・数でない・無限は null。 */
export const toDecimal = (value: unknown): Decimal | null => parseDecimal(value);

/** amount <= available。どちらかが数でなければ false。 */
export function isAmountWithin(amount: unknown, available: unknown): boolean {
  const a = toDecimal(amount);
  const b = toDecimal(available);
  return a !== null && b !== null && compareDecimal(a, b) <= 0;
}

/** MONA の残高が、手数料（satoshi）+ 送る MONA（トークンを送るときは 0）を賄えるか。 */
export function isFeeCovered(feeSat: unknown, monaBalance: unknown, monaSent: unknown): boolean {
  const fee = toDecimal(feeSat);
  const sent = toDecimal(monaSent);
  const balance = toDecimal(monaBalance);
  if (fee === null || sent === null || balance === null) return false;
  return compareDecimal(addDecimal(shiftDecimal(fee, 8), sent), balance) <= 0;
}

/**
 * 表示単位の数量を、`create_send` の `quantity`（最小単位の整数）にする。
 * divisible なら 1 = 1e8、そうでなければ整数のまま。**正の整数にならないもの（0 以下・小数点以下 9 桁以上・
 * indivisible の小数・数でないもの・安全な整数を超えるもの）は null。** 参照実装は小数をそのまま送っていた
 * （サーバーが拒否する）。ここで先に止める。
 */
export function toQuantity(amount: unknown, divisible: boolean): number | null {
  const d = toDecimal(amount);
  if (d === null) return null;
  const q = toBigInt(divisible ? { n: d.n * BigInt(SATOSHI), scale: d.scale } : d);
  if (q === null || q <= 0n || q > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(q);
}

/** 手数料率（watoshi/byte）を、`create_send` の `fee_per_kb` にする（×1000）。正の数でなければ null。 */
export function toFeePerKb(feeRate: unknown): number | null {
  const d = toDecimal(feeRate);
  if (d === null || d.n <= 0n) return null;
  const q = toBigInt({ n: d.n * 1000n, scale: d.scale });
  return q !== null && q <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(q) : null;
}

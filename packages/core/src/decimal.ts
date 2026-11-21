// 10 進数の最小の実装（BigInt）。参照実装が `decimal.js` で行っていた、数量の変換・比較・表示を置き換える。
// 依存を増やさないため（Q28）、必要な操作だけを持つ: 読み取り、比較、加算、桁の移動、固定小数の文字列化。
//
// 値は `n / 10^scale`（scale ≥ 0）。丸めは decimal.js の既定と同じ ROUND_HALF_UP（0 から遠い側へ 0.5 を切り上げ）。
// 桁数に上限は無い（decimal.js の有効桁 20 桁の丸めは再現しない。数量の範囲では結果は同じ）。

export interface Decimal {
  readonly n: bigint;
  readonly scale: number;
}

/** `1e+21`・`.5`・`5.` などの書き方を受け付ける（空白は前後だけ許す）。`NaN`・`Infinity`・16 進などは読めない。 */
const DECIMAL = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/iu;
const MAX_EXPONENT = 1000;

/** 数値・文字列を読む。読めなければ null。 */
export function parseDecimal(value: unknown): Decimal | null {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') return null;
  const m = DECIMAL.exec(String(value).trim());
  if (!m) return null;
  const [, sign, int = '', frac = '', exp = '0'] = m;
  if (int === '' && frac === '') return null;
  const e = Number(exp);
  if (!Number.isSafeInteger(e) || Math.abs(e) > MAX_EXPONENT) return null;
  let n = BigInt(int + frac || '0');
  let scale = frac.length - e;
  if (scale < 0) {
    n *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return { n: sign === '-' ? -n : n, scale };
}

const pow10 = (k: number): bigint => 10n ** BigInt(k);

/** 桁をそろえる（scale が大きいほうに合わせる）。 */
function align(a: Decimal, b: Decimal): [bigint, bigint, number] {
  const scale = Math.max(a.scale, b.scale);
  return [a.n * pow10(scale - a.scale), b.n * pow10(scale - b.scale), scale];
}

/** a と b の大小: 負なら a < b、0 なら等しい、正なら a > b。 */
export function compareDecimal(a: Decimal, b: Decimal): number {
  const [x, y] = align(a, b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export function addDecimal(a: Decimal, b: Decimal): Decimal {
  const [x, y, scale] = align(a, b);
  return { n: x + y, scale };
}

/** 10^places で割る（桁を移すだけで、丸めない）。 */
export function shiftDecimal(a: Decimal, places: number): Decimal {
  return { n: a.n, scale: a.scale + places };
}

/** 整数に直す（小数部が 0 のときだけ）。小数部があれば null。 */
export function toBigInt(a: Decimal): bigint | null {
  const d = pow10(a.scale);
  return a.n % d === 0n ? a.n / d : null;
}

/** 小数点以下 `places` 桁の固定小数の文字列（ROUND_HALF_UP）。例: 150000000 を 8 桁ずらして toFixed(8) → `1.50000000`。 */
export function toFixed(a: Decimal, places: number): string {
  let q: bigint;
  if (a.scale <= places) {
    q = a.n * pow10(places - a.scale);
  } else {
    const d = pow10(a.scale - places);
    const abs = a.n < 0n ? -a.n : a.n;
    let r = abs / d;
    if ((abs % d) * 2n >= d) r += 1n;
    q = a.n < 0n ? -r : r;
  }
  const neg = q < 0n;
  const digits = (neg ? -q : q).toString().padStart(places + 1, '0');
  const int = digits.slice(0, digits.length - places);
  return `${neg ? '-' : ''}${int}${places > 0 ? `.${digits.slice(-places)}` : ''}`;
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDecimal, compareDecimal, parseDecimal, shiftDecimal, toBigInt, toFixed } from '../src/decimal.ts';
import { isAmountWithin, isFeeCovered, toDecimal, toFeePerKb, toQuantity } from '../src/amount.ts';

const fixed = (v: unknown, places: number): string | null => {
  const d = parseDecimal(v);
  return d === null ? null : toFixed(d, places);
};

test('decimal: 数値・文字列・指数表記を読み、数でないものは null', () => {
  assert.equal(fixed('10.5', 1), '10.5');
  assert.equal(fixed(' 3 ', 0), '3');
  assert.equal(fixed(0.1, 1), '0.1');
  assert.equal(fixed('.5', 1), '0.5');
  assert.equal(fixed('5.', 0), '5');
  assert.equal(fixed('+7', 0), '7');
  assert.equal(fixed('-2.5', 1), '-2.5');
  assert.equal(fixed(1e21, 0), '1000000000000000000000');
  assert.equal(fixed(1e-7, 7), '0.0000001'); // String(1e-7) は "1e-7"
  assert.equal(fixed('1.5E+3', 0), '1500');
  assert.equal(fixed(12n, 0), '12');
  for (const bad of ['', ' ', 'abc', '.', '-', 'e5', '1e', '0x10', 'NaN', 'Infinity', '1,5', '1 2', null, undefined, NaN, Infinity, {}, [], true]) {
    assert.equal(parseDecimal(bad), null, String(bad));
  }
  assert.equal(parseDecimal('1e100000'), null); // 桁数の暴走を防ぐ
});

test('decimal: toFixed は ROUND_HALF_UP（0 から遠い側へ）。桁の移動は丸めない', () => {
  assert.equal(fixed('1.005', 2), '1.01');
  assert.equal(fixed('1.004', 2), '1.00');
  assert.equal(fixed('-1.005', 2), '-1.01');
  assert.equal(fixed('0.5', 0), '1');
  assert.equal(fixed('0.49', 0), '0');
  assert.equal(fixed('2.5', 0), '3');
  assert.equal(fixed('0', 8), '0.00000000');
  assert.equal(fixed('99.999999999', 8), '100.00000000');
  assert.equal(toFixed(shiftDecimal(parseDecimal('150000000')!, 8), 8), '1.50000000');
  assert.equal(toFixed(shiftDecimal(parseDecimal('1')!, 8), 8), '0.00000001');
  assert.equal(toFixed(shiftDecimal(parseDecimal('12345678901234567890123')!, 8), 8), '123456789012345.67890123'); // 桁数に上限なし
});

test('decimal: 比較・加算・整数化', () => {
  const d = (v: string) => parseDecimal(v)!;
  assert.equal(compareDecimal(d('9'), d('10.00000000')), -1);
  assert.equal(compareDecimal(d('10'), d('10.00000000')), 0);
  assert.equal(compareDecimal(d('10.00000001'), d('10')), 1);
  assert.equal(compareDecimal(d('-1'), d('0')), -1);
  assert.equal(toFixed(addDecimal(d('0.1'), d('0.2')), 1), '0.3'); // 2 進の誤差が出ない
  assert.equal(toBigInt(d('12.000')), 12n);
  assert.equal(toBigInt(d('12.5')), null);
  assert.equal(toBigInt(d('-3')), -3n);
});

// 参照実装 `amount.spec.ts` の移植
test('amount: 数値と数字の文字列を読む', () => {
  assert.equal(fixed('10.5', 1), '10.5');
  assert.equal(toDecimal(''), null);
  assert.equal(toDecimal('abc'), null);
  assert.equal(toDecimal(null), null);
  assert.equal(toDecimal(undefined), null);
  assert.equal(toDecimal(Infinity), null);
});

test('amount: 文字列ではなく数として比べる', () => {
  assert.equal(isAmountWithin('9', '10.00000000'), true); // 文字列の比較では "9" <= "10.0" は false
  assert.equal(isAmountWithin(9, '10.00000000'), true);
  assert.equal(isAmountWithin('10.00000001', '10.00000000'), false);
  assert.equal(isAmountWithin('10', '10.00000000'), true);
  assert.equal(isAmountWithin('100', '20'), false);
});

test('amount: 小数点以下 8 桁を正確に扱う', () => {
  assert.equal(isAmountWithin('0.3', '0.30000000'), true);
  assert.equal(isAmountWithin(0.1 + 0.2, '0.3'), false); // 0.30000000000000004
  assert.equal(isAmountWithin('0.00000001', '0.00000001'), true);
});

test('amount: 数でない値は false', () => {
  assert.equal(isAmountWithin('', '10'), false);
  assert.equal(isAmountWithin('1', ''), false);
  assert.equal(isAmountWithin('x', '10'), false);
});

test('amount: 手数料と送る MONA を合わせて残高で賄えるか', () => {
  // 残高 1 MONA、手数料 22,600 sat
  assert.equal(isFeeCovered(22600, '1.00000000', '0.99977400'), true);
  assert.equal(isFeeCovered(22600, '1.00000000', '0.99977401'), false);
  // トークンを送るとき、MONA で払うのは手数料だけ
  assert.equal(isFeeCovered(22600, '0.00022600', 0), true);
  assert.equal(isFeeCovered(22600, '0.00022599', 0), false);
  assert.equal(isFeeCovered(22600, '1', 'x'), false);
  assert.equal(isFeeCovered(22600, 'x', 0), false);
});

test('toQuantity: 表示単位を最小単位の整数にする。正の整数にならないものは null', () => {
  assert.equal(toQuantity('1', true), 100_000_000);
  assert.equal(toQuantity(1.5, true), 150_000_000);
  assert.equal(toQuantity('0.00000001', true), 1);
  assert.equal(toQuantity('0.1', true), 10_000_000); // 浮動小数の 0.1 * 1e8 の誤差が出ない
  assert.equal(toQuantity(0.29, true), 29_000_000); // 0.29 * 1e8 = 28999999.999999996 になる値
  assert.equal(toQuantity('3', false), 3);
  assert.equal(toQuantity('90071992', true), 9_007_199_200_000_000); // 安全な整数の範囲内
  assert.equal(toQuantity('90071993', true), null); // 範囲を超える
  for (const [v, divisible] of [['0', true], ['-1', true], ['0.000000001', true], ['1.5', false], ['0.5', false], ['', true], ['x', true], [null, true], ['1e400', true], ['100000000', true]] as const) {
    assert.equal(toQuantity(v, divisible), null, `${String(v)} ${divisible}`);
  }
});

test('toFeePerKb: 手数料率（watoshi/byte）を ×1000 にする', () => {
  assert.equal(toFeePerKb(101), 101_000);
  assert.equal(toFeePerKb('101'), 101_000);
  assert.equal(toFeePerKb('201.5'), 201_500);
  assert.equal(toFeePerKb('0.0005'), null); // ×1000 が整数にならないものは null
  for (const bad of [0, -1, '', 'x', null]) assert.equal(toFeePerKb(bad), null);
});

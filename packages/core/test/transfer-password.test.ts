import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateTransferPassword, formatTransferPassword, normalizeTransferPassword, parseTransferPassword,
  TRANSFER_PASSWORD_BYTES,
} from '../src/index.ts';

test('生成: 20 バイト、XXXX-… の 8 グループ、毎回異なる', () => {
  const a = generateTransferPassword();
  const b = generateTransferPassword();
  assert.equal(a.bytes.length, TRANSFER_PASSWORD_BYTES);
  assert.match(a.text, /^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.notEqual(a.text, b.text);
  assert.deepEqual(parseTransferPassword(a.text), a.bytes);
});

test('正規化: 小文字、ハイフンなし、空白あり、I/L/O の読み替えで同じ結果になる', () => {
  const bytes = new Uint8Array(20).map((_, i) => (i * 29 + 3) & 0xff);
  const text = formatTransferPassword(bytes);
  assert.deepEqual(parseTransferPassword(text), bytes);
  assert.deepEqual(parseTransferPassword(text.toLowerCase()), bytes);
  assert.deepEqual(parseTransferPassword(text.replaceAll('-', '')), bytes);
  assert.deepEqual(parseTransferPassword(` ${text.replaceAll('-', ' ')}\n`), bytes);
  assert.equal(normalizeTransferPassword('o-0 i-1 l-L'), '00111' + '1');
  const zeros = formatTransferPassword(new Uint8Array(20));
  assert.deepEqual(parseTransferPassword(zeros.replaceAll('0', 'o')), new Uint8Array(20));
  const ones = formatTransferPassword(crockfordBytesOf1());
  assert.deepEqual(parseTransferPassword(ones.replaceAll('1', 'l')), crockfordBytesOf1());
});

function crockfordBytesOf1(): Uint8Array {
  // 32 文字すべてが `1`（5 ビット 00001 の繰り返し）になる 20 バイト
  const bits = '00001'.repeat(32);
  return Uint8Array.from({ length: 20 }, (_, i) => Number.parseInt(bits.slice(i * 8, i * 8 + 8), 2));
}

test('1 文字違いは別のバイト列になり、長さ違い・不正な文字は拒否する', () => {
  const { text } = generateTransferPassword();
  const flipped = (text[0] === '2' ? '3' : '2') + text.slice(1);
  assert.notDeepEqual(parseTransferPassword(flipped), parseTransferPassword(text));
  assert.throws(() => parseTransferPassword(text.slice(0, -1)));
  assert.throws(() => parseTransferPassword(text + '0'));
  assert.throws(() => parseTransferPassword('U' + text.slice(1)));
  assert.throws(() => parseTransferPassword(''));
});

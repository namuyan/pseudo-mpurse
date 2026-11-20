import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32 as zlibCrc32 } from 'node:zlib';
import {
  base64urlEncode, base64urlDecode, crc32, crc32Hex, crockfordEncode, crockfordDecode, randomBytes,
} from '../src/index.ts';

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

test('base64url: Node の base64url と一致し、往復できる（長さ 0〜70）', () => {
  for (let len = 0; len <= 70; len++) {
    const b = new Uint8Array(len).map((_, i) => (i * 37 + len * 11) & 0xff);
    const expected = Buffer.from(b).toString('base64url');
    assert.equal(base64urlEncode(b), expected);
    assert.deepEqual(base64urlDecode(expected), b);
  }
  assert.equal(base64urlEncode(Uint8Array.from([0xfb, 0xff])), '-_8');
});

test('base64url: 不正な入力は拒否する', () => {
  assert.throws(() => base64urlDecode('A')); // 長さ % 4 === 1
  assert.throws(() => base64urlDecode('AB+/')); // 標準の base64 の文字
  assert.throws(() => base64urlDecode('AB==')); // パディングは付けない
  assert.throws(() => base64urlDecode('AB')); // 余りビットが 0 でない正規でない形（AB → 1 バイト、末尾 4 ビット = 1）
  assert.deepEqual(base64urlDecode(''), new Uint8Array());
});

test('crc32: 既知値と node:zlib の crc32 に一致する', () => {
  assert.equal(crc32Hex(utf8('123456789')), 'cbf43926');
  assert.equal(crc32Hex(new Uint8Array()), '00000000');
  for (let i = 0; i < 200; i++) {
    const b = new Uint8Array(i).map((_, j) => (j * 131 + i) & 0xff);
    assert.equal(crc32(b), zlibCrc32(b));
  }
  assert.equal(crc32Hex(utf8('a')).length, 8);
});

test('Crockford Base32: 既知値、20 バイト ↔ 32 文字、往復', () => {
  assert.equal(crockfordEncode(utf8('foobar')), 'CSQPYRK1E8'); // RFC 4648 の "foobar" を Crockford の表に直した値
  assert.equal(crockfordEncode(new Uint8Array(20)), '0'.repeat(32));
  assert.equal(crockfordEncode(new Uint8Array(20).fill(0xff)), 'Z'.repeat(32));
  for (let i = 0; i < 300; i++) {
    const b = randomBytes(20);
    const t = crockfordEncode(b);
    assert.equal(t.length, 32);
    assert.match(t, /^[0-9A-HJKMNP-TV-Z]+$/);
    assert.deepEqual(crockfordDecode(t, 20), b);
  }
});

test('Crockford Base32: 長さ違い・表にない文字・余りビット非 0 を拒否する', () => {
  assert.throws(() => crockfordDecode('0'.repeat(31), 20));
  assert.throws(() => crockfordDecode('0'.repeat(33), 20));
  assert.throws(() => crockfordDecode('U' + '0'.repeat(31), 20)); // U は表にない
  assert.throws(() => crockfordDecode('I' + '0'.repeat(31), 20)); // 正規化前の I は表にない
  assert.throws(() => crockfordDecode('1', 1)); // 1 バイト = 8 ビット、2 文字（10 ビット）が正しい長さ
  assert.throws(() => crockfordDecode('0' + '1', 1)); // 2 文字だが、末尾 2 ビットが 0 でない（非正規）
});

test('randomBytes: 長さと、呼ぶたびに値が変わること', () => {
  assert.equal(randomBytes(0).length, 0);
  assert.equal(randomBytes(70000).length, 70000);
  assert.notDeepEqual(randomBytes(32), randomBytes(32));
});

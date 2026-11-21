import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base64 } from '@scure/base';
import { hexToBytes } from '@noble/hashes/utils.js';
import { address, messageHash, signMessage, verifyMessage } from '../src/index.ts';
import { signVectors, verifyVectors, type MessageSpec } from './_message-vectors.ts';

const expand = (m: string | MessageSpec): string => (typeof m === 'string' ? m : m.unit.repeat(m.count));
const key1 = hexToBytes('0000000000000000000000000000000000000000000000000000000000000001');

test('V5: 参照実装（bitcore-message）が作った署名を、こちらで検証できる', () => {
  assert.ok(signVectors.length >= 50);
  for (const v of signVectors) {
    const message = expand(v.message);
    const label = `${v.network} ${v.privateKey.slice(-6)} ${message.slice(0, 12)}`;
    assert.equal(address(hexToBytes(v.privateKey), v.network), v.address, label);
    assert.equal(verifyMessage(v.address, message, v.signature), true, label);
  }
});

test('V5: こちらの署名の形式（65 バイト、header 31〜34、low-S）と、署名→検証の往復', () => {
  for (const v of signVectors) {
    const message = expand(v.message);
    const sig = signMessage(hexToBytes(v.privateKey), message);
    const raw = base64.decode(sig);
    assert.equal(raw.length, 65);
    assert.ok(raw[0]! >= 31 && raw[0]! <= 34);
    assert.ok(raw[33]! < 0x80, 'low-S'); // s の最上位バイトが 0x7f 以下（N/2 未満の十分条件。N/2 の先頭は 0x7f）
    assert.equal(signMessage(hexToBytes(v.privateKey), message), sig, '決定的（RFC6979）');
    assert.equal(verifyMessage(v.address, message, sig), true);
    assert.equal(verifyMessage(v.address, `${message}!`, sig), false);
  }
});

// こちらの署名を bitcore-lib 8.13.0 + bitcore-message が検証して true になることを確認した（tools/check-message-with-reference.cjs）。
// 実装を変えたときに、署名が変わってしまうこと（互換性の破れ）を検出するための固定値。
test('V5: こちらの署名の固定値（参照実装が検証済み）', () => {
  assert.equal(
    signMessage(key1, 'hello'),
    'IGrSBgOk07+3B4RdiFggrTYjEbkyfoa3rDC5cLh+TRE6ezuwx/qVrkxvPoYxGlR/4Sg0oyjhh7L0+v7vOr1dQXc=',
  );
  assert.equal(
    signMessage(key1, 'こんにちは、モナコイン'),
    'IOAa6y+aB03FSSjteff34gHuprP/ec4FkC3muqEfDy86Tu7v3FKJK0cl6hXOKxJyBVaOOASdJVFYpAKNi0VHLF0=',
  );
});

// 参照実装との違い（意図的）: 例外になる不正な入力は false を返す。66 バイト以上の署名は、参照実装は末尾を無視して
// 受け付けるが、こちらは拒否する（署名は 65 バイトちょうど）。
const STRICTER = new Set(['長さが 66 バイト']);

test('検証: 参照実装と同じ結果（参照実装が例外のものは false、STRICTER は拒否）', () => {
  for (const v of verifyVectors) {
    const expected = v.expected === true && !STRICTER.has(v.name);
    assert.equal(verifyMessage(v.address, v.message, v.signature), expected, v.name);
  }
  assert.equal(verifyVectors.filter((v) => STRICTER.has(v.name)).length, STRICTER.size);
});

test('検証: 空白・改行が混ざった Base64 も受け付ける', () => {
  const v = signVectors[0]!;
  const s = v.signature;
  assert.equal(verifyMessage(v.address, expand(v.message), `${s.slice(0, 20)}\n ${s.slice(20)}\n`), true);
});

test('署名の長さの境界（252・253 バイト、64KiB 超）と非 ASCII を含む', () => {
  const lengths = new Set(signVectors.map((v) => new TextEncoder().encode(expand(v.message)).length));
  for (const n of [0, 252, 253, 900, 70000]) assert.ok(lengths.has(n), `length ${n}`);
});

test('messageHash は、メッセージごとに異なる 32 バイト', () => {
  assert.equal(messageHash('a').length, 32);
  assert.notDeepEqual(messageHash('a'), messageHash('b'));
});

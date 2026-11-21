import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { MAX_TX_BYTES, parseTx, serializeTx, serializeTxHex, txid, type Tx } from '../src/tx.ts';
import { classifyScript } from '../src/script.ts';
import { realTxs } from './_real-txs.ts';
import { txVectors } from './_tx-vectors.ts';

const rejects = (fn: () => unknown, m: RegExp = /^Error: tx: /): void => assert.throws(fn, (e: Error) => m.test(`${e.name}: ${e.message}`));
const first = txVectors[0]!;

test('参照実装（bitcore）の tx を読み、書き戻すと元の hex に戻る。txid が一致する', () => {
  for (const v of txVectors) {
    const tx = parseTx(v.hex);
    assert.equal(serializeTxHex(tx), v.hex, v.name);
    assert.equal(txid(tx), v.txid, v.name);
    for (const s of v.signed) assert.equal(serializeTxHex(parseTx(s.hex)), s.hex, v.name); // 署名済みも往復する
  }
});

test('読んだ内容: version・入力・出力・lockTime（1 つめのベクタ）', () => {
  const tx = parseTx(first.hex);
  assert.equal(tx.version, 1);
  assert.equal(tx.lockTime, 0);
  assert.equal(tx.inputs.length, 1);
  assert.equal(tx.inputs[0]!.vout, 0);
  assert.equal(tx.inputs[0]!.sequence, 0xffffffff);
  assert.match(tx.inputs[0]!.txid, /^[0-9a-f]{64}$/u);
  assert.deepEqual(tx.outputs.map((o) => o.value), [5460n, 0n, 98_000_000n]);
  const v2 = parseTx(txVectors[1]!.hex);
  assert.equal(v2.version, 2);
  assert.equal(v2.lockTime, 500000);
  assert.deepEqual(v2.inputs.map((i) => i.sequence), [0xfffffffe, 0xffffffff, 0]);
});

test('入力の形: 大文字の hex・前後の空白・バイト列も読める', () => {
  const tx = parseTx(first.hex);
  assert.deepEqual(parseTx(first.hex.toUpperCase()), tx);
  assert.deepEqual(parseTx(`  ${first.hex}\n`), tx);
  assert.deepEqual(parseTx(hexToBytes(first.hex)), tx);
});

test('CompactSize: 253 個の入力（0xfd）と、300 バイトのスクリプト', () => {
  const big = txVectors.find((v) => v.name.startsWith('入力 253'))!;
  assert.equal(parseTx(big.hex).inputs.length, 253);
  const odd = parseTx(txVectors.find((v) => v.name.startsWith('標準でない'))!.hex);
  assert.equal(odd.outputs[0]!.script.length, 300);
});

test('欠け: どの長さで切っても、`tx:` の例外（RangeError などにならない）', () => {
  const bytes = hexToBytes(first.hex);
  for (let n = 0; n < bytes.length; n++) rejects(() => parseTx(bytes.slice(0, n)));
});

test('余りのバイト・不正な hex・空・大きすぎる tx', () => {
  rejects(() => parseTx(`${first.hex}00`), /trailing bytes/);
  rejects(() => parseTx(`${first.hex}0`), /invalid hex/);
  rejects(() => parseTx('zz'), /invalid hex/);
  rejects(() => parseTx(''), /empty/);
  rejects(() => parseTx(new Uint8Array(MAX_TX_BYTES + 1)), /too large/);
});

test('segwit の形式（マーカーとフラグ）と、入力 0 個は拒否する', () => {
  // version | 00 01 | 入力 1 つ | 出力 1 つ | witness | lockTime
  const witness = `01000000${'00'}${'01'}01${'11'.repeat(32)}00000000${'00'}ffffffff01${'00'.repeat(8)}00${'00'}00000000`;
  rejects(() => parseTx(witness), /segwit or empty inputs/);
  rejects(() => parseTx('01000000' + '00' + '01' + '00000000'), /segwit or empty inputs/);
});

test('出力 0 個、最短でない CompactSize、巨大な個数・長さは拒否する', () => {
  const input = `${'11'.repeat(32)}00000000${'00'}ffffffff`;
  rejects(() => parseTx(`01000000${'01'}${input}${'00'}00000000`), /no outputs/);
  // 入力の個数 1 を 0xfd 0x01 0x00 と書く（最短でない）
  rejects(() => parseTx(`01000000${'fd0100'}${input}01${'00'.repeat(8)}00${'00000000'}`), /non-canonical length/);
  // 個数だけが巨大（確保せずに拒否する）
  rejects(() => parseTx(`01000000${'fe00000001'}${input}`), /truncated/);
  rejects(() => parseTx(`01000000${'ff'}${'ff'.repeat(8)}`), /invalid length/);
  // スクリプトの長さが残りを超える
  rejects(() => parseTx(`01000000${'01'}${'11'.repeat(32)}00000000${'fd0010'}`), /truncated/);
});

test('金額は 2^63 未満（2^63 - 1 まで読める）', () => {
  const tx = (value: string): string => `01000000${'01'}${'11'.repeat(32)}00000000${'00'}ffffffff01${value}00${'00000000'}`;
  assert.equal(parseTx(tx('ffffffffffffff7f')).outputs[0]!.value, (1n << 63n) - 1n);
  rejects(() => parseTx(tx('0000000000000080')), /invalid amount/);
  rejects(() => parseTx(tx('ffffffffffffffff')), /invalid amount/);
});

test('書き出しの検査: txid の形式・数値の範囲・入力と出力が空', () => {
  const tx = parseTx(first.hex);
  const bad = (patch: Partial<Tx> | { inputs: unknown[] }): Tx => ({ ...tx, ...patch }) as Tx;
  rejects(() => serializeTx(bad({ inputs: [{ ...tx.inputs[0]!, txid: 'zz' }] })), /invalid txid/);
  rejects(() => serializeTx(bad({ inputs: [{ ...tx.inputs[0]!, txid: tx.inputs[0]!.txid.toUpperCase() }] })), /invalid txid/);
  rejects(() => serializeTx(bad({ inputs: [{ ...tx.inputs[0]!, vout: -1 }] })), /invalid number/);
  rejects(() => serializeTx(bad({ inputs: [{ ...tx.inputs[0]!, sequence: 2 ** 32 }] })), /invalid number/);
  rejects(() => serializeTx(bad({ version: 1.5 })), /invalid number/);
  rejects(() => serializeTx(bad({ outputs: [{ value: -1n, script: new Uint8Array(0) }] })), /invalid amount/);
  rejects(() => serializeTx(bad({ outputs: [{ value: 1n << 63n, script: new Uint8Array(0) }] })), /invalid amount/);
  rejects(() => serializeTx(bad({ inputs: [] })), /no inputs/);
  rejects(() => serializeTx(bad({ outputs: [] })), /no outputs/);
});

test('読んだ tx の中身は、元のバイト列と共有しない（書き換えても元に影響しない）', () => {
  const bytes = hexToBytes(first.hex);
  const tx = parseTx(bytes);
  tx.inputs[0]!.script.fill(0);
  assert.equal(bytesToHex(bytes), first.hex);
});

test('mainnet の実取引（send・issuance・sweep）を読み、書き戻すと元の hex に戻る。txid と出力の分類が合う', () => {
  for (const r of realTxs) {
    const tx = parseTx(r.hex);
    assert.equal(serializeTxHex(tx), r.hex, r.kind);
    assert.equal(txid(tx), r.txid, r.kind);
    assert.deepEqual(tx.outputs.map((o) => classifyScript(o.script).type), r.outputs, r.kind);
  }
});

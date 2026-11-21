import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { classifyScript, p2pkhScript, type ScriptInfo } from '../src/script.ts';
import { parseTx } from '../src/tx.ts';
import { txVectors } from './_tx-vectors.ts';

const info = (hex: string) => classifyScript(hexToBytes(hex));
const types = (name: string) => parseTx(txVectors.find((v) => v.name.startsWith(name))!.hex).outputs.map((o) => classifyScript(o.script).type);

test('参照実装が作った出力の分類: P2PKH・OP_RETURN・bare multisig', () => {
  assert.deepEqual(types('P2PKH の入力 1 つ'), ['p2pkh', 'nulldata', 'p2pkh']);
  assert.deepEqual(types('bare multisig'), ['p2pkh', 'multisig', 'multisig', 'p2pkh']);
  assert.deepEqual(types('OP_RETURN:'), ['nulldata', 'nulldata', 'nulldata', 'nulldata', 'p2pkh']);
  assert.deepEqual(types('標準でない'), ['nonstandard', 'p2sh', 'p2wpkh', 'p2wsh']);
});

test('内容: P2PKH の hash、OP_RETURN のデータ、multisig の m と公開鍵', () => {
  const out = (n: number) => parseTx(txVectors[n]!.hex).outputs.map((o) => classifyScript(o.script));
  const [p2pkh, data] = out(0) as [ScriptInfo, ScriptInfo];
  assert.ok(p2pkh.type === 'p2pkh' && bytesToHex(p2pkh.hash) === '6a5424ab056232705d4376e480c6a214bfa7cd99');
  assert.ok(data.type === 'nulldata' && bytesToHex(data.data) === '434e545250525459' + '00000000000000010000000000000001' + '0000000005f5e100');
  const [, m12, m13] = out(2) as [ScriptInfo, ScriptInfo, ScriptInfo];
  assert.ok(m12.type === 'multisig' && m12.m === 1 && m12.pubkeys.length === 2 && m12.pubkeys.every((k) => k.length === 33));
  assert.ok(m13.type === 'multisig' && m13.m === 1 && m13.pubkeys.length === 3);
  const nd = parseTx(txVectors[3]!.hex).outputs.map((o) => classifyScript(o.script));
  assert.deepEqual(nd.slice(0, 4).map((x) => (x.type === 'nulldata' ? x.data.length : -1)), [0, 1, 75, 80]);
});

test('p2pkhScript は classifyScript と往復する', () => {
  const hash = hexToBytes('6a5424ab056232705d4376e480c6a214bfa7cd99');
  const c = classifyScript(p2pkhScript(hash));
  assert.ok(c.type === 'p2pkh' && bytesToHex(c.hash) === bytesToHex(hash));
  assert.throws(() => p2pkhScript(new Uint8Array(19)), /invalid hash length/);
});

test('P2PK（圧縮・非圧縮）', () => {
  assert.equal(info(`21${'02'.repeat(33)}ac`).type, 'p2pk');
  assert.equal(info(`41${'04'.repeat(65)}ac`).type, 'p2pk');
  assert.equal(info(`22${'02'.repeat(34)}ac`).type, 'nonstandard');
});

test('厳格さ: 形に完全に一致しないものは nonstandard', () => {
  const hash = '11'.repeat(20);
  for (const hex of [
    `76a914${hash}88ac00`, // 余分なバイト
    `76a914${hash}88`, // 短い
    `76a913${'11'.repeat(19)}88ac`, // 19 バイト
    `a914${hash}8700`,
    '', // 空
    '00', '51', 'ac',
    '6a4c05' + 'ab'.repeat(5), // OP_PUSHDATA1 が最短でない（直接の push で足りる）
    '6a02abcd01ef', // push が 2 つ
    '6a05abcd', // push の長さが足りない
    `6a4c51${'ab'.repeat(81)}`, // 81 バイトは上限（80）を超える
    '6a4d0500' + 'ab'.repeat(5), // OP_PUSHDATA2
    `0014${'11'.repeat(19)}`, `0020${'11'.repeat(31)}`, `0114${'11'.repeat(20)}`, // witness の長さ違い
  ]) {
    assert.equal(info(hex).type, 'nonstandard', hex);
  }
});

test('multisig の厳格さ: m > n、個数の不一致、鍵の長さ違い、範囲外の OP_n', () => {
  const k = `21${'02'.repeat(33)}`;
  assert.equal(info(`51${k}${k}52ae`).type, 'multisig'); // 1-of-2
  assert.equal(info(`52${k}${k}52ae`).type, 'multisig'); // 2-of-2
  assert.equal(info(`53${k}${k}52ae`).type, 'nonstandard'); // m > n
  assert.equal(info(`51${k}${k}53ae`).type, 'nonstandard'); // n が鍵の数と違う
  assert.equal(info(`51${k}52ae`).type, 'nonstandard');
  assert.equal(info(`51${`20${'02'.repeat(32)}`}51ae`).type, 'nonstandard'); // 32 バイトの鍵
  assert.equal(info(`50${k}51ae`).type, 'nonstandard'); // OP_0 は m にならない
  assert.equal(info(`51${k}61ae`).type, 'nonstandard'); // OP_17 相当（0x61）は n にならない
  assert.equal(info(`51${k}51ae00`).type, 'nonstandard');
  assert.equal(info('51ae').type, 'nonstandard');
});

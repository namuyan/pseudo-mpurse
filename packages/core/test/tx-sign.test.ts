import { test } from 'node:test';
import assert from 'node:assert/strict';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { hash160, publicKey } from '../src/address.ts';
import { classifyScript } from '../src/script.ts';
import { parseTx } from '../src/tx.ts';
import { sighashAll, signP2pkhInputs, SIGHASH_ALL } from '../src/tx-sign.ts';
import { txVectors } from './_tx-vectors.ts';

test('参照実装（bitcore の rebuildScriptPubKey + tx.sign）と、署名済みの hex が完全に一致する', () => {
  let n = 0;
  for (const v of txVectors) {
    for (const s of v.signed) {
      const key = hexToBytes(s.privateKey);
      assert.equal(bytesToHex(hash160(publicKey(key))), s.hash160); // ベクタの整合
      assert.equal(signP2pkhInputs(v.hex, key).hex, s.hex, `${v.name} / ${s.hash160.slice(0, 8)}`);
      n++;
    }
  }
  assert.equal(n, 8); // ベクタに含まれる署名の数（生成スクリプトの変更を見落とさない）
});

test('署名した入力の位置。他人の P2PKH・P2SH の入力、自分の入力が無い tx は、そのまま残る', () => {
  const multi = txVectors[1]!; // 入力 3 つ: k0, k1, k0
  const [k0, k1, k2] = multi.signed.map((s) => hexToBytes(s.privateKey));
  assert.deepEqual(signP2pkhInputs(multi.hex, k0!).signed, [0, 2]);
  assert.deepEqual(signP2pkhInputs(multi.hex, k1!).signed, [1]);
  assert.deepEqual(signP2pkhInputs(multi.hex, k2!).signed, []);
  assert.equal(signP2pkhInputs(multi.hex, k2!).hex, multi.hex); // 変わらない
  const p2sh = txVectors.find((v) => v.name.startsWith('署名できない'))!;
  assert.deepEqual(signP2pkhInputs(p2sh.hex, hexToBytes(txVectors[0]!.signed[0]!.privateKey)).signed, []);
});

test('署名の中身: DER + SIGHASH_ALL と圧縮公開鍵。署名が sighash に対して検証できる。low-S', () => {
  const v = txVectors[0]!;
  const key = hexToBytes(v.signed[0]!.privateKey);
  const signed = signP2pkhInputs(v.hex, key);
  const script = signed.tx.inputs[0]!.script;
  const sigLen = script[0]!;
  const sigWithType = script.slice(1, 1 + sigLen);
  assert.equal(sigWithType[sigWithType.length - 1], SIGHASH_ALL);
  assert.equal(script[1 + sigLen], 33);
  assert.deepEqual(script.slice(2 + sigLen), publicKey(key));
  const der = sigWithType.slice(0, -1);
  const prevScript = parseTx(v.hex).inputs[0]!.script;
  const hash = sighashAll(parseTx(v.hex), 0, prevScript);
  assert.ok(secp256k1.verify(der, hash, publicKey(key), { prehash: false, format: 'der' }));
  assert.ok(!classifyScript(script) || classifyScript(script).type === 'nonstandard'); // scriptSig は scriptPubKey の形ではない
});

test('署名は決定的で、tx を書き換えない（入力のオブジェクトを変更しない）', () => {
  const v = txVectors[1]!;
  const key = hexToBytes(v.signed[0]!.privateKey);
  const tx = parseTx(v.hex);
  const before = JSON.stringify(tx.inputs.map((i) => bytesToHex(i.script)));
  const a = signP2pkhInputs(tx, key);
  const b = signP2pkhInputs(tx, key);
  assert.equal(a.hex, b.hex);
  assert.equal(JSON.stringify(tx.inputs.map((i) => bytesToHex(i.script))), before);
});

test('sighash: 入力の位置が範囲外なら例外。他の入力の scriptSig は署名の対象に入らない', () => {
  const tx = parseTx(txVectors[1]!.hex);
  assert.throws(() => sighashAll(tx, 3, new Uint8Array(0)), /invalid input index/);
  assert.throws(() => sighashAll(tx, -1, new Uint8Array(0)), /invalid input index/);
  const changed = { ...tx, inputs: tx.inputs.map((i, n) => (n === 1 ? { ...i, script: hexToBytes('0102') } : i)) };
  assert.deepEqual(sighashAll(changed, 0, tx.inputs[0]!.script), sighashAll(tx, 0, tx.inputs[0]!.script));
});

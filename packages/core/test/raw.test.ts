import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { address, hash160, publicKey } from '../src/address.ts';
import { inspectRaw, MAX_RAW_INPUTS, sendInspected, signInspected } from '../src/raw.ts';
import { classifyScript } from '../src/script.ts';
import { parseTx, serializeTxHex, txid, type Tx } from '../src/tx.ts';
import { verifyTx } from '../src/verdict.ts';
import { realTxs } from './_real-txs.ts';

const KEY = hexToBytes('11'.repeat(32));
const SELF = hash160(publicKey(KEY));
const p2pkh = (h: Uint8Array): Uint8Array => Uint8Array.from([0x76, 0xa9, 20, ...h, 0x88, 0xac]);

/** 実取引の send の出力（データ + おつり）を、自分の鍵のおつりに替えた未署名 tx。前の出力は 0.5 MONA。 */
function unsigned(): { hex: string; tx: Tx } {
  const real = parseTx(realTxs.find((t) => t.txid.startsWith('f5045fa8'))!.hex);
  const tx: Tx = {
    ...real,
    inputs: [{ ...real.inputs[0]!, script: p2pkh(SELF) }],
    outputs: real.outputs.map((o) => (classifyScript(o.script).type === 'p2pkh' ? { value: 49_970_000n, script: p2pkh(SELF) } : o)),
  };
  return { hex: serializeTxHex(tx), tx };
}
const cbFor = (calls: unknown[][], value: unknown = 0.5, hex = bytesToHex(p2pkh(SELF))) => ({
  async getScriptPubKey(txHash: string, vout: number) {
    calls.push([txHash, vout]);
    return { n: vout, value, scriptPubKey: { hex } };
  },
});
const OPTIONS = { network: 'mainnet', selfHash: SELF } as const;

test('inspectRaw: 前の出力を取得して判定し、署名してよい。MONA 単位の浮動小数を satoshi にする', async () => {
  const calls: unknown[][] = [];
  const { hex, tx } = unsigned();
  const r = await inspectRaw(cbFor(calls), hex, OPTIONS);
  assert.deepEqual(calls, [[tx.inputs[0]!.txid, tx.inputs[0]!.vout]]);
  assert.equal(r.verdict.allowed, true);
  assert.equal(r.verdict.flow.inputTotal, 50_000_000n);
  assert.equal(r.verdict.flow.fee, 30_000n);
  assert.equal(r.verdict.kind, 'mp');
});

test('inspectRaw: 不正な tx・上限超の入力・不正な API 応答は例外。前の出力の scriptPubKey が違えば不可', async () => {
  const { hex, tx } = unsigned();
  await assert.rejects(inspectRaw(cbFor([]), 'zz', OPTIONS), /invalid transaction/);
  await assert.rejects(inspectRaw(cbFor([]), serializeTxHex({ ...tx, inputs: Array.from({ length: MAX_RAW_INPUTS + 1 }, () => tx.inputs[0]!) }), OPTIONS), /too many inputs/);
  await assert.rejects(inspectRaw(cbFor([], 'abc'), hex, OPTIONS), /unexpected previous output/);
  await assert.rejects(inspectRaw(cbFor([], 0.000000001), hex, OPTIONS), /unexpected previous output/); // satoshi 未満
  await assert.rejects(inspectRaw(cbFor([], 0.5, 'xyz'), hex, OPTIONS), /unexpected previous output/);
  const segwit = `01000000${'00'}${'01'}01${'11'.repeat(32)}00000000${'00'}ffffffff01${'00'.repeat(8)}00${'00'}00000000`; // segwit の形式は読めない（拒否）
  await assert.rejects(inspectRaw(cbFor([]), segwit, OPTIONS), /invalid transaction/);
  const other = await inspectRaw(cbFor([], 0.5, bytesToHex(p2pkh(new Uint8Array(20).fill(5)))), hex, OPTIONS);
  assert.equal(other.verdict.allowed, false); // 実際の前の出力は他人のもの
});

test('signInspected: 署名してよい tx だけ、全入力に署名する。別の鍵・拒否された判定は例外', async () => {
  const { hex } = unsigned();
  const inspected = await inspectRaw(cbFor([]), hex, OPTIONS);
  const signed = signInspected(inspected, KEY, OPTIONS);
  assert.notEqual(signed.hex, hex);
  assert.ok(parseTx(signed.hex).inputs[0]!.script.length > 100); // <署名> <公開鍵>
  assert.throws(() => signInspected(inspected, hexToBytes('22'.repeat(32)), OPTIONS), /does not match/);
  const rejected = { ...inspected, verdict: { ...inspected.verdict, allowed: false } };
  assert.throws(() => signInspected(rejected, KEY, OPTIONS), /rejected/);
  // 判定は verifyTx の結果そのもの
  assert.equal(address(KEY, 'mainnet').length > 0, true);
  assert.equal(verifyTx(inspected.tx, [{ script: p2pkh(SELF), value: 50_000_000n }], OPTIONS).allowed, true);
});

test('sendInspected: 署名して送り、返った txid が自分で計算した値と一致することを確かめる', async () => {
  const { hex } = unsigned();
  const inspected = await inspectRaw(cbFor([]), hex, OPTIONS);
  const sent: string[] = [];
  const expected = txid(parseTx(signInspected(inspected, KEY, OPTIONS).hex));
  const ok = await sendInspected({ sendTx: async (h) => (sent.push(h), { tx_hash: expected }) }, inspected, KEY, OPTIONS);
  assert.equal(ok.tx_hash, expected);
  assert.equal(sent.length, 1);
  await assert.rejects(sendInspected({ sendTx: async () => ({ tx_hash: 'ab'.repeat(32) }) }, inspected, KEY, OPTIONS), /txid mismatch/);
});

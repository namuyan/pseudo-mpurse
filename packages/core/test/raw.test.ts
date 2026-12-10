import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hexToBytes } from '@noble/hashes/utils.js';
import { address, hash160, publicKey } from '../src/address.ts';
import { arc4 } from '../src/arc4.ts';
import { inspectRaw, loadPrevOuts, MAX_RAW_INPUTS, PREV_TX_BATCH, sendInspected, signInspected, type PrevOutCache } from '../src/raw.ts';
import { classifyScript } from '../src/script.ts';
import { parseTx, serializeTxHex, txid, type Tx } from '../src/tx.ts';
import { verifyTx } from '../src/verdict.ts';
import { realTxs } from './_real-txs.ts';

const KEY = hexToBytes('11'.repeat(32));
const SELF = hash160(publicKey(KEY));
const p2pkh = (h: Uint8Array): Uint8Array => Uint8Array.from([0x76, 0xa9, 20, ...h, 0x88, 0xac]);

/** 元の取引（前の出力の持ち主）。vout 1 が自分の 0.5 MONA。`seed` を変えると txid が変わる。 */
function funding(value = 50_000_000n, script = p2pkh(SELF), seed = 0x99): Tx {
  return {
    version: 1,
    lockTime: 0,
    inputs: [{ txid: seed.toString(16).padStart(2, '0').repeat(32), vout: 0, script: Uint8Array.of(0x51), sequence: 0xffffffff }],
    outputs: [{ value: 1n, script: p2pkh(new Uint8Array(20)) }, { value, script }],
  };
}
const FUND = funding();

/** witness 付きの形式で書き出す（segwit の送り主の取引。txid は witness なしの形と同じ）。 */
function withWitness(tx: Tx): string {
  const hex = serializeTxHex(tx);
  const witness = '02' + '02abcd' + '00'; // 入力 1 つ: 2 項目（abcd・空）
  return hex.slice(0, 8) + '0001' + hex.slice(8, -8) + witness.repeat(tx.inputs.length) + hex.slice(-8);
}

/** 実取引の send の出力（データ + おつり）を、自分の鍵のおつりに替え、`prev` の vout 1 を使う未署名 tx。手数料は 30,000 sat。 */
function unsigned(prev: Tx = FUND, vout = 1): { hex: string; tx: Tx } {
  const real = parseTx(realTxs.find((t) => t.txid.startsWith('f5045fa8'))!.hex);
  const tx: Tx = {
    ...real,
    inputs: [{ ...real.inputs[0]!, txid: txid(prev), vout, script: p2pkh(SELF) }],
    outputs: real.outputs.map((o) => {
      const type = classifyScript(o.script).type;
      if (type === 'p2pkh') return { value: 49_970_000n, script: p2pkh(SELF) };
      // MP のデータは、最初の入力の txid を鍵に ARC4 で暗号化されている。入力を差し替えたので、暗号化し直す
      if (type === 'nulldata') {
        const plain = arc4(hexToBytes(real.inputs[0]!.txid), o.script.slice(2));
        return { ...o, script: Uint8Array.from([...o.script.slice(0, 2), ...arc4(hexToBytes(txid(prev)), plain)]) };
      }
      return o;
    }),
  };
  return { hex: serializeTxHex(tx), tx };
}

/** `getrawtransaction_batch` に答える偽のサーバー。`txs` の取引を txid で引く（無いものは応答に含めない）。`answer` で応答を差し替える。 */
const cbFor = (calls: unknown[][], txs: readonly (Tx | string)[] = [FUND], answer?: (ids: readonly string[]) => unknown) => ({
  async getRawTransactions(ids: readonly string[]) {
    calls.push([...ids]);
    if (answer) return answer(ids);
    const map = new Map(txs.map((t) => (typeof t === 'string' ? [txid(parseTx(t, { witness: true })), t] : [txid(t), serializeTxHex(t)])));
    return Object.fromEntries(ids.filter((id) => map.has(id)).map((id) => [id, map.get(id)]));
  },
});
const OPTIONS = { network: 'mainnet', selfHash: SELF } as const;

test('inspectRaw: 元の取引を取り、txid を照合して、その出力を前の出力として判定する', async () => {
  const calls: unknown[][] = [];
  const r = await inspectRaw(cbFor(calls), unsigned().hex, OPTIONS);
  assert.deepEqual(calls, [[txid(FUND)]]);
  assert.equal(r.verdict.allowed, true);
  assert.equal(r.verdict.flow.inputTotal, 50_000_000n);
  assert.equal(r.verdict.flow.fee, 30_000n);
  assert.equal(r.verdict.kind, 'mp');
  // segwit の送り主の取引（witness 付き）も読める
  const w = await inspectRaw(cbFor([], [withWitness(FUND)]), unsigned().hex, OPTIONS);
  assert.equal(w.verdict.flow.inputTotal, 50_000_000n);
});

test('inspectRaw: 元の取引の中身を偽れない。金額を変えた取引・別の取引・読めない応答は例外', async () => {
  const { hex } = unsigned();
  const id = txid(FUND);
  // おつりを手数料に回したのを隠すため、入力の金額を偽る（txid が変わるので見破れる）
  const lie = serializeTxHex(funding(49_000_000n));
  await assert.rejects(inspectRaw(cbFor([], [], () => ({ [id]: lie })), hex, OPTIONS), /previous transaction mismatch/);
  await assert.rejects(inspectRaw(cbFor([], [], () => ({ [id]: serializeTxHex(funding(50_000_000n, p2pkh(SELF), 0x98)) })), hex, OPTIONS), /previous transaction mismatch/);
  await assert.rejects(inspectRaw(cbFor([], []), hex, OPTIONS), /previous transaction not found/);
  await assert.rejects(inspectRaw(cbFor([], [], () => ({ [id]: 'zz' })), hex, OPTIONS), /invalid previous transaction/);
  await assert.rejects(inspectRaw(cbFor([], [], () => ({ [id]: 5 })), hex, OPTIONS), /previous transaction not found/);
  for (const bad of [null, 'x', [serializeTxHex(FUND)]]) {
    await assert.rejects(inspectRaw(cbFor([], [], () => bad), hex, OPTIONS), /unexpected previous transactions/);
  }
  await assert.rejects(inspectRaw(cbFor([]), unsigned(FUND, 2).hex, OPTIONS), /previous output not found/);
});

test('inspectRaw: 不正な tx・上限超の入力は例外。前の出力が他人のものなら署名不可', async () => {
  const { hex, tx } = unsigned();
  await assert.rejects(inspectRaw(cbFor([]), 'zz', OPTIONS), /invalid transaction/);
  await assert.rejects(inspectRaw(cbFor([]), serializeTxHex({ ...tx, inputs: Array.from({ length: MAX_RAW_INPUTS + 1 }, () => tx.inputs[0]!) }), OPTIONS), /too many inputs/);
  const segwit = `01000000${'00'}${'01'}01${'11'.repeat(32)}00000000${'00'}ffffffff01${'00'.repeat(8)}00${'00'}00000000`; // 署名する tx は、segwit の形式を読まない（拒否）
  await assert.rejects(inspectRaw(cbFor([]), segwit, OPTIONS), /invalid transaction/);
  const others = funding(50_000_000n, p2pkh(new Uint8Array(20).fill(5)));
  const other = await inspectRaw(cbFor([], [others]), unsigned(others).hex, OPTIONS);
  assert.equal(other.verdict.allowed, false); // 実際の前の出力は他人のもの
  assert.equal(hex.length > 0, true);
});

test('loadPrevOuts: まとめて取る（PREV_TX_BATCH 件ずつ）。同じ取引は 1 回。キャッシュにあるものは取らない', async () => {
  const funds = Array.from({ length: PREV_TX_BATCH + 1 }, (_, i) => funding(BigInt(1000 + i), p2pkh(SELF), i + 1));
  const base = unsigned().tx;
  const tx: Tx = { ...base, inputs: [...funds.map((f) => ({ ...base.inputs[0]!, txid: txid(f), vout: 1 })), { ...base.inputs[0]!, txid: txid(funds[0]!), vout: 0 }] };
  const calls: unknown[][] = [];
  const cache: PrevOutCache = new Map();
  const prevouts = await loadPrevOuts(cbFor(calls, funds), tx, 100, cache);
  assert.deepEqual(calls.map((c) => c.length), [PREV_TX_BATCH, 1]);
  assert.deepEqual(prevouts.map((p) => p.value), [...funds.map((_, i) => BigInt(1000 + i)), 1n]);
  assert.equal(cache.size, tx.inputs.length);
  const again: unknown[][] = [];
  await loadPrevOuts(cbFor(again, funds), tx, 100, cache);
  assert.deepEqual(again, []);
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

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hexToBytes } from '@noble/hashes/utils.js';
import { arc4 } from '../src/arc4.ts';
import { MP_PREFIX } from '../src/mp.ts';
import { classifyScript } from '../src/script.ts';
import { parseTx, type Tx } from '../src/tx.ts';
import { verifyTx, type PrevOut, type Problem } from '../src/verdict.ts';
import { realTxs } from './_real-txs.ts';

const byId = (id: string): Tx => parseTx(realTxs.find((t) => t.txid.startsWith(id))!.hex);
const p2pkh = (h: Uint8Array): Uint8Array => Uint8Array.from([0x76, 0xa9, 20, ...h, 0x88, 0xac]);
const OTHER = new Uint8Array(20).fill(0x77);

/** 実取引の「おつり」（最後の P2PKH 出力）を自分の鍵とし、入力を counterparty 形式（scriptSig 欄 = 前の出力）に直す。手数料は fee。 */
function fromReal(id: string, fee = 25_000n): { tx: Tx; prev: PrevOut[]; self: Uint8Array } {
  const real = byId(id);
  const change = [...real.outputs].reverse().find((o) => classifyScript(o.script).type === 'p2pkh')!;
  const info = classifyScript(change.script);
  const self = info.type === 'p2pkh' ? info.hash : new Uint8Array(20);
  const script = p2pkh(self);
  const total = real.outputs.reduce((n, o) => n + o.value, 0n) + fee;
  return { tx: { ...real, inputs: [{ ...real.inputs[0]!, script }] }, prev: [{ script, value: total }], self };
}
const verify = (tx: Tx, prev: readonly PrevOut[], self: Uint8Array, extra = {}) => verifyTx(tx, prev, { network: 'mainnet', selfHash: self, ...extra });
const problems = (v: { problems: readonly Problem[] }): string => [...v.problems].sort().join(',');

test('実取引の enhanced send（MP）: 署名してよい。他人宛ての MONA は無く、手数料が出る', () => {
  for (const id of ['f5045fa8', 'f24621e0', 'a3b5a1fc']) {
    const { tx, prev, self } = fromReal(id);
    const v = verify(tx, prev, self);
    assert.equal(v.allowed, true, id);
    assert.equal(v.kind, 'mp');
    assert.equal(v.mp?.type, 'enhanced_send');
    assert.deepEqual(v.flow.toOthers, []);
    assert.equal(v.flow.fee, 25_000n);
    assert.equal(v.flow.dataTotal, 0n);
  }
});

test('実取引の sweep は既定で不可（allowSweep で許す）。subasset 発行は署名してよい', () => {
  const sweep = fromReal('6923117f');
  assert.equal(problems(verify(sweep.tx, sweep.prev, sweep.self)), 'mp-sweep');
  assert.equal(verify(sweep.tx, sweep.prev, sweep.self, { allowSweep: true }).allowed, true);
  const sub = fromReal('1a03f753');
  const subVerdict = verify(sub.tx, sub.prev, sub.self);
  assert.equal(subVerdict.allowed, true);
  assert.equal(subVerdict.mp?.type, 'subasset_issuance');
  const iss = fromReal('d52d6fcb');
  assert.equal(verify(iss.tx, iss.prev, iss.self).mp?.type, 'issuance');
});

test('入力の検査: 他人の入力・scriptSig 欄の偽り・前の出力の数の違いは不可', () => {
  const { tx, prev, self } = fromReal('f5045fa8');
  assert.equal(problems(verify(tx, prev, OTHER)), 'foreign-input,pays-others'); // 自分ではない鍵で見ると、入力は他人のもの
  const lie = { ...tx, inputs: [{ ...tx.inputs[0]!, script: p2pkh(OTHER) }] };
  assert.equal(problems(verify(lie, prev, self)), 'input-script-mismatch'); // 実際の前の出力と、tx の欄が違う
  assert.equal(problems(verify(tx, [], self)), 'fee-negative,input-count'); // 前の出力が無ければ、入力の合計は 0
  const multi = { ...tx, inputs: [...tx.inputs, tx.inputs[0]!] };
  assert.equal(problems(verify(multi, prev, self)), 'input-count');
  const notP2pkh = [{ script: Uint8Array.from([0xa9, 20, ...OTHER, 0x87]), value: prev[0]!.value }];
  assert.equal(problems(verify({ ...tx, inputs: [{ ...tx.inputs[0]!, script: notP2pkh[0]!.script }] }, notP2pkh, self)), 'foreign-input');
});

test('手数料: 負・上限超（絶対値と、サイズに対する率）は不可', () => {
  const ok = fromReal('f5045fa8', 25_000n);
  assert.equal(verify(ok.tx, ok.prev, ok.self).allowed, true);
  const neg = fromReal('f5045fa8', -1n);
  assert.equal(problems(verify(neg.tx, neg.prev, neg.self)), 'fee-negative');
  const big = fromReal('f5045fa8', 10_000_001n);
  assert.equal(problems(verify(big.tx, big.prev, big.self)), 'fee-too-high');
  const size = verify(ok.tx, ok.prev, ok.self).flow.size;
  const byRate = fromReal('f5045fa8', BigInt(size) * 10_000n + 1n); // 0.1 MONA より小さいが、率の上限を超える
  assert.equal(problems(verify(byRate.tx, byRate.prev, byRate.self)), 'fee-too-high');
  assert.equal(verify(ok.tx, ok.prev, ok.self, { maxFee: 24_999n }).allowed, false);
});

test('出力の検査: 説明のつかない出力（OP_RETURN・multisig・P2PK・非標準）は不可。データのある取引で他人へ多額を払うのも不可', () => {
  const { tx, prev, self } = fromReal('f5045fa8');
  const withOut = (script: Uint8Array, value = 0n): { tx: Tx; prev: PrevOut[] } => ({
    tx: { ...tx, outputs: [...tx.outputs, { value, script }] },
    prev: [{ ...prev[0]!, value: prev[0]!.value + value }],
  });
  for (const script of [Uint8Array.from([0x6a, 1, 1]), Uint8Array.from([0x51]), Uint8Array.from([33, ...new Uint8Array(33).fill(2), 0xac])]) {
    const w = withOut(script);
    assert.equal(problems(verify(w.tx, w.prev, self)), 'unexplained-output');
  }
  const steal = withOut(p2pkh(OTHER), 50_000_000n); // 「残りの MONA を攻撃者へ」
  assert.equal(problems(verify(steal.tx, steal.prev, self)), 'pays-others');
  const dust = withOut(p2pkh(OTHER), 78_000n); // データの取引の宛先への少額（issuance の移転など）
  const v = verify(dust.tx, dust.prev, self);
  assert.equal(v.allowed, true);
  assert.equal(v.flow.toOthers.length, 1);
  assert.equal(v.flow.toOthers[0]!.value, 78_000n);
});

test('データの出力に多額の MONA が載っていると不可', () => {
  const { tx, prev, self } = fromReal('d52d6fcb');
  const bad = { ...tx, outputs: tx.outputs.map((o, i) => (i === 0 ? { ...o, value: 100_001n } : o)) };
  assert.equal(problems(verify(bad, [{ ...prev[0]!, value: prev[0]!.value + 100_001n }], self)), 'data-output-value');
});

// ---- DAM と MP の取り違え
const opReturn = (d: Uint8Array): Uint8Array => Uint8Array.from([0x6a, d.length, ...d]);
const POST = hexToBytes('DEDE10010014' + '0D59F800' + '00' + 'E38193E38293E381ABE381A1E381AF');
const SELF = new Uint8Array(20).fill(0x11);
const base = (outputs: { value: bigint; script: Uint8Array }[], inValue: bigint): { tx: Tx; prev: PrevOut[] } => ({
  tx: { version: 1, inputs: [{ txid: 'cd'.repeat(32), vout: 1, script: p2pkh(SELF), sequence: 0xffffffff }], outputs, lockTime: 0 },
  prev: [{ script: p2pkh(SELF), value: inValue }],
});

test('DAM の投稿: 署名してよい。投げ銭は、投げ銭先（vout k）にだけ任意の額を払える', () => {
  const post = base([{ value: 0n, script: opReturn(POST) }, { value: 4_000_000n, script: p2pkh(SELF) }], 4_300_000n);
  const v = verify(post.tx, post.prev, SELF);
  assert.deepEqual([v.allowed, v.kind, v.dam?.type], [true, 'dam', 'thread_post']);
  const TIP = Uint8Array.from([0xde, 0xde, 0x11, 1, 0, 9, 0, 0, 0, 1, 0x49, 0xfc, 0xf7, 0x31, 0]);
  const tip = base([{ value: 0n, script: opReturn(TIP) }, { value: 50_000_000n, script: p2pkh(OTHER) }, { value: 4_000_000n, script: p2pkh(SELF) }], 54_300_000n);
  const t = verify(tip.tx, tip.prev, SELF);
  assert.deepEqual([t.allowed, t.dam?.type, t.flow.toOthers.length, t.flow.toOthers[0]!.value], [true, 'thread_tipping', 1, 50_000_000n]);
  // 投稿（投げ銭ではない）に、他人への多額の出力があれば不可
  const steal = base([{ value: 0n, script: opReturn(POST) }, { value: 50_000_000n, script: p2pkh(OTHER) }, { value: 4_000_000n, script: p2pkh(SELF) }], 54_300_000n);
  assert.equal(problems(verify(steal.tx, steal.prev, SELF)), 'pays-others');
  // 投げ銭でも、vout k の後ろの出力（k+1 以降）に払うのは不可
  const two = base([{ value: 0n, script: opReturn(TIP) }, { value: 1_000_000n, script: p2pkh(OTHER) }, { value: 50_000_000n, script: p2pkh(OTHER) }, { value: 3_000_000n, script: p2pkh(SELF) }], 54_300_000n);
  assert.equal(problems(verify(two.tx, two.prev, SELF)), 'pays-others');
});

test('データが読めない DAM（仕様違反）は、OP_RETURN が説明のつかない出力になり不可', () => {
  const broken = Uint8Array.from(POST, (b, i) => (i === 3 ? 9 : b)); // proto_ver
  const t = base([{ value: 0n, script: opReturn(broken) }, { value: 4_000_000n, script: p2pkh(SELF) }], 4_300_000n);
  assert.equal(problems(verify(t.tx, t.prev, SELF)), 'unexplained-output');
});

test('DAM のデータの後ろに MP の sweep を隠した tx（multisig）は不可（DAM は後ろのデータ出力で無効。Q32）', () => {
  const key = (b: number): number[] => [33, 0x02, ...new Uint8Array(32).fill(b)];
  const damOut = Uint8Array.from([0x51, ...key(0), ...key(0), ...key(0), 0x53, 0xae]); // 形だけ。中身は下で置き換える
  const body = Uint8Array.from([4, 0x32, ...new Uint8Array(20).fill(9), 3]);
  const chunk = Uint8Array.from([MP_PREFIX.length + body.length, ...MP_PREFIX, ...body]);
  const padded = new Uint8Array(62);
  padded.set(chunk);
  const enc = arc4(hexToBytes('cd'.repeat(32)), padded);
  const mpOut = Uint8Array.from([0x51, 33, 0x02, ...enc.slice(0, 31), 0, 33, 0x02, ...enc.slice(31, 62), 0, 33, ...new Uint8Array(33).fill(3), 0x53, 0xae]);
  // DAM の THREAD_POST（26 バイト）を、1 つ目の multisig（32 × 3 = 96 バイトの枠）に載せる
  const dam = new Uint8Array(96);
  dam.set(POST);
  const damMulti = Uint8Array.from([0x51, ...[0, 1, 2].flatMap((i) => [33, 0x02, ...dam.slice(i * 32, i * 32 + 32)]), 0x53, 0xae]);
  assert.ok(damOut.length === damMulti.length);
  const t = base([{ value: 78_000n, script: damMulti }, { value: 78_000n, script: mpOut }, { value: 4_000_000n, script: p2pkh(SELF) }], 4_300_000n);
  const v = verify(t.tx, t.prev, SELF);
  assert.equal(v.allowed, false);
  assert.ok(v.problems.includes('data-ambiguous') || v.problems.includes('unexplained-output'), problems(v));
});

test('DAM の投稿（multisig 運搬）: 署名してよい。データの出力の額は上限（100,000 sat）まで', () => {
  const dam = new Uint8Array(96); // 32 バイトずつ 3 つの公開鍵欄に載せる（余りは 0x00）
  dam.set(POST);
  const multi = Uint8Array.from([0x51, ...[0, 1, 2].flatMap((i) => [33, 0x02, ...dam.slice(i * 32, i * 32 + 32)]), 0x53, 0xae]);
  const t = base([{ value: 78_000n, script: multi }, { value: 4_000_000n, script: p2pkh(SELF) }], 4_400_000n);
  const v = verify(t.tx, t.prev, SELF);
  assert.deepEqual([v.allowed, v.kind, v.dam?.type, v.flow.dataTotal], [true, 'dam', 'thread_post', 78_000n]);
  const rich = base([{ value: 100_001n, script: multi }, { value: 4_000_000n, script: p2pkh(SELF) }], 4_400_000n);
  assert.equal(problems(verify(rich.tx, rich.prev, SELF)), 'data-output-value');
});

test('データの無い取引: 宛先と額を要約に出して、署名してよい（利用者が承認画面で決める）', () => {
  const t = base([{ value: 100_000_000n, script: p2pkh(OTHER) }, { value: 4_000_000n, script: p2pkh(SELF) }], 104_100_000n);
  const v = verify(t.tx, t.prev, SELF);
  assert.deepEqual([v.allowed, v.kind, v.flow.toOthers.length, v.flow.toOthers[0]!.value, v.flow.toSelf, v.flow.fee], [true, 'plain', 1, 100_000_000n, 4_000_000n, 100_000n]);
});

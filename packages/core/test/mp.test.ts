import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { arc4 } from '../src/arc4.ts';
import { assetName, decodeMp, MP_PREFIX } from '../src/mp.ts';
import { parseTx, type Tx } from '../src/tx.ts';
import { realTxs } from './_real-txs.ts';

const ascii = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));

test('arc4: RFC 6229 のベクタ（鍵 0102030405、先頭 16 バイト）と、往復', () => {
  const ks = arc4(hexToBytes('0102030405'), new Uint8Array(16));
  assert.equal(bytesToHex(ks), 'b2396305f03dc027ccc3524a0a1118a8');
  const msg = ascii('hello monaparty');
  assert.deepEqual(arc4(hexToBytes('0102030405'), arc4(hexToBytes('0102030405'), msg)), msg);
  assert.throws(() => arc4(new Uint8Array(0), msg), /invalid key/);
});

test('assetName: MONA・XMP・英字名・数値名。範囲外は null', () => {
  assert.equal(assetName(0n), 'MONA');
  assert.equal(assetName(1n), 'XMP');
  assert.equal(assetName(26n ** 3n), 'BAAA');
  assert.equal(assetName(26n ** 3n - 1n), null);
  assert.equal(assetName(26n ** 12n), 'BAAAAAAAAAAAA'.slice(0, 13)); // 26^12 は英字名の最大側（数値名は 26^12 + 1 から）
  assert.equal(assetName(26n ** 12n + 1n), `A${26n ** 12n + 1n}`);
  assert.equal(assetName(2n ** 64n), null);
});

// 07 章 5.3 の mainnet の実取引（種別は利用者の申告。ここでデコードにより確認する）
test('実取引: send は enhanced send、sweep は sweep、issuance は issuance、multisig 運搬の 1 件は subasset の発行', () => {
  const kinds = new Map(realTxs.map((t) => [t.txid.slice(0, 8), decodeMp(parseTx(t.hex))]));
  const msg = (id: string) => {
    const r = kinds.get(id)!;
    assert.equal(r.kind, 'mp');
    return (r as Extract<typeof r, { kind: 'mp' }>).message;
  };
  assert.deepEqual(msg('a3b5a1fc'), { type: 'enhanced_send', asset: 'XMP', quantity: 50000000n, destinationVersion: 50, destinationHash: hexToBytes('f76ba3708d97f5e278880bb0785dc586df6486a9'), memo: new Uint8Array(0) });
  assert.equal(msg('f5045fa8').type, 'enhanced_send');
  assert.equal(msg('f24621e0').type, 'enhanced_send');
  assert.equal(msg('6923117f').type, 'sweep');
  assert.deepEqual(msg('d52d6fcb'), { type: 'issuance', asset: 'A6212314193024386123', quantity: 1n, divisible: false, flags: 0, description: '' });
  const sub = msg('1a03f753');
  assert.ok(sub.type === 'subasset_issuance');
  assert.deepEqual([sub.asset, sub.subasset, sub.quantity, sub.divisible], ['A15584094648165579036', 'REALCOIN.2022', 1n, false]);
  assert.match(sub.description, /^\{"monacard":/u);
  const multisig = kinds.get('1a03f753')!;
  assert.equal(multisig.kind === 'mp' && multisig.dataOutputs.length, 6); // multisig 6 つにデータが載っている
});

// ---- 組み立て（テスト用。参照実装のエンコーダと同じ手順）
const KEY_TXID = 'ab'.repeat(32);
const p2pkh = (h: Uint8Array): Uint8Array => Uint8Array.from([0x76, 0xa9, 20, ...h, 0x88, 0xac]);
const opReturn = (d: Uint8Array): Uint8Array => Uint8Array.from([0x6a, d.length, ...d]);
function multisig(chunks: Uint8Array[]): Uint8Array {
  const keys = chunks.map((c) => Uint8Array.from([0x02, ...c, 0x00]));
  keys.push(new Uint8Array(33).fill(3));
  return Uint8Array.from([0x51, ...keys.flatMap((k) => [33, ...k]), 0x50 + keys.length, 0xae]);
}
const tx = (outputs: Uint8Array[]): Tx => ({
  version: 1,
  inputs: [{ txid: KEY_TXID, vout: 0, script: new Uint8Array(0), sequence: 0xffffffff }],
  outputs: outputs.map((script) => ({ value: 1000n, script })),
  lockTime: 0,
});
/** MP のデータ（種別 + 本体）を multisig 運搬の出力にする（各出力 31 バイト、先頭 1 バイトが長さ）。 */
function mpMultisigOutputs(body: Uint8Array): Uint8Array[] {
  const chunk = Uint8Array.from([MP_PREFIX.length + body.length, ...MP_PREFIX, ...body]);
  const padded = new Uint8Array(Math.ceil(chunk.length / 62) * 62);
  padded.set(chunk);
  const enc = arc4(hexToBytes(KEY_TXID), padded);
  const out: Uint8Array[] = [];
  for (let i = 0; i < enc.length; i += 62) out.push(multisig([enc.slice(i, i + 31), enc.slice(i + 31, i + 62)]));
  return out;
}
const sweepBody = Uint8Array.from([4, 0x32, ...new Uint8Array(20).fill(9), 3]); // 種別 4（1 バイト）+ 宛先 21 バイト + flags

test('組み立てた tx: multisig 運搬の sweep を読める。先頭に宛先の出力があれば宛先として数える', () => {
  const r = decodeMp(tx([...mpMultisigOutputs(sweepBody), p2pkh(new Uint8Array(20).fill(1))]));
  assert.equal(r.kind, 'mp');
  assert.ok(r.kind === 'mp' && r.message.type === 'sweep' && r.message.flags === 3);
  assert.deepEqual(r.kind === 'mp' && r.dataOutputs, [0]);
  // 宛先 → データ → おつり（おつりの後ろのデータは見ない）
  const r2 = decodeMp(tx([p2pkh(new Uint8Array(20).fill(1)), ...mpMultisigOutputs(sweepBody), p2pkh(new Uint8Array(20).fill(2)), ...mpMultisigOutputs(sweepBody)]));
  assert.ok(r2.kind === 'mp' && r2.destinationOutputs.length === 1 && r2.dataOutputs.length === 1);
});

test('データが無い tx と、認識できない出力のある tx は not-mp。DAM の OP_RETURN を先頭に置いた tx も not-mp（ノードと同じ）', () => {
  assert.deepEqual(decodeMp(tx([p2pkh(new Uint8Array(20).fill(1))])), { kind: 'not-mp' });
  assert.deepEqual(decodeMp(tx([Uint8Array.from([0x51])])), { kind: 'not-mp' }); // 非標準の出力
  assert.deepEqual(decodeMp(tx([opReturn(Uint8Array.from([0xde, 0xde, 1, 1, 0, 2, 0, 0])), ...mpMultisigOutputs(sweepBody)])), { kind: 'not-mp' });
  assert.deepEqual(decodeMp(tx([])), { kind: 'not-mp' });
});

test('DAM のデータ（multisig）の後ろに MP の sweep を置いた tx: MP の sweep として読まれる（ノードが sweep として処理する形）', () => {
  // DAM の multisig 出力は、MP から見ると PREFIX の無い「宛先」。その後ろの MP データがデータになる
  // DAM は各鍵の 2〜33 バイト目（32 バイト）にデータを載せる（MP は 31 バイト）。ここでは形だけ（先頭の鍵の 1〜2 バイト目が 0xDEDE）
  const key = (b: number): number[] => [33, 0x02, ...new Uint8Array(32).fill(b)];
  const dam = Uint8Array.from([0x51, ...key(0xde), ...key(0x11), ...key(0x22), 0x53, 0xae]);
  const r = decodeMp(tx([dam, ...mpMultisigOutputs(sweepBody)]));
  assert.ok(r.kind === 'mp' && r.message.type === 'sweep');
  assert.deepEqual(r.kind === 'mp' && r.destinationOutputs, [0]);
});

test('P2SH エンコード（データが P2SH だけ）は undecodable。未知の種別は unsupported', () => {
  const body = ascii('P2SH');
  const chunk = Uint8Array.from([MP_PREFIX.length + body.length, ...MP_PREFIX, ...body]);
  const out = opReturn(arc4(hexToBytes(KEY_TXID), Uint8Array.from([...MP_PREFIX, ...body]))); // OP_RETURN 運搬
  assert.equal(chunk.length > 0, true);
  assert.deepEqual(decodeMp(tx([out])), { kind: 'undecodable', reason: 'p2sh encoding' });
  const r = decodeMp(tx(mpMultisigOutputs(Uint8Array.from([99, 1, 2, 3]))));
  assert.ok(r.kind === 'mp' && r.message.type === 'unsupported' && r.message.id === 99);
});

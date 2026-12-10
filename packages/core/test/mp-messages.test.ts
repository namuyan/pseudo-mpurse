// MP の各メッセージ（order・btcpay・dispenser・dividend・cancel・destroy・broadcast・mpma・subasset 発行）の
// デコードと、署名の判定。バイト構造は `MONAPARTY_PROTO.md`。ノード（counterparty-lib の `monaparty` ブランチ）の
// `pack` / `unpack` と同じ並びで組み立てる。
import { test } from 'node:test';
import { encodeAddress } from '../src/address.ts';
import assert from 'node:assert/strict';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { arc4 } from '../src/arc4.ts';
import { decodeMp, mpAddress, MP_PREFIX, type MpMessage } from '../src/mp.ts';
import type { Tx } from '../src/tx.ts';
import { verifyTx, type PrevOut, type Problem } from '../src/verdict.ts';

const KEY_TXID = 'ab'.repeat(32);
const SELF = new Uint8Array(20).fill(0x11);
const OTHER = new Uint8Array(20).fill(0x77);
const p2pkh = (h: Uint8Array): Uint8Array => Uint8Array.from([0x76, 0xa9, 20, ...h, 0x88, 0xac]);
const opReturn = (d: Uint8Array): Uint8Array => Uint8Array.from([0x6a, d.length, ...d]);
const u16 = (n: number): number[] => [n >> 8, n & 0xff];
const u32 = (n: number): number[] => [n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
const u64 = (n: bigint): number[] => Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(56 - 8 * i)) & 0xffn));
const ascii = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0));
const XMP = 1n;
const MONA = 0n;
const MP_VERSION = 50; // mainnet の P2PKH

function multisig(chunks: Uint8Array[]): Uint8Array {
  const keys = chunks.map((c) => Uint8Array.from([0x02, ...c, 0x00]));
  keys.push(new Uint8Array(33).fill(3));
  return Uint8Array.from([0x51, ...keys.flatMap((k) => [33, ...k]), 0x50 + keys.length, 0xae]);
}
/**
 * MP のデータ（種別 + 本体）を、multisig 運搬の出力にする。1 つの出力に載せられるのは、31 バイト × 2 鍵 = 62 バイト
 * （先頭 1 バイトが長さ、続く 8 バイトが PREFIX、残り 53 バイトまでがデータ）。出力ごとに PREFIX があり、ARC4 は出力ごとに最初から。
 */
function mpOutputs(body: number[]): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let i = 0; i === 0 || i < body.length; i += 53) {
    const piece = body.slice(i, i + 53);
    const plain = new Uint8Array(62);
    plain.set([MP_PREFIX.length + piece.length, ...MP_PREFIX, ...piece]);
    const enc = arc4(hexToBytes(KEY_TXID), plain);
    out.push(multisig([enc.slice(0, 31), enc.slice(31, 62)]));
  }
  return out;
}
const tx = (outputs: { value?: bigint; script: Uint8Array }[]): Tx => ({
  version: 1,
  inputs: [{ txid: KEY_TXID, vout: 0, script: p2pkh(SELF), sequence: 0xffffffff }],
  outputs: outputs.map((o) => ({ value: o.value ?? 1000n, script: o.script })),
  lockTime: 0,
});
const decodeBody = (body: number[]): MpMessage => {
  const r = decodeMp(tx(mpOutputs(body).map((script) => ({ script }))));
  assert.equal(r.kind, 'mp');
  return (r as Extract<typeof r, { kind: 'mp' }>).message;
};
const unsupported = (body: number[]): boolean => decodeBody(body).type === 'unsupported';

const addr21 = (version: number, hash: Uint8Array): number[] => [version, ...hash];

// ---- 各メッセージ
test('order（ID 10）: 与えるアセット・数量、受け取るアセット・数量、有効ブロック数、手数料。42 バイトちょうど', () => {
  const body = [10, ...u64(XMP), ...u64(100_000_000n), ...u64(MONA), ...u64(5_000_000_000n), ...u16(1000), ...u64(0n)];
  assert.deepEqual(decodeBody(body), { type: 'order', giveAsset: 'XMP', giveQuantity: 100_000_000n, getAsset: 'MONA', getQuantity: 5_000_000_000n, expiration: 1000, feeRequired: 0n });
  assert.ok(unsupported(body.slice(0, -1)) && unsupported([...body, 0]));
  assert.ok(unsupported([10, ...u64(5n), ...u64(1n), ...u64(MONA), ...u64(1n), ...u16(1), ...u64(0n)])); // 範囲外のアセット ID（26^3 未満）
});

test('btcpay（ID 11）: 注文の組（2 つの txid、64 バイトちょうど）', () => {
  const t0 = 'aa'.repeat(32);
  const t1 = 'bb'.repeat(32);
  assert.deepEqual(decodeBody([11, ...hexToBytes(t0), ...hexToBytes(t1)]), { type: 'btcpay', tx0Hash: t0, tx1Hash: t1 });
  assert.ok(unsupported([11, ...hexToBytes(t0)]) && unsupported([11, ...hexToBytes(t0), ...hexToBytes(t1), 0]));
});

test('cancel（ID 70）: 注文の txid（32 バイトちょうど）', () => {
  assert.deepEqual(decodeBody([70, ...hexToBytes('cc'.repeat(32))]), { type: 'cancel', offerHash: 'cc'.repeat(32) });
  assert.ok(unsupported([70, ...hexToBytes('cc'.repeat(31))]));
});

test('dividend（ID 50）: 1 単位あたりの数量・対象のアセット・配当のアセット（24 バイト）。XCP 固定の 16 バイトは読まない', () => {
  assert.deepEqual(decodeBody([50, ...u64(10n), ...u64(26n ** 3n), ...u64(XMP)]), { type: 'dividend', asset: 'BAAA', dividendAsset: 'XMP', quantityPerUnit: 10n });
  assert.ok(unsupported([50, ...u64(10n), ...u64(26n ** 3n)]));
});

test('destroy（ID 110）: アセット・数量・タグ 8 バイト（24 バイトちょうど）', () => {
  assert.deepEqual(decodeBody([110, ...u64(XMP), ...u64(7n), ...ascii('burn me!')]), { type: 'destroy', asset: 'XMP', quantity: 7n, tag: bytesToHex(Uint8Array.from(ascii('burn me!'))) });
  assert.ok(unsupported([110, ...u64(XMP), ...u64(7n), ...ascii('short')]));
});

test('dispenser（ID 12）: アセット・1 回の数量・預ける数量・価格・状態（0 開く／10 閉じる。33 バイトちょうど）', () => {
  const body = (status: number): number[] => [12, ...u64(XMP), ...u64(10n), ...u64(100n), ...u64(50_000_000n), status];
  assert.deepEqual(decodeBody(body(0)), { type: 'dispenser', asset: 'XMP', giveQuantity: 10n, escrowQuantity: 100n, mainchainRate: 50_000_000n, status: 'open' });
  assert.equal((decodeBody(body(10)) as { status?: string }).status, 'closed');
  assert.ok(unsupported(body(11)) && unsupported(body(1)) && unsupported(body(0).slice(0, -1)));
});

test('broadcast（ID 30）: 時刻・値（double）・手数料割合・CompactSize 長の本文。長さの不一致・余り・不正な UTF-8 は読まない', () => {
  const head = [...u32(1_700_000_000), 0x40, 0x59, 0, 0, 0, 0, 0, 0 /* 100.0 */, ...u32(5_000_000)];
  const text = Array.from(new TextEncoder().encode('こんにちは'));
  const msg = decodeBody([30, ...head, text.length, ...text]);
  assert.deepEqual(msg, { type: 'broadcast', timestamp: 1_700_000_000, value: 100, feeFraction: 5_000_000, text: 'こんにちは' });
  assert.deepEqual(decodeBody([30, ...head, 0]), { type: 'broadcast', timestamp: 1_700_000_000, value: 100, feeFraction: 5_000_000, text: '' });
  assert.ok(unsupported([30, ...head, text.length + 1, ...text])); // 長さが実際より大きい
  assert.ok(unsupported([30, ...head, text.length - 1, ...text])); // 余りがある（ノードは長さの後ろの余りを無視する形）
  assert.ok(unsupported([30, ...head, 0, 1, 2, 3])); // 長さ 0 のあとの余り
  assert.ok(unsupported([30, ...head, 2, 0xff, 0xfe])); // 不正な UTF-8
  assert.ok(unsupported([30, ...head])); // 長さが無い
  assert.ok(unsupported([30, ...head, 0xfd, 0x02, 0x00, 1, 2])); // 最短でない CompactSize
});

const SUBASSET_DIGITS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-_@!';
function compactName(name: string): number[] {
  let n = 0n;
  for (const c of name) n = n * 68n + BigInt(SUBASSET_DIGITS.indexOf(c) + 1);
  const bytes: number[] = [];
  for (; n > 0n; n >>= 8n) bytes.unshift(Number(n & 0xffn));
  return bytes;
}
test('subasset の発行（ID 21）: 圧縮した名前（底 68）と説明', () => {
  const name = compactName('A15584094648165579036.child-1');
  const body = [21, ...u64(26n ** 12n + 1000n), ...u64(1n), 0, name.length, ...name, ...ascii('desc')];
  const msg = decodeBody(body);
  assert.deepEqual(msg, { type: 'subasset_issuance', asset: `A${26n ** 12n + 1000n}`, subasset: 'A15584094648165579036.child-1', quantity: 1n, divisible: false, flags: 0, description: 'desc' });
  assert.ok(unsupported([21, ...u64(26n ** 12n + 1000n), ...u64(1n), 0, 5, 1, 2])); // 名前の長さが残りを超える
  assert.ok(unsupported([21, ...u64(26n ** 12n + 1000n), ...u64(1n), 0, 0])); // 名前が空
  assert.ok(unsupported([21, ...u64(26n ** 12n + 1000n), ...u64(1n), 0, 1, 0])); // 名前が 0（ノードは '!' に読む曖昧な形）
});

// mpma の組み立て（ノードの `_encode_*` と同じ並び）
function bitsToBytes(bits: number[]): number[] {
  const padded = [...bits, ...new Array((8 - (bits.length % 8)) % 8).fill(0)];
  return Array.from({ length: padded.length / 8 }, (_, i) => padded.slice(i * 8, i * 8 + 8).reduce((v, b) => v * 2 + b, 0));
}
const bitsOf = (value: bigint | number, width: number): number[] => Array.from({ length: width }, (_, i) => Number((BigInt(value) >> BigInt(width - 1 - i)) & 1n));
const memoBits = (m: string | null): number[] => (m === null ? [0] : [1, 0, ...bitsOf(m.length, 6), ...ascii(m).flatMap((b) => bitsOf(b, 8))]);
interface Item { idx: number; amount: bigint; memo?: string }
function mpmaBody(lut: number[][], common: string | null, lists: { asset: bigint; items: Item[] }[], tail: number[] = []): number[] {
  const nbits = Math.ceil(Math.log2(lut.length));
  const bits = [...memoBits(common)];
  for (const l of lists) {
    bits.push(1, ...bitsOf(l.asset, 64));
    if (nbits > 0) bits.push(...bitsOf(l.items.length - 1, nbits));
    for (const it of l.items) bits.push(...(nbits > 0 ? bitsOf(it.idx, nbits) : []), ...bitsOf(it.amount, 64), ...memoBits(it.memo ?? null));
  }
  bits.push(0, ...tail);
  return [3, ...u16(lut.length), ...lut.flat(), ...bitsToBytes(bits)];
}
const A = addr21(MP_VERSION, new Uint8Array(20).fill(0xa1));
const B = addr21(MP_VERSION, new Uint8Array(20).fill(0xb2));
const C = addr21(MP_VERSION, new Uint8Array(20).fill(0xc3));

test('mpma（ID 3）: 宛先の表、共通のメモ、アセットごとの送金の並び', () => {
  const body = mpmaBody([A, B, C], 'hi', [
    { asset: XMP, items: [{ idx: 0, amount: 5n }, { idx: 2, amount: 7n, memo: 'x' }] },
    { asset: 26n ** 3n, items: [{ idx: 1, amount: 9n }] },
  ]);
  const msg = decodeBody(body);
  assert.equal(msg.type, 'mpma');
  const sends = (msg as Extract<MpMessage, { type: 'mpma' }>).sends;
  assert.deepEqual(sends.map((s) => [s.asset, bytesToHex(s.destinationHash).slice(0, 2), s.quantity, s.memo && String.fromCharCode(...s.memo.bytes), s.memo?.isHex]), [
    ['XMP', 'a1', 5n, 'hi', false],
    ['XMP', 'c3', 7n, 'x', false],
    ['BAAA', 'b2', 9n, 'hi', false],
  ]);
  assert.equal(sends[0]!.destinationVersion, MP_VERSION);
});

test('mpma: 宛先が 1 つ（nbits = 0）の形。壊れた形（途中で切れる・宛先の番号が範囲外・余り・詰め物が 0 でない）は読まない', () => {
  const one = decodeBody(mpmaBody([A], null, [{ asset: XMP, items: [{ idx: 0, amount: 1n }] }]));
  assert.equal((one as Extract<MpMessage, { type: 'mpma' }>).sends.length, 1);
  const good = mpmaBody([A, B, C], null, [{ asset: XMP, items: [{ idx: 0, amount: 5n }, { idx: 1, amount: 6n }] }]);
  assert.equal(decodeBody(good).type, 'mpma');
  assert.ok(unsupported(good.slice(0, -3))); // 切れている
  assert.ok(unsupported([...good, 0])); // 余り（1 バイト以上）
  assert.ok(unsupported(mpmaBody([A, B, C], null, [{ asset: XMP, items: [{ idx: 3, amount: 5n }] }]))); // 3 は宛先の表の外（2 ビットでは書ける）
  assert.ok(unsupported(mpmaBody([A, B, C], null, [{ asset: XMP, items: [{ idx: 0, amount: 5n }] }], [0, 0, 1]))); // 詰め物に 1
  assert.ok(unsupported([3, ...u16(0)])); // 宛先が 0 個
  assert.ok(unsupported([3, ...u16(9), ...A])); // 宛先の表が切れている
});

// ---- アドレス
test('mpAddress: そのネットワークの P2PKH・P2SH と segwit v0（0x80）。ほかのバージョンは null', () => {
  const hash = new Uint8Array(20).fill(0xa1);
  assert.match(mpAddress(50, hash, 'mainnet')!, /^M/u);
  assert.match(mpAddress(55, hash, 'mainnet')!, /^[P3]/u);
  assert.equal(mpAddress(0x80, hash, 'mainnet'), encodeAddress(hash, 'p2wpkh', 'mainnet'));
  assert.ok(mpAddress(0x80, hash, 'mainnet')!.startsWith('mona1q'));
  for (const v of [0, 5, 111, 117, 0x81, 0xff]) assert.equal(mpAddress(v, hash, 'mainnet'), null, String(v));
  assert.match(mpAddress(111, hash, 'testnet')!, /^[mn]/u);
  assert.equal(mpAddress(50, hash, 'testnet'), null);
  assert.equal(mpAddress(50, hash.subarray(1), 'mainnet'), null);
});

// ---- 判定
const verify = (t: Tx, inValue: bigint, extra = {}) =>
  verifyTx(t, [{ script: p2pkh(SELF), value: inValue } satisfies PrevOut], { network: 'mainnet', selfHash: SELF, ...extra });
const problemsOf = (v: { problems: readonly Problem[] }): string => [...v.problems].sort().join(',');
const mpTx = (body: number[], more: { value?: bigint; script: Uint8Array }[] = [], before: { value?: bigint; script: Uint8Array }[] = []): Tx =>
  tx([...before, ...mpOutputs(body).map((script) => ({ script })), ...more, { value: 1_000_000n, script: p2pkh(SELF) }]);
const inputFor = (t: Tx): bigint => t.outputs.reduce((n, o) => n + o.value, 0n) + 20_000n;

test('判定: order・cancel・dividend・destroy・broadcast・dispenser・subasset・issuance は署名してよい（送り先を持たない）', () => {
  const bodies: [number[], string][] = [
    [[10, ...u64(XMP), ...u64(1n), ...u64(MONA), ...u64(1n), ...u16(10), ...u64(0n)], 'order'],
    [[70, ...hexToBytes('cc'.repeat(32))], 'cancel'],
    [[50, ...u64(10n), ...u64(26n ** 3n), ...u64(XMP)], 'dividend'],
    [[110, ...u64(XMP), ...u64(7n), ...ascii('12345678')], 'destroy'],
    [[30, ...u32(1), 0x40, 0x59, 0, 0, 0, 0, 0, 0, ...u32(0), 2, ...ascii('ok')], 'broadcast'],
    [[12, ...u64(XMP), ...u64(10n), ...u64(100n), ...u64(50_000_000n), 0], 'dispenser'],
    [[21, ...u64(26n ** 12n + 5n), ...u64(1n), 0, ...[compactName('PIZZA.slice').length, ...compactName('PIZZA.slice')]], 'subasset_issuance'],
  ];
  for (const [body, type] of bodies) {
    const t = mpTx(body);
    const v = verify(t, inputFor(t));
    assert.equal(v.allowed, true, type);
    assert.equal(v.mp?.type, type);
    assert.deepEqual(v.recipients, [], type);
  }
});

test('判定: enhanced_send・mpma・sweep の送り先は、データの中。承認画面に出すために recipients に入る。使えないバージョンは不可', () => {
  const enhanced = (version: number): number[] => [2, ...u64(XMP), ...u64(5n), ...addr21(version, OTHER), ...ascii('memo')];
  const ok = mpTx(enhanced(MP_VERSION));
  const v = verify(ok, inputFor(ok));
  assert.equal(v.allowed, true);
  assert.deepEqual(v.recipients.map((r) => [r.address.startsWith('M'), r.asset, r.quantity]), [[true, 'XMP', 5n]]);
  const bad = mpTx(enhanced(0x05));
  assert.equal(problemsOf(verify(bad, inputFor(bad))), 'mp-destination'); // 誰も使えないアドレスへ送ることになる
  const sweep = mpTx([4, ...addr21(MP_VERSION, OTHER), 3]);
  assert.equal(problemsOf(verify(sweep, inputFor(sweep))), 'mp-sweep');
  assert.deepEqual(verify(sweep, inputFor(sweep), { allowSweep: true }).recipients.map((r) => [r.asset, r.quantity]), [['*', null]]);
  const multi = mpTx(mpmaBody([A, addr21(0x05, OTHER)], null, [{ asset: XMP, items: [{ idx: 0, amount: 1n }, { idx: 1, amount: 2n }] }]));
  assert.equal(problemsOf(verify(multi, inputFor(multi))), 'mp-destination');
  const good = mpTx(mpmaBody([A, B], null, [{ asset: XMP, items: [{ idx: 0, amount: 1n }, { idx: 1, amount: 2n }] }]));
  assert.deepEqual(verify(good, inputFor(good)).recipients.map((r) => r.quantity), [1n, 2n]);
});

test('判定: send（ID 0）と issuance の移転先は、宛先の出力。send は宛先がちょうど 1 つ', () => {
  const send = [0, 0, 0, 0, ...u64(XMP), ...u64(3n)];
  const to = { value: 78_000n, script: p2pkh(OTHER) };
  const one = mpTx(send, [], [to]);
  const v = verify(one, inputFor(one));
  assert.equal(v.allowed, true);
  assert.deepEqual(v.recipients.map((r) => [r.asset, r.quantity]), [['XMP', 3n]]);
  assert.deepEqual(v.flow.toOthers.map((r) => r.value), [78_000n]);
  const none = mpTx(send);
  assert.equal(problemsOf(verify(none, inputFor(none))), 'mp-destination');
  const two = mpTx(send, [], [to, { value: 78_000n, script: p2pkh(new Uint8Array(20).fill(0x55)) }]);
  assert.equal(problemsOf(verify(two, inputFor(two))), 'mp-destination');
  // 発行: 宛先の出力は 0 または 1（1 つなら発行権の移転）
  const issue = [20, ...u64(26n ** 3n), ...u64(1n), 0, 0, ...u32(0), 0, 0, 0, 0, 0];
  const issueTo = mpTx(issue, [], [to]);
  assert.deepEqual(verify(issueTo, inputFor(issueTo)).recipients.map((r) => [r.asset, r.quantity]), [['BAAA', null]]);
  assert.equal(verify(mpTx(issue), inputFor(mpTx(issue))).allowed, true);
});

test('判定: btcpay は注文の相手（宛先の出力）へ MONA を払う。この支払いだけは額を制限しない。それ以外の他人への多額の支払いは不可', () => {
  const body = [11, ...hexToBytes('aa'.repeat(32)), ...hexToBytes('bb'.repeat(32))];
  const pay = { value: 500_000_000n, script: p2pkh(OTHER) }; // 5 MONA
  const ok = mpTx(body, [], [pay]);
  const v = verify(ok, inputFor(ok));
  assert.equal(v.allowed, true);
  assert.deepEqual(v.flow.toOthers.map((r) => r.value), [500_000_000n]); // 承認画面に出る
  const extra = mpTx(body, [{ value: 500_000_000n, script: p2pkh(new Uint8Array(20).fill(0x55)) }], [pay]);
  assert.equal(problemsOf(verify(extra, inputFor(extra))), 'pays-others'); // 2 つ目の他人宛て
  const noDest = mpTx(body);
  assert.equal(problemsOf(verify(noDest, inputFor(noDest))), 'mp-destination');
  const two = mpTx(body, [], [pay, pay]);
  assert.equal(problemsOf(verify(two, inputFor(two))), 'mp-destination,pays-others'); // 宛先は 1 つだけ。額の例外も使えない
  // btcpay の例外は btcpay だけ: order に同じ支払いを付けても不可
  const order = mpTx([10, ...u64(XMP), ...u64(1n), ...u64(MONA), ...u64(1n), ...u16(10), ...u64(0n)], [], [pay]);
  assert.equal(problemsOf(verify(order, inputFor(order))), 'pays-others');
});

test('判定: 長さ・値が合わない各メッセージは、未対応として不可', () => {
  for (const body of [[10, 1, 2, 3], [70, 1], [110, ...u64(XMP)], [12, ...u64(XMP), 0], [50, ...u64(1n)], [11, 1], [3, 0, 0], [99, 1, 2, 3]]) {
    const t = mpTx(body);
    assert.equal(problemsOf(verify(t, inputFor(t))), 'mp-unsupported', String(body[0]));
  }
});

// ---- DAM と MP の取り違え
const DAM_POST = hexToBytes('DEDE10010014' + '0D59F800' + '00' + 'E38193E38293E381ABE381A1E381AF');

test('取り違え 1: DAM の投稿（OP_RETURN）の後ろに MP の destroy を隠した tx は、MP のデータが「説明のつかない出力」になり不可', () => {
  const destroy = [110, ...u64(XMP), ...u64(1_000_000n), ...ascii('hidden!!')];
  const t = tx([{ value: 0n, script: opReturn(DAM_POST) }, ...mpOutputs(destroy).map((script) => ({ script })), { value: 1_000_000n, script: p2pkh(SELF) }]);
  const v = verify(t, inputFor(t));
  assert.equal(v.kind, 'plain'); // ノードは先頭の OP_RETURN が MP でないので MP として読まない。DAM も、後ろにデータ出力があるので無効（Q32）
  assert.equal(v.allowed, false);
  assert.equal(problemsOf(v), 'unexplained-output');
});

test('取り違え 2: DAM のデータ（multisig）の後ろに MP のデータを置いた tx は、どちらにも読めるので不可（order・btcpay・destroy・mpma・dispenser でも）', () => {
  // DAM の THREAD_POST を multisig 3 鍵（96 バイト）に載せる。ストリームは Header 6 + body 14 = 20 バイト
  const stream = Uint8Array.from([...DAM_POST, ...new Uint8Array(96 - DAM_POST.length)]);
  const damKeys = [0, 1, 2].map((i) => [33, 0x02, ...stream.slice(i * 32, i * 32 + 32)]);
  const damOut = Uint8Array.from([0x51, ...damKeys.flat(), 0x53, 0xae]);
  const bodies: number[][] = [
    [110, ...u64(XMP), ...u64(1_000_000n), ...ascii('hidden!!')],
    [10, ...u64(XMP), ...u64(1n), ...u64(MONA), ...u64(1n), ...u16(10), ...u64(0n)],
    [11, ...hexToBytes('aa'.repeat(32)), ...hexToBytes('bb'.repeat(32))],
    [12, ...u64(XMP), ...u64(10n), ...u64(100n), ...u64(50_000_000n), 0],
    mpmaBody([A, B], null, [{ asset: XMP, items: [{ idx: 0, amount: 1n }, { idx: 1, amount: 2n }] }]),
    [99, 1, 2, 3], // 未対応の種別でも、MP のデータがあれば同じ
  ];
  for (const body of bodies) {
    const t = tx([{ value: 1000n, script: damOut }, ...mpOutputs(body).map((script) => ({ script })), { value: 1_000_000n, script: p2pkh(SELF) }]);
    const v = verify(t, inputFor(t));
    assert.equal(v.allowed, false, String(body[0]));
    // DAM は、後ろに MP のデータ出力が付くので無効（Q32）。どの形でも署名不可で、理由はデータの説明がつかないこと
    assert.ok(v.problems.includes('unexplained-output') || v.problems.includes('data-ambiguous'), `${body[0]}: ${problemsOf(v)}`);
  }
  // 対照: DAM のデータだけなら署名してよい
  const alone = tx([{ value: 1000n, script: damOut }, { value: 1_000_000n, script: p2pkh(SELF) }]);
  const a = verify(alone, inputFor(alone));
  assert.deepEqual([a.allowed, a.kind, a.dam?.type], [true, 'dam', 'thread_post']);
});

test('取り違え 3: MP のデータの後ろに DAM の OP_RETURN を置いた tx は、OP_RETURN が説明のつかない出力になり不可（DAM は vout 0 だけ）', () => {
  const t = tx([...mpOutputs([70, ...hexToBytes('cc'.repeat(32))]).map((script) => ({ script })), { value: 0n, script: opReturn(DAM_POST) }, { value: 1_000_000n, script: p2pkh(SELF) }]);
  const v = verify(t, inputFor(t));
  assert.equal(v.allowed, false);
  assert.equal(problemsOf(v), 'unexplained-output');
  assert.equal(v.kind, 'plain'); // ノードは、MP でない OP_RETURN が 1 つでもあれば取引全体を MP として読まない
});

test('取り違え 4: DAM の投稿に見せて、投げ銭先（vout k）へ MP の btcpay の支払いを混ぜても、投稿は投稿として扱われ btcpay の例外は使えない', () => {
  // DAM の THREAD_POST（OP_RETURN）+ 他人への 5 MONA。DAM の投稿は投げ銭ではないので、5 MONA は制限に掛かる
  const t = tx([{ value: 0n, script: opReturn(DAM_POST) }, { value: 500_000_000n, script: p2pkh(OTHER) }, { value: 1_000_000n, script: p2pkh(SELF) }]);
  assert.equal(problemsOf(verify(t, inputFor(t))), 'pays-others');
});

test('実取引の構造を保つ: 先頭の宛先の出力は、データの前にあるものだけ宛先として数える（データの後ろは、おつり）', () => {
  const body = [11, ...hexToBytes('aa'.repeat(32)), ...hexToBytes('bb'.repeat(32))];
  const t = mpTx(body, [{ value: 500_000_000n, script: p2pkh(OTHER) }]); // データの「後ろ」の他人宛て = おつりと読まれる位置
  const v = verify(t, inputFor(t));
  assert.equal(v.allowed, false); // 宛先の出力が無い（mp-destination）うえ、他人への多額の支払い
  assert.ok(v.problems.includes('mp-destination') && v.problems.includes('pays-others'));
});

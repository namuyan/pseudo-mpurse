import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hexToBytes } from '@noble/hashes/utils.js';
import { DAM_MAINNET_MAGIC, isDamMagic, parseDam } from '../src/dam.ts';
import type { Tx } from '../src/tx.ts';

const opReturn = (d: Uint8Array): Uint8Array => Uint8Array.from([0x6a, ...(d.length > 75 ? [0x4c, d.length] : [d.length]), ...d]);
const multisigOf = (d: Uint8Array): Uint8Array => {
  const keys: number[] = [];
  for (let i = 0; i < d.length; i += 32) keys.push(33, 0x02, ...Array.from(d.subarray(i, i + 32)).concat(new Array(Math.max(0, i + 32 - d.length)).fill(0)));
  return Uint8Array.from([0x51, ...keys, 0x50 + keys.length / 34, 0xae]);
};
const p2pkh = Uint8Array.from([0x76, 0xa9, 20, ...new Uint8Array(20).fill(7), 0x88, 0xac]);
const tx = (...scripts: Uint8Array[]): Tx => ({
  version: 1,
  inputs: [{ txid: 'cd'.repeat(32), vout: 0, script: new Uint8Array(0), sequence: 0xffffffff }],
  outputs: scripts.map((script) => ({ value: 78000n, script })),
  lockTime: 0,
});

// 仕様 v1.1 の例（第 5 章・第 6 章）
const META = hexToBytes('DEDE020100400D59F80000' + '1B' + '686F6D6570616765' + '0A' + '687474703A2F2F6578616D706C652E636F6D' + '1E' + '636F6D6D656E74' + '0A' + 'E38182E3819DE381B3E381AB' + '0A' + 'E3818DE381A6E381AD');
const POST = hexToBytes('DEDE10010014' + '0D59F800' + '00' + 'E38193E38293E381ABE381A1E381AF');

test('仕様の例: THREAD_POST（OP_RETURN 1 つ、計 26 バイト）', () => {
  assert.equal(POST.length, 26);
  const r = parseDam(tx(opReturn(POST), p2pkh));
  assert.deepEqual(r, { message: { type: 'thread_post', threadId: 224000000, text: 'こんにちは' }, dataOutputCount: 1 });
});

test('仕様の例: THREAD_META（計 70 バイト。key-value の 2 エントリ。value に改行を含む）', () => {
  assert.equal(META.length, 70);
  const r = parseDam(tx(opReturn(META)));
  assert.deepEqual(r?.message, { type: 'thread_meta', threadId: 224000000, entries: [['homepage', 'http://example.com'], ['comment', 'あそびに\nきてね']] });
});

test('multisig 運搬: 32 バイトずつ連結し、Header + body_size に達したら止める。余り（0x00）は読まない。続く出力は宛先', () => {
  const padded = Uint8Array.from([...META, ...new Uint8Array(96 - META.length)]); // 70 バイトを 3 つの出力（96 バイト）に
  const outs = [0, 32, 64].map((i) => multisigOf(padded.subarray(i, i + 32)));
  const r = parseDam(tx(...outs, p2pkh));
  assert.equal(r?.message.type, 'thread_meta');
  assert.equal(r?.dataOutputCount, 3);
  assert.equal(parseDam(tx(...outs, multisigOf(new Uint8Array(32)), p2pkh)), null); // 長さに達したあとのデータ出力は無効（Q32）
  assert.equal(parseDam(tx(...outs.slice(0, 2), p2pkh)), null); // 長さに足りないまま、データ出力が途切れた
  assert.equal(parseDam(tx(multisigOf(POST.subarray(0, 26)), p2pkh))?.dataOutputCount, 1);
});

test('OP_RETURN が vout 0 以外にあると、データ出力ではない。データの出力が無ければ null', () => {
  assert.equal(parseDam(tx(p2pkh, opReturn(POST))), null);
  assert.equal(parseDam(tx(p2pkh)), null);
});

test('magic・proto_ver・種別・body_size の違いは null', () => {
  const edit = (i: number, v: number): Uint8Array => Uint8Array.from(POST, (b, k) => (k === i ? v : b));
  assert.equal(parseDam(tx(opReturn(edit(0, 0xde ^ 1)))), null); // magic が違う
  assert.equal(parseDam(tx(opReturn(edit(3, 2)))), null); // proto_ver
  assert.equal(parseDam(tx(opReturn(edit(2, 0x12)))), null); // 未知の種別
  assert.equal(parseDam(tx(opReturn(edit(2, 0x00)))), null); // 予約
  assert.equal(parseDam(tx(opReturn(edit(5, 0x15)))), null); // body_size が実際より大きい（足りない）
  assert.equal(parseDam(tx(opReturn(edit(4, 0x02)))), null); // body_size が 362 を超える
  assert.equal(DAM_MAINNET_MAGIC, 0xdede);
});

test('magic: メインネットは 0xDEDE だけ。テストネットは 0xDEXX（XX ≠ 0xDE。廃止済みの 0xDE01 も含む）で、0xDEDE は受け付けない', () => {
  const withMagic = (m: number): Uint8Array => Uint8Array.from(POST, (b, k) => (k === 0 ? m >> 8 : k === 1 ? m & 0xff : b));
  for (const m of [0xde00, 0xde01, 0xde02, 0xde42, 0xdeff]) {
    assert.equal(parseDam(tx(opReturn(withMagic(m)))), null, `mainnet ${m.toString(16)}`);
    assert.equal(parseDam(tx(opReturn(withMagic(m))), { network: 'mainnet' }), null);
    assert.equal(parseDam(tx(opReturn(withMagic(m))), { network: 'testnet' })?.message.type, 'thread_post', `testnet ${m.toString(16)}`);
  }
  assert.equal(parseDam(tx(opReturn(withMagic(0xdede))), { network: 'mainnet' })?.message.type, 'thread_post');
  assert.equal(parseDam(tx(opReturn(withMagic(0xdede))), { network: 'testnet' }), null);
  for (const m of [0xdd01, 0xdf01, 0x00de, 0x0000, 0xffff]) {
    assert.equal(isDamMagic(m, 'testnet'), false, `testnet ${m.toString(16)}`);
    assert.equal(isDamMagic(m, 'mainnet'), false);
  }
});

test('本文の検査: 空の本文・制御文字・不正な UTF-8・compress_ver != 0 は null', () => {
  const post = (blob: number[], cv = 0): Uint8Array => Uint8Array.from([0xde, 0xde, 0x10, 1, 0, 5 + blob.length, 0, 0, 0, 1, cv, ...blob]);
  assert.equal(parseDam(tx(opReturn(post([0x61]))))?.message.type, 'thread_post');
  assert.equal(parseDam(tx(opReturn(post([])))), null); // 空
  assert.equal(parseDam(tx(opReturn(post([0x61, 0x00])))), null); // 制御文字
  assert.equal(parseDam(tx(opReturn(post([0x61, 0x7f])))), null);
  assert.deepEqual(parseDam(tx(opReturn(post([0x61, 0x0a, 0x62]))))!.message, { type: 'thread_post', threadId: (parseDam(tx(opReturn(post([0x61, 0x0a, 0x62]))))!.message as { threadId: number }).threadId, text: 'a\nb' }); // 改行は可
  assert.equal(parseDam(tx(opReturn(post([0xff, 0xfe])))), null); // 不正な UTF-8
  assert.equal(parseDam(tx(opReturn(post([0x61], 1)))), null); // compress_ver
});

test('THREAD_CREATE: title は 1〜96 バイト、区切りの改行が必須。THREAD_TIPPING: stxid と comment', () => {
  const create = (blob: string): Uint8Array => {
    const b = Uint8Array.from(Buffer.from(blob, 'utf8'));
    return Uint8Array.from([0xde, 0xde, 1, 1, 0, 1 + b.length, 0, ...b]);
  };
  assert.deepEqual(parseDam(tx(opReturn(create('題名\n説明'))))?.message, { type: 'thread_create', title: '題名', description: '説明' });
  assert.deepEqual(parseDam(tx(opReturn(create('題名\n'))))?.message, { type: 'thread_create', title: '題名', description: '' });
  assert.deepEqual(parseDam(tx(opReturn(create('題名\n1行目\n2行目'))))?.message, { type: 'thread_create', title: '題名', description: '1行目\n2行目' });
  assert.deepEqual(parseDam(tx(opReturn(create('題名\n説明\n'))))?.message, { type: 'thread_create', title: '題名', description: '説明\n' });
  assert.equal(parseDam(tx(opReturn(create('題名')))), null); // 改行なし
  assert.equal(parseDam(tx(opReturn(create('\n説明')))), null); // title が空
  const tip = Uint8Array.from([0xde, 0xde, 0x11, 1, 0, 9, 0, 0, 0, 1, 0x49, 0xfc, 0xf7, 0x31, 0]);
  assert.deepEqual(parseDam(tx(opReturn(tip), p2pkh)), { message: { type: 'thread_tipping', threadId: 1, targetStxid: '49fcf731', comment: '' }, dataOutputCount: 1 });
});

test('key-value blob: 同じ key の重複・最後の余り・key が空・区切り無しは null', () => {
  const meta = (entries: number[][]): Uint8Array => {
    const blob = entries.flat();
    return Uint8Array.from([0xde, 0xde, 0x20, 1, 0, 1 + blob.length, 0, ...blob]);
  };
  const e = (k: string, v: string): number[] => [k.length + 1 + v.length, ...Buffer.from(`${k}\n${v}`)];
  assert.deepEqual(parseDam(tx(opReturn(meta([e('name', 'x')]))))?.message, { type: 'profile_meta', entries: [['name', 'x']] });
  assert.equal(parseDam(tx(opReturn(meta([e('name', 'x'), e('name', 'y')])))), null); // 重複
  assert.equal(parseDam(tx(opReturn(meta([e('name', 'x'), [0x00]])))), null); // 余り（長さ 0 のエントリ = 区切りなし）
  assert.equal(parseDam(tx(opReturn(meta([e('', 'x')])))), null); // key が空
  assert.equal(parseDam(tx(opReturn(meta([[3, 0x61, 0x62, 0x63]])))), null); // 区切りの改行が無い
  assert.equal(parseDam(tx(opReturn(meta([e('name', '')]))))?.message.type, 'profile_meta'); // 空の value（削除）は有効
  assert.equal(parseDam(tx(opReturn(Uint8Array.from([0xde, 0xde, 0x20, 1, 0, 1, 0])))), null); // エントリが 0 個
});

test('末尾の余り（Q32）: 0x00 の埋めは許し、0x00 以外の余り・vout k 以降のデータ出力は null', () => {
  const withTail = (...tail: number[]): Uint8Array => Uint8Array.from([...POST, ...tail]);
  assert.equal(parseDam(tx(opReturn(withTail(0x00)), p2pkh))?.message.type, 'thread_post'); // 余りがすべて 0x00
  assert.equal(parseDam(tx(opReturn(withTail(0x00, 0x01)), p2pkh)), null); // 0x00 以外が混ざる
  assert.equal(parseDam(tx(opReturn(withTail(0x41)), p2pkh)), null);
  assert.equal(parseDam(tx(multisigOf(POST), p2pkh))?.dataOutputCount, 1); // multisig の 0x00 の埋めは許す
  const junk = Uint8Array.from([...POST, ...new Uint8Array(6), 1]); // 32 バイトの鍵の最後に 0x01
  assert.equal(parseDam(tx(multisigOf(junk), p2pkh)), null);
  // 長さに達したあとに、データ出力（OP_RETURN は vout 0 以外でもデータ候補、bare multisig）が付いている
  assert.equal(parseDam(tx(opReturn(POST), opReturn(Uint8Array.from([1, 2, 3])))), null);
  assert.equal(parseDam(tx(opReturn(POST), p2pkh, multisigOf(new Uint8Array(32)))), null);
  assert.equal(parseDam(tx(opReturn(POST), p2pkh, p2pkh))?.dataOutputCount, 1); // 普通の出力は付いていてよい
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { envelope, ERRORS } from '@pseudo-mpurse/protocol';
import { CLOSED_CHECK_MS, READY_TIMEOUT_MS } from '../src/client.ts';
import { fail, harness, ok, ready, WALLET } from './_fake.ts';

test('要求は呼び出しの同期部分でポップアップを開き、ready が来てから、ウォレットのオリジンへ送る', async () => {
  const h = harness();
  const p = h.client.request('getAddress', {});
  assert.equal(h.state.opens, 1); // await を待たずに開いている
  assert.equal(h.popups[0]!.sent.length, 0); // ready の前は送らない
  h.reply(ready());
  assert.equal(h.popups[0]!.sent.length, 1);
  const sent = h.popups[0]!.sent[0]!;
  assert.equal(sent.targetOrigin, WALLET); // '*' は使わない
  assert.deepEqual(sent.message, { proto: 'pseudo-mpurse', v: 1, kind: 'request', id: 'id1', method: 'getAddress', params: {}, network: 'mainnet', shim: '1.2.3' });
  h.reply(ok('id1', 'Maddr', 'Maddr'));
  assert.deepEqual(await p, { result: 'Maddr', address: 'Maddr' });
});

test('受け取るのは、ウォレットのオリジンかつ開いたポップアップからだけ。形の違うものも無視する', async () => {
  const h = harness();
  const p = h.client.request('signMessage', { message: 'x' });
  h.reply(ready());
  h.reply(ok('id1', 'evil'), { origin: 'https://evil.example' }); // オリジン違い
  h.reply(ok('id1', 'evil'), { source: {} }); // 別のウィンドウ
  h.reply(ok('id1', 'evil'), { source: null });
  h.deliver({ proto: 'other', v: 1, kind: 'response', id: 'id1', result: 'evil' }); // 形が違う
  h.deliver('string');
  h.reply(ok('unknown-id', 'x')); // 知らない id
  h.reply(ok('id1', 'good'));
  assert.equal((await p).result, 'good');
});

test('ready の前に届いた応答は読まない（ready を待たずに resolve させない）が、応答は id で対応づく', async () => {
  const h = harness();
  const a = h.client.request('getAddress', {});
  const b = h.client.request('signMessage', { message: 'm' });
  assert.equal(h.state.opens, 1); // 2 件目は同じポップアップを使う
  h.reply(ready());
  assert.deepEqual(h.popups[0]!.sent.map((s) => s.message.id), ['id1', 'id2']);
  h.reply(ok('id2', 'sig'));
  h.reply(ok('id1', 'addr'));
  assert.equal((await a).result, 'addr');
  assert.equal((await b).result, 'sig');
});

test('失敗は error の値のまま reject する（文字列とは限らない）。error が偽の値なら Unknown Error', async () => {
  const h = harness();
  const p = h.client.request('sendAsset', {});
  h.reply(ready());
  h.reply(fail('id1', { code: -32000, message: 'Server error' }));
  await assert.rejects(p, (e) => (e as any).code === -32000);
  const q = h.client.request('sendAsset', {});
  h.reply(ready()); // 同じポップアップのまま 2 回目の ready（ウォレットの読み込み直し）
  h.reply(fail('id2', ''));
  await assert.rejects(q, (e) => e === ERRORS.unknown);
});

test('結果が null でも resolve する（参照実装は永久に解決しなかった。05 章）', async () => {
  const h = harness();
  const p = h.client.request('signMessage', { message: 'x' });
  h.reply(ready());
  h.reply(envelope('response', { id: 'id1', result: null }));
  assert.deepEqual(await p, { result: null });
});

test('ポップアップが閉じられたら、未応答の要求すべてを User Cancelled にする', async () => {
  const h = harness();
  const a = h.client.request('getAddress', {});
  const b = h.client.request('signMessage', { message: 'x' });
  h.reply(ready());
  h.popups[0]!.closed = true;
  h.timers.advance(CLOSED_CHECK_MS);
  await assert.rejects(a, (e) => e === ERRORS.cancelled);
  await assert.rejects(b, (e) => e === ERRORS.cancelled);
  assert.equal(h.timers.active, 0); // 時計が残らない
  assert.equal(h.state.listeners, 0);
});

test('ready が 30 秒来なければ Wallet not responding', async () => {
  const h = harness();
  const p = h.client.request('getAddress', {});
  h.timers.advance(READY_TIMEOUT_MS - 1);
  h.timers.advance(1);
  await assert.rejects(p, (e) => e === ERRORS.notResponding);
  assert.equal(h.timers.active, 0);
});

test('応答待ちには上限が無い（ready のあとは、閉じられない限り何分でも待つ）', async () => {
  const h = harness();
  const p = h.client.request('signMessage', { message: 'x' });
  h.reply(ready());
  h.timers.advance(10 * 60_000);
  h.reply(ok('id1', 'late'));
  assert.equal((await p).result, 'late');
});

test('ブロックされたら、オーバーレイを出す。ボタンで開き直すと、そのまま続く。キャンセルなら User Cancelled', async () => {
  const h = harness({ block: true });
  const p = h.client.request('getAddress', {});
  assert.equal(h.overlay.shown, true);
  h.state.block = false;
  h.overlay.retry!(); // 利用者のクリックの中
  assert.equal(h.overlay.shown, false);
  h.reply(ready());
  h.reply(ok('id1', 'a'));
  assert.equal((await p).result, 'a');

  const h2 = harness({ block: true });
  const q = h2.client.request('getAddress', {});
  h2.overlay.cancel!();
  await assert.rejects(q, (e) => e === ERRORS.cancelled);
  assert.equal(h2.overlay.shown, false);
});

test('閉じたあとの新しい要求は、ポップアップを開き直す。ready の再送では、残っている要求を送り直す', async () => {
  const h = harness();
  const a = h.client.request('getAddress', {});
  h.reply(ready());
  h.reply(ok('id1', 'a'));
  await a;
  h.popups[0]!.closed = true;
  const b = h.client.request('signMessage', { message: 'x' });
  assert.equal(h.state.opens, 2);
  h.reply(ready());
  assert.equal(h.popups[1]!.sent.length, 1);
  h.reply(ready()); // ウォレットが読み込み直された
  assert.equal(h.popups[1]!.sent.length, 2);
  assert.equal(h.popups[1]!.sent[1]!.message.id, 'id2');
  h.reply(ok('id2', 's'));
  assert.equal((await b).result, 's');
});

test('debug のログ: 要求・ポップアップ・ready・成功と失敗（経過時間つき）・閉じられた、を出す。log が無ければ何も出さない', async () => {
  const events: string[] = [];
  const h = harness({ log: (e) => events.push(e) });
  const p = h.client.request('getAddress', {});
  h.reply(ready());
  h.timers.advance(120);
  h.reply(ok('id1', 'Maddr', 'Maddr'));
  await p;
  const q = h.client.request('signMessage', { message: 'x' });
  h.reply(fail('id2', 'User Cancelled'));
  await assert.rejects(q);
  const r = h.client.request('signMessage', { message: 'y' });
  h.popups[0]!.closed = true;
  h.timers.advance(CLOSED_CHECK_MS);
  await assert.rejects(r);
  assert.deepEqual(events, ['要求', 'ポップアップを開いた', 'ready', '成功 getAddress 120 ms', '要求', '失敗 signMessage 0 ms', '要求', 'ポップアップが閉じられた']);
  const blocked: string[] = [];
  const b = harness({ block: true, log: (e) => blocked.push(e) });
  const bp = b.client.request('getAddress', {});
  b.overlay.cancel!();
  await assert.rejects(bp);
  assert.deepEqual(blocked, ['要求', 'ポップアップがブロックされた（オーバーレイのボタンで開き直す）']);
});

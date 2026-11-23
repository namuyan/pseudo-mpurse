import { test } from 'node:test';
import assert from 'node:assert/strict';
import { envelope } from '@pseudo-mpurse/protocol';
import { ApprovedOrigins } from '../src/approved-origins.ts';
import { MAX_QUEUE, RequestBroker } from '../src/request-broker.ts';
import { MemoryKeyValue } from '../src/settings.ts';

const SITE = 'https://site.example';
const ADDR = 'MKdqxpWJ1ZbtBhwjV7f61BrHFACtSfe4Jn';

function setup() {
  const sent: { message: any; origin: string }[] = [];
  const opener = { postMessage: (message: unknown, origin: string) => sent.push({ message, origin }) };
  const broker = new RequestBroker(opener);
  const req = (id: string, method: string, params: unknown = {}, from: { origin?: string; source?: unknown } = {}) =>
    broker.handle({ origin: from.origin ?? SITE, source: 'source' in from ? from.source : opener, data: { ...envelope('request'), id, method, params } });
  return { broker, sent, opener, req };
}

test('ready は "*" で送る。要求は最初のオリジンに固定する', () => {
  const { broker, sent, req } = setup();
  broker.sendReady();
  assert.deepEqual(sent[0], { message: envelope('ready'), origin: '*' });
  req('a', 'getAddress');
  assert.equal(broker.origin, SITE);
  assert.equal(broker.current?.id, 'a');
  assert.equal(broker.current?.origin, SITE);
});

test('開いたウィンドウ以外・別オリジン・不正なオリジン・形の違うものは無視する', () => {
  const { broker, req, opener } = setup();
  req('x', 'getAddress', {}, { source: {} });
  req('x', 'getAddress', {}, { source: null });
  req('x', 'getAddress', {}, { origin: 'null' });
  req('x', 'getAddress', {}, { origin: 'http://evil.example' }); // https でも localhost でもない
  broker.handle({ origin: SITE, source: opener, data: { proto: 'other', kind: 'request', id: 'y', method: 'getAddress' } });
  broker.handle({ origin: SITE, source: opener, data: 'str' });
  broker.handle({ origin: SITE, source: opener, data: { ...envelope('response'), id: 'z' } }); // 要求でない
  assert.equal(broker.size, 0);
  assert.equal(broker.origin, null);
  req('a', 'getAddress');
  req('b', 'getAddress', {}, { origin: 'https://evil.example' }); // 固定後に別のオリジン
  assert.equal(broker.size, 1);
  assert.equal(broker.current?.id, 'a');
});

test('応答は固定したオリジンへ、id と結果（と address）つきで送り、キューから外す', () => {
  const { broker, sent, req } = setup();
  req('a', 'signMessage', { message: 'hi' });
  req('b', 'getAddress');
  assert.equal(broker.size, 2);
  broker.respond('a', { result: 'sig', address: ADDR });
  assert.deepEqual(sent.at(-1), { message: envelope('response', { id: 'a', result: 'sig', address: ADDR }), origin: SITE });
  assert.equal(broker.current?.id, 'b');
  broker.respond('b', { error: 'User Cancelled' });
  assert.equal('error' in sent.at(-1)!.message, true);
  assert.equal(sent.at(-1)!.message.error, 'User Cancelled');
  const n = sent.length;
  broker.respond('b', { result: 1 }); // 2 回目・知らない id は送らない
  assert.equal(sent.length, n);
  assert.equal(broker.size, 0);
});

test('引数が不正なら Invalid argument、同じ id の再送は 1 度だけ、上限を超えたら Too many requests', () => {
  const { broker, sent, req } = setup();
  req('a', 'signMessage', { message: 5 });
  assert.equal(sent.at(-1)!.message.error, 'Invalid argument');
  assert.equal(broker.size, 0);
  req('b', 'getAddress');
  req('b', 'getAddress'); // 再送
  assert.equal(broker.size, 1);
  for (let i = 0; i < MAX_QUEUE; i++) req(`q${i}`, 'getAddress');
  assert.equal(broker.size, MAX_QUEUE);
  assert.equal(sent.at(-1)!.message.error, 'Too many requests');
});

test('生の取引の署名・送信も、ほかの要求と同じようにキューに入る（検証は画面とサービスの側）', () => {
  const { broker, sent, req } = setup();
  req('a', 'signRawTransaction', { tx: 'aa' });
  req('b', 'sendRawTransaction', { tx: 'aa' });
  assert.equal(broker.size, 2);
  assert.equal(sent.length, 0);
  broker.respond('a', { error: 'Rejected: unverifiable transaction' });
  assert.equal(sent.at(-1)!.message.error, 'Rejected: unverifiable transaction');
  assert.equal(broker.size, 1);
});

test('購読は要求の追加・応答で呼ばれる。rejectAll は残りをすべて返す。opener が無ければ何もしない', () => {
  const { broker, sent, req } = setup();
  let n = 0;
  const off = broker.subscribe(() => n++);
  req('a', 'getAddress');
  req('b', 'getAddress');
  assert.equal(n, 2);
  broker.rejectAll('User Cancelled');
  assert.equal(broker.size, 0);
  assert.deepEqual(sent.filter((s) => s.message.kind === 'response').map((s) => s.message.id), ['a', 'b']);
  off();
  req('c', 'getAddress');
  assert.equal(n, 3);
  const none = new RequestBroker(null);
  none.sendReady();
  none.handle({ origin: SITE, source: null, data: { ...envelope('request'), id: 'a', method: 'getAddress' } });
  assert.equal(none.size, 0);
  assert.equal(none.attached, false);
});

test('承認済みサイト: 保存・取り消し・壊れた値の破棄', () => {
  const kv = new MemoryKeyValue();
  const a = new ApprovedOrigins(kv);
  assert.equal(a.get(SITE), null);
  a.approve(SITE, ADDR);
  a.approve('http://evil.example', ADDR); // サイトとして受け付けないオリジン
  a.approve('https://b.example', 'bad');
  assert.deepEqual(a.list(), [{ origin: SITE, address: ADDR }]);
  a.approve(SITE, 'MWKSVRLftgCcZeCBE83Eyw9D51W9ZkEB7w'); // 同じサイトは上書き
  assert.equal(a.list().length, 1);
  a.revoke(SITE);
  assert.equal(a.get(SITE), null);
  kv.set('pseudo-mpurse/approved-origins', '{"x":1}');
  assert.deepEqual(a.list(), []);
  kv.set('pseudo-mpurse/approved-origins', 'not json');
  assert.deepEqual(a.list(), []);
  kv.set('pseudo-mpurse/approved-origins', JSON.stringify([{ origin: 'javascript:1', address: ADDR }, null, 5]));
  assert.deepEqual(a.list(), []);
});

test('要求のネットワークは、要求に載った値（無ければ mainnet）を持つ。ウォレットとの照合は画面が行う（Q39）', () => {
  const { broker, opener } = setup();
  const send = (id: string, network?: string) => broker.handle({ origin: SITE, source: opener, data: { ...envelope('request'), id, method: 'getAddress', params: {}, ...(network ? { network } : {}) } });
  send('a', 'testnet');
  send('b');
  send('c', 'regtest'); // 不正な値は、要求ごと捨てる
  assert.equal(broker.size, 2);
  assert.equal(broker.current?.network, 'testnet');
  broker.respond('a', { error: 'Network mismatch' });
  assert.equal(broker.current?.network, 'mainnet');
});

test('古すぎるシム（版が最低版より古い）: 処理せず `Shim outdated` を返し、案内の印を立てる。最低版が既定（0.0.0）の間は拒まない', () => {
  const { broker, opener } = setup();
  broker.handle({ origin: SITE, source: opener, data: { ...envelope('request', { id: 'a', method: 'getAddress' }), shim: '0.0.0' } });
  assert.equal(broker.outdated, false);
  assert.equal(broker.size, 1);

  const sent2: { message: any; origin: string }[] = [];
  const opener2 = { postMessage: (message: unknown, origin: string) => sent2.push({ message, origin }) };
  const old = new RequestBroker(opener2, { minShim: '1.2.0' });
  const send = (id: string, shim: string, origin = SITE) =>
    old.handle({ origin, source: opener2, data: { ...envelope('request', { id, method: 'getAddress' }), shim } });
  send('b', '1.1.9', 'https://x.example'); // オリジンを固定する最初の要求でもよい
  assert.equal(old.outdated, true);
  assert.equal(old.size, 0);
  assert.deepEqual(sent2.at(-1), { message: envelope('response', { id: 'b', error: 'Shim outdated' }), origin: 'https://x.example' });
  send('c', '1.1.9', SITE); // 固定したオリジン以外は無視
  assert.equal(sent2.length, 1);
  send('d', '1.2.0', 'https://x.example'); // 最低版は処理する
  assert.equal(old.size, 1);
  assert.equal(old.answered, 1);
});

test('古いプロトコルバージョンの要求: シムの `v` のまま `Shim outdated` を返す。形の違うものは無視する', () => {
  const sent: { message: any; origin: string }[] = [];
  const opener = { postMessage: (message: unknown, origin: string) => sent.push({ message, origin }) };
  const broker = new RequestBroker(opener, { protocol: 2 });
  broker.handle({ origin: SITE, source: opener, data: { proto: 'pseudo-mpurse', v: 1, kind: 'request', id: 'a', method: 'getAddress' } });
  assert.equal(broker.outdated, true);
  assert.deepEqual(sent, [{ message: { proto: 'pseudo-mpurse', v: 1, kind: 'response', id: 'a', error: 'Shim outdated' }, origin: SITE }]);
  broker.handle({ origin: SITE, source: opener, data: { proto: 'pseudo-mpurse', v: 1, kind: 'request', id: 'a' } }); // 同じ id は 1 度だけ
  broker.handle({ origin: SITE, source: opener, data: { proto: 'pseudo-mpurse', v: 0, kind: 'request', id: 'b' } });
  broker.handle({ origin: SITE, source: opener, data: { proto: 'pseudo-mpurse', v: 3, kind: 'request', id: 'c' } }); // 新しすぎる
  assert.equal(sent.length, 1);
});

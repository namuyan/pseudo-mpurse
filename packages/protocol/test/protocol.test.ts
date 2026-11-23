import { test } from 'node:test';
import assert from 'node:assert/strict';
import { envelope, ERRORS, isOlderVersion, isShimVersion, isSiteOrigin, normalizeParams, outdatedRequest, parseEnvelope, PROTOCOL_VERSION } from '../src/index.ts';

test('エンベロープ: 作ったものは読める。proto・v・kind・id・method・address の形が違えば拒否する', () => {
  const e = envelope('request', { id: 'a', method: 'sendAsset', params: { to: 'x' } });
  assert.deepEqual(parseEnvelope(JSON.parse(JSON.stringify(e))), e);
  assert.deepEqual(parseEnvelope({ proto: 'pseudo-mpurse', v: 1, kind: 'ready' }), envelope('ready'));
  for (const bad of [
    null, 'x', 5, [], {}, { proto: 'other', v: 1, kind: 'ready' }, { proto: 'pseudo-mpurse', v: 2, kind: 'ready' },
    { proto: 'pseudo-mpurse', v: 1, kind: 'nope' }, { proto: 'pseudo-mpurse', v: 1, kind: 'request', id: '' },
    { proto: 'pseudo-mpurse', v: 1, kind: 'request', id: 5 }, { proto: 'pseudo-mpurse', v: 1, kind: 'request', id: 'x'.repeat(101) },
    { proto: 'pseudo-mpurse', v: 1, kind: 'request', id: 'a', method: 'drop' },
    { proto: 'pseudo-mpurse', v: 1, kind: 'response', id: 'a', address: 5 },
  ]) assert.equal(parseEnvelope(bad), null, JSON.stringify(bad));
  assert.equal(PROTOCOL_VERSION, 1);
});

test('エンベロープ: 余分なフィールドは捨て、error は値が何でも「失敗」として残る', () => {
  const e = parseEnvelope({ proto: 'pseudo-mpurse', v: 1, kind: 'response', id: 'a', error: { code: -1 }, extra: 1 })!;
  assert.deepEqual(Object.keys(e).sort(), ['error', 'id', 'kind', 'proto', 'v']);
  assert.deepEqual(e.error, { code: -1 });
  assert.ok('error' in parseEnvelope({ proto: 'pseudo-mpurse', v: 1, kind: 'response', id: 'a', error: undefined })!);
  assert.ok(!('error' in parseEnvelope({ proto: 'pseudo-mpurse', v: 1, kind: 'response', id: 'a', result: null })!));
});

test('sendAsset の引数: 事前入力できるものだけ残し、型の違うものは未指定にする', () => {
  assert.deepEqual(normalizeParams('sendAsset', { to: 'Maddr', asset: 'XMP', amount: 1.5, memoType: 'plain', memoValue: 'hi', extra: 1 }),
    { to: 'Maddr', asset: 'XMP', amount: 1.5, memoType: 'plain', memoValue: 'hi' });
  assert.deepEqual(normalizeParams('sendAsset', { to: 5, asset: null, amount: '3', memoType: 'weird', memoValue: 'x' }),
    { to: '', asset: '', amount: 0, memoType: 'no', memoValue: '' });
  assert.equal(normalizeParams('sendAsset', { amount: -1 })!.amount, 0);
  assert.equal(normalizeParams('sendAsset', { amount: NaN })!.amount, 0);
  assert.equal(normalizeParams('sendAsset', { amount: Infinity })!.amount, 0);
  assert.deepEqual(normalizeParams('sendAsset', undefined), { to: '', asset: '', amount: 0, memoType: 'no', memoValue: '' });
  assert.equal(normalizeParams('sendAsset', { memoType: 'no', memoValue: 'ignored' })!.memoValue, '');
});

test('signMessage・tx の引数: 文字列が要る。大きすぎるものは拒否', () => {
  assert.deepEqual(normalizeParams('signMessage', { message: 'hi' }), { message: 'hi' });
  assert.deepEqual(normalizeParams('signMessage', { message: '' }), { message: '' });
  assert.equal(normalizeParams('signMessage', { message: 5 }), null);
  assert.equal(normalizeParams('signMessage', null), null);
  assert.equal(normalizeParams('signMessage', { message: 'x'.repeat((1 << 20) + 1) }), null);
  assert.deepEqual(normalizeParams('signRawTransaction', { tx: 'aa' }), { tx: 'aa' });
  assert.equal(normalizeParams('sendRawTransaction', { tx: '' }), null);
  assert.equal(normalizeParams('sendRawTransaction', {}), null);
  assert.deepEqual(normalizeParams('getAddress', 'junk'), {});
});

test('サイトのオリジン: https と、手元の開発用 http だけ。不透明・パス付き・認証付きは不可', () => {
  for (const ok of ['https://example.com', 'https://a.b.example:8443', 'http://localhost:4174', 'http://127.0.0.1:3000', 'http://[::1]:3000'])
    assert.equal(isSiteOrigin(ok), true, ok);
  for (const bad of ['null', '', 'http://example.com', 'https://example.com/', 'https://u:p@example.com', 'file://', 'javascript:alert(1)', 'https://example.com/x'])
    assert.equal(isSiteOrigin(bad), false, bad);
});

test('network は mainnet・testnet だけ。それ以外が載ったエンベロープは捨てる（Q39）', () => {
  assert.equal(parseEnvelope(envelope('request', { id: 'a', method: 'getAddress', network: 'testnet' }))?.network, 'testnet');
  assert.equal(parseEnvelope(envelope('request', { id: 'a', method: 'getAddress' }))?.network, undefined);
  assert.equal(parseEnvelope({ ...envelope('request', { id: 'a', method: 'getAddress' }), network: 'regtest' }), null);
  assert.equal(parseEnvelope({ ...envelope('request', { id: 'a', method: 'getAddress' }), network: 1 }), null);
});

test('シムの版: 要求に載せられ、形が違えば拒否。版の比較は数値で行う', () => {
  const e = envelope('request', { id: 'a', method: 'getAddress', shim: '1.10.0' });
  assert.deepEqual(parseEnvelope(JSON.parse(JSON.stringify(e))), e);
  for (const bad of ['1.0', 'v1.0.0', '1.0.0-beta', '', 5, '1.2.3.4']) assert.equal(parseEnvelope({ ...e, shim: bad }), null, String(bad));
  assert.equal(isShimVersion('0.0.0'), true);
  assert.equal(isOlderVersion('1.9.9', '1.10.0'), true);
  assert.equal(isOlderVersion('1.10.0', '1.9.9'), false);
  assert.equal(isOlderVersion('1.0.0', '1.0.0'), false);
  assert.equal(isOlderVersion('0.9.0', '1.0.0'), true);
  assert.equal(ERRORS.shimOutdated, 'Shim outdated');
});

test('古いプロトコルの要求の検出: 現在の版より小さい整数の `v` の request だけ', () => {
  const old = { proto: 'pseudo-mpurse', v: 1, kind: 'request', id: 'a' };
  assert.deepEqual(outdatedRequest(old, 2), { v: 1, id: 'a' });
  assert.equal(outdatedRequest(old), null); // 現在の版（1）は対象外
  for (const bad of [{ ...old, v: 0 }, { ...old, v: 1.5 }, { ...old, v: 2 }, { ...old, id: '' }, { ...old, kind: 'ready' }, { ...old, proto: 'x' }, null, 'x', []]) {
    assert.equal(outdatedRequest(bad, 2), null, JSON.stringify(bad));
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertAllowed, denyReason, isAllowed, type Action } from '../src/gate.ts';

const APP = { context: 'app', request: false } as const;
const BROWSER = { context: 'browser', request: false } as const;

test('生成・シード表示・WIF 表示・書き出し・バンドル作成は、アプリだけ', () => {
  const appOnly: Action[] = ['generate-seed', 'show-seed', 'show-wif', 'export-vault', 'create-transfer-bundle'];
  for (const action of appOnly) {
    assert.equal(isAllowed(action, APP), true, `${action} in app`);
    assert.equal(denyReason(action, BROWSER), 'context', `${action} in browser`);
  }
});

test('復元・取り込み・削除・送金や署名は、どちらの文脈でも可', () => {
  const both: Action[] = ['restore', 'import-transfer', 'delete-account', 'spend'];
  assert.equal(isAllowed('sweep', { context: 'app', request: false }), true);
  assert.equal(isAllowed('sweep', { context: 'browser', request: false }), false);
  assert.equal(isAllowed('sweep', { context: 'app', request: true }), false);
  for (const action of both) {
    assert.equal(isAllowed(action, APP), true, `${action} in app`);
    assert.equal(isAllowed(action, BROWSER), true, `${action} in browser`);
  }
});

test('要求処理中は、署名・送金以外をすべて拒否する（アプリでも）', () => {
  const all: Action[] = ['generate-seed', 'show-seed', 'show-wif', 'export-vault', 'create-transfer-bundle', 'restore', 'import-transfer', 'delete-account'];
  for (const action of all) {
    assert.equal(isAllowed(action, { context: 'app', request: true }), false, `${action} in app during request`);
    assert.equal(isAllowed(action, { context: 'browser', request: true }), false, `${action} in browser during request`);
  }
  assert.equal(isAllowed('spend', { context: 'browser', request: true }), true);
  assert.equal(denyReason('restore', { context: 'browser', request: true }), 'request');
  // 文脈の違いが先に報告される
  assert.equal(denyReason('show-seed', { context: 'browser', request: true }), 'context');
});

test('assertAllowed は許されないときに例外を投げる', () => {
  assert.throws(() => assertAllowed('generate-seed', BROWSER), /gate: generate-seed is not allowed \(context\)/);
  assert.doesNotThrow(() => assertAllowed('spend', BROWSER));
});

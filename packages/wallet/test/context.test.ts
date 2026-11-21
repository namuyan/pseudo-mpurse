import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contextOf, parseEntry, type Entry } from '../src/context.ts';
import { gateStateOf } from '../src/gate.ts';

test('「アプリ」は standalone かつ入口が app のときだけ', () => {
  assert.equal(contextOf({ standalone: true, entry: 'app' }), 'app');
  assert.equal(contextOf({ standalone: false, entry: 'app' }), 'browser');
});

test('standalone でも、入口が app 以外ならブラウザ（スコープ外の画面での生成を防ぐ）', () => {
  const others: Entry[] = ['browser', 'connect'];
  for (const entry of others) {
    assert.equal(contextOf({ standalone: true, entry }), 'browser', entry);
    assert.equal(contextOf({ standalone: false, entry }), 'browser', entry);
  }
});

test('入口の値は、未指定・不明ならブラウザ（迷ったらブラウザ側に倒す）', () => {
  assert.equal(parseEntry('app'), 'app');
  assert.equal(parseEntry('connect'), 'connect');
  assert.equal(parseEntry('browser'), 'browser');
  assert.equal(parseEntry(undefined), 'browser');
  assert.equal(parseEntry(''), 'browser');
  assert.equal(parseEntry('App'), 'browser');
  assert.equal(parseEntry('admin'), 'browser');
});

test('文脈ゲートの状態: /connect/ は最初から要求処理中、他は違う', () => {
  assert.deepEqual(gateStateOf({ standalone: true, entry: 'app' }), { context: 'app', request: false });
  assert.deepEqual(gateStateOf({ standalone: false, entry: 'app' }), { context: 'browser', request: false });
  assert.deepEqual(gateStateOf({ standalone: false, entry: 'browser' }), { context: 'browser', request: false });
  assert.deepEqual(gateStateOf({ standalone: true, entry: 'connect' }), { context: 'browser', request: true });
});

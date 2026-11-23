import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { HistoryItem } from '@pseudo-mpurse/core';
import { HistoryStore, mergeHistory } from '../src/history-store.ts';
import { MemoryKeyValue } from '../src/settings.ts';

const id = (c: string): string => c.repeat(64);
const item = (c: string, pending = false): HistoryItem => ({ txid: id(c), time: pending ? null : 1, pending, direction: 'in', kind: 'mona', legs: [{ counterparty: 'MX', asset: 'MONA', amount: '1.00000000' }] });

test('履歴の保存: 往復できる。ネットワーク・アドレスごとに別。壊れた値は捨てる', () => {
  const kv = new MemoryKeyValue();
  const store = new HistoryStore(kv);
  assert.equal(store.load('mainnet', 'MA'), null);
  store.save('mainnet', 'MA', [item('a'), item('b')]);
  assert.deepEqual(store.load('mainnet', 'MA'), [item('a'), item('b')]);
  assert.equal(store.load('testnet', 'MA'), null);
  assert.equal(store.load('mainnet', 'MB'), null);
  kv.set('pseudo-mpurse/history-mainnet-MA', '{broken');
  assert.equal(store.load('mainnet', 'MA'), null);
  kv.set('pseudo-mpurse/history-mainnet-MA', JSON.stringify([item('a'), { txid: 'x' }, { ...item('c'), direction: 'sideways' }]));
  assert.deepEqual(store.load('mainnet', 'MA'), [item('a')]);
});

test('送金の直後の未承認: 保存が無いときは足さない。あるときは先頭に足し、同じ txid は 1 つにする', () => {
  const kv = new MemoryKeyValue();
  const store = new HistoryStore(kv);
  const sent: HistoryItem = { ...item('e', true), time: 100, direction: 'out' };
  store.addPending('mainnet', 'MA', sent);
  assert.equal(store.load('mainnet', 'MA'), null, '保存が無ければ足さない（最初の取得で出る）');
  store.save('mainnet', 'MA', [item('a')]);
  store.addPending('mainnet', 'MA', sent);
  store.addPending('mainnet', 'MA', sent);
  assert.deepEqual(store.load('mainnet', 'MA'), [sent, item('a')]);
});

test('履歴の統合: 新しい方を使う。保存済みの未承認で新しい履歴に無いものは捨て、承認済みの古いものは残す。件数を超えない', () => {
  const merged = mergeHistory([item('a'), item('b')], [item('b', true), item('c', true), item('d')]);
  assert.deepEqual(merged.map((i) => i.txid), [id('a'), id('b'), id('d')]);
  assert.equal(merged[1]!.pending, false); // b は新しい方（承認済み）
  assert.equal(mergeHistory([item('a'), item('b')], [item('d')], 2).length, 2);
});

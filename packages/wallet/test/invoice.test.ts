import { test } from 'node:test';
import assert from 'node:assert/strict';
import { invoiceProblem, InvoiceStore, invoiceUri, isAssetName } from '../src/invoice.ts';
import { MemoryKeyValue } from '../src/settings.ts';

const ADDR = 'MKdqxpWJ1ZbtBhwjV7f61BrHFACtSfe4Jn';

test('請求書の URI: 指定が無ければアドレスだけ。Mona は asset を付けない。順は amount・asset', () => {
  assert.equal(invoiceUri(ADDR, { asset: '', amount: '' }), ADDR);
  assert.equal(invoiceUri(ADDR, { asset: ' mona ', amount: '' }), ADDR);
  assert.equal(invoiceUri(ADDR, { asset: 'MONA', amount: '1.5' }), `monacoin:${ADDR}?amount=1.5`);
  assert.equal(invoiceUri(ADDR, { asset: 'NNAME.SPACE', amount: ' 0.001 ' }), `monacoin:${ADDR}?amount=0.001&asset=NNAME.SPACE`);
  assert.equal(invoiceUri(ADDR, { asset: 'XMP', amount: '' }), `monacoin:${ADDR}?asset=XMP`);
  assert.equal(invoiceUri(ADDR, { asset: 'PARENT.a@b', amount: '' }), `monacoin:${ADDR}?asset=PARENT.a%40b`);
});

test('請求書の入力の問題: アセット名の形、数量（正、小数 8 桁まで）', () => {
  assert.equal(invoiceProblem({ asset: '', amount: '' }), null);
  assert.equal(invoiceProblem({ asset: 'MONANA', amount: '10' }), null);
  assert.equal(invoiceProblem({ asset: 'monana', amount: '' }), 'asset');
  assert.equal(invoiceProblem({ asset: 'XMP', amount: '0' }), 'amount');
  assert.equal(invoiceProblem({ asset: '', amount: '1.123456789' }), 'amount');
  for (const ok of ['XMP', 'MONANA', 'A95428956661682177', 'PARENT.child', 'PARENT.a-b_c.d@e!']) assert.equal(isAssetName(ok), true, ok);
  for (const ng of ['MONA', 'ABC', 'AMONANA', 'A123', 'PARENT.', 'PARENT..x', 'parent.x', `PARENT.${'x'.repeat(250)}`]) assert.equal(isAssetName(ng), false, ng);
});

test('InvoiceStore: 1 件だけ（上書き）。ネットワークごと。壊れた値・不正な値は読まない', () => {
  const kv = new MemoryKeyValue();
  const store = new InvoiceStore(kv);
  assert.equal(store.load('mainnet'), null);
  store.save('mainnet', { asset: 'XMP', amount: '1' });
  store.save('mainnet', { asset: ' mona ', amount: ' 2 ' });
  assert.deepEqual(store.load('mainnet'), { asset: '', amount: '2' });
  assert.equal(store.load('testnet'), null);
  kv.set('pseudo-mpurse/invoice-testnet', '{bad');
  assert.equal(store.load('testnet'), null);
  kv.set('pseudo-mpurse/invoice-testnet', JSON.stringify({ asset: 'bad name', amount: '1' }));
  assert.equal(store.load('testnet'), null);
});

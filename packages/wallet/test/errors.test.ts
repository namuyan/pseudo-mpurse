import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeError } from '../src/errors.ts';

const rpc = (inner: string) => ({ jsonrpc: '2.0', id: 0, error: { code: -32000, message: 'Server error', data: { message: inner, type: 'Exception' } } });

test('create_send: 残高不足（XMP など）', () => {
  const inner = JSON.stringify({ message: 'Error composing send transaction via API: insufficient funds', code: -32001 });
  assert.deepEqual(describeError(rpc(inner)), { key: 'error.insufficientFunds' });
});

test('create_send: MONA 不足は、必要な額を取り出す', () => {
  const inner = JSON.stringify({ message: 'Error composing send transaction via API: Insufficient MONA at address MXXX. (Need approximately 0.01101 MONA.) Unconfirmed', code: -32001 });
  assert.deepEqual(describeError(rpc(inner)), { key: 'error.insufficientMona', params: { value: '0.01101' } });
});

test('broadcast_tx: txn-mempool-conflict は「承認を待つ」', () => {
  const inner = `Bad status code returned: '500'. result body: '{"result":null,"error":{"code":-26,"message":"txn-mempool-conflict (code 18)"},"id":1}'`;
  assert.deepEqual(describeError(rpc(inner)), { key: 'error.mempoolConflict' });
});

test('読めないものは、生の文字列を渡す', () => {
  assert.deepEqual(describeError(rpc('something odd')), { key: 'error.unknown', params: { message: 'something odd' } });
  assert.deepEqual(describeError({ error: 'Invalid argument' }), { key: 'error.unknown', params: { message: 'Invalid argument' } });
  assert.deepEqual(describeError(42), { key: 'error.unknown', params: { message: '42' } });
});

test('api dead・サービス層の例外', () => {
  assert.deepEqual(describeError({ error: 'api dead' }), { key: 'error.apiDead' });
  assert.deepEqual(describeError(new Error('unlock: locked')), { key: 'error.locked' });
  assert.deepEqual(describeError(new Error('vault: decryption failed')), { key: 'error.wrongPassword' });
  assert.deepEqual(describeError(new Error('gate: generate-seed is not allowed (context)')), { key: 'error.gateDenied' });
  assert.deepEqual(describeError(new Error('sendAsset: invalid amount')), { key: 'error.invalidAmount' });
  assert.deepEqual(describeError(new Error('sendAsset: unexpected output')), { key: 'error.suspiciousTx' });
  assert.deepEqual(describeError(new Error('sendAsset: unexpected asset info (divisibility changed)')), { key: 'error.suspiciousTx' });
  assert.deepEqual(describeError(new Error('sendAsset: rejected (fee-too-high)')), { key: 'error.suspiciousTx' });
  assert.deepEqual(describeError(new Error('sendAsset: pays others')), { key: 'error.suspiciousTx' });
  assert.deepEqual(describeError(new Error('sendAsset: not a Monaparty transaction')), { key: 'error.suspiciousTx' });
  assert.deepEqual(describeError(new Error('raw: previous transaction mismatch')), { key: 'error.suspiciousTx' });
  assert.deepEqual(describeError(new Error('sendAsset: insufficient asset balance')), { key: 'error.insufficientFunds' });
  assert.deepEqual(describeError(new Error('transfer: code mismatch')), { key: 'error.transferMismatch' });
});

test('monapablock の v9 との照合で止まっている（JSON-RPC・API v2）', () => {
  const guard = { status: 'mismatch', blocking: true };
  assert.deepEqual(describeError({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Stopped by the v9 reference check', data: { v9_guard: guard } } }), { key: 'error.ledgerStopped' });
  assert.deepEqual(describeError({ error: 'Stopped by the v9 reference check', v9_guard: guard }), { key: 'error.ledgerStopped' });
});

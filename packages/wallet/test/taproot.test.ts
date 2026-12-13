import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hexToBytes } from '@noble/hashes/utils.js';
import { encodeAddress } from '@pseudo-mpurse/core';
import { describeError } from '../src/errors.ts';
import { parsePayment, sendFormProblem, splitAddress } from '../src/ui-logic.ts';

const TR = encodeAddress(hexToBytes('a60869f0dbcf1dc659c9cecbaf8050135ea9e8cdc487053f1dc6880949dc684c'), 'p2tr', 'mainnet');
const form = { to: TR, asset: 'MONA', amount: '1', memoType: 'no' as const, memoValue: '', feeRate: '200' };

test('送金の入力: Taproot のアドレスは読めるが、アセットは送れない（有効化の確認は送金の確認のとき）', () => {
  assert.equal(sendFormProblem(form, 'mainnet'), null);
  assert.equal(sendFormProblem({ ...form, asset: 'XMP' }, 'mainnet'), 'error.taprootMonaOnly');
  assert.equal(sendFormProblem(form, 'testnet'), 'error.invalidAddress');
});

test('表示と QR: 共通の mona1p は強調しない。大文字の QR は小文字にする', () => {
  const s = splitAddress(TR);
  assert.equal(s.prefix, 'mona1p');
  assert.equal(s.head, TR.slice(6, 12));
  assert.equal(parsePayment(`monacoin:${TR.toUpperCase()}`, 'mainnet')?.address, TR);
});

test('エラーの文言: 有効化の前・アセット・引っ越し', () => {
  assert.equal(describeError(new Error('sendAsset: taproot is not active')).key, 'error.taprootInactive');
  assert.equal(describeError(new Error('sendAsset: taproot destination supports MONA only')).key, 'error.taprootMonaOnly');
  assert.equal(describeError(new Error('sweep: taproot destination is not supported')).key, 'error.taprootSweep');
});

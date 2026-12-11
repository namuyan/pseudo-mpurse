import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatUnits } from '../src/history.ts';

// 履歴の取得（`loadHistory`）の試験は esplora.test.ts。

test('formatUnits: 小数 8 桁', () => {
  assert.equal(formatUnits(0n), '0.00000000');
  assert.equal(formatUnits(1n), '0.00000001');
  assert.equal(formatUnits(1234567890n), '12.34567890');
});


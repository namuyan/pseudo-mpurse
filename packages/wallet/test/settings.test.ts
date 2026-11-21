import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryKeyValue, Settings } from '../src/settings.ts';
import { AUTO_LOCK_MS } from '../src/unlock.ts';

test('既定: ブラウザの言語、10 分、未同意', () => {
  const s = new Settings(new MemoryKeyValue(), ['ja-JP']);
  assert.equal(s.lang, 'ja');
  assert.equal(s.autoLockMs, AUTO_LOCK_MS);
  assert.equal(s.selected, null);
  assert.equal(s.termsAccepted, false);
});

test('保存と読み出し。壊れた値は既定に戻す', () => {
  const kv = new MemoryKeyValue();
  const s = new Settings(kv, ['en']);
  s.lang = 'ja';
  s.autoLockMinutes = 5;
  s.selected = 'MXXX';
  s.termsAccepted = true;
  const t = new Settings(kv, ['en']);
  assert.deepEqual([t.lang, t.autoLockMs, t.selected, t.termsAccepted], ['ja', 5 * 60_000, 'MXXX', true]);
  kv.set('pseudo-mpurse/lang', 'fr');
  kv.set('pseudo-mpurse/autolock', '7');
  assert.deepEqual([t.lang, t.autoLockMs], ['en', AUTO_LOCK_MS]);
  t.reset();
  assert.deepEqual([t.selected, t.termsAccepted], [null, false]);
});

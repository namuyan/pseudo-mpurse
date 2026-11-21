import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeError } from '../src/errors.ts';
import { en } from '../src/i18n/en.ts';
import { ja } from '../src/i18n/ja.ts';
import { detectLang, errorMessage, format, translator } from '../src/i18n.ts';

test('ja と en は同じキーを持ち、空の文言が無い。埋め込みの名前も一致する', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(ja).sort());
  const slots = (s: string): string[] => (s.match(/\{\{\w+\}\}/gu) ?? []).sort();
  for (const key of Object.keys(ja) as (keyof typeof ja)[]) {
    assert.notEqual(ja[key].trim(), '', key);
    assert.notEqual(en[key].trim(), '', key);
    assert.deepEqual(slots(en[key]), slots(ja[key]), key);
  }
});

test('埋め込みと言語の選択', () => {
  assert.equal(format('a {{x}} b {{y}}', { x: '1' }), 'a 1 b ');
  assert.equal(translator('en')('send.estimate', { value: '0.0003' }), 'Transaction fee: 0.0003 MONA');
  assert.equal(detectLang(['ja-JP', 'en']), 'ja');
  assert.equal(detectLang(['fr']), 'en');
  assert.equal(detectLang([]), 'en');
});

test('エラーの整形のキーは、すべて文言を持つ', () => {
  const t = translator('ja');
  assert.equal(errorMessage(t, describeError({ error: 'api dead' })), 'APIに接続できません');
  assert.equal(errorMessage(t, { key: 'error.insufficientMona', params: { value: '0.011' } }), 'MONA が足りません（必要: 約 0.011）');
  assert.match(errorMessage(t, { key: 'error.nope', params: { message: 'x' } }), /エラー: x/);
});

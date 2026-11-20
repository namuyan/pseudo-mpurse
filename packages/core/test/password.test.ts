import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPassword } from '../src/index.ts';

test('条件を満たす例が通る（日本語を含む文字列も）', () => {
  for (const p of ['Abcdefg1', 'Correct-Horse-9', 'パスワードAb1', 'Ab1あいうえお', 'A1b'.repeat(10)]) {
    const r = checkPassword(p);
    assert.equal(r.ok, true, p);
    assert.deepEqual(r.problems, []);
  }
});

test('8 文字未満は拒否（長さはコードポイントで数える）', () => {
  assert.deepEqual(checkPassword('Abcde1x').problems, ['too-short']);
  assert.deepEqual(checkPassword('Ab1あい').problems, ['too-short']);
  assert.equal(checkPassword('Ab1あいうえお').ok, true); // ちょうど 8 文字
  assert.equal(checkPassword('Ab1😀😀😀😀😀').length, 8); // サロゲートペアは 1 文字
  assert.equal(checkPassword('Ab1😀😀😀😀😀').ok, true);
});

test('英大文字なし・英小文字なし・数字なしを、それぞれ個別に拒否する', () => {
  assert.deepEqual(checkPassword('abcdefg1').problems, ['no-upper']);
  assert.deepEqual(checkPassword('ABCDEFG1').problems, ['no-lower']);
  assert.deepEqual(checkPassword('Abcdefgh').problems, ['no-digit']);
});

test('複数の問題をまとめて返す', () => {
  assert.deepEqual(checkPassword('').problems, ['too-short', 'no-upper', 'no-lower', 'no-digit']);
  assert.deepEqual(checkPassword('12345678').problems, ['no-upper', 'no-lower']);
});

test('全角の英数字は 3 種類の条件に数えない', () => {
  assert.equal(checkPassword('ＡＢＣｄｅｆ１２').ok, false);
});

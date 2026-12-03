import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReport, errorSummary, needsHelp, sanitizeMessage, uncaughtSummary } from '../src/error-report.ts';

const WIF = 'T8x4w9ZYP2nq1tWbJ9u8zQeRkLmNcVa7sXdHfGgKjB3oPiUyEr2W';
const ADDRESS = 'MJxRjXA9mZUGVCtLkjLUXfK2ELpNrJiYmg';
const TXID = 'a'.repeat(64);

test('相談の案内は、想定外のエラーだけに出す', () => {
  assert.equal(needsHelp({ key: 'error.unknown', params: { message: 'x' } }), true);
  assert.equal(needsHelp({ key: 'error.suspiciousTx' }), true);
  assert.equal(needsHelp({ key: 'error.badResponse' }), true);
  assert.equal(needsHelp({ key: 'error.wrongPassword' }), false);
  assert.equal(needsHelp({ key: 'error.apiDead' }), false);
  assert.equal(needsHelp({ key: 'error.insufficientFunds' }), false);
});

test('鍵・取引の hex・アドレスのような長い英数字の並びは伏せる', () => {
  const s = sanitizeMessage(`bad ${WIF} at ${ADDRESS} tx ${TXID} hd: invalid path: m/44'/22'`);
  assert.ok(!s.includes(WIF) && !s.includes(ADDRESS) && !s.includes(TXID));
  assert.equal(s, `bad […] at […] tx […] hd: invalid path: m/44'/22'`);
});

test('改行・制御文字・向きの制御は空白にし、長いものは切る', () => {
  assert.equal(sanitizeMessage('a\nb\u202e c\t\u0000d'), 'a b c d');
  const long = sanitizeMessage('word '.repeat(200));
  assert.ok(long.length <= 301 && long.endsWith('…'));
});

test('エラーの要約: キーと、伏せた生の文言', () => {
  assert.equal(errorSummary({ key: 'error.suspiciousTx' }), 'error.suspiciousTx');
  assert.equal(errorSummary({ key: 'error.unknown', params: { message: `oops ${WIF}` } }), 'error.unknown: oops […]');
  assert.equal(uncaughtSummary(new TypeError('x is undefined')), 'uncaught: TypeError: x is undefined');
  assert.equal(uncaughtSummary('boom'), 'uncaught: boom');
});

test('相談の文字列: 決めた項目だけ。画面は hash の名前だけを使う', () => {
  const text = buildReport('error.unknown: oops', {
    version: '0.1.0+abc',
    context: 'app',
    network: 'mainnet',
    hash: `#/send?to=${ADDRESS}`,
    time: new Date('2026-12-03T00:00:00Z'),
    userAgent: 'Mozilla/5.0 (Linux; Android 9)',
  });
  assert.equal(
    text,
    [
      'monakeys 0.1.0+abc',
      'context: app / network: mainnet / screen: send',
      'time: 2026-12-03T00:00:00.000Z',
      'error: error.unknown: oops',
      'browser: Mozilla/5.0 (Linux; Android 9)',
    ].join('\n'),
  );
  assert.ok(buildReport('x', { version: '', context: 'browser', network: 'testnet', hash: '', time: new Date(0), userAgent: '' }).includes('screen: -'));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canEnter, explorerUrl, hashOf, parseHash, resolveRoute, startRoute, type Boot } from '../src/routes.ts';

const boot = (over: Partial<Boot> = {}): Boot => ({
  entry: 'app',
  gate: { context: 'app', request: false },
  standalone: true,
  vault: 'unlocked',
  termsAccepted: true,
  installSkipped: false,
  ...over,
});
const BROWSER = { context: 'browser', request: false } as const;

test('hash の解析', () => {
  assert.equal(parseHash('#/send'), 'send');
  assert.equal(parseHash('#send'), 'send');
  assert.equal(parseHash('#/send/extra?x=1'), 'send');
  assert.equal(parseHash(''), null);
  assert.equal(parseHash('#/nope'), null);
  assert.equal(hashOf('home'), '#/home');
});

test('起動時の画面: 案内 → 同意 → Vault の状態', () => {
  assert.equal(startRoute(boot({ entry: 'connect', gate: { context: 'browser', request: true }, standalone: false })), 'connect');
  assert.equal(startRoute(boot({ standalone: false })), 'install');
  assert.equal(startRoute(boot({ standalone: false, installSkipped: true, vault: 'none', gate: BROWSER })), 'gate');
  assert.equal(startRoute(boot({ termsAccepted: false })), 'terms');
  assert.equal(startRoute(boot({ vault: 'none' })), 'create');
  assert.equal(startRoute(boot({ vault: 'none', entry: 'browser', gate: BROWSER })), 'gate');
  assert.equal(startRoute(boot({ vault: 'locked' })), 'unlock');
  assert.equal(startRoute(boot()), 'home');
});

test('ブラウザ文脈・要求処理中は、生成・シードの表示の画面に入れない', () => {
  const b = boot({ gate: BROWSER, entry: 'browser', standalone: false });
  assert.equal(canEnter('create', { ...b, vault: 'none' }), false);
  assert.equal(canEnter('export', b), false);
  assert.equal(canEnter('restore', { ...b, vault: 'none' }), true);
  assert.equal(canEnter('transfer', b), true);
  assert.equal(canEnter('send', b), true);
  const req = boot({ entry: 'connect', gate: { context: 'browser', request: true } });
  assert.equal(canEnter('transfer', req), false);
  assert.equal(canEnter('restore', { ...req, vault: 'none' }), false);
  assert.equal(canEnter('export', boot({ gate: { context: 'app', request: true } })), false);
});

test('希望の画面の解決: Vault が無い・ロック中は、見られる画面が限られる', () => {
  assert.equal(resolveRoute('send', boot({ vault: 'locked' })), 'unlock');
  assert.equal(resolveRoute('info', boot({ vault: 'locked' })), 'info');
  assert.equal(resolveRoute('send', boot({ vault: 'none' })), 'create');
  assert.equal(resolveRoute('restore', boot({ vault: 'none' })), 'restore');
  assert.equal(resolveRoute('transfer', boot({ vault: 'none', gate: BROWSER, entry: 'browser' })), 'transfer');
  assert.equal(resolveRoute('create', boot({ vault: 'unlocked' })), 'home');
  assert.equal(resolveRoute('unlock', boot({ vault: 'unlocked' })), 'home');
  assert.equal(resolveRoute('accounts', boot()), 'accounts');
  assert.equal(resolveRoute(null, boot()), 'home');
  assert.equal(resolveRoute('send', boot({ termsAccepted: false })), 'terms');
  assert.equal(resolveRoute('export', boot({ gate: BROWSER, entry: 'browser' })), 'home');
});

test('エクスプローラーのリンクは、形の合う txid・アドレスだけ', () => {
  const tx = 'ab'.repeat(32);
  assert.equal(explorerUrl('https://example.org/', 'tx', tx), `https://example.org/tx/${tx}`);
  assert.equal(explorerUrl('https://example.org', 'address', 'MKdqxpWJ1ZbtBhwjV7f61BrHFACtSfe4Jn'), 'https://example.org/address/MKdqxpWJ1ZbtBhwjV7f61BrHFACtSfe4Jn');
  assert.equal(explorerUrl('https://example.org', 'tx', 'javascript:alert(1)'), null);
  assert.equal(explorerUrl('https://example.org', 'address', '../x'), null);
});

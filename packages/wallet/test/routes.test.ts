import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canEnter, explorerUrl, txExplorerUrl, hashOf, parseHash, resolveRoute, startRoute, type Boot } from '../src/routes.ts';

const boot = (over: Partial<Boot> = {}): Boot => ({
  entry: 'app',
  gate: { context: 'app', request: false },
  standalone: true,
  vault: 'unlocked',
  termsAccepted: true,
  installSkipped: false,
  opener: false,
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

const POPUP = { entry: 'connect', gate: { context: 'browser', request: true }, standalone: false, opener: true } as const;

test('サイトが開いたポップアップ（/connect/ + opener）: 状態に応じて 解錠 → 要求、Vault が無ければ待機。他の画面へは移さない', () => {
  assert.equal(startRoute(boot({ ...POPUP, vault: 'none' })), 'wait');
  assert.equal(startRoute(boot({ ...POPUP, vault: 'locked' })), 'unlock');
  assert.equal(startRoute(boot({ ...POPUP, vault: 'unlocked' })), 'request');
  assert.equal(startRoute(boot({ ...POPUP, vault: 'unlocked', termsAccepted: false })), 'terms');
  for (const wanted of ['home', 'send', 'sign', 'export', 'transfer', 'restore', 'create', 'accounts', 'settings'] as const) {
    assert.equal(resolveRoute(wanted, boot({ ...POPUP, vault: 'unlocked' })), 'request', wanted);
    assert.equal(resolveRoute(wanted, boot({ ...POPUP, vault: 'none' })), 'wait', wanted);
  }
  assert.equal(resolveRoute('info', boot({ ...POPUP, vault: 'unlocked' })), 'info');
  assert.equal(resolveRoute('request', boot({ ...POPUP, vault: 'locked' })), 'unlock');
});

test('opener の無い /connect/（直接開いた）は案内だけ。request・wait は opener のあるポップアップだけ', () => {
  const direct = boot({ ...POPUP, opener: false });
  assert.equal(startRoute(direct), 'connect');
  assert.equal(resolveRoute('request', direct), 'connect');
  assert.equal(canEnter('request', boot()), false); // アプリ・通常のブラウザには出ない
  assert.equal(canEnter('wait', boot({ vault: 'none' })), false);
  assert.equal(resolveRoute('request', boot()), 'home');
});

test('txExplorerUrl: MONA だけの取引は軽いエクスプローラー、アセットを含む取引は MP のエクスプローラー（Mainnet・Testnet）', () => {
  const tx = '9b9ca6c8ba5a1ea7058f35fa0efee50429c5bd1f644f4a587591f971831b4875';
  const main = 'https://www.blockexplorer.com/monacoin/tx/{txid}#overview';
  const test = 'https://testnet-blockbook.electrum-mona.org/tx/{txid}';
  assert.equal(txExplorerUrl(main, 'https://mpchain.info', true, tx), `https://www.blockexplorer.com/monacoin/tx/${tx}#overview`);
  assert.equal(txExplorerUrl(main, 'https://mpchain.info', false, tx), `https://mpchain.info/tx/${tx}`);
  assert.equal(txExplorerUrl(test, 'https://testnet.mpchain.info', true, tx), `https://testnet-blockbook.electrum-mona.org/tx/${tx}`);
  assert.equal(txExplorerUrl(test, 'https://testnet.mpchain.info/', false, tx), `https://testnet.mpchain.info/tx/${tx}`);
  assert.equal(txExplorerUrl(main, 'https://mpchain.info', true, 'javascript:alert(1)'), null);
});

test('txLinks: MP 用と MONA 用の 2 件（ホスト名がラベル）。txid の形でなければ空', async () => {
  const { txLinks } = await import('../src/routes.ts');
  const txid = 'a'.repeat(64);
  assert.deepEqual(txLinks('https://blockbook.electrum-mona.org/tx/{txid}', 'https://mpchain.info', txid), [
    { label: 'mpchain.info', url: `https://mpchain.info/tx/${txid}` },
    { label: 'blockbook.electrum-mona.org', url: `https://blockbook.electrum-mona.org/tx/${txid}` },
  ]);
  assert.deepEqual(txLinks('https://b.example/tx/{txid}', 'https://mpchain.info', 'zz'), []);
});

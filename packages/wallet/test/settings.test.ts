import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isApiUrl, MemoryKeyValue, Settings } from '../src/settings.ts';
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

test('ネットワークと API のサーバーの URL: ネットワークごとに保存し、不正な値・API v1 の時代の値は使わない', () => {
  const kv = new MemoryKeyValue();
  const s = new Settings(kv);
  assert.equal(s.network, null);
  s.network = 'testnet';
  s.setApiUrl('testnet', 'https://example.com/_t_api');
  s.setApiUrl('mainnet', 'ftp://example.com'); // 不正なので保存しない
  const t = new Settings(kv);
  assert.deepEqual([t.network, t.apiUrl('testnet'), t.apiUrl('mainnet')], ['testnet', 'https://example.com/_t_api', null]);
  kv.set('pseudo-mpurse/network', 'regtest');
  kv.set('pseudo-mpurse/server-testnet', 'javascript:alert(1)');
  assert.deepEqual([t.network, t.apiUrl('testnet')], [null, null]);
  // API v1 の時代のキー（counterblock の URL）は読まない
  kv.set('pseudo-mpurse/api-mainnet', 'https://monapa.electrum-mona.org/_api');
  assert.equal(t.apiUrl('mainnet'), null);
  t.setApiUrl('testnet', 'https://example.com/_t_api');
  t.setApiUrl('testnet', null);
  assert.equal(t.apiUrl('testnet'), null);
  s.setEsploraUrl('testnet', 'https://es.example.com/api');
  s.setEsploraUrl('mainnet', 'http://example.com/api'); // 不正なので保存しない
  assert.deepEqual([new Settings(kv).esploraUrl('testnet'), new Settings(kv).esploraUrl('mainnet')], ['https://es.example.com/api', null]);
  s.setEsploraUrl('testnet', null);
  assert.equal(new Settings(kv).esploraUrl('testnet'), null);
  s.setIpfsUrl('mainnet', 'https://ipfs.example.com/img');
  s.setIpfsUrl('testnet', 'ftp://example.com/img'); // 不正なので保存しない
  assert.deepEqual([new Settings(kv).ipfsUrl('mainnet'), new Settings(kv).ipfsUrl('testnet')], ['https://ipfs.example.com/img', null]);
  s.setIpfsUrl('mainnet', null);
  assert.equal(new Settings(kv).ipfsUrl('mainnet'), null);
  s.network = 'testnet';
  s.reset(); // 初期化しても、ネットワークの選択は残す
  assert.equal(new Settings(kv).network, 'testnet');
});

test('isApiUrl: https と、手元の開発用の http だけ。認証情報つき・他のスキームは不可', () => {
  for (const ok of ['https://monapa.electrum-mona.org/_api', 'http://localhost:4000/api', 'http://127.0.0.1/x', 'http://[::1]:8/x']) assert.equal(isApiUrl(ok), true, ok);
  for (const bad of ['', 'monapa.example', 'http://example.com/_api', 'https://user:pw@example.com', 'file:///etc/passwd', 'javascript:alert(1)']) assert.equal(isApiUrl(bad), false, bad);
});

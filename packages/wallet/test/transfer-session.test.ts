import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { address, wif, type TransferAccount } from '@pseudo-mpurse/core';
import { AppTransfer, BrowserTransfer, RECENT_REQUEST_MS, REQUEST_KEY_MAX_AGE_MS, type BundleInput } from '../src/transfer-session.ts';
import { MemoryKeyValue } from '../src/settings.ts';

function bundleInput(): BundleInput {
  const key = Uint8Array.from(randomBytes(32));
  const account: TransferAccount = { address: address(key, 'mainnet'), wif: wif(key, 'mainnet'), name: 'Account 1', source: 'hd', index: 0 };
  return { vaultId: '00112233445566778899aabbccddeeff', network: 'mainnet', accounts: [account] };
}

function clock() {
  let t = Date.now(); // バンドルの作成時刻（実時刻）と比べられるので、実時刻から始める
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

test('往復: 要求 → 確認コードの 4 択 → 正しい選択 → 取り込み。取り込んだら鍵を破棄する', async () => {
  const c = clock();
  const browser = new BrowserTransfer(c.now);
  const request = await browser.begin();
  assert.match(request.code, /^[1-9A-HJ-NP-Za-km-z]{4}-[1-9A-HJ-NP-Za-km-z]{4}$/u);

  const app = AppTransfer.open(request.text);
  assert.equal(app.choices.length, 4);
  assert.equal(new Set(app.choices).size, 4);
  const index = app.choices.indexOf(request.code);
  assert.ok(index >= 0, '本物のコードが選択肢にある');

  const input = bundleInput();
  const text = await app.choose(index, () => input);
  const bundle = await browser.import(text, 'mainnet');
  assert.deepEqual(bundle.accounts, input.accounts);
  assert.equal(bundle.vaultId, input.vaultId);
  assert.equal(browser.pending(), null, '取り込み後は鍵が無い');
  await assert.rejects(browser.import(text, 'mainnet'), /transfer: no request/);
});

test('アプリ: 間違えた選択では WIF を作らず、鍵と選択肢を破棄して止まる', async () => {
  const browser = new BrowserTransfer();
  const request = await browser.begin();
  const app = AppTransfer.open(request.text);
  const wrong = (app.choices.indexOf(request.code) + 1) % 4;
  let called = false;
  await assert.rejects(app.choose(wrong, () => { called = true; return bundleInput(); }), /transfer: code mismatch/);
  assert.equal(called, false, 'makeBundle は呼ばれない');
  // 止まる: 正しい選択でも、もう作れない
  await assert.rejects(app.choose(app.choices.indexOf(request.code), bundleInput), /transfer: closed/);
});

test('アプリ: 成功の後は閉じる。makeBundle の失敗では閉じない', async () => {
  const browser = new BrowserTransfer();
  const request = await browser.begin();
  const app = AppTransfer.open(request.text);
  const index = app.choices.indexOf(request.code);
  await assert.rejects(app.choose(index, () => { throw new Error('locked'); }), /locked/);
  const text = await app.choose(index, bundleInput); // 再試行できる
  assert.ok(text.length > 0);
  await assert.rejects(app.choose(index, bundleInput), /transfer: closed/);
});

test('アプリ: 不正な要求は拒否する', () => {
  assert.throws(() => AppTransfer.open('not a request'), /transfer: invalid format/);
  assert.throws(() => AppTransfer.open(''), /transfer: invalid format/);
});

test('ブラウザ: 鍵対は作成から 15 分で期限切れ。戻って鍵が無ければ、要求を作り直す（確認コードが変わる）', async () => {
  const c = clock();
  const browser = new BrowserTransfer(c.now);
  const first = await browser.begin();
  c.advance(REQUEST_KEY_MAX_AGE_MS - 1);
  assert.equal(browser.pending()?.code, first.code);
  c.advance(1);
  assert.equal(browser.pending(), null);

  const app = AppTransfer.open(first.text);
  const text = await app.choose(app.choices.indexOf(first.code), bundleInput);
  await assert.rejects(browser.import(text, 'mainnet'), /transfer: no request/);

  const second = await browser.begin();
  assert.notEqual(second.code, first.code);
  assert.notEqual(second.text, first.text);
});

test('ブラウザ: 貼り付けの誤りでは鍵を残し、期限までやり直せる。別の要求への応答は拒否する', async () => {
  const browser = new BrowserTransfer();
  const request = await browser.begin();
  const app = AppTransfer.open(request.text);
  const text = await app.choose(app.choices.indexOf(request.code), bundleInput);

  await assert.rejects(browser.import(text.slice(0, -4), 'mainnet'), /transfer: (invalid format|decryption failed)/);
  assert.notEqual(browser.pending(), null, '失敗では鍵を残す');
  await assert.rejects(browser.import(text, 'testnet'), /transfer: decryption failed/); // network 違い
  const bundle = await browser.import(text, 'mainnet');
  assert.equal(bundle.accounts.length, 1);

  // 別の鍵対の応答
  const other = new BrowserTransfer();
  await other.begin();
  const second = await browser.begin();
  const app2 = AppTransfer.open(second.text);
  const text2 = await app2.choose(app2.choices.indexOf(second.code), bundleInput);
  await assert.rejects(other.import(text2, 'mainnet'), /transfer: decryption failed/);
});

test('ブラウザ: begin し直すと、前の鍵は使えない', async () => {
  const browser = new BrowserTransfer();
  const first = await browser.begin();
  const app = AppTransfer.open(first.text);
  const text = await app.choose(app.choices.indexOf(first.code), bundleInput);
  await browser.begin();
  await assert.rejects(browser.import(text, 'mainnet'), /transfer: decryption failed/);
});

test('要求を作った時刻を覚える: 1 時間以内は「期限切れ」を伝え、過ぎたら最初の手順から（鍵はメモリだけなので、破棄されても時刻は残る）', async () => {
  const c = clock();
  const store = new MemoryKeyValue();
  const first = new BrowserTransfer(c.now, store);
  assert.equal(first.recentRequest(), false); // 一度も作っていない
  await first.begin();
  assert.equal(first.recentRequest(), true);
  // ページが破棄されて戻った（新しいインスタンス。鍵は無い）
  c.advance(REQUEST_KEY_MAX_AGE_MS + 1000);
  const second = new BrowserTransfer(c.now, store);
  assert.equal(second.pending(), null);
  assert.equal(second.recentRequest(), true);
  c.advance(RECENT_REQUEST_MS);
  assert.equal(second.recentRequest(), false);
  // 壊れた値・保存先なしは「最近ではない」
  store.set('pseudo-mpurse/transfer-requested-at', 'abc');
  assert.equal(second.recentRequest(), false);
  assert.equal(new BrowserTransfer(c.now).recentRequest(), false);
});

test('取り込めたら時刻を消す（次に開いたときは最初の手順から）', async () => {
  const c = clock();
  const store = new MemoryKeyValue();
  const browser = new BrowserTransfer(c.now, store);
  const request = await browser.begin();
  const app = AppTransfer.open(request.text);
  const text = await app.choose(app.choices.indexOf(request.code), bundleInput);
  await browser.import(text, 'mainnet');
  assert.equal(browser.recentRequest(), false);
});

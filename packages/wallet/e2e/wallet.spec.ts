import assert from 'node:assert/strict';
import { expect, test } from '@playwright/test';
import { acceptTerms, ADDRESS_0, ADDRESS_1, BROWSER_PASSWORD, createWallet, newContext, nonCompliant, PASSWORD, pickWord, wallet } from './helpers.ts';

test('アプリ: 作成 → ロック → 間違ったパスワードは拒否 → 解錠。残高が出る', async ({ browser }) => {
  const { page } = await newContext(browser, 'app');
  await createWallet(page);
  await expect(page.locator('body')).toHaveAttribute('data-ctx', 'app'); // 青の基調
  await expect(page.getByText('1.23456789 Mona')).toBeVisible(); // MONA の残高（モック）
  await expect(page.getByText('2.50000000')).toBeVisible(); // XMP
  await page.getByRole('button', { name: 'ロックする' }).click();
  await expect(page.getByRole('heading', { name: 'ロック解除' })).toBeVisible();
  await page.locator('input[type=password]').fill('Wrong-pass1');
  await page.locator('#unlock-btn').click();
  await expect(page.getByText('パスワードが違います')).toBeVisible();
  await page.locator('input[type=password]').fill(PASSWORD);
  await page.locator('#unlock-btn').click();
  await expect(page.locator('.addr-block .addr')).toBeVisible();
});

test('ブラウザ文脈: 生成の入口が無い。復元でアカウントを探索し、送金できる', async ({ browser }) => {
  const used = new Set([ADDRESS_1]);
  const broadcast: string[] = [];
  const { page } = await newContext(browser, 'browser', { used, broadcast });
  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-ctx', 'browser'); // 褐色の基調
  await acceptTerms(page);
  await expect(page.getByRole('heading', { name: 'ウォレットを用意する' })).toBeVisible();
  await expect(page.getByRole('button', { name: '生成する' })).toHaveCount(0);

  // 「新しく作る」は、ブラウザで作れない理由と、アプリへの案内を出す（生成はしない）
  await page.getByRole('button', { name: '新しく作る' }).click();
  await expect(page.getByRole('heading', { name: '新しいウォレットはアプリで作ります' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'アプリの画面を開く' })).toHaveAttribute('href', '/app/');
  await expect(page.getByRole('button', { name: '生成する' })).toHaveCount(0);
  await page.getByRole('button', { name: '戻る' }).click();
  await expect(page.getByRole('heading', { name: 'ウォレットを用意する' })).toBeVisible();

  // 直接 URL で生成・書き出しの画面へ行こうとしても、入口に戻る
  await page.goto('/#/create');
  await expect(page.getByRole('heading', { name: 'ウォレットを用意する' })).toBeVisible();

  await page.getByRole('button', { name: 'シードまたは秘密鍵で復元する' }).click();
  await page.locator('select').first().selectOption('Electrum1');
  for (const w of wallet.mnemonic.split(' ')) await pickWord(page, w);
  await expect(page.locator('.chips .chip')).toHaveCount(12);
  await page.locator('input[type=password]').nth(0).fill(BROWSER_PASSWORD);
  await page.locator('input[type=password]').nth(1).fill(BROWSER_PASSWORD);
  await page.getByRole('button', { name: '復元する' }).click();
  await expect(page.locator('.addr-block .addr')).toBeVisible({ timeout: 30_000 });

  // アカウントの一覧: 探索で 2 つ（ADDRESS_1 に取引がある）。アドレスは参照実装のベクタと同じ
  await page.getByRole('link', { name: 'リスト' }).click();
  const addrs = await page.locator('.addr').allInnerTexts();
  expect(addrs.map((a) => a.replace(/\s+/gu, ''))).toEqual([ADDRESS_0, ADDRESS_1]);

  // 生成・書き出しはブラウザ文脈では到達できない
  await page.goto('/#/export');
  await expect(page.getByRole('heading', { name: 'エクスポート' })).toHaveCount(0);

  // 送金: 見積もり → 確認 → 送信
  await page.getByRole('link', { name: '送金' }).click();
  await page.getByLabel('送信先アドレス').fill(ADDRESS_1);
  await page.getByLabel('送信量').fill('0.5');
  await expect(page.getByRole('button', { name: '送信', exact: true })).toBeDisabled(); // 「送信内容の確認」が出るまで押せない
  await page.getByRole('button', { name: '内容を確認する' }).click();
  await expect(page.getByText('トランザクション手数料: 0.00022600 MONA')).toBeVisible();
  await expect(page.getByRole('button', { name: '送信', exact: true })).toBeEnabled();
  await page.getByLabel('送信量').fill('0.6'); // 内容を変えると見積もりが消え、また押せなくなる
  await expect(page.getByRole('button', { name: '送信', exact: true })).toBeDisabled();
  await page.getByLabel('送信量').fill('0.5');
  await page.getByRole('button', { name: '内容を確認する' }).click();
  await expect(page.getByText('トランザクション手数料: 0.00022600 MONA')).toBeVisible();
  await expect(page.getByText('送信後このアドレスに 0.73434189 MONA が残ります。')).toBeVisible(); // 1.23456789 - 0.5 - 0.000226
  await page.getByRole('button', { name: '送信', exact: true }).click();
  await expect(page.getByText('送信しました。')).toBeVisible();
  expect(broadcast).toHaveLength(1);
});

test('サイトから開く入口（/connect/）: 案内だけで、作成・書き出しには進めない', async ({ browser }) => {
  const { page } = await newContext(browser, 'browser');
  await page.goto('/connect/');
  await expect(page.getByText('ここはサイトから開く入口です')).toBeVisible();
  await page.goto('/connect/#/create');
  await expect(page.getByText('ここはサイトから開く入口です')).toBeVisible();
  await expect(page.getByRole('button', { name: '生成する' })).toHaveCount(0);
});

test('復元: 候補から登録する。語が足りないうちは復元できず、チェックサムが合わなければ「すべて消す」が出る', async ({ browser }) => {
  const { page } = await newContext(browser, 'browser');
  await page.goto('/');
  await acceptTerms(page);
  await page.getByRole('button', { name: 'シードまたは秘密鍵で復元する' }).click();
  // BIP39（english）。1 文字では候補が出ない。2 文字以上で、前方一致が 6 つ以下のとき出る
  await page.locator('input.word-input').fill('a');
  await expect(page.locator('button.cand')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '復元する' })).toHaveCount(0);
  for (let i = 0; i < 11; i++) await pickWord(page, 'abandon');
  await expect(page.locator('input[type=password]')).toHaveCount(0); // パスワード欄は、正しい語数・チェックサムになるまで出ない
  await pickWord(page, 'abandon'); // 12 語目が合わない（正しいのは about）
  await expect(page.getByText('正しいシードフレーズではありません')).toBeVisible();
  await expect(page.getByRole('button', { name: 'すべて消す' })).toBeVisible();
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  await page.getByRole('button', { name: '1 つ戻す' }).click();
  await pickWord(page, 'about');
  await expect(page.locator('input[type=password]')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'すべて消す' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '復元する' })).toBeVisible();
});

test('復元: 候補が 1 つのとき Enter で登録できる', async ({ browser }) => {
  const { page } = await newContext(browser, 'browser');
  await page.goto('/');
  await acceptTerms(page);
  await page.getByRole('button', { name: 'シードまたは秘密鍵で復元する' }).click();
  const input = page.locator('input.word-input');
  // 候補が複数のうちは Enter で登録されない（abando → abandon の 1 つ）
  await input.fill('ab');
  await expect(page.locator('button.cand')).not.toHaveCount(1);
  await input.press('Enter');
  await expect(page.getByText('登録した単語（0 語）')).toBeVisible();
  await input.fill('abando');
  await expect(page.locator('button.cand')).toHaveCount(1);
  await input.press('Enter');
  await expect(page.getByText('登録した単語（1 語）')).toBeVisible();
});

test('復元: まとめて入力は横幅いっぱいの欄。途中は警告せず、12 語で欄を離れると打ち間違いを指摘し、正しければ次へ進める', async ({ browser }) => {
  const { page } = await newContext(browser, 'browser');
  await page.goto('/');
  await acceptTerms(page);
  await page.getByRole('button', { name: 'シードまたは秘密鍵で復元する' }).click();
  await page.getByLabel('半角空白で区切って入力する').check();
  const area = page.locator('textarea.phrase-input');
  await expect(area).toHaveAttribute('rows', '3');
  const [areaBox, selectBox] = [await area.boundingBox(), await page.locator('select').first().boundingBox()];
  assert.equal(areaBox!.width, selectBox!.width);
  const head = 'abandon '.repeat(10);
  // 11 語: 打ち間違いがあっても、欄を離れても何も指摘しない
  await area.fill(`${head}xyz`);
  await area.blur();
  await expect(page.getByText('11 語', { exact: true })).toBeVisible();
  await expect(page.getByText('単語の一覧にありません')).toHaveCount(0);
  // 12 語: 入力中は指摘せず、欄を離れると指摘する
  await area.fill(`${head}xyz about`);
  await expect(page.getByText('単語の一覧にありません')).toHaveCount(0);
  await area.blur();
  await expect(page.getByText('11 番目「xyz」')).toBeVisible();
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  // チェックサムが合わない 12 語: 警告は出さず、次へも進めない
  await area.fill(`${head}abandon abandon`);
  await area.blur();
  await expect(page.locator('.warn')).toHaveCount(0);
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  // 正しい 12 語
  await area.fill(`${head}abandon\nabout`);
  await expect(page.getByText('シードフレーズを確認できました')).toBeVisible();
  await expect(page.locator('input[type=password]')).toHaveCount(2);
  await expect(page.getByRole('button', { name: '復元する' })).toBeVisible();
  // 1 語ずつへ戻しても、入力を引き継ぐ
  await page.getByLabel('半角空白で区切って入力する').uncheck();
  await expect(page.getByText('登録した単語（12 語）')).toBeVisible();
});

test('アドレスの横に、アドレスから決まる色の丸が付く', async ({ browser }) => {
  const { page } = await newContext(browser, 'app');
  await createWallet(page);
  const color = await page.locator('.addr-block .addr .dot').evaluate((el) => getComputedStyle(el).backgroundColor);
  assert.match(color, /^rgb\(\d+, \d+, \d+\)$/u);
});

test('Mona 送金にはメモ欄が無く、アセット送信にはある。残高画面にアカウント名と枠は無い', async ({ browser }) => {
  const { page } = await newContext(browser, 'app');
  await createWallet(page);
  await expect(page.getByText('Account 1')).toHaveCount(0);
  await expect(page.locator('main .card')).toHaveCount(0);
  await page.getByRole('link', { name: '送金' }).click();
  await expect(page.getByLabel('メモタイプ')).toHaveCount(0);
  await page.getByRole('button', { name: 'アセット送信' }).click();
  await expect(page.getByLabel('メモタイプ')).toBeVisible();
  await page.getByRole('button', { name: 'Mona送金' }).click();
  await expect(page.getByLabel('メモタイプ')).toHaveCount(0);
  await page.getByRole('link', { name: 'リスト' }).click();
  await expect(page.getByRole('button', { name: '変更', exact: true })).toBeVisible();
});

test('導出バグの影響を受けるシードの復元: 橙色の注意が出る', async ({ browser }) => {
  const { page } = await newContext(browser, 'browser');
  await page.goto('/');
  await acceptTerms(page);
  await page.getByRole('button', { name: 'シードまたは秘密鍵で復元する' }).click();
  for (const w of nonCompliant.mnemonic.split(' ')) await pickWord(page, w);
  await page.locator('input[type=password]').nth(0).fill(BROWSER_PASSWORD);
  await page.locator('input[type=password]').nth(1).fill(BROWSER_PASSWORD);
  await page.getByRole('button', { name: '復元する' }).click();
  await expect(page.getByRole('heading', { name: '注意: 導出の互換性' })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.caution')).toHaveCount(2); // 橙色の見出しと、引っ越しの案内
  await expect(page.locator('.caution').first()).toHaveCSS('color', 'rgb(217, 100, 10)');
});

test('テストネットへ切り替えたアプリは、メインネットのシードから導出できる（導出パスが違うのでアドレスは別）', async ({ browser }) => {
  const { page } = await newContext(browser, 'app');
  const mainAddress = await createWallet(page);
  expect(mainAddress).toMatch(/^M/u);
  await page.evaluate(() => localStorage.setItem('pseudo-mpurse/network', 'testnet'));
  await page.goto('/app/');
  await page.getByRole('button', { name: 'メインネットのシードから導出する' }).click();
  await page.locator('input[type=password]').fill(PASSWORD);
  await page.getByRole('button', { name: '導出する' }).click();
  await expect(page.locator('.addr-block .addr')).toBeVisible({ timeout: 30_000 });
  const testAddress = (await page.locator('.addr').first().innerText()).replace(/\s+/gu, '');
  expect(testAddress).toMatch(/^[mn]/u);
  // メインネットへ戻すと、元の Vault のまま（上書きされていない）
  await page.evaluate(() => localStorage.setItem('pseudo-mpurse/network', 'mainnet'));
  await page.goto('/app/');
  await page.locator('input[type=password]').fill(PASSWORD);
  await page.locator('#unlock-btn').click();
  await expect(page.locator('.addr-block .addr')).toBeVisible();
  expect((await page.locator('.addr').first().innerText()).replace(/\s+/gu, '')).toBe(mainAddress);
});

test('復元: シードフレーズ・WIF のどちらの画面にも QR リーダーの起動ボタンがある。カメラが使えなければ案内が出る', async ({ browser }) => {
  const { page } = await newContext(browser, 'browser');
  await page.goto('/');
  await acceptTerms(page);
  await page.getByRole('button', { name: 'シードまたは秘密鍵で復元する' }).click();
  for (const tab of ['シードフレーズ', '秘密鍵（WIF）']) {
    await page.getByRole('button', { name: tab, exact: true }).click();
    await page.getByRole('button', { name: 'QR を読み取る' }).click();
    await expect(page.getByText('カメラを使えません')).toBeVisible();
    await page.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(page.locator('.scanner')).toHaveCount(0);
  }
});

test('捕まえなかった例外: 相談の案内を出す（どこにも送らない）。鍵のような文字列は伏せる', async ({ browser }) => {
  const { page } = await newContext(browser, 'browser');
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await page.goto('/');
  await acceptTerms(page);
  await expect(page.getByRole('heading', { name: 'ウォレットを用意する' })).toBeVisible();
  const before = requests.length;
  // newContext は pageerror で試験を失敗させるので、この試験だけ外す（例外を起こすのが目的）
  page.removeAllListeners('pageerror');
  await page.evaluate(() => setTimeout(() => { throw new Error(`boom ${'K'.repeat(52)}`); }));
  await expect(page.getByText('予期しないエラーが起きました', { exact: false })).toBeVisible();
  await page.getByText('解決しないときは（運営者への相談）').click();
  const report = page.locator('.uncaught pre');
  await expect(report).toContainText('context: browser / network: mainnet');
  await expect(report).toContainText('error: uncaught: Error: boom […]');
  await expect(report).not.toContainText('KKKK');
  await expect(page.getByRole('link', { name: 'GitHub で相談する（Issues）' })).toHaveAttribute('href', 'https://github.com/namuyan/pseudo-mpurse/issues');
  expect(requests.length).toBe(before); // 送信しない
  await page.locator('.uncaught').getByRole('button', { name: '閉じる' }).click();
  await expect(page.locator('.uncaught')).toHaveCount(0);
});

test('利用の同意: マスコットと標語が出て、詳細を開いて戻れる', async ({ browser }) => {
  const { page } = await newContext(browser, 'browser');
  await page.goto('/');
  // 画像が実際に読み込めること（CSP・パス）
  await expect.poll(() => page.getByRole('img', { name: 'Monakeys' }).evaluate((e) => (e as HTMLImageElement).naturalWidth)).toBe(192);
  await expect(page.getByText('“Don’t trust, verify.”')).toBeVisible();
  await page.getByRole('button', { name: '詳細' }).click();
  await expect(page.getByRole('heading', { name: 'ご利用にあたって（詳細）' })).toBeVisible();
  await expect(page.locator('main section')).toHaveCount(7);
  await page.getByRole('button', { name: '戻る', exact: true }).click();
  await acceptTerms(page);
  await expect(page.getByRole('heading', { name: 'ウォレットを用意する' })).toBeVisible();
});

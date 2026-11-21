import { expect, test } from '@playwright/test';
import { acceptTerms, ADDRESS_0, ADDRESS_1, BROWSER_PASSWORD, createWallet, newContext, PASSWORD, wallet } from './helpers.ts';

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
  await expect(page.locator('main strong', { hasText: 'Account 1' })).toBeVisible();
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

  // 直接 URL で生成・書き出しの画面へ行こうとしても、入口に戻る
  await page.goto('/#/create');
  await expect(page.getByRole('heading', { name: 'ウォレットを用意する' })).toBeVisible();

  await page.getByRole('button', { name: 'シードまたは秘密鍵で復元する' }).click();
  await page.locator('select').selectOption('Electrum1');
  await page.locator('textarea').fill(wallet.mnemonic);
  await page.locator('input[type=password]').nth(0).fill(BROWSER_PASSWORD);
  await page.locator('input[type=password]').nth(1).fill(BROWSER_PASSWORD);
  await page.getByRole('button', { name: '復元する' }).click();
  await expect(page.locator('main strong', { hasText: 'Account 1' })).toBeVisible({ timeout: 30_000 });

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

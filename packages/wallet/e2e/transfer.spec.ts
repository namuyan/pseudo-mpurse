import { expect, test, type Page } from '@playwright/test';
import { acceptTerms, BROWSER_PASSWORD, createWallet, newContext, PASSWORD } from './helpers.ts';

const clipboard = async (page: Page): Promise<string> => {
  await page.bringToFront();
  return page.evaluate(() => navigator.clipboard.readText());
};
const setClipboard = async (page: Page, text: string): Promise<void> => {
  await page.bringToFront();
  await page.evaluate((t) => navigator.clipboard.writeText(t), text);
};

test('転送の往復: アプリ → ブラウザ（別のストレージ）。同じアドレスが取り込まれる', async ({ browser }) => {
  const app = await newContext(browser, 'app');
  const web = await newContext(browser, 'browser');
  const address = await createWallet(app.page);

  // ブラウザ: 要求を作ってコピーし、確認コードを覚える
  await web.page.goto('/');
  await acceptTerms(web.page);
  await web.page.getByRole('button', { name: 'アプリから取り込む' }).click();
  await web.page.getByRole('button', { name: '要求を作る' }).click();
  const code = (await web.page.locator('.code').innerText()).trim();
  expect(code).toMatch(/^[1-9A-HJ-NP-Za-km-z]{4}-[1-9A-HJ-NP-Za-km-z]{4}$/u);
  await expect(web.page.getByText('この文字列を覚えてください')).toBeVisible();
  // 「要求をコピー」は、確認コードと注意書きの後ろ。応答の貼り付けとは区切り線で分ける
  const copy = web.page.getByRole('button', { name: '要求をコピー' });
  const warnBox = await web.page.getByText('この文字列を覚えてください').boundingBox();
  const copyBox = await copy.boundingBox();
  expect(copyBox!.y).toBeGreaterThan(warnBox!.y);
  await expect(web.page.locator('hr.divider')).toBeVisible();
  await copy.click();
  const request = await clipboard(web.page);

  // アプリ: 残高の画面の「ブラウザへ転送」。アカウントを選び、パスワードを入力して、要求を貼り付ける
  await app.page.getByRole('button', { name: 'ブラウザへ転送' }).click();
  await app.page.locator('input[type=password]').fill(PASSWORD);
  await setClipboard(app.page, request);
  await app.page.getByRole('button', { name: '要求を貼り付け' }).click();
  // 4 択のうち、ブラウザに出ていたコードを選ぶ
  await expect(app.page.locator('.choices button')).toHaveCount(4);
  await app.page.getByRole('button', { name: code, exact: true }).click();
  await expect(app.page.getByText('コピーしました。ブラウザに戻って貼り付けてください。')).toBeVisible();
  const response = await clipboard(app.page);

  // ブラウザ: 応答を貼り付け → 取り込み（ブラウザ側のパスワードを設定）
  await setClipboard(web.page, response);
  await web.page.getByRole('button', { name: '応答を貼り付け' }).click();
  await expect(web.page.getByText('次のアカウントを取り込みます')).toBeVisible();
  await web.page.locator('input[type=password]').nth(0).fill(BROWSER_PASSWORD);
  await web.page.locator('input[type=password]').nth(1).fill(BROWSER_PASSWORD);
  await web.page.getByRole('button', { name: '取り込む' }).click();
  await expect(web.page.locator('.addr-block .addr')).toBeVisible({ timeout: 30_000 });
  expect((await web.page.locator('.addr').first().innerText()).replace(/\s+/gu, '')).toBe(address);
});

test('転送: 確認コードを間違えると、バンドルは作られず、やり直しになる', async ({ browser }) => {
  const app = await newContext(browser, 'app');
  const web = await newContext(browser, 'browser');
  await createWallet(app.page);
  await web.page.goto('/');
  await acceptTerms(web.page);
  await web.page.getByRole('button', { name: 'アプリから取り込む' }).click();
  await web.page.getByRole('button', { name: '要求を作る' }).click();
  const code = (await web.page.locator('.code').innerText()).trim();
  await web.page.getByRole('button', { name: '要求をコピー' }).click();
  const request = await clipboard(web.page);

  await app.page.getByRole('button', { name: 'ブラウザへ転送' }).click();
  await app.page.locator('input[type=password]').fill(PASSWORD);
  await setClipboard(app.page, request);
  await app.page.getByRole('button', { name: '要求を貼り付け' }).click();
  const wrong = app.page.locator('.choices button').filter({ hasNotText: code }).first();
  await setClipboard(app.page, 'unchanged');
  await wrong.click();
  await expect(app.page.getByText('確認コードが一致しませんでした')).toBeVisible();
  expect(await clipboard(app.page)).toBe('unchanged'); // バンドルをコピーしていない
});

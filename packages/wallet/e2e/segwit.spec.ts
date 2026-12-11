// segwit（P2WPKH）のアカウント（06 章 2.6）。既定では選択肢が無く、設定で有効にすると追加できる。
import { expect, test } from '@playwright/test';
import { createWallet, newContext, PASSWORD } from './helpers.ts';

test('SegWit: 既定は従来だけ。設定で有効にすると追加でき、印と mona1 のアドレス、受け取りの注意が出る', async ({ browser }) => {
  const { page } = await newContext(browser, 'app');
  await createWallet(page);

  // 既定（オフ）: 追加の画面に種類の選択肢が無い
  await page.getByRole('link', { name: '設定' }).click();
  await page.getByRole('button', { name: 'アカウント', exact: true }).click();
  await page.getByRole('button', { name: '新しいアカウントを追加' }).click();
  await expect(page.getByText('アドレスの種類')).toHaveCount(0);
  await page.getByRole('button', { name: '戻る' }).click();

  // 設定で有効にする
  await page.getByRole('link', { name: '設定' }).click();
  const toggle = page.getByLabel('SegWit（mona1…）のアカウントを作れるようにする');
  await expect(toggle).not.toBeChecked();
  await toggle.check();

  // 追加: SegWit を選ぶと注意が出て、印の付いたアカウントができる
  await page.getByRole('button', { name: 'アカウント', exact: true }).click();
  await page.getByRole('button', { name: '新しいアカウントを追加' }).click();
  await page.getByLabel('SegWit（mona1…）').check();
  await expect(page.getByText('同じシードや秘密鍵でも')).toBeVisible();
  await page.locator('input[type=password]').fill(PASSWORD);
  await page.getByRole('button', { name: '保存' }).click();
  const card = page.locator('.card').filter({ hasText: 'SegWit 1' });
  await expect(card.locator('.badge')).toHaveText('SegWit');
  await expect(card.locator('.addr')).toContainText('mona1q');

  // 選んで受け取る: mona1 のアドレス、BIP84 のパス、注意
  await card.getByRole('button', { name: '選択' }).click();
  await page.getByRole('link', { name: '残高' }).click();
  await page.getByRole('button', { name: '受け取る' }).click();
  await expect(page.locator('.addr').first()).toContainText('mona1q');
  await expect(page.getByText("m/84'/22'/0'/0/0")).toBeVisible();
  await expect(page.getByText('SegWit（mona1…）のアドレスです')).toBeVisible();
});

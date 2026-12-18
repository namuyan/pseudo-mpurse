// monapablock が v9 との照合で台帳の API を止めているとき（HTTP 503 と v9_guard）: MONA の残高と送金だけは使える。
import { expect, test } from '@playwright/test';
import { ADDRESS_1, createWallet, newContext } from './helpers.ts';

test('照合で台帳の API が止まっている: MONA の残高を出し、アセットの代わりに案内を出す。MONA は送れる', async ({ browser }) => {
  const broadcast: string[] = [];
  const calls: string[] = [];
  const { page } = await newContext(browser, 'app', { ledgerStopped: true, broadcast, calls });
  await createWallet(page);
  await expect(page.locator('.mona-balance')).toHaveText('1.23456789 Mona');
  await expect(page.getByText('Monaparty の API が一時停止しています')).toBeVisible();
  await expect(page.locator('.balance')).toHaveCount(0); // XMP・アセットは分からないので出さない
  await expect(page.getByText('アセットはありません')).toHaveCount(0);

  await page.getByRole('link', { name: '送金' }).click();
  await page.getByLabel('送信先アドレス').fill(ADDRESS_1);
  await page.getByLabel('送信量').fill('0.5');
  await page.getByRole('button', { name: '内容を確認する' }).click();
  await expect(page.getByText('トランザクション手数料: 0.00022600 MONA')).toBeVisible();
  await page.getByRole('button', { name: '送信', exact: true }).click();
  await expect(page.getByText('送信しました。')).toBeVisible();
  expect(broadcast).toHaveLength(1);
  expect(calls).toContain('v2:addresses/compose/send');
});

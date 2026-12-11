// Taproot（P2TR）の宛先（15 章 6）: 有効化の前（mainnet の今）は、サーバーに頼む前に理由を出して止める。
import { expect, test } from '@playwright/test';
import { createWallet, newContext } from './helpers.ts';

const TR = 'mona1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqll5kut';

test('Taproot: mona1p… は読めるが、有効化の前は送れない理由を出す（compose は呼ばない）', async ({ browser }) => {
  const calls: string[] = [];
  const { page } = await newContext(browser, 'app', { calls });
  await createWallet(page);
  await page.getByRole('link', { name: '送金' }).click();
  await page.getByLabel('送信先アドレス').fill(TR);
  await page.getByLabel('送信量').fill('0.1');
  await page.getByRole('button', { name: '内容を確認する' }).click();
  await expect(page.getByText('Taproot のアドレス（mona1p…）には、まだ送れません')).toBeVisible();
  await expect(page.getByRole('button', { name: '送信', exact: true })).toBeDisabled();
  expect(calls).toContain('get_chain_block_height');
  expect(calls).not.toContain('v2:addresses/compose/send');
});

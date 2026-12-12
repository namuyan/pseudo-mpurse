// 未承認（mempool）の表示: MONA は get_chain_address_info の unconfirmedBalance、アセットは API v2 の /addresses/mempool の CREDIT・DEBIT。
import { expect, test } from '@playwright/test';
import { createWallet, newContext } from './helpers.ts';

test('残高: 未承認の MONA とアセットの増減を、残高とは別に出す（受取中の新しいアセットも）。増加は承認まで送れない旨', async ({ browser }) => {
  const calls: string[] = [];
  const { page } = await newContext(browser, 'app', {
    calls,
    pending: {
      unconfirmedSat: 10_000_000,
      events: (me) => [
        { tx_hash: 'a'.repeat(64), event: 'DEBIT', params: { address: me, asset: 'XMP', quantity: 50_000_000, asset_info: { divisible: true } } },
        { tx_hash: 'b'.repeat(64), event: 'CREDIT', params: { address: me, asset: 'NEWCARD', quantity: 2, asset_info: { divisible: false } } },
        { tx_hash: 'c'.repeat(64), event: 'CREDIT', params: { address: `${me}x`, asset: 'XMP', quantity: 1 } }, // 別のアドレス（部分一致）
      ],
    },
  });
  await createWallet(page);
  await expect(page.locator('.mona-balance')).toHaveText('1.23456789 Mona');
  await expect(page.getByText('未承認 +0.10000000 Mona')).toBeVisible();
  const xmp = page.locator('.balance').filter({ hasText: 'XMP' });
  await expect(xmp).toContainText('2.50000000');
  await expect(xmp.locator('.pending-line')).toHaveText('未承認 -0.50000000');
  const card = page.locator('.balance').filter({ hasText: 'NEWCARD' });
  await expect(card).toContainText('0');
  await expect(card.locator('.pending-line')).toHaveText('未承認 +2');
  await expect(page.getByText('承認される）まで送れません')).toBeVisible();
  expect(calls).toContain('v2:addresses/mempool');
});

test('残高: 未承認が無ければ何も足さない', async ({ browser }) => {
  const { page } = await newContext(browser, 'app');
  await createWallet(page);
  await expect(page.locator('.mona-balance')).toHaveText('1.23456789 Mona');
  await expect(page.locator('.pending-line')).toHaveCount(0);
  await expect(page.getByText('まで送れません')).toHaveCount(0);
});

// 引っ越し（13 章）: 計画の表示 → パスワード → 1 件目を送る。再読み込みしても、保存した取引を送り直して承認を待つ。
import { expect, test } from '@playwright/test';
import { ADDRESS_1, createWallet, newContext, PASSWORD } from './helpers.ts';

test('引っ越し: Mona の全額を送り、再読み込みの後は同じ取引を送り直して承認を待つ。ホームに案内が出る。中止できる', async ({ browser }) => {
  const broadcast: string[] = [];
  const calls: string[] = [];
  const { page } = await newContext(browser, 'app', { broadcast, calls });
  await createWallet(page);
  await page.getByRole('link', { name: '設定' }).click();
  await page.getByRole('button', { name: '引っ越し（Sweep）' }).click();
  // 画面が切り替わるのを待つ（設定画面にも input.mono（API の URL）があり、先に入力すると送り先が空のままになる）
  await expect(page.getByRole('heading', { name: '引っ越し（Sweep）' })).toBeVisible();
  // 送り先: このウォレットにアカウントは 1 つなので「他のアドレス」
  const destination = page.locator('input.mono').first();
  await destination.fill(ADDRESS_1);
  await expect(destination).toHaveValue(ADDRESS_1);
  await expect(page.getByRole('button', { name: '移すものを確かめる' })).toBeDisabled(); // 自分の管理の確認が無い
  await page.getByText('このアドレスは自分が管理しています').click();
  await page.getByRole('button', { name: '移すものを確かめる' }).click();
  await expect(page.getByText('Mona の全額を送る')).toBeVisible();
  await expect(page.getByText(/取引 1 件。/u)).toBeVisible();
  await page.locator('input[type=password]').fill(PASSWORD);
  await page.getByRole('button', { name: '引っ越しを始める' }).click();
  await expect(page.getByText(/送りました: Mona の全額を送る/u)).toBeVisible({ timeout: 30_000 });
  expect(broadcast).toHaveLength(1);
  await expect(page.getByText('4000000 ブロックから開始し、現在 4000000 ブロック（+0 経過）です。')).toBeVisible();
  expect(calls).toContain('v2:addresses/balances');

  await page.reload();
  await page.locator('input[type=password]').fill(PASSWORD);
  await page.locator('#unlock-btn').click();
  // 開いていた画面（引っ越し）に戻り、保存した取引を送り直して承認を待つ
  await expect(page.getByText(/承認を待っています: Mona の全額を送る/u)).toBeVisible({ timeout: 30_000 });
  expect(calls).toContain('get_chain_txns_status');
  expect(broadcast).toHaveLength(2);
  expect(broadcast[1]).toBe(broadcast[0]); // 同じ取引を送り直す（作り直さない）
  // ホームに案内が出て、そこから戻れる
  await page.getByRole('link', { name: '残高' }).click();
  await expect(page.getByText('引っ越しの途中です。')).toBeVisible();
  await page.getByRole('button', { name: '続ける' }).click();
  // 中止すると、ホームの案内は消える
  await page.getByRole('button', { name: '引っ越しを中止する' }).click();
  await page.getByRole('button', { name: '引っ越しを中止する' }).click();
  await page.getByRole('link', { name: '残高' }).click();
  await expect(page.getByText('引っ越しの途中です。')).toHaveCount(0);
});

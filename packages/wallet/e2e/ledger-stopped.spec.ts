// monapablock が v9 との照合で台帳の API を止めているとき（HTTP 503 と v9_guard）: MONA の残高・送金・履歴だけは使える。
import { expect, test } from '@playwright/test';
import { ADDRESS_1, createWallet, newContext } from './helpers.ts';

const STOPPED = 'Monaparty のサーバーが、データの確認のため一時停止しています';

test('照合で台帳の API が止まっている: MONA の残高を出し、アセットの代わりに案内を出す。MONA は送れる', async ({ browser }) => {
  const broadcast: string[] = [];
  const calls: string[] = [];
  const { page } = await newContext(browser, 'app', { ledgerStopped: true, broadcast, calls });
  await createWallet(page);
  await expect(page.locator('.mona-balance')).toHaveText('1.23456789 Mona');
  await expect(page.getByText(STOPPED)).toBeVisible();
  await expect(page.locator('.balance')).toHaveCount(0); // XMP・アセットは分からないので出さない
  await expect(page.getByText('アセットはありません')).toHaveCount(0);

  await page.getByRole('link', { name: '送金' }).click();
  // アセット送信のタブは「送れるアセットがありません」ではなく、止まっていることを知らせる
  await page.getByRole('button', { name: 'アセット送信' }).click();
  await expect(page.getByText('いまはアセットを送れません')).toBeVisible();
  await expect(page.getByText('送れるアセットがありません')).toHaveCount(0);

  await page.getByRole('button', { name: 'Mona送金' }).click();
  await page.getByLabel('送信先アドレス').fill(ADDRESS_1);
  await page.getByLabel('送信量').fill('0.5');
  await page.getByRole('button', { name: '内容を確認する' }).click();
  await expect(page.getByText('トランザクション手数料: 0.00022600 MONA')).toBeVisible();
  await page.getByRole('button', { name: '送信', exact: true }).click();
  await expect(page.getByText('送信しました。')).toBeVisible();
  expect(broadcast).toHaveLength(1);
  expect(calls).toContain('v2:addresses/compose/send');
});

const id = (c: string): string => c.repeat(64);
const [T_MP, T_OUT] = [id('c'), id('a')];
const esVin = (address: string) => ({ is_coinbase: false, prevout: { scriptpubkey_address: address, value: 1 } });
const esOut = (sat: number, address: string) => ({ scriptpubkey_type: 'p2pkh', scriptpubkey_address: address, value: sat });
const esData = () => ({ scriptpubkey_type: 'op_return', value: 0 });
const esTx = (txid: string, vin: unknown[], vout: unknown[], blockTime: number) => ({ txid, vin, vout, status: { confirmed: true, block_height: 100, block_time: blockTime } });

test('照合で台帳の API が止まっている: 履歴は MONA の取引だけを出し（MP の取引は「その他」）、案内を出す。途中の結果は保存しない', async ({ browser }) => {
  const { page } = await newContext(browser, 'app', {
    ledgerStopped: true,
    esplora: (me) => [
      esTx(T_MP, [esVin(me)], [esData(), esOut(10_000_000, me)], 1795250000), // MP の送金（宛先はデータの中）
      esTx(T_OUT, [esVin(me)], [esOut(10_000_000, ADDRESS_1), esOut(20_000_000, me)], 1795240176),
    ],
  });
  await createWallet(page);
  await page.getByRole('link', { name: '履歴' }).click();
  const cards = page.locator('.card.history');
  await expect(cards).toHaveCount(2);
  await expect(page.getByText('いまは MONA の取引だけを表示しています')).toBeVisible();
  await expect(cards.nth(0)).toContainText('その他の取引');
  await expect(cards.nth(1)).toContainText('−0.1 Mona');
  // 保存していないので、画面を開き直すと取り直す（案内も出る）
  await page.getByRole('link', { name: '残高' }).click();
  await page.getByRole('link', { name: '履歴' }).click();
  await expect(page.getByText('いまは MONA の取引だけを表示しています')).toBeVisible();
  expect(await page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('pseudo-mpurse/history-')))).toBe(false);
});

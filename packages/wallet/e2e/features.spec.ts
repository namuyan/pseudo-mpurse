// 受け取り（導出パス・QR）、履歴、送金の QR 読み取り、設定の適用ボタン、転送の案内（08 章）。
import { expect, test } from '@playwright/test';
import { ADDRESS_1, BROWSER_PASSWORD, PASSWORD, acceptTerms, createWallet, fallbackHistory, newContext, pickWord, wallet } from './helpers.ts';

const id = (c: string): string => c.repeat(64);
const [T_OUT, T_IN, T_MP, P_MINE, P_OTHER, T_NEW] = ['a', 'b', 'c', 'd', 'e', 'f'].map(id) as [string, string, string, string, string, string];
const out = (n: number, value: number, address: string) => ({ n, value, scriptPubKey: { type: 'pubkeyhash', addresses: [address] } });
const tx = (prev: string, vout: unknown[], blocktime?: number) => ({ vin: [{ txid: prev, vout: 0 }], vout, ...(blocktime === undefined ? {} : { blocktime }) });

test('受け取る: アドレス、導出パス（灰色）、QR コード、コピーの順', async ({ browser }) => {
  const { page } = await newContext(browser, 'app');
  const address = await createWallet(page);
  await page.getByRole('button', { name: '受け取る' }).click();
  await expect(page.locator('main .addr')).toContainText(address.slice(0, 6));
  await expect(page.getByText(/^導出パス: m\/(0|44)'\//u)).toBeVisible();
  await expect(page.locator('svg.qr')).toBeVisible();
  await expect(page.locator('svg.qr path')).toHaveAttribute('d', /^M/u);
  await expect(page.getByRole('button', { name: 'クリップボードにコピーする' })).toBeVisible();
});

test('受け取る: 請求書（既定は閉じてアドレスだけ）。アセット・数量の QR、不正な入力、1 件の保存と復元', async ({ browser }) => {
  const { page } = await newContext(browser, 'app');
  const address = await createWallet(page);
  await page.getByRole('button', { name: '受け取る' }).click();
  await expect(page.getByText('アセット（空欄は Mona）')).toHaveCount(0);
  await page.getByText('請求書にする').click();
  await page.locator('main input.mono').nth(0).fill('nname');
  await expect(page.getByText('アセット名の形が正しくありません')).toBeVisible();
  await expect(page.getByRole('button', { name: '請求書の QR を作る' })).toBeDisabled();
  await page.locator('main input.mono').nth(0).fill('NNAME.SPACE');
  await page.locator('main input.mono').nth(1).fill('1.5');
  await page.getByRole('button', { name: '請求書の QR を作る' }).click();
  await expect(page.getByText(`monacoin:${address}?amount=1.5&asset=NNAME.SPACE`)).toBeVisible();
  await expect(page.getByRole('img', { name: '請求書の QR コード' }).or(page.locator('svg.qr'))).toBeVisible();
  // 開き直すと空。「以前の請求書を復元する」で同じ QR
  await page.reload();
  await page.locator('input[type=password]').fill(PASSWORD);
  await page.locator('#unlock-btn').click();
  await page.getByText('請求書にする').click();
  await expect(page.locator('main input.mono').nth(0)).toHaveValue('');
  await page.getByRole('button', { name: '以前の請求書を復元する' }).click();
  await expect(page.getByText(`monacoin:${address}?amount=1.5&asset=NNAME.SPACE`)).toBeVisible();
  await expect(page.locator('main input.mono').nth(0)).toHaveValue('NNAME.SPACE');
});

test('履歴: 送金・受取・MP の送金（複数）。相手のアドレス、数量、時刻、未承認', async ({ browser }) => {
  const { page } = await newContext(browser, 'app', {
    v1: true, // 従来の経路（esplora の無い履歴）は API v1 だけ
    history: (me) => ({
      txids: [T_MP, T_IN, T_OUT],
      txs: {
        [T_OUT]: tx(P_MINE, [out(0, 0.1, ADDRESS_1), out(1, 0.2, me)], 1795240176),
        [T_IN]: tx(P_OTHER, [out(0, 0.5, me)], 1795250000),
        [T_MP]: tx(P_MINE, [out(0, 0.00000546, ADDRESS_1), out(1, 0.1, me)]), // 未承認
        [P_MINE]: tx(P_MINE, [out(0, 1, me)], 1),
        [P_OTHER]: tx(P_OTHER, [out(0, 1, ADDRESS_1)], 1),
      },
      mempool: [T_MP], // 実 API は、承認済みの取引でも blocktime を返さない。未承認と分かるのは mempool にあるものだけ
      sends: [
        { status: 'valid', tx_hash: T_MP, source: me, destination: ADDRESS_1, asset: 'XMP', quantity: 1_000_000 },
        { status: 'valid', tx_hash: T_MP, source: me, destination: ADDRESS_1, asset: 'FOO', quantity: 3 },
      ],
    }),
  });
  await createWallet(page);
  await page.getByRole('link', { name: '履歴' }).click();
  await fallbackHistory(page); // esplora が落ちている（モックの既定）
  const cards = page.locator('.card.history');
  await expect(cards).toHaveCount(3);
  // 新しい順: 未承認の MP 送金（2 行）、受取、送金
  await expect(cards.nth(0)).toContainText('送金');
  await expect(cards.nth(0)).toContainText('未承認');
  await expect(cards.nth(0)).toContainText('−0.01 XMP');
  await expect(cards.nth(0)).toContainText('−3 FOO');
  await expect(cards.nth(1)).toContainText('受取');
  await expect(cards.nth(1)).toContainText('+0.5 Mona');
  await expect(cards.nth(2)).toContainText('−0.1 Mona');
  await expect(cards.nth(2)).toContainText(ADDRESS_1.slice(0, 6));
  await expect(cards.nth(2).locator('.dot')).toBeVisible(); // 相手の色の丸
  // エクスプローラーは 2 件（MP 用・MONA 用）
  await expect(cards.nth(2).getByRole('link', { name: 'mpchain.info' })).toHaveAttribute('href', /^https:\/\/mpchain\.info\/tx\//u);
  await expect(cards.nth(2).getByRole('link', { name: 'esplora.electrum-mona.org' })).toHaveAttribute('href', /^https:\/\/esplora\.electrum-mona\.org\/tx\//u);
});

test('履歴: 保存する。開き直しても取得しない。「更新する」を押したときだけ取得する。承認済みを「未承認」と表示しない', async ({ browser }) => {
  const calls: string[] = [];
  const { page } = await newContext(browser, 'app', {
    v1: true, // 従来の経路（esplora の無い履歴）は API v1 だけ
    calls,
    history: (me) => ({
      txids: [T_IN],
      txs: { [T_IN]: tx(P_OTHER, [out(0, 0.5, me)]), [P_OTHER]: tx(P_OTHER, [out(0, 1, ADDRESS_1)], 1) }, // blocktime なし（実 API と同じ）
      sends: [],
    }),
  });
  await createWallet(page);
  const fetched = () => calls.filter((c) => c === 'cp:getrawtransaction_batch').length;
  await page.getByRole('link', { name: '履歴' }).click();
  await fallbackHistory(page);
  await expect(page.locator('.card.history')).toHaveCount(1);
  await expect(page.locator('.card.history')).not.toContainText('未承認');
  await expect(page.locator('.card.history')).toContainText('日時不明');
  const first = fetched();
  expect(first).toBeGreaterThan(0);
  await page.getByRole('link', { name: '残高' }).click();
  await page.getByRole('link', { name: '履歴' }).click();
  await expect(page.locator('.card.history')).toHaveCount(1);
  expect(fetched()).toBe(first); // 保存したものを出す
  await page.getByRole('button', { name: '更新する' }).click();
  await fallbackHistory(page);
  await expect.poll(fetched).toBeGreaterThan(first);
});

test('履歴: MONA だけの取引の時刻は search_raw_transactions の blocktime から出す。blocktime の無い取引は未承認', async ({ browser }) => {
  const { page } = await newContext(browser, 'app', {
    v1: true, // 従来の経路（esplora の無い履歴）は API v1 だけ
    history: (me) => ({
      txids: [T_IN],
      txs: { [T_IN]: tx(P_OTHER, [out(0, 0.5, me)]), [T_NEW]: tx(P_OTHER, [out(0, 0.25, me)]), [P_OTHER]: tx(P_OTHER, [out(0, 1, ADDRESS_1)], 1) },
      sends: [],
      // 古い順。T_NEW は未承認（blocktime・confirmations なし）で、last_txns には無い
      search: [
        { txid: T_IN, ...tx(P_OTHER, [out(0, 0.5, me)]), blocktime: 1795240176, confirmations: 20 },
        { txid: T_NEW, ...tx(P_OTHER, [out(0, 0.25, me)]) },
      ],
    }),
  });
  await createWallet(page);
  await page.getByRole('link', { name: '履歴' }).click();
  await fallbackHistory(page);
  const cards = page.locator('.card.history');
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText('未承認'); // 先頭
  await expect(cards.nth(1)).not.toContainText('未承認');
  await expect(cards.nth(1)).not.toContainText('日時不明');
  await expect(cards.nth(1)).toContainText('2026');
});

const esVin = (address: string) => ({ is_coinbase: false, prevout: { scriptpubkey_address: address, value: 1 } });
const esOut = (sat: number, address: string) => ({ scriptpubkey_type: 'p2pkh', scriptpubkey_address: address, value: sat });
const esTx = (txid: string, vin: unknown[], vout: unknown[], blockTime?: number) => ({
  txid,
  vin,
  vout,
  status: blockTime === undefined ? { confirmed: false } : { confirmed: true, block_height: 100, block_time: blockTime },
});

test('履歴（esplora）: MONA は esplora、アセットは Counterblock。警告は出ず、重い取得をしない', async ({ browser }) => {
  const calls: string[] = [];
  const { page } = await newContext(browser, 'app', {
    calls,
    esplora: (me) => [
      esTx(T_NEW, [esVin(ADDRESS_1)], [esOut(25_000_000, me)]), // 未承認の受取
      esTx(T_MP, [esVin(me)], [esOut(546, ADDRESS_1), esOut(10_000_000, me)], 1795250000), // MP の送金
      esTx(T_OUT, [esVin(me)], [esOut(10_000_000, ADDRESS_1), esOut(20_000_000, me)], 1795240176),
    ],
    history: () => ({ txids: [], txs: {}, sends: [{ status: 'valid', tx_hash: T_MP, source: ADDRESS_1, destination: ADDRESS_1, asset: 'XMP', quantity: 1_000_000, block_index: 1 }] }),
  });
  await createWallet(page);
  await page.getByRole('link', { name: '履歴' }).click();
  const cards = page.locator('.card.history');
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(0)).toContainText('未承認');
  await expect(cards.nth(0)).toContainText('+0.25 Mona');
  await expect(cards.nth(1)).toContainText('XMP');
  await expect(cards.nth(2)).toContainText('−0.1 Mona');
  await expect(cards.nth(2)).toContainText('2026');
  await expect(page.getByRole('button', { name: '別の方法で取得する' })).toHaveCount(0);
  expect(calls).toContain('esplora');
  for (const heavy of ['cp:search_raw_transactions', 'cp:getrawtransaction_batch']) expect(calls).not.toContain(heavy);
});

test('履歴（esplora が落ちている。API v2）: 停止の可能性を知らせるだけで、別の方法（API v1 の経路）は出さない', async ({ browser }) => {
  const { page } = await newContext(browser, 'app', { history: () => ({ txids: [], txs: {}, sends: [] }) });
  await createWallet(page);
  await page.getByRole('link', { name: '履歴' }).click();
  await expect(page.getByText('設定で esplora の URL を変えてください')).toBeVisible();
  await expect(page.getByRole('button', { name: '別の方法で取得する' })).toHaveCount(0);
});

test('履歴（esplora が落ちている。API v1）: 警告を出し、利用者が選ぶまで重い取得をしない。「取得しない」で閉じる', async ({ browser }) => {
  const calls: string[] = [];
  const { page } = await newContext(browser, 'app', { v1: true, calls, history: () => ({ txids: [], txs: {}, sends: [] }) });
  await createWallet(page);
  await page.getByRole('link', { name: '履歴' }).click();
  const warning = page.getByRole('alert').filter({ hasText: 'esplora' });
  await expect(warning).toContainText('サーバーが停止している可能性');
  await expect(warning).toContainText('大幅に時間がかかる');
  expect(calls).not.toContain('cp:search_raw_transactions');
  await page.getByRole('button', { name: '取得しない' }).click();
  await expect(warning).toHaveCount(0);
  expect(calls).not.toContain('cp:search_raw_transactions');
});

test('履歴（ブラウザ）: 取得せず、アプリへ案内する', async ({ browser }) => {
  const calls: string[] = [];
  const { page } = await newContext(browser, 'browser', { calls, used: new Set([ADDRESS_1]) });
  await page.goto('/');
  await acceptTerms(page);
  await page.getByRole('button', { name: 'シードまたは秘密鍵で復元する' }).click();
  await page.locator('select').first().selectOption('Electrum1');
  for (const w of wallet.mnemonic.split(' ')) await pickWord(page, w);
  await page.locator('input[type=password]').nth(0).fill(BROWSER_PASSWORD);
  await page.locator('input[type=password]').nth(1).fill(BROWSER_PASSWORD);
  await page.getByRole('button', { name: '復元する' }).click();
  await expect(page.locator('.addr-block .addr')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('link', { name: '履歴' }).click();
  await expect(page.getByText('履歴はアプリでのみ取得できます')).toBeVisible();
  await expect(page.getByRole('link', { name: 'アプリを開く' })).toBeVisible();
  expect(calls.filter((c) => c === 'cp:getrawtransaction_batch')).toHaveLength(0);
});

test('履歴: 取引が無ければ、その旨を出す', async ({ browser }) => {
  const { page } = await newContext(browser, 'app', { esplora: () => [] });
  await createWallet(page);
  await page.getByRole('link', { name: '履歴' }).click();
  await expect(page.getByText('このアドレスの取引はまだありません')).toBeVisible();
});

test('送金: QR リーダーの起動ボタンがある。カメラが使えなければ案内が出る（Mona・アセットの両方）', async ({ browser }) => {
  const { page } = await newContext(browser, 'app');
  await createWallet(page);
  await page.getByRole('link', { name: '送金' }).click();
  for (const tab of ['Mona送金', 'アセット送信']) {
    const button = page.getByRole('tab', { name: tab }).or(page.getByRole('button', { name: tab }));
    await button.first().click();
    await page.getByRole('button', { name: 'QR を読み取る' }).click(); // アイコンのみのボタン（aria-label）。Mona 送金は送信量、アセット送信はアセットの横
    await expect(page.getByText('カメラを使えません')).toBeVisible();
    await page.getByRole('button', { name: 'キャンセル' }).click();
    await expect(page.locator('.scanner')).toHaveCount(0);
  }
});

test('残高: 「ブラウザへ転送」はここにある。設定にはない。設定の「適用する」は、変更があるときだけ押せる', async ({ browser }) => {
  const { page } = await newContext(browser, 'app');
  await createWallet(page);
  await expect(page.getByRole('button', { name: 'メッセージへ署名' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'ブラウザへ転送' })).toBeVisible();
  await page.getByRole('link', { name: '設定' }).click();
  await expect(page.getByRole('button', { name: 'ブラウザへ転送' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '変更はありません' })).toBeDisabled();
  // オートロックは、選んだ時点で保存される（適用ボタンは要らない）。保存したことが表示される
  await page.locator('select').nth(1).selectOption('5');
  await expect(page.getByText('オートロック時間を保存しました')).toBeVisible();
  // 言語を変えたときも、同じ形で「保存しました」と出る（英語にしてから、日本語に戻す）
  await page.locator('select').nth(0).selectOption('en');
  await expect(page.getByText('Language saved')).toBeVisible();
  await page.locator('select').nth(0).selectOption('ja');
  await expect(page.getByText('言語を保存しました')).toBeVisible();
  await expect(page.getByRole('button', { name: '変更はありません' })).toBeDisabled(); // これは、ネットワーク・API の変更の有無
  // Testnet へは、注意を読んで、もう一度押すまで切り替わらない（Q39）
  await page.locator('select').last().selectOption('testnet');
  await expect(page.getByText('Testnet は試験用のネットワークです')).toBeVisible();
  await page.getByRole('button', { name: '適用する' }).click();
  await expect(page.getByRole('button', { name: '理解した上で Testnet に切り替える' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('pseudo-mpurse/network'))).toBeNull();
  await page.locator('select').last().selectOption('mainnet');
  await expect(page.getByRole('button', { name: '変更はありません' })).toBeDisabled();
});

test('設定: esplora の URL を、API の URL と同じように保存・既定に戻せる。不正な URL は保存しない', async ({ browser }) => {
  const { page } = await newContext(browser, 'app');
  await createWallet(page);
  await page.getByRole('link', { name: '設定' }).click();
  const bb = page.getByPlaceholder('https://mb.monachaya.party/esplora');
  await bb.fill('http://example.com/api'); // http は不可
  await page.getByRole('button', { name: '適用する' }).click();
  await expect(page.getByText('API の URL が正しくありません')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('pseudo-mpurse/esplora-mainnet'))).toBeNull();
  await bb.fill('https://es.example.com/api');
  await page.getByRole('button', { name: '適用する' }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('pseudo-mpurse/esplora-mainnet'))).toBe('https://es.example.com/api');
  await page.locator('input[type=password]').fill(PASSWORD); // 読み込み直したので、ロックされている
  await page.getByRole('button', { name: 'ロック解除' }).click();
  await page.getByRole('link', { name: '設定' }).click();
  await page.getByRole('button', { name: '既定に戻す' }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('pseudo-mpurse/esplora-mainnet'))).toBeNull();
});

test('転送（ブラウザ）: 最初の手順が出る。応答の貼り付けは、クリップボードが空・要求のままなら誘導する', async ({ browser }) => {
  const web = await newContext(browser, 'browser');
  await web.page.goto('/');
  await acceptTerms(web.page);
  await web.page.getByRole('button', { name: 'アプリから取り込む' }).click();
  await expect(web.page.getByText('①「要求を作る」を押す')).toBeVisible();
  await web.page.getByRole('button', { name: '要求を作る' }).click();
  // 操作を始めたあとも、手順の説明（枠）は残る
  await expect(web.page.locator('.transfer-steps')).toBeVisible();
  await expect(web.page.getByText('①「要求を作る」を押す')).toBeVisible();
  await expect(web.page.getByText('⑤ ここへ戻り、「応答を貼り付け」を押す')).toBeVisible();
  // クリップボードが空
  await web.page.evaluate(() => navigator.clipboard.writeText(''));
  await web.page.getByRole('button', { name: '応答を貼り付け' }).click();
  await expect(web.page.getByText('クリップボードが空です')).toBeVisible();
  // 「要求をコピー」の直後（クリップボードが要求のまま）
  await web.page.getByRole('button', { name: '要求をコピー' }).click();
  await web.page.getByRole('button', { name: '応答を貼り付け' }).click();
  await expect(web.page.getByText('まだアプリでの操作が終わっていないようです')).toBeVisible();
});

test('転送（ブラウザ）: 要求を作ってから 1 時間以上たって戻ったら、「期限切れ」ではなく最初の手順を示す', async ({ browser }) => {
  const web = await newContext(browser, 'browser');
  await web.page.goto('/');
  await acceptTerms(web.page);
  await web.page.getByRole('button', { name: 'アプリから取り込む' }).click();
  await web.page.getByRole('button', { name: '要求を作る' }).click();
  // ページが破棄されて戻った状態（鍵はメモリだけ）。10 分前 → 期限切れの案内
  await web.page.evaluate(() => localStorage.setItem('pseudo-mpurse/transfer-requested-at', String(Date.now() - 10 * 60_000)));
  await web.page.reload(); // 転送の画面（hash）のまま開き直す
  await expect(web.page.getByText('要求の有効期限が切れました')).toBeVisible();
  // 2 時間前 → 最初の手順
  await web.page.evaluate(() => localStorage.setItem('pseudo-mpurse/transfer-requested-at', String(Date.now() - 2 * 3600_000)));
  await web.page.reload(); // 転送の画面（hash）のまま開き直す
  await expect(web.page.getByText('要求の有効期限が切れました')).toHaveCount(0);
  await expect(web.page.getByText('①「要求を作る」を押す')).toBeVisible();
});

test('API が応答しない: 残高の読み込みが 2 分以上終わらなければ、設定画面のネットワークの欄に赤字で知らせる。応答があれば知らせない', async ({ browser }) => {
  const { page } = await newContext(browser, 'app', { hang: true });
  await page.clock.install();
  await createWallet(page);
  await expect(page.getByRole('status')).toBeVisible(); // 渦巻き
  await expect(page.getByText('残高を取得しています')).toBeVisible(); // 進み具合（止まっているか分かるように）
  await page.clock.fastForward(5_000);
  await expect(page.getByText(/経過 [1-9]\d* 秒 · 通信 0 回完了/u)).toBeVisible(); // 応答が無いので、完了した通信は 0 回のまま
  await page.clock.fastForward(55_000);
  await expect(page).not.toHaveURL(/settings/u); // 1 分では移らない
  await expect(page.getByRole('status')).toBeVisible();
  await page.clock.fastForward(70_000);
  await expect(page).toHaveURL(/#\/?settings/u);
  const notice = page.getByRole('alert').filter({ hasText: 'API のサーバー（Counterblock）がオフラインです' });
  await expect(notice).toBeVisible();
  await expect(notice).toHaveClass(/warn/u);
});

test('API が応答する: 残高が出れば、設定画面にオフラインの表示は出ない', async ({ browser }) => {
  const { page } = await newContext(browser, 'app');
  await page.clock.install();
  await createWallet(page);
  await expect(page.getByText('1.23456789 Mona')).toBeVisible();
  await page.clock.fastForward(130_000);
  await expect(page.getByText('1.23456789 Mona')).toBeVisible(); // 移らない
  await page.getByRole('link', { name: '設定' }).click();
  await expect(page.getByText('Counterblock APIがオフラインです')).toHaveCount(0);
});

// ---- モナカードのサムネイル（アプリの文脈だけ）。画像サーバーはモックで、1×1 の PNG を返す。
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const CARD = { asset: 'A123456789', cid: 'bafybmidtnmp3y34aphf6re5nusrvia7j5rzv7kdfy2ke6kobduzguxokla' };

test('サムネイル: アセットを受け取ると、画像サーバーから取り、縮小して保存し、残高の一覧に出す。次からは取り直さない', async ({ browser }) => {
  const calls: string[] = [];
  const { page } = await newContext(browser, 'app', { calls, card: { ...CARD, image: PNG } });
  await createWallet(page);
  await expect(page.locator('img.thumb')).toHaveCount(1);
  await expect(page.locator('img.thumb')).toHaveAttribute('src', /^data:image\/(webp|jpeg);base64,/u);
  expect(calls.filter((c) => c === 'ipfs')).toHaveLength(1);
  // もう一度ホームを開いても（保存済み）、取り直さずに出る
  await page.getByRole('link', { name: '設定' }).click();
  await page.getByRole('link', { name: '残高' }).click();
  await expect(page.locator('img.thumb')).toHaveCount(1);
  expect(calls.filter((c) => c === 'ipfs')).toHaveLength(1);
});

test('サムネイル: 設定で保存数が分かり、一括の確認と削除ができる。画像サーバーの URL も設定できる', async ({ browser }) => {
  const calls: string[] = [];
  const { page } = await newContext(browser, 'app', { calls, card: { ...CARD, image: PNG } });
  await createWallet(page);
  await expect(page.locator('img.thumb')).toHaveCount(1);
  await page.getByRole('link', { name: '設定' }).click();
  await expect(page.getByText(/保存済み: 1 枚/u)).toBeVisible();
  await expect(page.getByText('IPFS 画像サーバー', { exact: false })).toBeVisible();
  // 一括の確認: すでに最新なので、取り直さない
  await page.getByRole('button', { name: '画像を確認して更新する' }).click();
  await expect(page.getByText('取得 0 件、最新のまま 1 件、失敗 0 件')).toBeVisible();
  expect(calls.filter((c) => c === 'ipfs')).toHaveLength(1);
  // 削除してから確認すると、取り込み直す
  await page.getByRole('button', { name: '保存した画像を削除する' }).click();
  await expect(page.getByText(/保存済み: 0 枚/u)).toBeVisible();
  await page.getByRole('button', { name: '画像を確認して更新する' }).click();
  await expect(page.getByText('取得 1 件、最新のまま 0 件、失敗 0 件')).toBeVisible();
  expect(calls.filter((c) => c === 'ipfs')).toHaveLength(2);
});

test('サムネイル: 画像が取れなくても残高は出る（失敗と数えられる）。ブラウザの文脈では、取得も設定の項目も無い', async ({ browser }) => {
  const calls: string[] = [];
  const failing = await newContext(browser, 'app', { calls, card: { ...CARD, image: null } });
  await createWallet(failing.page);
  await expect(failing.page.getByText('A123456789')).toBeVisible();
  await expect(failing.page.locator('img.thumb')).toHaveCount(0);
  await failing.page.getByRole('link', { name: '設定' }).click();
  await failing.page.getByRole('button', { name: '画像を確認して更新する' }).click();
  await expect(failing.page.getByText('取得 0 件、最新のまま 0 件、失敗 1 件')).toBeVisible(); // 利用者が押した確認は、失敗したものも取り直す

  // ブラウザの文脈（複製）: 取得も、保存も、設定の項目も無い（記憶容量を増やさない）
  const browserCalls: string[] = [];
  const { page } = await newContext(browser, 'browser', { calls: browserCalls, card: { ...CARD, image: PNG } });
  await page.goto('/');
  await acceptTerms(page);
  await page.getByRole('button', { name: 'シードまたは秘密鍵で復元する' }).click();
  await page.locator('select').first().selectOption('Electrum1');
  for (const w of wallet.mnemonic.split(' ')) await pickWord(page, w);
  await page.locator('input[type=password]').nth(0).fill(BROWSER_PASSWORD);
  await page.locator('input[type=password]').nth(1).fill(BROWSER_PASSWORD);
  await page.getByRole('button', { name: '復元する' }).click();
  await expect(page.getByText('A123456789')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('img.thumb')).toHaveCount(0);
  await page.getByRole('link', { name: '設定' }).click();
  await expect(page.getByRole('heading', { name: 'モナカードのサムネイル' })).toHaveCount(0);
  await expect(page.getByText('IPFS 画像サーバー')).toHaveCount(0);
  expect(browserCalls).not.toContain('ipfs');
});

// ---- サブアセットの表示名（NAME.SPACE）と説明の 1 行。アセットの情報は IndexedDB に保存して、API を呼び直さない。
const SUB = { asset: 'A14505735517963521282', longname: 'MAGIC.POINT', description: 'マジックポイントのテスト用アセットです' };

test('サブアセット: アセット ID ではなく表示名で出し、アプリでは説明を短く（15 文字＋…）灰色で添える。残高の読み直しでアセットの情報は取り直さない', async ({ browser }) => {
  const calls: string[] = [];
  const { page } = await newContext(browser, 'app', { calls, sub: SUB });
  await createWallet(page);
  await expect(page.locator('.balance', { hasText: 'MAGIC.POINT' })).toBeVisible();
  await expect(page.getByText(SUB.asset)).toHaveCount(0);
  await expect(page.locator('.asset-note')).toHaveText('マジックポイントのテスト用アセ…');
  expect(calls.filter((c) => c === 'get_assets_info')).toHaveLength(1);
  await page.getByRole('button', { name: '残高を更新する' }).click();
  await expect(page.locator('.balance', { hasText: 'MAGIC.POINT' })).toBeVisible();
  expect(calls.filter((c) => c === 'get_assets_info')).toHaveLength(1);
  // 送金の選択肢にも表示名で出る
  await page.getByRole('button', { name: '送る' }).click();
  await page.getByRole('button', { name: 'アセット送信' }).click();
  await expect(page.locator('select option', { hasText: 'MAGIC.POINT' })).toHaveCount(1);
});

test('サブアセット: ブラウザの文脈でも表示名で出す（説明の行は出さない）', async ({ browser }) => {
  const { page } = await newContext(browser, 'browser', { sub: SUB });
  await page.goto('/');
  await acceptTerms(page);
  await page.getByRole('button', { name: 'シードまたは秘密鍵で復元する' }).click();
  await page.locator('select').first().selectOption('Electrum1');
  for (const w of wallet.mnemonic.split(' ')) await pickWord(page, w);
  await page.locator('input[type=password]').nth(0).fill(BROWSER_PASSWORD);
  await page.locator('input[type=password]').nth(1).fill(BROWSER_PASSWORD);
  await page.getByRole('button', { name: '復元する' }).click();
  await expect(page.locator('.balance', { hasText: 'MAGIC.POINT' })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.asset-note')).toHaveCount(0);
});

test('残高: アセットは 50 件ずつ。「さらに表示」で足し、全部出たらボタンは消える。進み具合が出る', async ({ browser }) => {
  const calls: string[] = [];
  const { page } = await newContext(browser, 'app', { many: 120, calls });
  await createWallet(page);
  const rows = page.locator('.balance');
  await expect(rows).toHaveCount(1 + 50); // XMP + FOO・AST000… の先頭 50 件（名前順）
  await expect(page.getByText('アセット 121 件')).toBeVisible(); // FOO + AST の 120 件（XMP は別に表示する）
  const more = page.getByRole('button', { name: /^さらに表示/u });
  await expect(more).toContainText('50 / 121');
  const before = calls.filter((c) => c === 'get_normalized_balances').length;
  await more.click();
  await expect(rows).toHaveCount(1 + 100);
  await page.getByRole('button', { name: /^さらに表示/u }).click();
  await expect(rows).toHaveCount(1 + 121); // XMP + 全 121 件
  await expect(page.getByRole('button', { name: /^さらに表示/u })).toHaveCount(0);
  expect(calls.filter((c) => c === 'get_normalized_balances').length).toBe(before); // ページを進めても、残高は取り直さない
});

test('アセット送信: 50 件以下は選択式（検索欄なし）。50 件より多いときは検索方式（2 文字未満・候補が多いうちは候補欄が空で選べず、途中の一致でも候補に出る）', async ({ browser }) => {
  // 少ない（FOO + XMP）: いまの方式
  const few = await newContext(browser, 'app');
  await createWallet(few.page);
  await few.page.getByRole('button', { name: '送る' }).click();
  await few.page.getByRole('button', { name: 'アセット送信' }).click();
  await expect(few.page.getByPlaceholder('アセット名の一部を入力')).toHaveCount(0);
  await expect(few.page.locator('select option[value=FOO]')).toHaveCount(1);

  // 多い（AST000〜AST119 + FOO + XMP）: 検索方式
  const { page } = await newContext(browser, 'app', { many: 120 });
  await createWallet(page);
  await page.getByRole('button', { name: '送る' }).click();
  await page.getByRole('button', { name: 'アセット送信' }).click();
  const search = page.getByPlaceholder('アセット名の一部を入力');
  const pick = page.locator('select').first();
  await expect(search).toBeEnabled(); // 全件の取得が終わるまでは、入力できない
  await expect(pick).toBeDisabled();
  await expect(pick.locator('option')).toHaveCount(1); // 空
  await search.fill('a'); // 1 文字
  await expect(pick).toBeDisabled();
  await expect(page.getByText('2 文字以上入力すると')).toBeVisible();
  await search.fill('st'); // 途中の一致（AST000〜AST119 の 120 件）。多すぎる
  await expect(pick).toBeDisabled();
  await expect(page.getByText('候補が 120 件あります')).toBeVisible();
  await search.fill('t01'); // 小文字・途中: AST010〜AST019 の 10 件
  await expect(pick).toBeEnabled();
  await expect(pick.locator('option')).toHaveCount(1 + 10);
  await search.fill('zzz');
  await expect(pick).toBeDisabled();
  await expect(page.getByText('一致するアセットがありません')).toBeVisible();
  await search.fill('ST07'); // AST070〜AST079
  await pick.selectOption('AST073');
  await expect(page.getByText('選択中のアセット')).toContainText('AST073');
  await expect(page.locator('p.muted', { hasText: /^残高/u })).toContainText('1');
});

test('設定: API の判定の結果を出す（既定の monapablock は API v2、旧来の counterblock は API v1）', async ({ browser }) => {
  for (const [v1, text] of [[false, 'Counterparty API v2'], [true, 'Counterparty API v1']] as const) {
    const { page } = await newContext(browser, 'app', { v1 });
    await createWallet(page);
    await page.getByRole('link', { name: '設定' }).click();
    await expect(page.getByTestId('api-version')).toContainText(text);
    await expect(page.getByPlaceholder('https://mb.monachaya.party/api')).toBeVisible();
  }
});

// サイト → シム → ポップアップ（ウォレット）の往復（04・05 章）。実ブラウザで、別のオリジンのサイトから要求する。
//   ウォレット: http://localhost:4173（`vite preview`）／ サイト: http://localhost:4174（`context.route` で配る）
import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { arc4, decodeAddress, p2pkhScript, parseTx, serializeTxHex, txid, type Tx } from '@pseudo-mpurse/core';
import { acceptTerms, ADDRESS_0, ADDRESS_1, BROWSER_PASSWORD, createWallet, newContext, PASSWORD, pickWord, wallet } from './helpers.ts';

const SITE = 'http://localhost:4174';
const SHIM = readFileSync(new URL('../../shim/dist/pseudo-mpurse.js', import.meta.url), 'utf8');
const PAGE = `<!doctype html><meta charset=utf-8><title>site</title><script src="/pseudo-mpurse.js"></script>
<button id=addr>getAddress</button>
<button id=later>getAddressWithoutGesture</button>
<button id=sign>signMessage</button>
<button id=send>sendAsset</button>
<button id=sendfree>sendAssetFree</button>
<button id=raw>signRawTransaction</button>
<button id=rawsend>sendRawTransaction</button>
<pre id=out></pre>
<script>
const show = (p) => p.then((v) => out.textContent = 'ok:' + JSON.stringify(v), (e) => out.textContent = 'ng:' + JSON.stringify(e));
addr.onclick = () => show(window.mpurse.getAddress());
later.onclick = () => setTimeout(() => show(window.mpurse.getAddress()), 6000); // 利用者の操作の効力が切れてから呼ぶ
sign.onclick = () => show(window.mpurse.signMessage('hello'));
send.onclick = () => show(window.mpurse.sendAsset('MKdqxpWJ1ZbtBhwjV7f61BrHFACtSfe4Jn', 'MONA', 0.5, 'no', ''));
sendfree.onclick = () => show(window.mpurse.sendAsset('', '', 0, 'no', ''));
raw.onclick = () => show(window.mpurse.signRawTransaction(window.RAW));
rawsend.onclick = () => show(window.mpurse.sendRawTransaction(window.RAW));
</script>`;

async function setup(browser: Parameters<typeof newContext>[0], testnetSite = false): Promise<{ context: BrowserContext; site: Page; address: string; broadcast: string[] }> {
  const broadcast: string[] = [];
  const { context, page } = await newContext(browser, 'app', { broadcast });
  const address = await createWallet(page);
  await context.route(`${SITE}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    return path === '/pseudo-mpurse.js'
      ? route.fulfill({ contentType: 'text/javascript', body: SHIM })
      : route.fulfill({ contentType: 'text/html', body: testnetSite ? PAGE.replace('<script src=', '<script is_testnet src=') : PAGE }); // Testnet は、設置者が <script is_testnet> と書いたとき（Q39）
  });
  const site = await context.newPage();
  await site.goto(`${SITE}/`);
  return { context, site, address, broadcast };
}

/** ボタンを押して、開いたポップアップを返す。 */
async function openPopup(site: Page, button: string): Promise<Page> {
  const [popup] = await Promise.all([site.waitForEvent('popup'), site.click(`#${button}`)]);
  await popup.waitForLoadState();
  return popup;
}

const unlock = async (popup: Page) => {
  await popup.locator('input[type=password]').fill(PASSWORD);
  await popup.getByRole('button', { name: 'ロック解除' }).click();
};

test('getAddress: ロック解除 → 承認 → アドレスが返り、ポップアップは閉じる。操作の外ではポップアップなしで即答し、クリックでは問い合わせる', async ({ browser }) => {
  const { site, address } = await setup(browser);
  const popup = await openPopup(site, 'addr');
  expect(popup.url()).toBe('http://localhost:4173/connect/');
  await unlock(popup);
  await expect(popup.locator('.origin-bar')).toContainText(SITE); // 要求元が常に見える
  await expect(popup.getByText(`${SITE} にアドレスを公開しますか`)).toBeVisible();
  await popup.getByRole('button', { name: '承認' }).click();
  await expect(site.locator('#out')).toHaveText(`ok:"${address}"`);
  await popup.waitForEvent('close');
  // 利用者の操作の外: 保存したアドレスで答え、ポップアップは開かない
  let opened = 0;
  site.on('popup', () => opened++);
  await site.evaluate(() => (document.querySelector('#out')!.textContent = ''));
  await site.click('#later');
  // 待つ間はページを調べない（Playwright の評価は、利用者の操作として扱われ、操作の効力が切れない）
  await site.waitForTimeout(7_500);
  await expect(site.locator('#out')).toHaveText(`ok:"${address}"`);
  expect(opened).toBe(0);
  // クリックの中: 問い合わせる。アカウントが同じなら、ロック解除だけで答える
  const again = await openPopup(site, 'addr');
  await unlock(again);
  await again.waitForEvent('close');
  await expect(site.locator('#out')).toHaveText(`ok:"${address}"`);
  // 接続の解除（シム側のキャッシュ）
  expect(await site.evaluate(() => (window as unknown as { mpurse: { isPseudo: boolean } }).mpurse.isPseudo)).toBe(true);
});

test('signMessage: 見えない文字が見える形で出て、署名が返る。キャンセルは User Cancelled', async ({ browser }) => {
  const { site } = await setup(browser);
  const popup = await openPopup(site, 'sign');
  await unlock(popup);
  await popup.getByRole('button', { name: '承認' }).click();
  await expect(popup.locator('pre.message')).toHaveText('hello');
  await popup.getByRole('button', { name: '署名', exact: true }).click();
  await expect(site.locator('#out')).toHaveText(/^ok:"[A-Za-z0-9+/=]{88}"$/u);
  await popup.waitForEvent('close');

  // 承認済みなので、2 回目は承認の画面なしで内容の確認から。キャンセルで User Cancelled
  const second = await openPopup(site, 'sign');
  await unlock(second);
  await expect(second.locator('pre.message')).toHaveText('hello');
  await second.getByRole('button', { name: 'キャンセル' }).click();
  await expect(site.locator('#out')).toHaveText('ng:"User Cancelled"');
  await second.waitForEvent('close');
});

test('sendAsset（MONA）: サイトが指定した欄は変更できない。送信すると txid が返る', async ({ browser }) => {
  const { site, broadcast } = await setup(browser);
  const popup = await openPopup(site, 'send');
  await unlock(popup);
  await popup.getByRole('button', { name: '承認' }).click();
  await expect(popup.getByText('サイトが指定した項目は変更できません。')).toBeVisible();
  await expect(popup.locator('input[readonly]').first()).toHaveValue('MKdqxpWJ1ZbtBhwjV7f61BrHFACtSfe4Jn');
  await expect(popup.locator('input[readonly]').nth(1)).toHaveValue('0.5');
  await popup.getByRole('button', { name: '内容を確認する' }).click();
  await popup.getByRole('button', { name: '送信', exact: true }).click();
  await expect(site.locator('#out')).toHaveText(/^ok:"[0-9a-f]{64}"$/u);
  expect(broadcast).toHaveLength(1);
  await popup.waitForEvent('close');
});

test('sendAsset: サイトが何も指定しなければ、ウォレットの画面で入力する（指定なしは編集できる）', async ({ browser }) => {
  const { site } = await setup(browser);
  const popup = await openPopup(site, 'sendfree');
  await unlock(popup);
  await popup.getByRole('button', { name: '承認' }).click();
  await expect(popup.locator('input[readonly]')).toHaveCount(0);
  await popup.getByRole('button', { name: 'キャンセル' }).click();
  await expect(site.locator('#out')).toHaveText('ng:"User Cancelled"');
});

test('ポップアップを閉じると User Cancelled。承認で「キャンセル」しても同じ', async ({ browser }) => {
  const { site } = await setup(browser);
  const popup = await openPopup(site, 'addr');
  await unlock(popup);
  await popup.close();
  await expect(site.locator('#out')).toHaveText('ng:"User Cancelled"');
  const again = await openPopup(site, 'addr');
  await unlock(again);
  await again.getByRole('button', { name: 'キャンセル' }).click();
  await expect(site.locator('#out')).toHaveText('ng:"User Cancelled"');
});

test('直接開いた /connect/ は案内だけ（opener が無い）', async ({ browser }) => {
  const { context } = await setup(browser);
  const page = await context.newPage();
  await page.goto('http://localhost:4173/connect/');
  await expect(page.getByText('ここはサイトから開く入口です')).toBeVisible();
});

/** 前の出力を作った元の取引: vout 1 が `owner` への 0.5 MONA。 */
function funding(owner: string): Tx {
  return {
    version: 1,
    lockTime: 0,
    inputs: [{ txid: '99'.repeat(32), vout: 0, script: Uint8Array.of(0x51), sequence: 0xffffffff }],
    outputs: [{ value: 1n, script: p2pkhScript(new Uint8Array(20)) }, { value: 50_000_000n, script: p2pkhScript(decodeAddress(owner)!.hash) }],
  };
}

/** 自分のアドレスの入力 1 つ（`fund` の vout 1、0.5 MONA）から、他人へ 0.1 MONA・自分へ 0.39 MONA を払う、データなしの未署名 tx。 */
function plainTx(address: string, to: string, fund: Tx): string {
  const me = decodeAddress(address)!;
  const other = decodeAddress(to)!;
  return serializeTxHex({
    version: 1,
    lockTime: 0,
    inputs: [{ txid: txid(fund), vout: 1, script: p2pkhScript(me.hash), sequence: 0xffffffff }],
    outputs: [
      { value: 10_000_000n, script: p2pkhScript(other.hash) },
      { value: 39_990_000n, script: p2pkhScript(me.hash) },
    ],
  });
}

/** 前の出力の元の取引を答えるモック（API v2 の `/bitcoin/transactions/<txid>`。後から登録したものが先に使われる）。 */
async function mockPrevout(context: BrowserContext, fund: Tx): Promise<void> {
  await context.route(new RegExp(`/v2/bitcoin/transactions/${txid(fund)}$`, 'u'), async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    const result = { txid: txid(fund), hex: serializeTxHex(fund) };
    return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify({ result }) });
  });
}

test('signRawTransaction: 自分の入力だけの取引は、宛先と手数料が見え、署名した hex が返る', async ({ browser }) => {
  const { context, site, address } = await setup(browser);
  const fund = funding(address);
  await mockPrevout(context, fund);
  await site.evaluate((hex) => ((window as unknown as { RAW: string }).RAW = hex), plainTx(address, ADDRESS_1, fund));
  const popup = await openPopup(site, 'raw');
  await unlock(popup);
  await popup.getByRole('button', { name: '承認' }).click();
  await expect(popup.getByText('0.1 MONA')).toBeVisible();
  await expect(popup.getByText('手数料 0.0001 MONA')).toBeVisible();
  await popup.getByRole('button', { name: '署名', exact: true }).click();
  await expect(site.locator('#out')).toHaveText(/^ok:"[0-9a-f]+"$/u);
  const hex = JSON.parse((await site.locator('#out').innerText()).slice(3)) as string;
  expect(parseTx(hex).inputs[0]!.script.length).toBeGreaterThan(100); // <署名> <公開鍵>
  await popup.waitForEvent('close');
});

test('signRawTransaction: 他人の入力を含む取引は、理由が出て、拒否して返すと Rejected: unverifiable transaction', async ({ browser }) => {
  const { context, site, address } = await setup(browser);
  const fund = funding(ADDRESS_1); // 前の出力が自分のものではない
  await mockPrevout(context, fund);
  await site.evaluate((hex) => ((window as unknown as { RAW: string }).RAW = hex), plainTx(address, ADDRESS_1, fund));
  const popup = await openPopup(site, 'raw');
  await unlock(popup);
  await popup.getByRole('button', { name: '承認' }).click();
  await expect(popup.getByText('この取引には署名できません。')).toBeVisible();
  await expect(popup.getByText('このアカウント以外の入力を含みます')).toBeVisible();
  await expect(popup.getByRole('button', { name: '署名', exact: true })).toHaveCount(0);
  await popup.getByRole('button', { name: '拒否して返す' }).click();
  await expect(site.locator('#out')).toHaveText('ng:"Rejected: unverifiable transaction"');
  await popup.waitForEvent('close');
});

test('アカウント: 承認のあとウォレットで Account 2 を選ぶと、次の要求は Account 2 で処理される。要求の画面でも切り替えられる', async ({ browser }) => {
  const { context, site, address } = await setup(browser);
  const wallet = context.pages().find((p) => p !== site)!;
  // 最初の承認（Account 1）
  const first = await openPopup(site, 'addr');
  await unlock(first);
  await first.getByRole('button', { name: '承認' }).click();
  await expect(site.locator('#out')).toHaveText(`ok:"${address}"`);
  await first.waitForEvent('close');

  // ウォレットで Account 2 を追加して選ぶ
  await wallet.getByRole('link', { name: 'リスト' }).click();
  await wallet.getByRole('button', { name: '新しいアカウントを追加' }).click();
  await wallet.locator('input[type=password]').fill(PASSWORD);
  await wallet.getByRole('button', { name: '保存' }).click();
  await expect(wallet.locator('.card')).toHaveCount(2);
  const second = (await wallet.locator('.card .addr').nth(1).innerText()).replace(/\s+/gu, '');
  expect(second).not.toBe(address);
  await wallet.locator('.card').nth(1).getByRole('button', { name: '選択' }).click();

  // 前回公開した Account 1 と違うので、署名の前に聞かれる。前回のアカウントを選ぶと、ウォレットの選択も戻る
  const back = await openPopup(site, 'sign');
  await unlock(back);
  await expect(back.getByRole('heading', { name: 'アカウントが変わっています' })).toBeVisible();
  await expect(back.locator('pre.message')).toHaveCount(0);
  await back.getByRole('button', { name: '前回のアカウントを使う' }).click();
  await expect(back.locator('.addr')).toHaveText(new RegExp(address.split('').join('\\s*'), 'u'));
  await back.getByRole('button', { name: 'キャンセル' }).click();
  await back.waitForEvent('close');

  // もう一度 Account 2 を選ぶ
  await wallet.reload();
  await wallet.locator('input[type=password]').fill(PASSWORD);
  await wallet.locator('#unlock-btn').click();
  await wallet.getByRole('link', { name: 'リスト' }).click();
  await wallet.locator('.card').nth(1).getByRole('button', { name: '選択' }).click();

  // クリックの中の getAddress は、保存したアドレスを使わずに問い合わせる。キャンセルすると、次も聞かれる
  const cancelled = await openPopup(site, 'addr');
  await unlock(cancelled);
  await cancelled.getByRole('button', { name: 'キャンセル' }).click();
  await expect(site.locator('#out')).toHaveText('ng:"User Cancelled"');
  await cancelled.waitForEvent('close');

  // 選択中のアカウントを使うと、署名は Account 2 で処理される
  const popup = await openPopup(site, 'sign');
  await unlock(popup);
  await popup.getByRole('button', { name: '選択中のアカウントを使う' }).click();
  await expect(popup.locator('pre.message')).toHaveText('hello');
  await expect(popup.locator('.addr')).toHaveText(new RegExp(second.split('').join('\\s*'), 'u'));
  // 要求の画面で Account 1 に切り替えられる
  await popup.locator('.request-account select').selectOption({ index: 0 });
  await expect(popup.locator('.addr')).toHaveText(new RegExp(address.split('').join('\\s*'), 'u'));
  await popup.getByRole('button', { name: '署名', exact: true }).click();
  await expect(site.locator('#out')).toHaveText(/^ok:"[A-Za-z0-9+/=]{88}"$/u);
  await popup.waitForEvent('close');

  // 最後に公開したのは Account 1（要求の画面で選び直した）。選択中も同じなので、クリックの getAddress は確認なしで答える
  const same = await openPopup(site, 'addr');
  await unlock(same);
  await expect(site.locator('#out')).toHaveText(`ok:"${address}"`); // 変わっていなければ、確認なしで答える
  await same.waitForEvent('close');
});

// Phase 5 の実機確認用の tx（`create_send` で作った XMP 0.01 の enhanced send。送り先はデータの中にあり、出力には無い）。
// 入力とおつりを、この試験のアカウントのものに差し替える。入力は元の取引（`funding`）の vout 1 にするので、
// データ（ARC4 の鍵は vin[0] の txid）は、元の鍵で復号して、新しい txid で暗号化し直す。
const ENHANCED_SEND =
  '0100000001bfc9bb0e41b1fb16983ed7c7ef6019aa516e60bff1f77948536b8dc8cfc41cbf010000001976a914bb630bd2fdfebf50acee6ecd8f1b79f40447d7a788acffffffff020000000000000000306a2ea61c48494df3179cb1da9f89d7e156bfdc4282704dd23ecf53a55a624181109844f1d83b829a6c1a818485fe39ea3998c304000000001976a914bb630bd2fdfebf50acee6ecd8f1b79f40447d7a788ac00000000';
const ENHANCED_TO = 'MMqUwRJbAUA7UVybDederPLthcyXzZMQT2';

test('signRawTransaction: enhanced send の送り先（データの中）と数量が、承認画面に出る。署名した hex が返る', async ({ browser }) => {
  const { context, site, address } = await setup(browser);
  const fund = funding(address);
  await mockPrevout(context, fund);
  const me = decodeAddress(address)!;
  const t = parseTx(ENHANCED_SEND);
  const key = (id: string): Uint8Array => Uint8Array.from(Buffer.from(id, 'hex'));
  const reencrypt = (script: Uint8Array): Uint8Array =>
    Uint8Array.from([...script.slice(0, 2), ...arc4(key(txid(fund)), arc4(key(t.inputs[0]!.txid), script.slice(2)))]); // OP_RETURN <push> <データ>
  const hex = serializeTxHex({
    ...t,
    inputs: [{ ...t.inputs[0]!, txid: txid(fund), vout: 1, script: p2pkhScript(me.hash) }],
    // 前の出力は 0.5 MONA、手数料 0.00025
    outputs: t.outputs.map((o, i) => (i === 0 ? { ...o, script: reencrypt(o.script) } : { ...o, value: 49_975_000n, script: p2pkhScript(me.hash) })),
  });
  await site.evaluate((h) => ((window as unknown as { RAW: string }).RAW = h), hex);
  const popup = await openPopup(site, 'raw');
  await unlock(popup);
  await popup.getByRole('button', { name: '承認' }).click();
  await expect(popup.getByText('XMP を 1000000（最小単位）送ります。')).toBeVisible();
  await expect(popup.getByRole('heading', { name: 'アセットの送り先' })).toBeVisible();
  const row = popup.locator('li', { hasText: 'XMP 1000000（最小単位）' });
  expect((await row.locator('.addr').innerText()).replace(/\s+/gu, '')).toBe(ENHANCED_TO);
  await popup.getByRole('button', { name: '署名', exact: true }).click();
  await expect(site.locator('#out')).toHaveText(/^ok:"[0-9a-f]+"$/u);
  await popup.waitForEvent('close');
});

test('signRawTransaction: DeAskMona のスレ立ては、題名と、改行を含む説明が、承認画面に出る。署名した hex が返る', async ({ browser }) => {
  const { context, site, address } = await setup(browser);
  const fund = funding(address);
  await mockPrevout(context, fund);
  const blob = Buffer.from('テスト\n1行目\n2行目\u200B');
  const data = [0xde, 0xde, 0x01, 1, 0, blob.length + 1, 0, ...blob]; // ヘッダ（magic・type・proto_ver・body_size）+ compress_ver + 題名・改行・説明
  const plain = parseTx(plainTx(address, address, fund));
  const hex = serializeTxHex({ ...plain, outputs: [{ value: 0n, script: Uint8Array.from([0x6a, data.length, ...data]) }, ...plain.outputs] });
  await site.evaluate((h) => ((window as unknown as { RAW: string }).RAW = h), hex);
  const popup = await openPopup(site, 'raw');
  await unlock(popup);
  await popup.getByRole('button', { name: '承認' }).click();
  await expect(popup.getByText('スレッドの作成「テスト」')).toBeVisible();
  await expect(popup.locator('pre.message')).toBeVisible();
  expect(await popup.locator('pre.message').innerText()).toBe('1行目\n2行目\\u{200B}'); // 改行は保ち、見えない文字は見える形にする
  await popup.getByRole('button', { name: '署名', exact: true }).click();
  await expect(site.locator('#out')).toHaveText(/^ok:"[0-9a-f]+"$/u);
  await popup.waitForEvent('close');
});

// Q39: シムのネットワークとウォレットの選択中のネットワークが違うときは、処理せず、切り替えるか拒否するかを選ばせる
test('ネットワークの食い違い: 承認済みでも処理せず、拒否すると Network mismatch。切り替えると読み込み直す', async ({ browser }) => {
  const { site } = await setup(browser, true);
  const popup = await openPopup(site, 'addr');
  await unlock(popup);
  await expect(popup.getByText('このサイトは Testnet 用ですが、ウォレットは Mainnet を選択中です。')).toBeVisible();
  await popup.getByRole('button', { name: '拒否する' }).click();
  await expect(site.locator('#out')).toHaveText('ng:"Network mismatch"');
  await popup.waitForEvent('close');

  // 切り替える: Testnet のウォレットはまだ無いので、待機の画面（要求は保持）になる
  const second = await openPopup(site, 'sign');
  await unlock(second);
  await second.getByRole('button', { name: 'Testnet に切り替える' }).click();
  await expect(second.getByRole('heading', { name: 'ウォレットを待っています' })).toBeVisible();
  await second.close();
});

// Q22: Vault が無いブラウザで要求されたら、待機の画面。別のタブでウォレットを用意すると、ポップアップがそのまま続ける。
// 待機中の渦巻きが画面を覆い、「別のタブで開く」が押せなかった不具合の回帰の確認も兼ねる。
test('待機: Vault が無いと待機の画面。「別のタブで開く」が押せ、そのタブで復元すると、ポップアップがロック解除から要求を続ける', async ({ browser }) => {
  const { context } = await newContext(browser, 'browser');
  await context.route(`${SITE}/**`, (route) =>
    new URL(route.request().url()).pathname === '/pseudo-mpurse.js'
      ? route.fulfill({ contentType: 'text/javascript', body: SHIM })
      : route.fulfill({ contentType: 'text/html', body: PAGE }));
  const site = await context.newPage();
  await site.goto(`${SITE}/`);
  const popup = await openPopup(site, 'addr');
  await acceptTerms(popup);
  await expect(popup.getByRole('heading', { name: 'ウォレットを待っています' })).toBeVisible();
  await expect(popup.locator('.overlay')).toHaveCount(0); // 画面を覆う渦巻きは出さない

  const [tab] = await Promise.all([context.waitForEvent('page'), popup.getByRole('link', { name: 'ウォレットを別のタブで開く' }).click()]);
  await tab.waitForLoadState();
  expect(new URL(tab.url()).pathname).toBe('/');
  await tab.getByRole('button', { name: 'シードまたは秘密鍵で復元する' }).click();
  await tab.locator('select').first().selectOption('Electrum1');
  for (const w of wallet.mnemonic.split(' ')) await pickWord(tab, w);
  await tab.locator('input[type=password]').nth(0).fill(BROWSER_PASSWORD);
  await tab.locator('input[type=password]').nth(1).fill(BROWSER_PASSWORD);
  await tab.getByRole('button', { name: '復元する' }).click();
  await expect(tab.locator('.addr-block .addr')).toBeVisible({ timeout: 30_000 });

  // ポップアップは、別のタブの Vault に気づいてロック解除へ進み、保持していた要求を処理する
  await popup.locator('input[type=password]').fill(BROWSER_PASSWORD);
  await popup.getByRole('button', { name: 'ロック解除' }).click();
  await popup.getByRole('button', { name: '承認' }).click();
  await expect(site.locator('#out')).toHaveText(`ok:"${ADDRESS_0}"`);
});

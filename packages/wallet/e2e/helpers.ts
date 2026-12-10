// E2E の部品: 文脈の用意、counterblock のモック、ウォレットの作成。
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { decodeAddress, p2pkhScript, parseTx, serializeTxHex, txid } from '@pseudo-mpurse/core';
import { createRequire } from 'node:module';

// 参照ベクタ（CommonJS）。参照実装は読まず、期待値だけ使う。
const require = createRequire(import.meta.url);
const vectors = require('../../../test-vectors/vectors.js') as {
  wallets: { name: string; mnemonic: string; accounts: [string, string][] }[];
};

/** `display-mode: standalone` を真にする（インストールしたアプリの文脈を模擬する）。 */
const STANDALONE = `
const orig = window.matchMedia.bind(window);
window.matchMedia = (q) => q.includes('display-mode: standalone')
  ? { matches: true, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent() { return false; } }
  : orig(q);
`;

export const PASSWORD = 'Passw0rd-e2e';
export const BROWSER_PASSWORD = 'Browser-pass9';
export const wallet = vectors.wallets.find((w) => w.name.startsWith('Electrum1 "'))!;
export const nonCompliant = vectors.wallets.find((w) => w.name.includes('non-compliant') && w.mnemonic.split(' ').length === 12)!;
export const ADDRESS_0 = wallet.accounts[0]![0];
export const ADDRESS_1 = wallet.accounts[1]![0];

const API = /\/_t?_?api$/u;

interface MockOptions {
  /** 取引があるアドレス（アカウントの探索）。 */
  readonly used?: ReadonlySet<string>;
  /** 呼ばれたメソッドの記録。 */
  readonly calls?: string[];
  /** true にすると、残高の問い合わせに答えない（API が死んでいる状態）。 */
  readonly hang?: boolean;
  /** ブロードキャストされた tx。 */
  readonly broadcast?: string[];
  /** 履歴（最初に問い合わせたアドレスについて、txid の一覧・取引の中身・MP の送金を返す）。 */
  /** esplora（MONA の履歴の情報源）の、アドレスの取引。null を返す（または未指定）と、サーバーが落ちている（503）。 */
  readonly esplora?: (me: string) => unknown[] | null;
  /** XMP・FOO のほかに、`AST000` から順に、このアセット数を持っている（残高の「さらに表示」・送金の検索の確認）。 */
  readonly many?: number;
  /** モナカード 1 枚を持っている（画像の CID を説明に持つ）。`image` は画像サーバーが返す画像（null なら 404）。 */
  readonly card?: { readonly asset: string; readonly cid: string; readonly image: Buffer | null };
  /** サブアセット 1 つを持っている（API ではアセット ID `A` + 数字。表示名 `longname`・説明 `description`）。 */
  readonly sub?: { readonly asset: string; readonly longname: string; readonly description: string };
  readonly history?: (me: string) => { txids: string[]; txs: Record<string, unknown>; sends: unknown[]; mempool?: string[]; search?: unknown[] };
}

/** 履歴の画面で、esplora が落ちているときの警告に答えて、従来の経路（Counterblock）で取得する。 */
export async function fallbackHistory(page: Page): Promise<void> {
  await page.getByRole('button', { name: '別の方法で取得する' }).click();
}

/** counterblock の API を、固定の応答でモックする（CORS のプリフライトにも答える）。 */
export async function mockApi(context: BrowserContext, opts: MockOptions = {}): Promise<void> {
  let historyAddress = '';
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' };
  await context.route(/esplora\.electrum-mona\.org\/(testnet\/)?api\/address\//u, async (route) => {
    const headers = { 'access-control-allow-origin': '*' };
    const parts = new URL(route.request().url()).pathname.split('/');
    const me = decodeURIComponent(parts[parts.indexOf('address') + 1] ?? '');
    opts.calls?.push('esplora');
    const list = opts.esplora?.(me) ?? null;
    if (list === null) return route.fulfill({ status: 503, headers, body: 'down' });
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(list) });
  });
  await context.route(/ipfs\.namuyan\.f5\.si\/ipfs\//u, async (route) => {
    const headers = { 'access-control-allow-origin': '*' };
    opts.calls?.push('ipfs');
    const image = opts.card?.image ?? null;
    if (image === null) return route.fulfill({ status: 404, headers, body: 'no' });
    return route.fulfill({ status: 200, headers, contentType: 'image/png', body: image });
  });
  /** `create_send` の tx の入力が使う UTXO の、元の取引（txid → 16 進）。送金の検証（`getrawtransaction_batch`、verbose なし）が取る。 */
  const funds = new Map<string, string>();
  await context.route(API, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const body = JSON.parse(req.postData() ?? '{}') as { method: string; params: any };
    opts.calls?.push(body.method === 'proxy_to_counterpartyd' ? `cp:${body.params.method}` : body.method);
    if (opts.hang && (body.method === 'get_chain_address_info' || body.method === 'get_normalized_balances')) return; // 応答しない
    let result: unknown = null;
    switch (body.method) {
      case 'get_chain_address_info':
        result = (body.params.addresses as string[]).map((addr) => ({
          addr,
          info: { balanceSat: 123_456_789, unconfirmedBalanceSat: 0 },
          last_txns: opts.history ? opts.history(addr).txids : opts.used?.has(addr) ? ['aa'] : [],
        }));
        if (opts.history) historyAddress = (body.params.addresses as string[])[0]!;
        break;
      case 'get_normalized_balances':
        result = [
          { asset: 'XMP', quantity: 250_000_000, owner: false },
          { asset: 'FOO', quantity: 5, owner: false },
          ...(opts.card ? [{ asset: opts.card.asset, quantity: 1, owner: false }] : []),
          ...(opts.sub ? [{ asset: opts.sub.asset, asset_longname: opts.sub.longname, quantity: 300_000_000, owner: false }] : []),
          ...Array.from({ length: opts.many ?? 0 }, (_, i) => ({ asset: `AST${String(i).padStart(3, '0')}`, quantity: 1, owner: false })),
        ];
        break;
      case 'get_assets_info':
        result = (body.params.assetsList as string[]).map((asset) => ({
          asset,
          divisible: asset !== 'FOO' && asset !== opts.card?.asset,
          asset_longname: asset === opts.sub?.asset ? opts.sub.longname : null,
          description: asset === opts.card?.asset ? JSON.stringify({ monacard: { name: 'テスト', owner: 'x', cid: opts.card.cid, ver: '2' } }) : asset === opts.sub?.asset ? opts.sub.description : '',
        }));
        break;
      case 'proxy_to_counterpartyd':
        if (body.params.method === 'getrawtransaction_batch' && body.params.params.verbose === false) {
          // 送金の検証: 前の出力の元の取引（`create_send` で作ったもの）
          result = Object.fromEntries((body.params.params.txhash_list as string[]).filter((id) => funds.has(id)).map((id) => [id, funds.get(id)]));
        } else if (body.params.method === 'getrawtransaction_batch' && opts.history) {
          const h = opts.history(historyAddress);
          result = Object.fromEntries((body.params.params.txhash_list as string[]).filter((id) => id in h.txs).map((id) => [id, h.txs[id]]));
        } else if (body.params.method === 'get_sends' && opts.history) {
          result = opts.history(historyAddress).sends;
        } else if (body.params.method === 'search_raw_transactions' && opts.history) {
          result = opts.history(historyAddress).search ?? [];
        } else if (body.params.method === 'get_mempool' && opts.history) {
          result = (opts.history(historyAddress).mempool ?? []).map((tx_hash) => ({ tx_hash }));
        } else if (['get_balances', 'get_issuances', 'get_orders', 'get_dispensers', 'get_asset_info'].includes(body.params.method)) {
          result = []; // 引っ越しの計画: アセット・発行権なし
        } else if (body.params.method === 'get_running_info') {
          result = { bitcoin_block_count: 4_000_000 };
        } else if (body.params.method === 'create_send') {
          const p = body.params.params as { source: string; destination: string; quantity: number };
          const src = decodeAddress(p.source)!;
          const dst = decodeAddress(p.destination)!;
          // この tx の入力の元の取引（上の `getrawtransaction_batch` が答える）: 出力の合計 + 手数料 22,600 sat
          const fund = {
            version: 1,
            lockTime: 0,
            inputs: [{ txid: '99'.repeat(32), vout: 0, script: Uint8Array.of(0x51), sequence: 0xffffffff }],
            outputs: [{ value: BigInt(p.quantity) + 50_000_000n + 22_600n, script: p2pkhScript(src.hash) }],
          };
          funds.set(txid(fund), serializeTxHex(fund));
          result = {
            btc_fee: 22_600,
            tx_hex: serializeTxHex({
              version: 1,
              lockTime: 0,
              inputs: [{ txid: txid(fund), vout: 0, script: p2pkhScript(src.hash), sequence: 0xffffffff }],
              outputs: [
                { value: BigInt(p.quantity), script: p2pkhScript(dst.hash) },
                { value: 50_000_000n, script: p2pkhScript(src.hash) },
              ],
            }),
          };
        }
        break;
      case 'get_chain_txns_status':
        result = []; // 見つからない（承認待ちのまま）
        break;
      case 'broadcast_tx':
        opts.broadcast?.push(body.params.signed_tx_hex);
        result = txid(parseTx(body.params.signed_tx_hex));
        break;
    }
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: 0, result }) });
  });
}

/** 別々のストレージを持つ文脈（アプリ用・ブラウザ用）を作る。 */
export async function newContext(browser: Browser, kind: 'app' | 'browser', opts: MockOptions = {}): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport: { width: 390, height: 800 },
    locale: 'ja-JP',
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  if (kind === 'app') await context.addInitScript(STANDALONE);
  await mockApi(context, opts);
  const page = await context.newPage();
  page.on('pageerror', (e) => {
    throw e;
  });
  return { context, page };
}

/** 単語を入力して、候補から選ぶ（シードフレーズの復元・控えの確認）。 */
export async function pickWord(page: Page, word: string): Promise<void> {
  await page.locator('input.word-input').fill(word);
  await page.locator('button.cand').filter({ hasText: new RegExp(`^${word}$`, 'u') }).click();
}

export async function acceptTerms(page: Page): Promise<void> {
  await page.getByRole('button', { name: '同意して始める' }).click();
}

/** アプリで新しいウォレットを作る（控えの確認も、実際の単語で通す）。ホームのアドレスを返す。 */
export async function createWallet(page: Page, password = PASSWORD): Promise<string> {
  await page.goto('/app/');
  await acceptTerms(page);
  await page.getByRole('button', { name: '生成する' }).click();
  const words = (await page.locator('.words li').allInnerTexts()).map((w) => w.replace(/^\d+\.\s*/u, '').trim());
  expect(words).toHaveLength(12);
  await page.getByRole('button', { name: 'シードフレーズを書き留めました' }).click();
  // 控えの確認: 3 つの位置の単語を、入力 → 候補から選ぶ
  const labels = await page.locator('.pick-row .label').allInnerTexts();
  expect(labels).toHaveLength(3);
  for (const label of labels) {
    const n = Number(/(\d+)/u.exec(label)![1]);
    await pickWord(page, words[n - 1]!);
  }
  await page.getByRole('button', { name: '次へ' }).click();
  await page.locator('input[type=password]').nth(0).fill(password);
  await page.locator('input[type=password]').nth(1).fill(password);
  await page.getByRole('button', { name: '同意して始める' }).click();
  await expect(page.locator('.addr-block .addr')).toBeVisible({ timeout: 30_000 });
  return (await page.locator('.addr').first().innerText()).replace(/\s+/gu, '');
}

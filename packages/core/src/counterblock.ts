// Monaparty の API クライアント（参照実装 `extension_scripts/util.mpchain.ts` の移植。05 章）。サーバーは monapablock（Monaparty v11）で、
// 2 つの入口を使う（API v1 と `proxy_to_counterpartyd` は使わない。2026-12-12）:
// - `<サーバー>/api/`: counterblock 互換の JSON-RPC（`cb`。残高・アセット・チェーンの情報・ブロードキャスト）
// - `<サーバー>/v2`: counterparty-core の API v2（`v2`。取引の組み立て（compose）・表の読み取り・生の取引）
//
// 戻り値の形（`mona_balance`・`quantity`・`divisible` など）と、reject の値の形は、参照実装と同じにする。
// reject の値は文字列とは限らない: `{ error: 'api dead' }`・`{ error: 'Invalid argument' }`、または JSON-RPC の
// 応答そのもの（`{ jsonrpc, error: { code, message, data }, id }`）。サイトはこの値を直接受け取る。
//
// 参照実装との違い（意図的）:
// - decimal.js の代わりに `decimal.ts`（BigInt）を使う。
// - ネットワーク例外（fetch の失敗）は `{ error: 'api dead' }` にする（参照実装は TypeError のまま通過し、
//   ポートを渡るうちに `{}` に化けた。05 章）。
// - エンドポイントと fetch は、インスタンスごとに受け取る（参照実装は static で、API_URL の書き換えだった）。

import { parseDecimal, shiftDecimal, toFixed, type Decimal } from './decimal.ts';

/** `fetch` の最小の型（core は DOM の型に依存しない）。`init` が無ければ GET（API v2）。テストでは差し替える。 */
export type FetchLike = (
  url: string,
  init?: { method: 'POST'; headers: Record<string, string>; body: string },
) => Promise<{ json(): Promise<unknown> }>;

/** API v2 の問い合わせの値（`undefined` は送らない）。 */
export type V2Query = Record<string, string | number | boolean | undefined>;

/** compose（取引の組み立て）の結果。`hex` は未署名の取引で、信用しない（呼び出し側が検証する）。`fee` はサーバーの見積もり（satoshi）。 */
export interface Composed {
  readonly hex: string;
  readonly fee: number;
}

const TXID = /^[0-9a-f]{64}$/u;
/** API v2 の一覧を、続き（`next_cursor`）をたどって全件取るときの 1 回の件数と、たどる回数の上限。 */
const V2_PAGE = 1000;
const V2_MAX_PAGES = 20;

export interface CounterblockError {
  readonly error: unknown;
}

const ZERO = '0.00000000';

// サーバーの応答は信用しない。使う項目だけを、`unknown` で持つ型で読む。
type Json = Record<string, unknown>;
interface Balance {
  asset?: unknown;
  quantity?: unknown;
  normalized_quantity?: unknown;
  owner?: unknown;
}
interface AssetInfo {
  asset?: unknown;
  divisible?: unknown;
  asset_longname?: unknown;
  description?: unknown;
}

/** アセットの情報のうち、画面で使う項目（保存してよいもの）。`longname` はサブアセットの `NAME.SPACE` 形式（無ければ空）。 */
export interface CachedAssetInfo {
  readonly asset: string;
  readonly longname: string;
  readonly description: string;
  readonly divisible: boolean;
}

/**
 * アセットの情報の保存先（呼び出す側が持つ。API の呼び出しを減らす）。`get` は、期限が切れたものを返さない
 * （説明は発行者が変えられるので、呼び出す側が期限を決める）。`put` は、取ってきた情報を渡す。
 */
export interface AssetInfoCache {
  get(asset: string): CachedAssetInfo | undefined;
  put(info: CachedAssetInfo): void;
}

const cachedInfo = (info: AssetInfo, asset: string): CachedAssetInfo => ({
  asset,
  longname: typeof info.asset_longname === 'string' ? info.asset_longname : '',
  description: typeof info.description === 'string' ? info.description : '',
  divisible: info.divisible !== false,
});

const fail = (error: string): never => {
  // 参照実装と同じく、文字列ではなく `{ error }` のオブジェクトで reject する。
  throw { error } satisfies CounterblockError;
};

/** プレーンなオブジェクトか（配列・null・文字列などは false）。参照実装の `isObject` と同じ判定。 */
const isObject = (value: unknown): value is Json => Object.prototype.toString.call(value) === '[object Object]';

const dec = (value: unknown): Decimal => parseDecimal(value) ?? fail('Unexpected response');

export interface MpchainParams {
  address?: string;
  asset?: string;
  page?: number;
  limit?: number;
  tx_hex?: string;
}

export class Counterblock {
  /** サーバーの URL（`https://mb.monachaya.party` など。末尾の `/` は除く）。 */
  readonly url: string;
  private readonly fetchFn: FetchLike;

  constructor(url: string, fetchFn?: FetchLike) {
    this.url = url.replace(/\/+$/u, '');
    this.fetchFn = fetchFn ?? ((globalThis as { fetch?: FetchLike }).fetch as FetchLike);
    if (!this.fetchFn) throw new Error('counterblock: fetch is not available');
  }

  private async httpPost(body: string): Promise<{ result?: unknown }> {
    let json: unknown;
    try {
      const response = await this.fetchFn(`${this.url}/api/`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      json = await response.json();
    } catch {
      return fail('api dead');
    }
    if (json === null || typeof json !== 'object') return fail('api dead');
    if ('code' in json || 'error' in json) throw json;
    return json as { result?: unknown };
  }

  /** counterblock のメソッドを呼び、`result` を返す。 */
  async cb(method: string, params: unknown): Promise<any> {
    if (!isObject(params)) return fail('Invalid argument');
    const json = await this.httpPost(JSON.stringify({ jsonrpc: '2.0', id: 0, method, params }));
    return json.result;
  }

  /** API v2 を GET で呼び、応答の全体を返す。エラーは、サーバーの応答（`{ error: '…' }`）をそのまま投げる（呼び出し側が文言を読む）。 */
  private async getV2(path: string, query: V2Query): Promise<Json> {
    const qs = Object.entries(query)
      .flatMap(([k, v]) => (v === undefined ? [] : [`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`]))
      .join('&');
    let json: unknown;
    try {
      json = await (await this.fetchFn(`${this.url}/v2${path}${qs ? `?${qs}` : ''}`)).json();
    } catch {
      return fail('api dead');
    }
    if (!isObject(json)) return fail('api dead');
    if ('error' in json) throw json;
    return json;
  }

  /** API v2 を呼び、`result` を返す。`path` は `/addresses/…` のような v2 の中のパス（値は呼び出し側が確かめたもの）。 */
  async v2(path: string, query: V2Query = {}): Promise<any> {
    return (await this.getV2(path, query))['result'];
  }

  /** API v2 の一覧を全件取る（`next_cursor` をたどる。`V2_MAX_PAGES` を超えたら例外）。 */
  async v2All(path: string, query: V2Query = {}): Promise<Json[]> {
    const out: Json[] = [];
    let cursor: string | number | undefined;
    for (let page = 0; page < V2_MAX_PAGES; page++) {
      const json = await this.getV2(path, { ...query, limit: V2_PAGE, cursor });
      if (!Array.isArray(json['result'])) return fail('Unexpected response');
      out.push(...json['result'].filter(isObject));
      const next = json['next_cursor'];
      if (typeof next !== 'string' && typeof next !== 'number') return out;
      cursor = next;
    }
    return fail('Unexpected response');
  }

  /**
   * 取引を組み立てる（`/v2/addresses/<source>/compose/<kind>`）。UTXO は、`lock` が false ならロックしない。未承認の UTXO も使う。
   * `feeRate`: 手数料率（satoshi/vbyte）。
   */
  async compose(source: string, kind: 'send' | 'sweep' | 'issuance', params: V2Query, feeRate: number, lock = false): Promise<Composed> {
    const result: unknown = await this.v2(`/addresses/${encodeURIComponent(source)}/compose/${kind}`, {
      ...params,
      sat_per_vbyte: feeRate,
      allow_unconfirmed_inputs: true,
      disable_utxo_locks: !lock,
      verbose: true,
    });
    const hex = isObject(result) ? result['rawtransaction'] : undefined;
    const fee = isObject(result) ? result['btc_fee'] : undefined;
    if (typeof hex !== 'string' || typeof fee !== 'number' || !Number.isSafeInteger(fee) || fee < 0) return fail('Unexpected compose response');
    return { hex, fee };
  }

  /** `window.mpurse.mpchain()` の入口。counterblock で答えられるメソッドだけを持つ。 */
  async mp(method: string, params: unknown): Promise<any> {
    if (!isObject(params)) return fail('Invalid argument');
    const p = params as MpchainParams;
    const has = (...keys: string[]): boolean => keys.every((k) => k in p);
    switch (method) {
      case 'address':
        return has('address') ? this.getAddressInfo(p.address!) : fail('Invalid argument');
      case 'asset':
        return has('asset') ? this.getAsset(p.asset!) : fail('Invalid argument');
      case 'balances':
        return has('address') ? this.getBalances(p.address!, 'page' in p ? p.page! : 1, 'limit' in p ? p.limit! : 10) : fail('Invalid argument');
      case 'balance':
        return has('address', 'asset') ? this.getBalance(p.address!, p.asset!) : fail('Invalid argument');
      case 'mempool':
        return has('address') ? this.getMempool(p.address!, 'page' in p ? p.page! : 1, 'limit' in p ? p.limit! : 10) : fail('Invalid argument');
      case 'send_tx':
        return has('tx_hex') ? this.sendTx(p.tx_hex!) : fail('Invalid argument');
      default:
        return fail(`Method not supported: ${method}. Use counterBlock() instead.`);
    }
  }

  /** `all`: すでに取った `getAllBalances` の結果（渡すと、残高の取得を繰り返さない）。 */
  async getAddressInfo(address: string, all?: readonly RawBalance[]): Promise<any> {
    const [chain, balances] = await Promise.all([
      this.cb('get_chain_address_info', { addresses: [address], with_uxtos: false, with_last_txn_hashes: 0 }),
      all ?? this.getNormalizedBalances(address),
    ]);
    const info = chainInfo(chain, address);
    const xmp = balances.find((b) => b.asset === 'XMP');
    const held = balances.filter((b) => b.asset !== 'MONA' && b.asset !== 'XMP' && hasBalance(b));
    return {
      address,
      assets: { held: held.length, owned: held.filter((b) => b.owner === true).length },
      mona_balance: monaAmount(info, 'balance'),
      unconfirmed_mona_balance: monaAmount(info, 'unconfirmedBalance'),
      xmp_balance: xmp ? formatAmount(xmp, true) : ZERO,
      unconfirmed_xmp_balance: ZERO,
    };
  }

  /** MONA の残高（承認済み、satoshi）。 */
  async monaBalanceSat(address: string): Promise<number> {
    const chain = await this.cb('get_chain_address_info', { addresses: [address], with_uxtos: false, with_last_txn_hashes: 0 });
    const d = dec(monaAmount(chainInfo(chain, address), 'balance'));
    const sat = Number(toFixed(shiftDecimal(d, -8), 0));
    return Number.isSafeInteger(sat) && sat >= 0 ? sat : fail('Unexpected response');
  }

  async getAsset(asset: string): Promise<any> {
    if (asset === 'MONA') {
      return { asset: 'MONA', asset_longname: '', description: '', divisible: true, locked: true, issuer: '', owner: '', supply: '' };
    }
    const infos = await this.getAssetsInfo([asset]);
    if (infos.length === 0) return fail(`Asset not found: ${asset}`);
    return infos[0];
  }

  /**
   * アセットの情報（表示名・説明・分割可否）。`cache` にあるものは API を呼ばず、無いものだけ `get_assets_info` で取って `cache` に入れる。
   * 見つからないアセットは、結果に含めない。
   * `onProgress`: API を呼ぶ回数（50 件ずつ）に対する、終わった回数。API を呼ばなければ呼ばれない。
   */
  async getAssetInfos(assets: readonly string[], cache?: AssetInfoCache, onProgress?: (done: number, total: number) => void): Promise<CachedAssetInfo[]> {
    const found = new Map<string, CachedAssetInfo>();
    const missing: string[] = [];
    for (const asset of new Set(assets)) {
      const hit = cache?.get(asset);
      if (hit) found.set(asset, hit);
      else missing.push(asset);
    }
    const total = Math.ceil(missing.length / 50);
    if (total > 0) onProgress?.(0, total);
    for (let i = 0; i < missing.length; i += 50) {
      for (const info of await this.getAssetsInfo(missing.slice(i, i + 50))) {
        if (typeof info.asset !== 'string') continue;
        const record = cachedInfo(info, info.asset);
        found.set(record.asset, record);
        cache?.put(record);
      }
      onProgress?.(i / 50 + 1, total);
    }
    return assets.flatMap((a) => found.get(a) ?? []);
  }

  /** そのアドレスの残高（MONA・XMP を含む、数量のあるものも無いものも）。ページごとに取り直さないよう、`getAddressInfo`・`getBalances` に渡せる。 */
  getAllBalances(address: string): Promise<RawBalance[]> {
    return this.getNormalizedBalances(address);
  }

  /**
   * そのアドレスが持つアセット（MONA と XMP は別に表示するので除く）。`cache` を渡すと、保存済みのアセットの情報は API から取らない。
   * `options.all`: すでに取った `getAllBalances` の結果（ページを進めるたびに取り直さない）。`options.onProgress`: アセットの情報の取得の進み（50 件ずつ）。
   */
  async getBalances(
    address: string,
    page: number,
    limit: number,
    cache?: AssetInfoCache,
    options: { readonly all?: readonly RawBalance[]; readonly onProgress?: (done: number, total: number) => void } = {},
  ): Promise<any> {
    const all = (options.all ?? (await this.getNormalizedBalances(address)))
      .filter((b) => b.asset !== 'MONA' && b.asset !== 'XMP' && hasBalance(b))
      .sort((a, b) => (String(a.asset) < String(b.asset) ? -1 : String(a.asset) > String(b.asset) ? 1 : 0));
    const start = (Math.max(page, 1) - 1) * limit;
    const slice = all.slice(start, start + limit);
    const infos = slice.length ? await this.getAssetInfos(slice.map((b) => String(b.asset)), cache, options.onProgress) : [];
    return {
      address,
      total: all.length,
      data: slice.map((b) => {
        const info = infos.find((i) => i.asset === b.asset);
        return {
          asset: b.asset,
          asset_longname: info ? info.longname : '',
          description: info ? info.description : '',
          quantity: formatAmount(b, info ? info.divisible : true),
          unconfirmed_quantity: ZERO,
        };
      }),
    };
  }

  async getBalance(address: string, asset: string): Promise<any> {
    if (asset === 'MONA') {
      const summary = await this.getAddressInfo(address);
      return { address, asset, quantity: summary.mona_balance };
    }
    const balances = await this.getNormalizedBalances(address);
    const found = balances.find((b) => b.asset === asset);
    const info = found ? (await this.getAssetsInfo([asset]))[0] : null;
    return { address, asset, quantity: found ? formatAmount(found, info ? info.divisible !== false : true) : ZERO };
  }

  /** そのアドレスが関わる、未確認の取引（API v2 の mempool のイベント）。 */
  async getMempool(address: string, page: number, limit: number): Promise<any> {
    const mine = await this.v2All('/addresses/mempool', { addresses: address });
    const start = (Math.max(page, 1) - 1) * limit;
    return { address, total: mine.length, data: mine.slice(start, start + limit) };
  }

  /** 署名済みの tx を送る。`{ tx_hash }` で resolve する。 */
  async sendTx(txHex: string): Promise<{ tx_hash: string }> {
    const result = await this.cb('broadcast_tx', { signed_tx_hex: txHex });
    if (typeof result === 'string') return { tx_hash: result };
    if (isObject(result) && 'tx_hash' in result) return result as { tx_hash: string };
    if (isObject(result) && 'txid' in result) return { tx_hash: String((result as { txid?: unknown }).txid) };
    return fail('Unexpected broadcast response');
  }

  /** 今のブロック高（`get_chain_block_height`）。取れなければ null。 */
  async blockHeight(): Promise<number | null> {
    const h: unknown = await this.cb('get_chain_block_height', {});
    return typeof h === 'number' && Number.isSafeInteger(h) && h >= 0 ? h : null;
  }

  /**
   * 取引の生データ（16 進）を取る（API v2 の `/bitcoin/transactions/<txid>` を 1 件ずつ）。応答は `{ <txid>: <16 進> }`。
   * 中身は信用せず、呼び出し側が txid を照合する（`raw.ts`）。
   */
  async getRawTransactions(txids: readonly string[]): Promise<unknown> {
    const out: Record<string, unknown> = {};
    for (const id of txids) {
      if (!TXID.test(id)) return fail('Invalid argument');
      const result: unknown = await this.v2(`/bitcoin/transactions/${id}`);
      out[id] = isObject(result) ? result['hex'] : undefined;
    }
    return out;
  }

  private async getNormalizedBalances(address: string): Promise<Balance[]> {
    const result = await this.cb('get_normalized_balances', { addresses: [address] });
    return Array.isArray(result) ? result : [];
  }

  private async getAssetsInfo(assets: string[]): Promise<AssetInfo[]> {
    const result = await this.cb('get_assets_info', { assetsList: assets });
    return Array.isArray(result) ? result : [];
  }
}

function chainInfo(chain: unknown, address: string): Json {
  if (!Array.isArray(chain)) return {};
  const entry = chain.find((c) => c && c.addr === address) ?? chain[0];
  return entry && entry.info ? entry.info : {};
}

/** チェーン情報の MONA の額。整数の `<key>Sat` を優先し、なければ MONA 単位の `<key>`。どちらも無ければ 0。 */
function monaAmount(info: Json, key: string): string {
  const present = (v: unknown): boolean => v !== undefined && v !== null && v !== '';
  const sat = info[`${key}Sat`];
  if (present(sat)) return toFixed(shiftDecimal(dec(sat), 8), 8);
  const coin = info[key];
  if (present(coin)) return toFixed(dec(coin), 8);
  return ZERO;
}

/** `get_normalized_balances` の 1 件（サーバーの応答の、使う項目だけ）。 */
export type RawBalance = Balance;

const hasBalance = (b: Balance): boolean => Number(b.quantity) > 0;

/** 残高の表示: divisible は最小単位 → 8 桁、そうでなければ整数。`quantity` が無ければ `normalized_quantity`。 */
function formatAmount(b: Balance, divisible: boolean): string {
  const quantity = b.quantity !== undefined && b.quantity !== null;
  if (divisible) return quantity ? toFixed(shiftDecimal(dec(b.quantity), 8), 8) : toFixed(dec(b.normalized_quantity), 8);
  return toFixed(dec(quantity ? b.quantity : b.normalized_quantity), 0);
}

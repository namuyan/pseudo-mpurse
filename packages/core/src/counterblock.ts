// counterblock の JSON-RPC クライアント（参照実装 `extension_scripts/util.mpchain.ts` の移植。05 章）。
//
// サーバーは 2 種類あり、Counterparty の API を使い分ける（2026-12-12）:
// - monapablock（Monaparty v11。既定）: counterblock 互換の JSON-RPC（`cb`）と、同じオリジンの API v2（`<オリジン>/v2`）。API v1 は無い
// - 旧来の counterblock（Monaparty v9）: JSON-RPC と、`proxy_to_counterpartyd` 経由の API v1（`cp`）
// どちらかは `apiVersion()` が判定する（URL ごとに 1 回。取引の組み立て・生の取引・mempool などは、その結果で切り替える）。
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

/** 使う Counterparty の API。`v2`: API v2（monapablock）、`v1`: `proxy_to_counterpartyd`（旧来の counterblock）。 */
export type ApiVersion = 'v2' | 'v1';

/** API v2 の問い合わせの値（`undefined` は送らない）。API v1 では、同じ名前の引数として送る。 */
export type ComposeParams = Record<string, string | number | boolean | undefined>;

/** 取引の組み立て（compose / create_*）の結果。`hex` は未署名の取引で、信用しない（呼び出し側が検証する）。`fee` はサーバーの見積もり（satoshi）。 */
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
  /** counterblock の JSON-RPC の URL（`https://mb.monachaya.party/api` など）。 */
  readonly url: string;
  /** API v2 の URL（`url` と同じオリジンの `/v2`）。 */
  readonly v2Url: string;
  private readonly fetchFn: FetchLike;
  /** API v2 の `/v2/` が答えるネットワークと照合する値（無ければ照合しない）。 */
  private readonly network: string | undefined;
  private version: Promise<ApiVersion> | undefined;

  /**
   * `options.network`: API v2 のネットワークの照合に使う。`options.version`: 判定を省いて、この API を使う（テスト用）。
   */
  constructor(url: string, fetchFn?: FetchLike, options: { network?: 'mainnet' | 'testnet'; version?: ApiVersion } = {}) {
    this.url = url;
    this.v2Url = `${/^[a-z]+:\/\/[^/?#]*/iu.exec(url)?.[0] ?? ''}/v2`;
    this.network = options.network;
    if (options.version !== undefined) this.version = Promise.resolve(options.version);
    this.fetchFn = fetchFn ?? ((globalThis as { fetch?: FetchLike }).fetch as FetchLike);
    if (!this.fetchFn) throw new Error('counterblock: fetch is not available');
  }

  /**
   * 使う API を判定する（URL ごとに 1 回。失敗したときは覚えず、次の呼び出しで判定し直す）。
   *   1. counterblock か（`get_chain_block_height` が数を返す）。違えば `Not a Counterblock API`
   *   2. 同じオリジンの `/v2/` が API v2 の情報を返せば `v2`。ネットワークが違えば `API network mismatch`
   *   3. `proxy_to_counterpartyd`（`get_running_info`）が答えれば `v1`
   *   4. どれも無ければ `No Counterparty API`
   */
  apiVersion(): Promise<ApiVersion> {
    this.version ??= this.detect().catch((e: unknown) => {
      this.version = undefined;
      throw e;
    });
    return this.version;
  }

  private async detect(): Promise<ApiVersion> {
    if (!Number.isSafeInteger(await this.cb('get_chain_block_height', {}))) return fail('Not a Counterblock API');
    let info: unknown;
    try {
      info = await this.getV2('/', {});
    } catch {
      info = undefined; // `/v2/` が無い（404・CORS・JSON でない）
    }
    const result = isObject(info) ? info['result'] : undefined;
    if (isObject(result) && typeof result['network'] === 'string') {
      if (this.network !== undefined && result['network'] !== this.network) return fail('API network mismatch');
      return 'v2';
    }
    try {
      await this.cp('get_running_info', {});
      return 'v1';
    } catch {
      return fail('No Counterparty API');
    }
  }

  /** API v2 を GET で呼び、応答の全体を返す。エラーは、サーバーの応答（`{ error: '…' }`）をそのまま投げる（呼び出し側が文言を読む）。 */
  private async getV2(path: string, query: ComposeParams): Promise<Json> {
    const qs = Object.entries(query)
      .flatMap(([k, v]) => (v === undefined ? [] : [`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`]))
      .join('&');
    let json: unknown;
    try {
      json = await (await this.fetchFn(`${this.v2Url}${path}${qs ? `?${qs}` : ''}`)).json();
    } catch {
      return fail('api dead');
    }
    if (!isObject(json)) return fail('api dead');
    if ('error' in json) throw json;
    return json;
  }

  /** API v2 を呼び、`result` を返す。`path` は `/addresses/…` のような v2 の中のパス（値は呼び出し側が確かめたもの）。 */
  async v2(path: string, query: ComposeParams = {}): Promise<any> {
    return (await this.getV2(path, query))['result'];
  }

  /** API v2 の一覧を全件取る（`next_cursor` をたどる。`V2_MAX_PAGES` を超えたら例外）。 */
  async v2All(path: string, query: ComposeParams = {}): Promise<Json[]> {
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

  private async httpPost(body: string): Promise<{ result?: unknown }> {
    let json: unknown;
    try {
      const response = await this.fetchFn(this.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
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

  /** counterparty-server のメソッドを、counterblock の経由で呼ぶ。 */
  async cp(method: string, params: unknown): Promise<any> {
    if (!isObject(params)) return fail('Invalid argument');
    return this.cb('proxy_to_counterpartyd', { method, params });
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
        return fail(`Method not supported: ${method}. Use counterBlock() or counterParty() instead.`);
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

  /** そのアドレスが関わる、未確認の取引（API v2 は mempool のイベント、v1 は `get_mempool` の行）。 */
  async getMempool(address: string, page: number, limit: number): Promise<any> {
    const mine: unknown[] =
      (await this.apiVersion()) === 'v2'
        ? await this.v2All('/addresses/mempool', { addresses: address })
        : ((await this.cp('get_mempool', {})) || []).filter((entry: unknown) => JSON.stringify(entry).includes(`"${address}"`));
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

  /** 今のブロック高（`get_chain_block_height`。v1・v2 のどちらのサーバーにもある）。取れなければ null。 */
  async blockHeight(): Promise<number | null> {
    const h: unknown = await this.cb('get_chain_block_height', {});
    return typeof h === 'number' && Number.isSafeInteger(h) && h >= 0 ? h : null;
  }

  /**
   * 取引を組み立てる。API v2 は `/v2/addresses/<source>/compose/<kind>`、v1 は `create_<kind>`。未承認の UTXO も使う。
   * UTXO は `lock` が false ならロックしない。`feePerKb`: 手数料率（satoshi/kB。v2 には satoshi/vbyte に直して渡す）。
   * `params` の名前は v1・v2 で同じ（destination・asset・quantity・memo・flags・transfer_destination など）。
   */
  async compose(source: string, kind: 'send' | 'sweep' | 'issuance', params: ComposeParams, feePerKb: number, lock = false): Promise<Composed> {
    let hex: unknown;
    let fee: unknown;
    if ((await this.apiVersion()) === 'v2') {
      const r: unknown = await this.v2(`/addresses/${encodeURIComponent(source)}/compose/${kind}`, {
        ...params,
        sat_per_vbyte: feePerKb / 1000,
        allow_unconfirmed_inputs: true,
        disable_utxo_locks: !lock,
        verbose: true,
      });
      [hex, fee] = isObject(r) ? [r['rawtransaction'], r['btc_fee']] : [];
    } else {
      const args: Record<string, unknown> = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined));
      // v1 の create_send・create_sweep は memo を省けない（無しは null）
      if (kind !== 'issuance') args['memo'] ??= null;
      const r: unknown = await this.cp(`create_${kind}`, {
        source,
        ...args,
        fee_per_kb: feePerKb,
        allow_unconfirmed_inputs: true,
        extended_tx_info: true,
        disable_utxo_locks: !lock,
      });
      [hex, fee] = isObject(r) ? [r['tx_hex'], r['btc_fee']] : [];
    }
    if (typeof hex !== 'string' || typeof fee !== 'number' || !Number.isSafeInteger(fee) || fee < 0) return fail('Unexpected compose response');
    return { hex, fee };
  }

  /**
   * 取引の生データ（16 進）を取る。応答は `{ <txid>: <16 進> }`。中身は信用せず、呼び出し側が txid を照合する（`raw.ts`）。
   * API v2 は `/bitcoin/transactions/<txid>` を 1 件ずつ、v1 は `getrawtransaction_batch` でまとめて（無い txid が 1 つでもあると全体がエラー）。
   */
  async getRawTransactions(txids: readonly string[]): Promise<unknown> {
    if (!txids.every((id) => TXID.test(id))) return fail('Invalid argument');
    if ((await this.apiVersion()) === 'v1') return this.cp('getrawtransaction_batch', { txhash_list: [...txids], verbose: false });
    const out: Record<string, unknown> = {};
    for (const id of txids) {
      const r: unknown = await this.v2(`/bitcoin/transactions/${id}`);
      out[id] = isObject(r) ? r['hex'] : undefined;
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

/**
 * monapablock の v9 との照合（`MB_V9_URL`）で、台帳を使う API が止まっているときのエラーか。
 * JSON-RPC は `{ error: { data: { v9_guard } } }`、API v2 は `{ error, v9_guard }`（HTTP 503）。
 * 止まっている間も、MONA だけのメソッド（`get_chain_*`・`broadcast_tx`）・`/v2/`・`/v2/bitcoin/*`・MONA の compose/send は動く。
 */
export function isLedgerStopped(e: unknown): boolean {
  if (!isObject(e)) return false;
  if (isObject(e['v9_guard'])) return true;
  const err = e['error'];
  const data = isObject(err) ? err['data'] : undefined;
  return isObject(data) && isObject(data['v9_guard']);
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

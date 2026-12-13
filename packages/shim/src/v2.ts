// `counterPartyV2(path, params)`: Counterparty の API v2（monapablock の `/v2`）を GET で呼ぶ。PseudoMpurse だけの追加（拡張機能版には無い）。
//
// - monapablock は API v1 を中継しないので、`counterParty()` の代わりに使う。接続先は、シムのネットワークの公開 API と同じオリジンの `/v2`。
// - サーバーのレート制限（IP ごと。HTTP 429）に当たったら、待ってからやり直す。`Retry-After` は CORS で読めないので、待ち時間は固定。
// - 応答は、API v2 の JSON をそのまま返す（`{ result, next_cursor?, result_count? }`）。続きは `params.cursor` に `next_cursor` を渡す。
// - reject の値は `counterBlock()` などと同じ形: 通信できない・JSON でないときは `{ error: 'api dead' }`、引数が違えば
//   `{ error: 'Invalid argument' }`、サーバーのエラーは応答の JSON（`{ error: '…' }`）そのもの。

/** `fetch` の最小の型（GET だけ）。 */
export type V2Fetch = (url: string) => Promise<{ status: number; json(): Promise<unknown> }>;

export interface V2Deps {
  readonly fetch: V2Fetch;
  readonly sleep: (ms: number) => Promise<void>;
  readonly log?: (message: string, detail?: unknown) => void;
}

/**
 * 429 のときに待つ時間（ミリ秒）。合計 30 秒で、monapablock の制限の窓（30 秒）を超える。
 * これを使い切っても 429 なら、サーバーの応答で reject する。
 */
export const RETRY_WAITS = [2_000, 4_000, 8_000, 16_000] as const;

/** パスの各部分に使える文字（URL の予約文字・`?`・`#` は除く。`%` は符号化済みの値のため）。 */
const SEGMENT = /^[A-Za-z0-9_.~:%-]+$/u;

type Query = Record<string, unknown>;

const fail = (error: string): never => {
  throw { error };
};

const isObject = (value: unknown): value is Query => Object.prototype.toString.call(value) === '[object Object]';

/** `/v2` の後ろのパス。先頭の `/v2` は付けても付けなくてもよい。`.`・`..`・空の部分・使えない文字は拒否する。 */
export function v2Path(path: unknown): string {
  if (typeof path !== 'string') return fail('Invalid argument');
  const segments = path.replace(/^\/?(?:v2(?:\/|$))?/u, '').split('/');
  if (segments.at(-1) === '') segments.pop(); // 末尾の `/`
  if (segments.some((s) => !SEGMENT.test(s) || s === '.' || s === '..')) return fail('Invalid argument');
  return segments.map((s) => `/${s}`).join('') || '/';
}

/** 問い合わせの文字列。値は文字列・数・真偽、またはその配列（`,` でつなぐ。API v2 の複数指定の形）。`undefined`・`null` は送らない。 */
export function v2Query(params: unknown): string {
  if (params === undefined || params === null) return '';
  if (!isObject(params)) return fail('Invalid argument');
  const one = (v: unknown): string =>
    typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) ? String(v) : fail('Invalid argument');
  const pairs = Object.entries(params).flatMap(([k, v]) =>
    v === undefined || v === null ? [] : [`${encodeURIComponent(k)}=${encodeURIComponent(Array.isArray(v) ? v.map(one).join(',') : one(v))}`],
  );
  return pairs.length === 0 ? '' : `?${pairs.join('&')}`;
}

export class CounterpartyV2 {
  /** `https://mb.monachaya.party/v2` など。 */
  readonly baseUrl: string;
  private readonly deps: V2Deps;

  /** `apiUrl`: シムの Counterblock の URL。同じオリジンの `/v2` を使う。 */
  constructor(apiUrl: string, deps: V2Deps) {
    this.baseUrl = `${new URL(apiUrl).origin}/v2`;
    this.deps = deps;
  }

  async call(path: unknown, params?: unknown): Promise<any> {
    const url = `${this.baseUrl}${v2Path(path)}${v2Query(params)}`;
    for (let attempt = 0; ; attempt++) {
      let status: number;
      let json: unknown;
      try {
        const response = await this.deps.fetch(url);
        status = response.status;
        json = await response.json();
      } catch {
        return fail('api dead');
      }
      const wait = RETRY_WAITS[attempt];
      if (status === 429 && wait !== undefined) {
        this.deps.log?.(`counterPartyV2: 429（レート制限）。${wait / 1000} 秒待ってやり直します`, url);
        await this.deps.sleep(wait);
        continue;
      }
      if (!isObject(json)) return fail('api dead');
      if (status >= 400 || 'error' in json) throw json;
      return json;
    }
  }
}

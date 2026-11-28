// @pseudo-mpurse/protocol
//
// シム（サイトのオリジン）とウォレット（専用オリジン）の間の postMessage の型と検査（04 章）。
// シムとウォレットのバージョンとは別に、プロトコルのバージョンを管理する。
// ウォレットは、1 つ前のプロトコルバージョンのシムからの要求も受け付ける。
//
// 受け取る側は、相手を信用しない: `parseEnvelope`・`normalizeParams` で形と値域を確かめてから使う（09 章）。
// 依存はなく、DOM にも Node にも依存しない（シムとウォレットの両方から import する）。

/** 現在のプロトコルバージョン。 */
export const PROTOCOL_VERSION = 1;

/** 他のメッセージと区別する固定値。 */
export const PROTOCOL_NAME = 'pseudo-mpurse';

/** ウォレットが開く入口（シムが `window.open` する URL のパス。アプリの manifest `scope` の外。04 章）。 */
export const CONNECT_PATH = '/connect/';

export const METHODS = ['getAddress', 'sendAsset', 'signRawTransaction', 'signMessage', 'sendRawTransaction'] as const;
export type Method = (typeof METHODS)[number];

export const KINDS = ['hello', 'ready', 'request', 'response', 'state', 'bye'] as const;
export type Kind = (typeof KINDS)[number];

export type MemoType = 'no' | 'hex' | 'plain';

/** シムが動くネットワーク（1 つのシムが、読み込んだ `<script>` の `is_testnet` 属性で選ぶ）。ウォレットの選択中のネットワークと違えば、ウォレットは要求を処理しない（Q39）。 */
export const NETWORKS = ['mainnet', 'testnet'] as const;
export type Network = (typeof NETWORKS)[number];

/** エラー値（`window.mpurse` の reject の値。05 章。文字列は参照実装と同じで、翻訳しない）。 */
export const ERRORS = {
  cancelled: 'User Cancelled',
  invalidArgument: 'Invalid argument',
  unknown: 'Unknown Error',
  notResponding: 'Wallet not responding',
  unverifiable: 'Rejected: unverifiable transaction',
  tooManyRequests: 'Too many requests',
  /** ウォレットが選択中のネットワークと、シムのネットワークが違う（Q39）。 */
  networkMismatch: 'Network mismatch',
  /** サイトが読み込んでいるシム（SRI で固定された古い版）では、ウォレットが処理できない。ウォレットはポップアップに案内を出す（10 章 3）。 */
  shimOutdated: 'Shim outdated',
} as const;

/**
 * ウォレットが処理できる最も古いシムの版。これより古いシムからの要求は処理せず、`shimOutdated` で返して案内を出す。
 * 古いシムが動かなくなる変更をウォレットに入れるときだけ上げる（動いている古いシムを拒まない）。
 */
export const MIN_SHIM_VERSION = '0.0.0';

const VERSION = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/u;

/** シムの版（`1.2.3` の形）か。 */
export const isShimVersion = (v: unknown): v is string => typeof v === 'string' && VERSION.test(v);

/** `a` が `b` より古いか（どちらも `isShimVersion`）。 */
export function isOlderVersion(a: string, b: string): boolean {
  const x = VERSION.exec(a);
  const y = VERSION.exec(b);
  if (x === null || y === null) return false;
  for (let i = 1; i <= 3; i++) {
    if (Number(x[i]) !== Number(y[i])) return Number(x[i]) < Number(y[i]);
  }
  return false;
}

export interface Envelope {
  readonly proto: typeof PROTOCOL_NAME;
  readonly v: number;
  readonly kind: Kind;
  /** request / response の対応付け。 */
  readonly id?: string;
  /** request のみ。 */
  readonly method?: Method;
  readonly params?: unknown;
  /** request のみ。シムのネットワーク。無ければ mainnet として扱う（Q39）。 */
  readonly network?: Network;
  /** request のみ。シムの版（`1.2.3`）。`MIN_SHIM_VERSION` より古ければ、ウォレットは処理しない。 */
  readonly shim?: string;
  /** response（成功）。 */
  readonly result?: unknown;
  /** response（失敗）。文字列とは限らない（JSON-RPC のエラーオブジェクトのこともある）。 */
  readonly error?: unknown;
  /** response / state: 現在の選択アドレス（シムのキャッシュの更新用）。 */
  readonly address?: string;
}

/** 失敗を `error` に持つかどうかは、`'error' in env` で判断する（`error: undefined` も失敗）。 */
export function envelope(kind: Kind, fields: Omit<Envelope, 'proto' | 'v' | 'kind'> = {}): Envelope {
  return { proto: PROTOCOL_NAME, v: PROTOCOL_VERSION, kind, ...fields };
}

const isKind = (v: unknown): v is Kind => (KINDS as readonly unknown[]).includes(v);
export const isNetwork = (v: unknown): v is Network => (NETWORKS as readonly unknown[]).includes(v);
export const isMethod = (v: unknown): v is Method => (METHODS as readonly unknown[]).includes(v);

/** `id` の上限（文字数）。`crypto.randomUUID()`（36 文字）より十分に長い。 */
export const MAX_ID_LENGTH = 100;

/**
 * 受け取った値がエンベロープか。形が違えば null（相手のバージョンが新しすぎる場合も null。対応する `v` は 1 だけ）。
 * `params` の中身はここでは調べない（`normalizeParams`）。
 */
export function parseEnvelope(data: unknown): Envelope | null {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (d['proto'] !== PROTOCOL_NAME || d['v'] !== PROTOCOL_VERSION || !isKind(d['kind'])) return null;
  const out: { -readonly [K in keyof Envelope]: Envelope[K] } = { proto: PROTOCOL_NAME, v: PROTOCOL_VERSION, kind: d['kind'] };
  if ('id' in d) {
    if (typeof d['id'] !== 'string' || d['id'] === '' || d['id'].length > MAX_ID_LENGTH) return null;
    out.id = d['id'];
  }
  if ('method' in d) {
    if (!isMethod(d['method'])) return null;
    out.method = d['method'];
  }
  if ('params' in d) out.params = d['params'];
  if ('network' in d) {
    if (!isNetwork(d['network'])) return null;
    out.network = d['network'];
  }
  if ('shim' in d) {
    if (!isShimVersion(d['shim'])) return null;
    out.shim = d['shim'];
  }
  if ('result' in d) out.result = d['result'];
  if ('error' in d) out.error = d['error'];
  if ('address' in d) {
    if (typeof d['address'] !== 'string') return null;
    out.address = d['address'];
  }
  return out;
}

/**
 * 対応しないプロトコルバージョン（古い `v`）の要求か。ウォレットがプロトコルを上げて古い版を受け付けなくなったとき、
 * そのシム（SRI で固定されたまま）は、何も返らないと「応答なし」になるので、ウォレットは `shimOutdated` を返して案内を出す。
 * 該当すれば、応答に使う `v` と `id` を返す（応答は、シムが解釈できるよう、シムの `v` のまま返す）。
 */
export function outdatedRequest(data: unknown, current: number = PROTOCOL_VERSION): { readonly v: number; readonly id: string } | null {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (d['proto'] !== PROTOCOL_NAME || d['kind'] !== 'request') return null;
  const v = d['v'];
  const id = d['id'];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v >= current) return null;
  if (typeof id !== 'string' || id === '' || id.length > MAX_ID_LENGTH) return null;
  return { v, id };
}

// ---- 要求の引数（05 章）

export interface SendAssetParams {
  /** 宛先。空ならウォレットの画面で入力させる。 */
  readonly to: string;
  readonly asset: string;
  /** 表示単位の数量。0 以下（未指定）ならウォレットの画面で入力させる。 */
  readonly amount: number;
  readonly memoType: MemoType;
  readonly memoValue: string;
}

export interface SignMessageParams {
  readonly message: string;
}

export interface TxParams {
  readonly tx: string;
}

export type RequestParams = {
  getAddress: Record<string, never>;
  sendAsset: SendAssetParams;
  signMessage: SignMessageParams;
  signRawTransaction: TxParams;
  sendRawTransaction: TxParams;
};

/** 文字列の長さの上限。メッセージ・tx はここまで（シムから送れる大きさの目安。それを超えるものは拒否する）。 */
export const MAX_FIELD_LENGTH = 1 << 20;

const isText = (v: unknown, max = MAX_FIELD_LENGTH): v is string => typeof v === 'string' && v.length <= max;

/**
 * 要求の引数を、型と値域を確かめて作り直す（余分なフィールドは捨てる）。使えなければ null。
 * `sendAsset` は参照実装に合わせて寛容にする: 型の違うフィールドは「未指定」とし、ウォレットの画面で入力させる
 * （事前入力は、`to !== ''`・`asset !== ''`・`amount > 0`・memoType が 3 種のいずれか、のものだけ。05 章）。
 */
export function normalizeParams<M extends Method>(method: M, params: unknown): RequestParams[M] | null {
  const p = (params !== null && typeof params === 'object' && !Array.isArray(params) ? params : {}) as Record<string, unknown>;
  switch (method) {
    case 'getAddress':
      return {} as RequestParams[M];
    case 'sendAsset': {
      const amount = typeof p['amount'] === 'number' && Number.isFinite(p['amount']) && p['amount'] > 0 ? p['amount'] : 0;
      const memoType: MemoType = p['memoType'] === 'hex' || p['memoType'] === 'plain' ? p['memoType'] : 'no';
      const out: SendAssetParams = {
        to: isText(p['to'], 200) ? p['to'] : '',
        asset: isText(p['asset'], 200) ? p['asset'] : '',
        amount,
        memoType,
        memoValue: memoType !== 'no' && isText(p['memoValue'], 1000) ? p['memoValue'] : '',
      };
      return out as RequestParams[M];
    }
    case 'signMessage':
      return (isText(p['message']) ? { message: p['message'] } : null) as RequestParams[M] | null;
    case 'signRawTransaction':
    case 'sendRawTransaction':
      return (isText(p['tx']) && p['tx'] !== '' ? { tx: p['tx'] } : null) as RequestParams[M] | null;
    default:
      return null;
  }
}

const HTTPS_ORIGIN = /^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/u;
const DEV_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/u;

/**
 * サイトのオリジンとして受け付けるか（https、または手元の開発用の http の localhost・127.0.0.1・[::1]）。
 * `event.origin` は小文字の ASCII で直列化されている。`'null'`（不透明）・パス・認証情報つきは不可。
 */
export const isSiteOrigin = (origin: string): boolean => HTTPS_ORIGIN.test(origin) || DEV_ORIGIN.test(origin);

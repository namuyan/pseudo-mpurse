// サイトからの要求の受け口（04 章）。画面にも DOM にも依存しない（`window` は呼び出し側が渡す）。
//
// - 受け取るのは `event.source === window.opener` のものだけ。**最初の要求の `event.origin` を要求元として固定**し、
//   以後は別のオリジンからの要求を無視する。応答は固定したオリジンへだけ送る（`'*'` は `ready` だけ）。
// - `params` は `normalizeParams` で検査して使う。形が合わなければ、画面に出さず `Invalid argument` で返す。
// - `signRawTransaction` / `sendRawTransaction` も同じキューに入れる。検証（07 章）は画面とサービスの側が行い、
//   署名してよい取引でなければ `Rejected: unverifiable transaction` で返す。

import { envelope, ERRORS, isSiteOrigin, normalizeParams, parseEnvelope, type Method, type Network, type RequestParams } from '@pseudo-mpurse/protocol';

export interface Target {
  postMessage(message: unknown, targetOrigin: string): void;
}

export interface MessageEventLike {
  readonly origin: string;
  readonly source: unknown;
  readonly data: unknown;
}

export interface IncomingRequest<M extends Method = Method> {
  readonly id: string;
  readonly method: M;
  readonly params: RequestParams[M];
  /** 固定した要求元オリジン。 */
  readonly origin: string;
  /** シムのネットワーク（要求に無ければ mainnet。Q39）。ウォレットの選択中のネットワークと違えば、処理しない。 */
  readonly network: Network;
}

export type Outcome = { readonly result: unknown; readonly address?: string } | { readonly error: unknown };

/** 待たせる要求の上限（これを超えたら `Too many requests`）。 */
export const MAX_QUEUE = 20;

export class RequestBroker {
  private readonly queue: IncomingRequest[] = [];
  private readonly seen = new Set<string>();
  private pinned: string | null = null;
  private replies = 0;
  private readonly listeners = new Set<() => void>();

  private readonly opener: Target | null;

  constructor(opener: Target | null) {
    this.opener = opener;
  }

  /** 開いたサイトがある（シムのポップアップとして開かれた）か。 */
  get attached(): boolean {
    return this.opener !== null;
  }

  /** 固定した要求元（最初の要求が来るまで null）。 */
  get origin(): string | null {
    return this.pinned;
  }

  /** いま画面に出す要求（先頭。1 度に 1 件だけ）。 */
  get current(): IncomingRequest | null {
    return this.queue[0] ?? null;
  }

  /** これまでに返した応答の数（要求が片づいたかの判断用。エラーも数える）。 */
  get answered(): number {
    return this.replies;
  }

  get size(): number {
    return this.queue.length;
  }

  /** `ready` を送る（サイトのオリジンはまだ分からないので `'*'`。中身は何も含まない）。 */
  sendReady(): void {
    this.opener?.postMessage(envelope('ready'), '*');
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** `message` イベントを受け取る。対象でないものは、何もせず捨てる。 */
  handle(e: MessageEventLike): void {
    if (this.opener === null || e.source !== this.opener) return;
    const env = parseEnvelope(e.data);
    if (env === null || env.kind !== 'request' || env.id === undefined || env.method === undefined) return;
    if (this.pinned === null) {
      if (!isSiteOrigin(e.origin)) return;
      this.pinned = e.origin;
    } else if (e.origin !== this.pinned) {
      return;
    }
    if (this.seen.has(env.id)) return; // 再送（ready の再送のあとなど）。同じ id は 1 度だけ処理する
    this.seen.add(env.id);
    const params = normalizeParams(env.method, env.params);
    if (params === null) return this.reply(env.id, { error: ERRORS.invalidArgument });
    if (this.queue.length >= MAX_QUEUE) return this.reply(env.id, { error: ERRORS.tooManyRequests });
    this.queue.push({ id: env.id, method: env.method, params, origin: this.pinned, network: env.network ?? 'mainnet' });
    this.notify();
  }

  /** 要求に応答して、キューから外す。知らない id は無視する。 */
  respond(id: string, outcome: Outcome): void {
    const i = this.queue.findIndex((r) => r.id === id);
    if (i < 0) return;
    this.queue.splice(i, 1);
    this.reply(id, outcome);
    this.notify();
  }

  /** 残りの要求すべてを同じ失敗で返す（ポップアップを閉じる前に）。 */
  rejectAll(error: unknown): void {
    for (const r of this.queue.splice(0)) this.reply(r.id, { error });
    this.notify();
  }

  private reply(id: string, outcome: Outcome): void {
    if (this.opener === null || this.pinned === null) return;
    this.replies++;
    this.opener.postMessage(envelope('response', { id, ...outcome }), this.pinned);
  }

  private notify(): void {
    for (const fn of [...this.listeners]) fn();
  }
}

// 自主的なレート制限（各利用者が API に無理のない使い方をするため）。サーバー側の制限ではなく、クライアントが自分で守る。
//
// 規則: 直近 `windowMs`（既定 60 秒）の呼び出しが `limit` 回（既定 20）に達していたら、次の呼び出しは、直前の呼び出しから `gapMs`（既定 2 秒）あける。
// （例: 60 秒間に 25 回呼んでいれば、次に使えるのは直前の呼び出しの 2 秒後。20 回までは待たない。）
// 待つ順は呼び出した順（先着順）。API ごとに別のインスタンスを持つ（Counterblock・esplora・IPFS 画像サーバーは別のサーバー）。

export interface RateLimiterOptions {
  readonly limit?: number;
  readonly windowMs?: number;
  readonly gapMs?: number;
  /** 現在の時刻（ミリ秒）。テストで差し替える。 */
  readonly now?: () => number;
  /** 指定のミリ秒、待つ。テストで差し替える。 */
  readonly sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => (globalThis as unknown as { setTimeout(f: () => void, ms: number): unknown }).setTimeout(resolve, ms));

export class RateLimiter {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly gapMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private times: number[] = []; // 窓の中の呼び出しの時刻（古い順）
  private tail: Promise<void> = Promise.resolve(); // 順番を守るための鎖
  private queued = 0;
  private startedCount = 0;
  private completedCount = 0;

  constructor(options: RateLimiterOptions = {}) {
    this.limit = options.limit ?? 20;
    this.windowMs = options.windowMs ?? 60_000;
    this.gapMs = options.gapMs ?? 2000;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? realSleep;
  }

  /** 順番を待っている呼び出しの数（画面に「待機中」と出す用）。 */
  get waiting(): number {
    return this.queued;
  }

  /** 始めた呼び出しの数と、終わった（成功・失敗とも）数。進み具合の表示用（止まっていないことが分かる）。 */
  get stats(): { readonly started: number; readonly completed: number } {
    return { started: this.startedCount, completed: this.completedCount };
  }

  /** 順番が来たら `fn` を呼ぶ。待つのは開始の順番だけで、`fn` の実行どうしは重なってよい。`fn` の失敗は、そのまま投げる。 */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    const turn = this.tail.then(() => this.acquire());
    this.queued++;
    this.tail = turn.catch(() => undefined);
    try {
      await turn;
    } finally {
      this.queued--;
    }
    this.startedCount++;
    try {
      return await fn();
    } finally {
      this.completedCount++;
    }
  }

  private async acquire(): Promise<void> {
    for (;;) {
      const now = this.now();
      this.times = this.times.filter((t) => now - t < this.windowMs);
      const last = this.times[this.times.length - 1];
      if (this.times.length < this.limit || last === undefined) break;
      const wait = last + this.gapMs - now;
      if (wait <= 0) break;
      await this.sleep(wait);
    }
    this.times.push(this.now());
  }
}

/** `fn`（`fetch` など）を、`limiter` の順番を待ってから呼ぶものにする。 */
export function rateLimited<A extends unknown[], R>(limiter: RateLimiter, fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return (...args) => limiter.run(() => fn(...args));
}

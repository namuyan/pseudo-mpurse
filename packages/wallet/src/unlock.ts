// 解錠状態（06 章 6.1「解錠状態」「鍵素材の破棄」「署名の解錠」、Q31 ③④）。
//
// 解錠すると、復号した MONA の秘密鍵（Uint8Array。secp256k1 は Web Crypto に無いので CryptoKey にできない）を
// メモリだけに置く。最後の操作から `AUTO_LOCK_MS`（既定 10 分）で自動ロックする。
// **画面を離れる（バックグラウンド、他のタブ）だけではロックしない**（転送でアプリとブラウザを往復するため）。
// 判定は「最後の操作の時刻」との比較で行う（バックグラウンドではタイマーが止まることがあるため）。
// 画面に戻ったとき（`visibilitychange`）と 30 秒ごとに `check()` を呼ぶ（`watch`）。
//
// ロックのとき、および署名・復号が終わったときは、秘密鍵のバイト列を 0 で上書きして参照を切る。
// JavaScript では完全な消去は保証できない（GC・JIT のコピーが残りうる）ので、「確実に消せる」とは言わない。

export const AUTO_LOCK_MS = 10 * 60 * 1000;
export const CHECK_INTERVAL_MS = 30_000;

export class UnlockSession {
  private keys = new Map<string, Uint8Array>();
  private lastOperation = 0;
  private timeoutMs: number;
  private readonly now: () => number;

  constructor(timeoutMs: number = AUTO_LOCK_MS, now: () => number = Date.now) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('unlock: invalid timeout');
    this.timeoutMs = timeoutMs;
    this.now = now;
  }

  /**
   * 解錠する。`keys` は アドレス → 秘密鍵（32 バイト）。**配列を引き取る**（ロックのとき、この配列を 0 で上書きする。
   * 呼び出し側は参照を持ち続けないこと）。前の状態があれば先にロックする。
   */
  unlock(keys: ReadonlyMap<string, Uint8Array>): void {
    this.lock();
    for (const [address, key] of keys) this.keys.set(address, key);
    this.lastOperation = this.now();
  }

  /** 自動ロックまでの時間を変える（設定の変更。今の解錠にも次の判定から効く）。 */
  setTimeoutMs(ms: number): void {
    if (!Number.isFinite(ms) || ms <= 0) throw new Error('unlock: invalid timeout');
    this.timeoutMs = ms;
  }

  /** 解錠状態か。経過していれば、ここでロックする。 */
  check(): boolean {
    if (this.keys.size > 0 && this.now() - this.lastOperation >= this.timeoutMs) this.lock();
    return this.keys.size > 0;
  }

  /** 利用者の操作があったことを記録する（時間を延ばす）。ロック中は何もしない。 */
  touch(): void {
    if (this.check()) this.lastOperation = this.now();
  }

  addresses(): string[] {
    return this.check() ? [...this.keys.keys()] : [];
  }

  /**
   * 鍵のコピーを `fn` に渡し、終わったら（失敗しても）コピーを 0 で上書きする。ロック中なら `unlock: locked`
   * （呼び出し側は Vault のパスワードを入力させてから `unlock` する。Q31 ④）。アドレスが無ければ `unlock: unknown address`。
   */
  async withKey<T>(address: string, fn: (key: Uint8Array) => Promise<T> | T): Promise<T> {
    if (!this.check()) throw new Error('unlock: locked');
    const key = this.keys.get(address);
    if (!key) throw new Error('unlock: unknown address');
    const copy = Uint8Array.from(key);
    try {
      return await fn(copy);
    } finally {
      copy.fill(0);
      this.touch();
    }
  }

  /** ロックする（手動・自動）。保持している鍵を 0 で上書きして参照を切る。 */
  lock(): void {
    for (const key of this.keys.values()) key.fill(0);
    this.keys = new Map();
  }

  /**
   * 30 秒ごとに `check()` する。`onLock` は、自動でロックされたときに呼ぶ（画面をロック画面にする）。
   * 戻り値は停止する関数。画面に戻ったとき（`visibilitychange`）にも `check()` を呼ぶのは、呼び出し側の役目。
   */
  watch(onLock?: () => void): () => void {
    const id = setInterval(() => {
      const was = this.keys.size > 0;
      if (!this.check() && was) onLock?.();
    }, CHECK_INTERVAL_MS);
    return () => clearInterval(id);
  }
}

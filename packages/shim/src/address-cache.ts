// アドレスのキャッシュ（03 章 3、Q5）。承認時にウォレットが返したアドレスを、サイトのオリジンの localStorage に置く。
// 利用者の操作の外（ページの読み込み時など）の `getAddress()` は、ポップアップを開かずに即答できる。アドレスは公開情報で、署名はウォレットが実際の選択アドレスで行うので、
// 値を書き換えられても資金のリスクはない（損をするのはそのサイト自身）。取り消しは `pseudoDisconnect()`。

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{25,40}$/u;

export class AddressCache {
  private readonly key: string;
  private readonly storage: StorageLike | null;

  /** `walletOrigin` ごとに別のキー（別のウォレット・ネットワークのアドレスを混ぜない）。`storage` が使えないときは null。 */
  constructor(walletOrigin: string, storage: StorageLike | null) {
    this.key = `pseudo-mpurse:v1:${walletOrigin}:address`;
    this.storage = storage;
  }

  get(): string | null {
    try {
      const v = this.storage?.getItem(this.key) ?? null;
      return v !== null && ADDRESS.test(v) ? v : null;
    } catch {
      return null;
    }
  }

  /** アドレスの形でなければ保存しない。保存できなくても例外にしない。 */
  set(address: unknown): void {
    if (typeof address !== 'string' || !ADDRESS.test(address)) return;
    try {
      this.storage?.setItem(this.key, address);
    } catch {
      // 保存できなくても動かす
    }
  }

  clear(): void {
    try {
      this.storage?.removeItem(this.key);
    } catch {
      // 同上
    }
  }
}

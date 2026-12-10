// アセットの情報（表示名 `NAME.SPACE`・説明・分割可否）の保存。ブラウザ・アプリの両方の文脈で使う（公開情報なので、鍵とは別）。
// サブアセットは、API ではアセット ID（`A` + 数字）で扱うが、画面には表示名で出す。
// 表示名・分割可否は発行後に変わらないが、説明は発行者が変えられるので、期限（7 日）が切れたら取り直す。
// 分割の可否は、送金の検証にも使う（`divisible`。サーバーが以前と違う答えを返したら送らない）。
// 画面にも IndexedDB にも依存しない（保存先は引数で受け取る。`asset-info-store-idb.ts`）。

import type { AssetInfoCache, CachedAssetInfo } from '@pseudo-mpurse/core';

/** 保存した情報を、そのまま使う期間。過ぎたら（説明が変わったかもしれないので）取り直す。 */
export const ASSET_INFO_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface AssetInfoRecord extends CachedAssetInfo {
  readonly savedAt: number;
}

/** ネットワークごとの保存先。 */
export interface AssetInfoStore {
  all(): Promise<AssetInfoRecord[]>;
  put(record: AssetInfoRecord): Promise<void>;
}

export class MemoryAssetInfoStore implements AssetInfoStore {
  readonly map = new Map<string, AssetInfoRecord>();
  async all() {
    return [...this.map.values()];
  }
  async put(record: AssetInfoRecord) {
    this.map.set(record.asset, record);
  }
}

/**
 * 保存先の写しをメモリに持つ（`load` で読む）。`get`・`put` は同期で、`put` は保存先にも書く（失敗しても画面は変えない）。
 * `names` は、表示名だけを期限なしで返す（表示名は変わらないので、期限が切れていても使える）。
 */
export class AssetInfoDb implements AssetInfoCache {
  private readonly map = new Map<string, AssetInfoRecord>();
  /** 読み込みが終わると解決する（失敗しても解決する。そのときは空のキャッシュ）。 */
  readonly ready: Promise<void>;

  private readonly store: AssetInfoStore;
  private readonly now: () => number;

  constructor(store: AssetInfoStore, now: () => number = Date.now) {
    this.store = store;
    this.now = now;
    this.ready = store.all().then(
      (records) => {
        for (const r of records) this.map.set(r.asset, r);
      },
      () => undefined,
    );
  }

  /** 期限内のものだけ返す。 */
  get(asset: string): CachedAssetInfo | undefined {
    const r = this.map.get(asset);
    return r !== undefined && this.now() - r.savedAt < ASSET_INFO_TTL_MS ? r : undefined;
  }

  put(info: CachedAssetInfo): void {
    const record: AssetInfoRecord = { asset: info.asset, longname: info.longname, description: info.description, divisible: info.divisible, savedAt: this.now() };
    this.map.set(record.asset, record);
    void this.store.put(record).catch(() => undefined);
  }

  /** 保存済みの分割の可否。期限は見ない（発行後に変わらないので、送金の検証で、今回の応答と照らし合わせる）。無ければ undefined。 */
  divisible(asset: string): boolean | undefined {
    return this.map.get(asset)?.divisible;
  }

  /** 保存済みの表示名（サブアセットでなければ空）。期限は見ない。無ければ undefined。 */
  longname(asset: string): string | undefined {
    return this.map.get(asset)?.longname;
  }
}

/** サブアセットのアセット ID（`A` + 数字）か。通常のアセット名（英大文字）には表示名が無い。 */
export const isNumericAsset = (asset: string): boolean => /^A\d+$/u.test(asset);

// モナカードのサムネイル（アプリの文脈だけ）。所有するモナカードの画像を IPFS の画像サーバーから取り、縮小して保存する。
// 画面にも DOM にも依存しない（取得・縮小・保存は引数で受け取る。`thumbnail-shrink.ts`・`thumbnail-store-idb.ts`）。
//
// - 取るのは、アセットの説明（`monacard.cid`）が示す画像。保存済みの CID と同じなら取り直さない（変わったら取り直す）。
// - 画像は信用しない: サイズの上限（10MB）、PNG・JPEG だけ、ヘッダーの寸法が大きすぎるものは、デコードする前に捨てる。
// - 失敗した画像は、このページを開いている間は取り直さない（サーバーが落ちているときに、画面を開くたびに呼ばない）。

import { monacardCid } from '@pseudo-mpurse/core';

/** 取得する画像の上限（バイト）。モナカードの仕様は 10MB 未満。 */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** デコードしてよい寸法の上限（1 辺・画素数）。仕様の最大は 1260×1800。展開で大量のメモリを使う画像を避ける。 */
export const MAX_SIDE = 8192;
export const MAX_PIXELS = 25_000_000;
/** 同時に取りに行く数。画像サーバーに負荷をかけすぎない。 */
export const CONCURRENCY = 2;

export interface ThumbnailRecord {
  readonly asset: string;
  /** 取り込んだときの画像の CID（変わったか、の判定に使う）。 */
  readonly cid: string;
  /** 縮小後の画像（`type` は `image/webp` または `image/jpeg`）。 */
  readonly type: string;
  readonly data: ArrayBuffer;
  readonly savedAt: number;
}

/** ネットワークごとの保存先。 */
export interface ThumbnailStore {
  get(asset: string): Promise<ThumbnailRecord | null>;
  put(record: ThumbnailRecord): Promise<void>;
  /** 保存済みのアセットと CID。 */
  cids(): Promise<Map<string, string>>;
  stats(): Promise<{ count: number; bytes: number }>;
  clear(): Promise<void>;
}

export class MemoryThumbnailStore implements ThumbnailStore {
  private readonly map = new Map<string, ThumbnailRecord>();
  async get(asset: string) {
    return this.map.get(asset) ?? null;
  }
  async put(record: ThumbnailRecord) {
    this.map.set(record.asset, record);
  }
  async cids() {
    return new Map([...this.map].map(([k, v]) => [k, v.cid]));
  }
  async stats() {
    return { count: this.map.size, bytes: [...this.map.values()].reduce((n, r) => n + r.data.byteLength, 0) };
  }
  async clear() {
    this.map.clear();
  }
}

/** PNG・JPEG のヘッダーから寸法を読む（デコードしない）。PNG・JPEG でなければ、読めなければ null。 */
export function imageSize(bytes: Uint8Array): { type: 'image/png' | 'image/jpeg'; width: number; height: number } | null {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 24 && v.getUint32(0) === 0x89504e47 && v.getUint32(4) === 0x0d0a1a0a && v.getUint32(12) === 0x49484452) {
    return { type: 'image/png', width: v.getUint32(16), height: v.getUint32(20) };
  }
  if (bytes.length < 4 || v.getUint16(0) !== 0xffd8) return null;
  let i = 2;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) return null;
    const m = bytes[i + 1]!;
    if (m === 0xff) {
      i++; // 詰め物
      continue;
    }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      i += 2; // 長さを持たないマーカー
      continue;
    }
    if (m === 0xda) return null; // 画像の本体に入った（寸法の情報が無い）
    const length = v.getUint16(i + 2);
    const sof = m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
    if (sof) return i + 9 <= bytes.length ? { type: 'image/jpeg', height: v.getUint16(i + 5), width: v.getUint16(i + 7) } : null;
    i += 2 + length;
  }
  return null;
}

/** デコードして縮小してよい画像か（寸法が 1 以上で、上限以内）。 */
export const sizeOk = (s: { width: number; height: number }): boolean =>
  s.width >= 1 && s.height >= 1 && s.width <= MAX_SIDE && s.height <= MAX_SIDE && s.width * s.height <= MAX_PIXELS;

export type FetchImage = (url: string, init: { credentials: 'omit'; referrerPolicy: 'no-referrer'; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

/** 画像サーバー（`<base>/<CID>`）から画像のバイト列を取る。上限（10MB）を超えるもの、応答が失敗のものは投げる。 */
export async function loadImage(base: string, cid: string, fetchImage: FetchImage, timeoutMs = 20_000): Promise<Uint8Array> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImage(`${base.replace(/\/+$/u, '')}/${cid}`, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: controller.signal });
    if (!res.ok) throw new Error('image: bad status');
    const length = Number(res.headers.get('content-length'));
    if (Number.isFinite(length) && length > MAX_IMAGE_BYTES) throw new Error('image: too large');
    const buffer = await res.arrayBuffer();
    if (buffer.byteLength > MAX_IMAGE_BYTES) throw new Error('image: too large');
    return new Uint8Array(buffer);
  } finally {
    clearTimeout(timer);
  }
}

export interface Shrunk {
  readonly type: string;
  readonly data: ArrayBuffer;
}

export interface CardAsset {
  readonly asset: string;
  /** アセットの説明（モナカードなら JSON。そうでなければ対象外）。 */
  readonly description: unknown;
}

export interface SyncResult {
  /** 取り込んだ（新しい・CID が変わった）数。 */
  readonly fetched: number;
  /** すでに最新で、取らなかった数。 */
  readonly current: number;
  readonly failed: number;
}

export interface SyncOptions {
  /** true なら、まだ保存していないアセットだけ取る（受け取り時。CID の変更は確かめない）。 */
  readonly onlyMissing?: boolean;
  readonly onProgress?: (done: number, total: number) => void;
  /** true なら、このページで失敗したものも取り直す（利用者が押した一括の確認。自動の取得は、失敗を繰り返さない）。 */
  readonly retryFailed?: boolean;
}

export interface ThumbnailDeps {
  readonly store: ThumbnailStore;
  /** 画像サーバーの URL（設定で変えられるので、呼ぶたびに読む）。 */
  readonly baseUrl: () => string;
  readonly fetchImage: FetchImage;
  /** 縮小（ブラウザの canvas）。 */
  readonly shrink: (bytes: Uint8Array, size: { type: string; width: number; height: number }) => Promise<Shrunk>;
  readonly now?: () => number;
}

export class ThumbnailService {
  private readonly deps: ThumbnailDeps;
  private readonly failed = new Set<string>();

  constructor(deps: ThumbnailDeps) {
    this.deps = deps;
  }

  /** 所有するアセットのうち、モナカードの画像を取り込む（新しい・CID が変わったもの）。1 つの失敗は、ほかを止めない。 */
  async sync(assets: readonly CardAsset[], options: SyncOptions = {}): Promise<SyncResult> {
    const cards = new Map<string, string>(); // asset → cid（同じアセットは 1 つ）
    for (const a of assets) {
      const cid = monacardCid(a.description);
      if (cid !== null) cards.set(a.asset, cid);
    }
    const stored = await this.deps.store.cids();
    const todo: [string, string][] = [];
    let current = 0;
    for (const [asset, cid] of cards) {
      const have = stored.get(asset);
      if (have === cid || (options.onlyMissing === true && have !== undefined)) current++;
      else if (options.retryFailed === true || !this.failed.has(`${asset}:${cid}`)) todo.push([asset, cid]);
    }
    let fetched = 0;
    let failed = 0;
    let done = 0;
    const queue = [...todo];
    const worker = async (): Promise<void> => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
        try {
          await this.fetchOne(next[0], next[1]);
          fetched++;
        } catch {
          failed++;
          this.failed.add(`${next[0]}:${next[1]}`);
        }
        options.onProgress?.(++done, todo.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker));
    return { fetched, current, failed };
  }

  private async fetchOne(asset: string, cid: string): Promise<void> {
    const bytes = await loadImage(this.deps.baseUrl(), cid, this.deps.fetchImage);
    const size = imageSize(bytes);
    if (size === null || !sizeOk(size)) throw new Error('image: unsupported');
    const shrunk = await this.deps.shrink(bytes, size);
    await this.deps.store.put({ asset, cid, type: shrunk.type, data: shrunk.data, savedAt: (this.deps.now ?? Date.now)() });
  }
}

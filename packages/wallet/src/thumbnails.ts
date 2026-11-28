// モナカードのサムネイル（アプリの文脈だけ）。所有するモナカードの画像を IPFS の画像サーバーから取り、縮小して保存する。
// 画面にも DOM にも依存しない（取得・縮小・保存は引数で受け取る。`thumbnail-shrink.ts`・`thumbnail-store-idb.ts`）。
//
// - 取るのは、アセットの説明（`monacard.cid`）が示す画像。保存済みの CID と同じなら取り直さない（変わったら取り直す）。
// - 画像は信用しない: サイズの上限（10MB）、PNG・JPEG だけ、ヘッダーの寸法が大きすぎるものは、デコードする前に捨てる。
//   確かめは、本体を全部読む前に行う: 応答の Content-Type・Content-Length を見て、本体は少しずつ読み、先頭のバイト（PNG・JPEG の印）と
//   ヘッダーの寸法が条件に合わなければ、その時点で読むのをやめる。Content-Length が無い・偽りでも、読んだ量が上限（10MB）を超えたら、やめる。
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
  /** あれば、少しずつ読んで確かめる。無ければ（古い環境）、`arrayBuffer()` で読み、読んだあとに確かめる。 */
  body?: ReadableStream<Uint8Array> | null;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

/** 受け付ける Content-Type（無い場合も受け付ける）。IPFS のサーバーは `application/octet-stream` を返すことがある。中身は、印と寸法で確かめる。 */
const ALLOWED_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'application/octet-stream']);
/** 寸法が見つかるまで待つ先頭の大きさ（バイト）。JPEG は、寸法の前に EXIF・ICC などが入ることがある。これを超えても寸法が分からなければ、捨てる。 */
export const HEADER_LIMIT = 1024 * 1024;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const startsWith = (bytes: Uint8Array, signature: readonly number[]): boolean => signature.every((b, i) => i >= bytes.length || bytes[i] === b);

/**
 * 先頭のバイトから、画像として受け付けてよいかを確かめる（デコードしない）。`ok`: PNG・JPEG で、寸法が上限以内。`bad`: 受け付けない
 * （PNG・JPEG の印でない、寸法が上限を超える、`final`（これ以上読めない）か先頭の上限を超えても寸法が分からない）。`more`: まだ分からない（続きを読む）。
 */
export function checkHeader(bytes: Uint8Array, final = false): 'ok' | 'more' | 'bad' {
  const png = startsWith(bytes, PNG_SIGNATURE);
  if (!png && !startsWith(bytes, JPEG_SIGNATURE)) return 'bad'; // 印が合わない（HTML・SVG・GIF・壊れたものなど）
  const size = imageSize(bytes);
  if (size !== null) return sizeOk(size) ? 'ok' : 'bad';
  return final || bytes.length > HEADER_LIMIT ? 'bad' : 'more';
}

function concat(chunks: readonly Uint8Array[], total: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/**
 * 画像サーバー（`<base>/<CID>`）から画像のバイト列を取る。次のものは、本体を全部読まずに投げる:
 * 応答が失敗、Content-Type が画像（PNG・JPEG）でない、宣言の大きさが上限（10MB）を超える、先頭が PNG・JPEG の印でない、
 * 寸法が上限を超える、読んだ量が上限を超える（宣言が無い・偽りのとき）。
 */
export async function loadImage(base: string, cid: string, fetchImage: FetchImage, timeoutMs = 20_000): Promise<Uint8Array> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImage(`${base.replace(/\/+$/u, '')}/${cid}`, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: controller.signal });
    if (!res.ok) throw new Error('image: bad status');
    const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (type !== '' && !ALLOWED_TYPES.has(type)) throw new Error('image: bad content type');
    const length = Number(res.headers.get('content-length'));
    if (Number.isFinite(length) && length > MAX_IMAGE_BYTES) throw new Error('image: too large');
    if (!res.body) {
      const buffer = await res.arrayBuffer();
      if (buffer.byteLength > MAX_IMAGE_BYTES) throw new Error('image: too large');
      const bytes = new Uint8Array(buffer);
      if (checkHeader(bytes, true) !== 'ok') throw new Error('image: unsupported');
      return bytes;
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    let verified = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value === undefined || value.length === 0) continue;
        chunks.push(value);
        total += value.length;
        if (total > MAX_IMAGE_BYTES) throw new Error('image: too large');
        if (!verified) {
          const verdict = checkHeader(concat(chunks, total));
          if (verdict === 'bad') throw new Error('image: unsupported');
          verified = verdict === 'ok';
        }
      }
    } catch (e) {
      void reader.cancel().catch(() => undefined); // 残りは読まない
      controller.abort();
      throw e;
    }
    const bytes = concat(chunks, total);
    if (!verified && checkHeader(bytes, true) !== 'ok') throw new Error('image: unsupported');
    return bytes;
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
  /** 取る画像が決まったとき（`done` = 0）と、1 枚ごと（成功・失敗とも）に呼ぶ。`total` は取る数（保存済みで CID が同じものは含まない）。 */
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
    if (todo.length > 0) options.onProgress?.(0, todo.length);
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

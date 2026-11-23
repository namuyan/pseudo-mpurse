// `ThumbnailStore` の IndexedDB 版（アプリの文脈だけ）。Vault とは別の DB（`pseudo-mpurse-thumbnails`）に置く
// （スキーマの変更が Vault に影響しないように。削除しても Vault は無関係）。ネットワークごとにキーの接頭辞を分ける。
// 値は {asset, cid, type, data(ArrayBuffer), savedAt}。Blob ではなく ArrayBuffer（古い iOS の Safari で Blob の保存が不安定なため）。
// Node には IndexedDB が無く、テストでは使わない（`thumbnails.ts` の `MemoryThumbnailStore` で同じ契約を確かめる）。

import type { NetworkName } from '@pseudo-mpurse/core';
import type { ThumbnailRecord, ThumbnailStore } from './thumbnails.ts';

const DB_NAME = 'pseudo-mpurse-thumbnails';
const STORE = 'thumbnails';

const request = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

function open(): Promise<IDBDatabase> {
  const r = indexedDB.open(DB_NAME, 1);
  r.onupgradeneeded = () => r.result.createObjectStore(STORE);
  return request(r);
}

async function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    const tx = db.transaction(STORE, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    const result = await request(fn(tx.objectStore(STORE)));
    await done;
    return result;
  } finally {
    db.close();
  }
}

const isRecord = (v: unknown): v is ThumbnailRecord => {
  const r = v as Partial<ThumbnailRecord> | null;
  return r !== null && typeof r === 'object' && typeof r.asset === 'string' && typeof r.cid === 'string' && typeof r.type === 'string' && r.data instanceof ArrayBuffer && typeof r.savedAt === 'number';
};

export class IdbThumbnailStore implements ThumbnailStore {
  private readonly prefix: string;
  constructor(network: NetworkName) {
    this.prefix = `${network}/`;
  }
  private range(): IDBKeyRange {
    return IDBKeyRange.bound(this.prefix, `${this.prefix}￿`);
  }
  async get(asset: string): Promise<ThumbnailRecord | null> {
    const v: unknown = await run('readonly', (s) => s.get(this.prefix + asset));
    return isRecord(v) ? v : null; // 壊れた値は無いものとして、取り直す
  }
  async put(record: ThumbnailRecord): Promise<void> {
    await run('readwrite', (s) => s.put(record, this.prefix + record.asset));
  }
  private async all(): Promise<ThumbnailRecord[]> {
    const list: unknown[] = await run('readonly', (s) => s.getAll(this.range()));
    return list.filter(isRecord);
  }
  async cids(): Promise<Map<string, string>> {
    return new Map((await this.all()).map((r) => [r.asset, r.cid]));
  }
  async stats(): Promise<{ count: number; bytes: number }> {
    const all = await this.all();
    return { count: all.length, bytes: all.reduce((n, r) => n + r.data.byteLength, 0) };
  }
  async clear(): Promise<void> {
    await run('readwrite', (s) => s.delete(this.range()));
  }
}

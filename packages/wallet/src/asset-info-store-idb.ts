// `AssetInfoStore` の IndexedDB 版。アセットの情報だけの別の DB（`pseudo-mpurse-asset-info`）に置く
// （Vault・サムネイルとは無関係。削除しても、取り直すだけ）。ネットワークごとにキーの接頭辞を分ける。
// Node には IndexedDB が無く、テストでは使わない（`asset-info.ts` の `MemoryAssetInfoStore` で同じ契約を確かめる）。

import type { NetworkName } from '@pseudo-mpurse/core';
import type { AssetInfoRecord, AssetInfoStore } from './asset-info.ts';

const DB_NAME = 'pseudo-mpurse-asset-info';
const STORE = 'assets';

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

const isRecord = (v: unknown): v is AssetInfoRecord => {
  const r = v as Partial<AssetInfoRecord> | null;
  return r !== null && typeof r === 'object' && typeof r.asset === 'string' && typeof r.longname === 'string' && typeof r.description === 'string' && typeof r.divisible === 'boolean' && typeof r.savedAt === 'number';
};

export class IdbAssetInfoStore implements AssetInfoStore {
  private readonly prefix: string;
  constructor(network: NetworkName) {
    this.prefix = `${network}/`;
  }
  async all(): Promise<AssetInfoRecord[]> {
    const list: unknown[] = await run('readonly', (s) => s.getAll(IDBKeyRange.bound(this.prefix, `${this.prefix}￿`)));
    return list.filter(isRecord); // 壊れた値は無いものとして、取り直す
  }
  async put(record: AssetInfoRecord): Promise<void> {
    await run('readwrite', (s) => s.put(record, this.prefix + record.asset));
  }
}

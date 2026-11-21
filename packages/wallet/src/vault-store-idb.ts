// `VaultStore` の IndexedDB 版。値は `VaultRecord` の JSON 文字列（Base64 の暗号化された文字列。CryptoKey は入れない。Q31）。
// Node には IndexedDB が無く、テストでは使わない（`vault-store.ts` の `MemoryVaultStore` で同じ契約を確かめる）。
// 実機での確認は Phase 3 の画面で行う（iOS・Android。11 章 6）。

import type { NetworkName, VaultRecord } from '@pseudo-mpurse/core';
import { parseVaultFile, serializeVaultFile, type VaultStore } from './vault-store.ts';

const DB_NAME = 'pseudo-mpurse';
const STORE = 'vault';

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

/** ネットワークごとに別の Vault を持つ（mainnet は従来の鍵 'vault'、testnet は 'vault-testnet'）。 */
export class IdbVaultStore implements VaultStore {
  private readonly key: string;
  constructor(network: NetworkName = 'mainnet') {
    this.key = network === 'mainnet' ? 'vault' : 'vault-testnet';
  }
  async load(): Promise<VaultRecord | null> {
    const text = await run('readonly', (s) => s.get(this.key));
    return typeof text === 'string' ? parseVaultFile(text) : null;
  }
  async save(record: VaultRecord): Promise<void> {
    await run('readwrite', (s) => s.put(serializeVaultFile(record), this.key));
  }
  async clear(): Promise<void> {
    await run('readwrite', (s) => s.delete(this.key));
  }
}

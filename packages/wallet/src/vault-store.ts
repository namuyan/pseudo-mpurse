// Vault の保存（06 章 6.1「保存先」、Q31 ②）。
//
// 保存するのは、`core` の `encryptVault` が返す `VaultRecord`（バイト列は Base64 の暗号化された文字列）の JSON だけ。
// CryptoKey は保存しない（iOS の Safari は `null` になる）。Vault はネットワークごとに 1 つ（IndexedDB では鍵が別。mainnet と testnet は、配布も別のオリジンにできる。10 章）。
// バックアップファイル（アプリだけが書き出せる。`export-vault`）も同じ JSON。取り込むときは `parseVaultFile` で形を確かめ、
// 中身（暗号文・回数の範囲）は `decryptVault` が確かめる。

import type { VaultRecord } from '@pseudo-mpurse/core';

export interface VaultStore {
  load(): Promise<VaultRecord | null>;
  save(record: VaultRecord): Promise<void>;
  clear(): Promise<void>;
}

/** 取り込むファイルの大きさの上限（文字数）。Vault は数 KB なので、十分に余裕がある。 */
export const MAX_VAULT_FILE_LENGTH = 1 << 20;

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/u;

const isText = (v: unknown): v is string => typeof v === 'string' && BASE64.test(v);

/** `VaultRecord` の形か（暗号文の正しさは `decryptVault` が確かめる）。 */
export function isVaultRecord(v: unknown): v is VaultRecord {
  if (v === null || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  const kdf = r['kdf'] as Record<string, unknown> | null | undefined;
  return (
    r['version'] === 1 &&
    (r['network'] === 'mainnet' || r['network'] === 'testnet') &&
    kdf !== null && typeof kdf === 'object' &&
    kdf['name'] === 'PBKDF2-SHA256' &&
    Number.isSafeInteger(kdf['iterations']) &&
    isText(kdf['salt']) &&
    isText(r['iv']) &&
    isText(r['ciphertext'])
  );
}

export const serializeVaultFile = (record: VaultRecord): string => JSON.stringify(record);

/** バックアップファイル・保存された文字列を読む。形が違えば `vault: invalid file`。 */
export function parseVaultFile(text: string): VaultRecord {
  let parsed: unknown;
  try {
    if (typeof text !== 'string' || text.length > MAX_VAULT_FILE_LENGTH) throw new Error('too long');
    parsed = JSON.parse(text);
  } catch {
    throw new Error('vault: invalid file');
  }
  if (!isVaultRecord(parsed)) throw new Error('vault: invalid file');
  return parsed;
}

/** メモリだけの保存先（テスト用）。 */
export class MemoryVaultStore implements VaultStore {
  private text: string | null = null;
  load(): Promise<VaultRecord | null> {
    return Promise.resolve(this.text === null ? null : parseVaultFile(this.text));
  }
  save(record: VaultRecord): Promise<void> {
    this.text = serializeVaultFile(record);
    return Promise.resolve();
  }
  clear(): Promise<void> {
    this.text = null;
    return Promise.resolve();
  }
}

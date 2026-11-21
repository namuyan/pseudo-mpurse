// Vault（鍵の保存）の暗号化と復号（06 章 6.1）。
//
//   鍵導出: PBKDF2-HMAC-SHA256（反復 600,000 回以上。回数は Vault に保存する）
//   暗号:   AES-256-GCM、96 bit のランダム IV、AAD = "pseudo-mpurse/vault/v1/<network>"
//   パスワードの確認は GCM の認証タグで行う（チェックサムは保存しない）
//
// Q28（標準寄り）に沿って、Web Crypto（`globalThis.crypto.subtle`）を使う。ブラウザにも Node（20 以上）にもあり、
// 自前の実装より速い（PBKDF2 60 万回を純 JS で回すとブラウザで数秒かかり、画面が止まる）。
// `core` は DOM の型に依存しないので、使う分だけの最小の型をここで宣言する。

import { randomBytes, bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { base64, utf8 } from '@scure/base';
import type { NetworkName } from './networks.ts';
import { checkPassword } from './password.ts';

export const VAULT_MIN_ITERATIONS = 600_000;
/** 取り込んだファイルで、極端に大きい回数を指定されて固まるのを防ぐ上限。 */
export const VAULT_MAX_ITERATIONS = 20_000_000;

export interface VaultAccountMeta {
  readonly name: string;
  readonly source: 'hd' | 'wif';
  readonly index: number;
}

/** Vault の平文（暗号化する中身）。転送バンドルを取り込んだ Vault は `hdkey` が null。 */
export interface VaultPlain {
  readonly hdkey: {
    readonly seedVersion: 'Bip39' | 'Electrum1';
    readonly basePath: string;
    readonly mnemonic: string;
    readonly numberOfAccounts: number;
  } | null;
  /** WIF のリスト（単独の秘密鍵、または転送で受け取った鍵）。 */
  readonly privatekeys: readonly string[];
  /** Vault 作成時に生成する 16 バイトの乱数の hex。転送バンドルの照合に使う。 */
  readonly vaultId: string;
  readonly meta: {
    readonly accounts: readonly VaultAccountMeta[];
    /** HD の Vault だけ（06 章 2.5）。 */
    readonly differsFromBip32?: boolean;
  };
}

/** IndexedDB に保存する形（JSON にできる）。バイト列は Base64。 */
export interface VaultRecord {
  readonly version: 1;
  readonly network: NetworkName;
  readonly kdf: { readonly name: 'PBKDF2-SHA256'; readonly iterations: number; readonly salt: string };
  readonly iv: string;
  readonly ciphertext: string;
}

interface SubtleLike {
  importKey(
    format: 'raw',
    keyData: Uint8Array,
    algorithm: string,
    extractable: boolean,
    usages: string[],
  ): Promise<unknown>;
  deriveKey(
    algorithm: { name: 'PBKDF2'; hash: 'SHA-256'; salt: Uint8Array; iterations: number },
    baseKey: unknown,
    derivedKeyType: { name: 'AES-GCM'; length: 256 },
    extractable: boolean,
    usages: string[],
  ): Promise<unknown>;
  encrypt(
    algorithm: { name: 'AES-GCM'; iv: Uint8Array; additionalData: Uint8Array },
    key: unknown,
    data: Uint8Array,
  ): Promise<ArrayBuffer>;
  decrypt(
    algorithm: { name: 'AES-GCM'; iv: Uint8Array; additionalData: Uint8Array },
    key: unknown,
    data: Uint8Array,
  ): Promise<ArrayBuffer>;
}

function subtle(): SubtleLike {
  const s = (globalThis as { crypto?: { subtle?: SubtleLike } }).crypto?.subtle;
  if (!s) throw new Error('vault: Web Crypto is not available');
  return s;
}

const aad = (network: NetworkName): Uint8Array => utf8ToBytes(`pseudo-mpurse/vault/v1/${network}`);

/** NFKC に正規化してから UTF-8 にする（入力方法の違い、合成済みと分解済みの文字で結果が変わらないように）。 */
const passwordBytes = (password: string): Uint8Array => utf8ToBytes(password.normalize('NFKC'));

async function aesKey(
  password: string,
  salt: Uint8Array,
  iterations: number,
  usage: 'encrypt' | 'decrypt',
): Promise<unknown> {
  const s = subtle();
  const base = await s.importKey('raw', passwordBytes(password), 'PBKDF2', false, ['deriveKey']);
  return s.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  );
}

export function generateVaultId(): string {
  return bytesToHex(randomBytes(16));
}

/**
 * この端末で PBKDF2 が `targetMs` 程度（既定 750 ms）になる反復回数。初回に 1 度だけ測り、結果を Vault に保存する。
 * 下限は VAULT_MIN_ITERATIONS、上限は VAULT_MAX_ITERATIONS。
 */
export async function calibrateIterations(targetMs = 750): Promise<number> {
  const probe = 100_000;
  const base = await subtle().importKey('raw', utf8ToBytes('calibrate'), 'PBKDF2', false, ['deriveKey']);
  const start = Date.now();
  await subtle().deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: randomBytes(16), iterations: probe },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const ms = Math.max(Date.now() - start, 1);
  const n = Math.round((probe * targetMs) / ms);
  return Math.min(Math.max(n, VAULT_MIN_ITERATIONS), VAULT_MAX_ITERATIONS);
}

/**
 * Vault を暗号化する。パスワードが最低条件（06 章 6.0）を満たさなければ例外。
 * 保存のたびに salt と IV を作り直す。
 */
export async function encryptVault(
  plain: VaultPlain,
  password: string,
  network: NetworkName,
  iterations: number = VAULT_MIN_ITERATIONS,
): Promise<VaultRecord> {
  if (!checkPassword(password).ok) throw new Error('vault: password does not meet the requirements');
  if (!Number.isInteger(iterations) || iterations < VAULT_MIN_ITERATIONS || iterations > VAULT_MAX_ITERATIONS) {
    throw new Error('vault: invalid iterations');
  }
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await aesKey(password, salt, iterations, 'encrypt');
  const data = await subtle().encrypt(
    { name: 'AES-GCM', iv, additionalData: aad(network) },
    key,
    utf8ToBytes(JSON.stringify(plain)),
  );
  return {
    version: 1,
    network,
    kdf: { name: 'PBKDF2-SHA256', iterations, salt: base64.encode(salt) },
    iv: base64.encode(iv),
    ciphertext: base64.encode(new Uint8Array(data)),
  };
}

/**
 * Vault を復号する。パスワード違い・改ざん・network 違いは、区別せず同じ例外にする
 * （GCM の認証失敗）。形式の不正（バージョン、回数の範囲、Base64）も例外。
 */
export async function decryptVault(
  record: VaultRecord,
  password: string,
  network: NetworkName,
): Promise<VaultPlain> {
  const fail = (): never => {
    throw new Error('vault: decryption failed');
  };
  if (record.version !== 1 || record.network !== network || record.kdf.name !== 'PBKDF2-SHA256') return fail();
  const { iterations } = record.kdf;
  if (!Number.isInteger(iterations) || iterations < VAULT_MIN_ITERATIONS || iterations > VAULT_MAX_ITERATIONS) {
    return fail();
  }
  let plain: unknown;
  try {
    const key = await aesKey(password, base64.decode(record.kdf.salt), iterations, 'decrypt');
    const data = await subtle().decrypt(
      { name: 'AES-GCM', iv: base64.decode(record.iv), additionalData: aad(network) },
      key,
      base64.decode(record.ciphertext),
    );
    plain = JSON.parse(utf8.encode(new Uint8Array(data)));
  } catch {
    return fail();
  }
  const v = plain as Partial<VaultPlain> | null;
  if (!v || typeof v.vaultId !== 'string' || !Array.isArray(v.privatekeys) || !v.meta || !Array.isArray(v.meta.accounts)) {
    return fail();
  }
  return v as VaultPlain;
}

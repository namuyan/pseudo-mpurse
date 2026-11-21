// 転送バンドル（アプリ → ブラウザ。06 章 6.2）。アカウントの WIF とメタデータを、使い捨ての転送パスワードで暗号化する。
// シードは含めない。検査値（CRC）は付けない（Q29）。貼り付けの欠け・改ざん・パスワード違いは、AES-GCM の認証失敗になる。
//
//   文字列: pmt1.<base64url(salt(16) ‖ iv(12) ‖ ciphertext)>
//   鍵導出: HKDF-SHA256（ikm = 転送パスワードの 20 バイト、salt、info = "pseudo-mpurse/transfer/v1"）
//   暗号:   AES-256-GCM、AAD = "pseudo-mpurse/transfer/v1/<network>"

import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { base64urlnopad, utf8 } from '@scure/base';
import { address, privateKeyFromWif } from './address.ts';
import type { NetworkName } from './networks.ts';
import { parseTransferPassword } from './transfer-password.ts';
import { subtle } from './webcrypto.ts';

export const TRANSFER_PREFIX = 'pmt1.';
/** 取り込み側が拒否する、作成からの経過時間。 */
export const TRANSFER_MAX_AGE_MS = 30 * 60 * 1000;
/** 作成時刻が未来のバンドルを許す幅（端末の時計のずれ）。 */
const CLOCK_SKEW_MS = 5 * 60 * 1000;

const INFO = utf8ToBytes('pseudo-mpurse/transfer/v1');
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface TransferAccount {
  readonly address: string;
  readonly wif: string;
  /** 表示用のメタデータ（導出の再現には使わない）。 */
  readonly name: string;
  readonly source: 'hd' | 'wif';
  readonly index: number;
}

export interface TransferBundle {
  readonly vaultId: string;
  readonly network: NetworkName;
  readonly createdAt: number;
  readonly accounts: readonly TransferAccount[];
}

type Reason = 'invalid format' | 'invalid password format' | 'decryption failed' | 'expired' | 'address mismatch';
const fail = (reason: Reason): never => {
  throw new Error(`transfer: ${reason}`);
};

const aad = (network: NetworkName): Uint8Array => utf8ToBytes(`pseudo-mpurse/transfer/v1/${network}`);

async function aesKey(password: Uint8Array, salt: Uint8Array, usage: 'encrypt' | 'decrypt'): Promise<unknown> {
  return subtle().importKey('raw', hkdf(sha256, password, salt, INFO, 32), 'AES-GCM', false, [usage]);
}

/** 各 WIF から導出したアドレスが、メタデータの address と一致することを確かめる。 */
function checkAccounts(accounts: readonly TransferAccount[], network: NetworkName): void {
  for (const a of accounts) {
    let derived: string;
    try {
      derived = address(privateKeyFromWif(a.wif, network), network);
    } catch {
      return fail('invalid format');
    }
    if (derived !== a.address) fail('address mismatch');
  }
}

/**
 * バンドルの文字列を作る。`password` は `generateTransferPassword()` のバイト列（20 バイト）。
 * 作るたびに salt と IV が変わる。WIF とアドレスが合わないアカウントがあれば例外。
 */
export async function createTransferBundle(
  bundle: Omit<TransferBundle, 'createdAt'> & { readonly createdAt?: number },
  password: Uint8Array,
): Promise<string> {
  if (password.length !== 20) throw new Error('transfer: invalid password length');
  checkAccounts(bundle.accounts, bundle.network);
  const plain = { v: 1, vaultId: bundle.vaultId, network: bundle.network, createdAt: bundle.createdAt ?? Date.now(), accounts: bundle.accounts };
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const data = await subtle().encrypt(
    { name: 'AES-GCM', iv, additionalData: aad(bundle.network) },
    await aesKey(password, salt, 'encrypt'),
    utf8ToBytes(JSON.stringify(plain)),
  );
  const out = new Uint8Array(SALT_BYTES + IV_BYTES + data.byteLength);
  out.set(salt, 0);
  out.set(iv, SALT_BYTES);
  out.set(new Uint8Array(data), SALT_BYTES + IV_BYTES);
  return TRANSFER_PREFIX + base64urlnopad.encode(out);
}

/**
 * バンドルを検証して取り出す。1 つでも失敗したら例外（呼び出し側は何も保存しない）。
 * 接頭辞 → 復号（network は AAD）→ 期限 → 各 WIF とアドレスの一致、の順に確かめる。
 * `passwordText` は利用者が貼り付けた・手入力した転送パスワード（大文字小文字・区切り・I/L/O の読み替えを許す）。
 */
export async function importTransferBundle(
  text: string,
  passwordText: string,
  network: NetworkName,
  now: number = Date.now(),
): Promise<TransferBundle> {
  const body = text.replace(/\s+/gu, '');
  if (!body.startsWith(TRANSFER_PREFIX)) return fail('invalid format');
  let raw: Uint8Array;
  let password: Uint8Array;
  try {
    raw = base64urlnopad.decode(body.slice(TRANSFER_PREFIX.length));
  } catch {
    return fail('invalid format');
  }
  if (raw.length < SALT_BYTES + IV_BYTES + TAG_BYTES) return fail('invalid format');
  try {
    password = parseTransferPassword(passwordText);
  } catch {
    return fail('invalid password format');
  }
  let parsed: unknown;
  try {
    const data = await subtle().decrypt(
      { name: 'AES-GCM', iv: raw.slice(SALT_BYTES, SALT_BYTES + IV_BYTES), additionalData: aad(network) },
      await aesKey(password, raw.slice(0, SALT_BYTES), 'decrypt'),
      raw.slice(SALT_BYTES + IV_BYTES),
    );
    parsed = JSON.parse(utf8.encode(new Uint8Array(data)));
  } catch {
    return fail('decryption failed');
  }
  const p = parsed as Partial<{ v: number; vaultId: string; network: string; createdAt: number; accounts: TransferAccount[] }> | null;
  if (
    !p || p.v !== 1 || p.network !== network || typeof p.vaultId !== 'string' ||
    typeof p.createdAt !== 'number' || !Array.isArray(p.accounts) || p.accounts.length === 0 ||
    !p.accounts.every((a) => typeof a.address === 'string' && typeof a.wif === 'string' && typeof a.name === 'string' &&
      (a.source === 'hd' || a.source === 'wif') && Number.isInteger(a.index))
  ) {
    return fail('invalid format');
  }
  if (now - p.createdAt > TRANSFER_MAX_AGE_MS || p.createdAt - now > CLOCK_SKEW_MS) return fail('expired');
  checkAccounts(p.accounts, network);
  return { vaultId: p.vaultId, network, createdAt: p.createdAt, accounts: p.accounts };
}

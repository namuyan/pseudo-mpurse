// 転送パスワード（06 章 6.0・6.2）: アプリが転送のたびに作る、20 バイト（160 ビット）の使い捨ての乱数。
// 利用者が決めるパスワードは、この経路では使わせない。
//
// 符号化は Crockford Base32（@scure/base）。デコードは、小文字と `I`・`L`（→ 1）、`O`（→ 0）の
// 読み替えを受け付ける。

import { randomBytes } from '@noble/hashes/utils.js';
import { base32crockford } from '@scure/base';

export const TRANSFER_PASSWORD_BYTES = 20;

/** 表示用: `XXXX-XXXX-…`（4 文字ごとに区切る、8 グループ）。 */
export function formatTransferPassword(bytes: Uint8Array): string {
  if (bytes.length !== TRANSFER_PASSWORD_BYTES) throw new Error('transfer password: invalid length');
  return base32crockford.encode(bytes).match(/.{4}/gu)!.join('-');
}

/** 転送パスワードを新しく作る（バイト列と表示用の文字列）。 */
export function generateTransferPassword(): { bytes: Uint8Array; text: string } {
  const bytes = randomBytes(TRANSFER_PASSWORD_BYTES);
  return { bytes, text: formatTransferPassword(bytes) };
}

/** 利用者が貼り付けた・手入力した転送パスワード → バイト列（HKDF の ikm）。形式が不正なら例外。 */
export function parseTransferPassword(input: string): Uint8Array {
  const bytes = base32crockford.decode(input.replace(/[\s-]+/gu, ''));
  if (bytes.length !== TRANSFER_PASSWORD_BYTES) throw new Error('transfer password: invalid length');
  return bytes;
}

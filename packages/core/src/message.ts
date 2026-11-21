// メッセージの署名と検証（06 章 4）。参照実装（bitcore-message）と互換（V5）。
// 参照実装の署名は nonce が乱数（`signRandomK`）なので、署名文字列は毎回変わる。
// そのため「文字列の一致」ではなく、相互に検証できること（こちらの署名を bitcore が、
// bitcore の署名をこちらが検証できる）で互換を確かめる。
//
//   hash = SHA256d( varstr("Monacoin Signed Message:\n") || varstr(UTF-8 のメッセージ) )
//   署名 = base64( header(1) || r(32) || s(32) )、header = 27 + 回復 ID + 4（圧縮公開鍵）
//
// nonce は RFC6979（`@noble/curves` の既定。同じ鍵・同じメッセージなら同じ署名）。s は low-S（bitcore も同じ）。

import { secp256k1 } from '@noble/curves/secp256k1.js';
import { numberToBytesLE } from '@noble/curves/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { base64, createBase58check } from '@scure/base';
import { hash160 } from './address.ts';
import { MAINNET, TESTNET } from './networks.ts';

const base58check = createBase58check(sha256);
const MAGIC = utf8ToBytes('Monacoin Signed Message:\n');

/** Bitcoin 系の可変長整数（CompactSize）。 */
function varint(n: number): Uint8Array {
  if (n < 0xfd) return Uint8Array.of(n);
  if (n <= 0xffff) return concatBytes(Uint8Array.of(0xfd), numberToBytesLE(n, 2));
  if (n <= 0xffffffff) return concatBytes(Uint8Array.of(0xfe), numberToBytesLE(n, 4));
  throw new Error('message: too long');
}

/** 署名の対象になるハッシュ。 */
export function messageHash(message: string): Uint8Array {
  const body = utf8ToBytes(message); // 孤立サロゲートは U+FFFD になる（bitcore の Buffer と同じ）
  return sha256(sha256(concatBytes(varint(MAGIC.length), MAGIC, varint(body.length), body)));
}

/** 署名（Base64、65 バイト）。公開鍵は圧縮形式として署名する。 */
export function signMessage(privateKey: Uint8Array, message: string): string {
  // noble の 'recovered' は [回復 ID, r, s] の順。Bitcoin の署名は [27 + 回復 ID + 4, r, s]。
  const sig = secp256k1.sign(messageHash(message), privateKey, { prehash: false, format: 'recovered' });
  return base64.encode(concatBytes(Uint8Array.of(sig[0]! + 31), sig.subarray(1)));
}

/**
 * 署名の検証。署名から公開鍵を回復し、そのアドレスが `address` と一致するかを見る。
 * アドレスのネットワークは、アドレス自身のバージョンバイトから決める（参照実装と同じ）。
 * 不正な入力（アドレス・Base64・長さ・header）は、参照実装は例外だが、ここでは false を返す。
 */
export function verifyMessage(address: string, message: string, signature: string): boolean {
  try {
    const payload = base58check.decode(address);
    if (payload.length !== 21 || (payload[0] !== MAINNET.pubkeyhash && payload[0] !== TESTNET.pubkeyhash)) {
      return false;
    }
    const sig = base64.decode(signature.replace(/\s+/gu, ''));
    const header = sig[0];
    if (sig.length !== 65 || header === undefined || header < 27 || header > 34) return false;
    const compressed = header >= 31;
    const recovered = secp256k1.recoverPublicKey(
      concatBytes(Uint8Array.of((header - 27) & 3), sig.subarray(1)),
      messageHash(message),
      { prehash: false },
    );
    // 圧縮フラグのない署名は、圧縮なしの公開鍵のアドレスに対応する（bitcore と同じ）。
    const pub = compressed ? recovered : secp256k1.Point.fromBytes(recovered).toBytes(false);
    const expected = payload.subarray(1);
    const actual = hash160(pub);
    return expected.length === actual.length && expected.every((b, i) => b === actual[i]);
  } catch {
    return false;
  }
}

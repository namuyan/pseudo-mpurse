// メッセージの署名と検証（06 章 4）。参照実装（bitcore-message）と互換（V5）。
// 参照実装の署名は nonce が乱数（`signRandomK`）なので、署名文字列は毎回変わる。
// そのため「文字列の一致」ではなく、相互に検証できること（こちらの署名を bitcore が、
// bitcore の署名をこちらが検証できる）で互換を確かめる。
//
//   hash = SHA256d( varstr("Monacoin Signed Message:\n") || varstr(UTF-8 のメッセージ) )
//   署名 = base64( header(1) || r(32) || s(32) )、header = 27 + 回復 ID + 4（圧縮公開鍵）
//
// nonce は RFC6979（`@noble/curves` の既定。同じ鍵・同じメッセージなら同じ署名）。s は low-S（bitcore も同じ）。
//
// segwit（P2WPKH）のアカウントは、header を BIP137 の P2WPKH の値（39 + 回復 ID）にする（Trezor・Electrum と同じ規則。06 章 2.6）。
// 検証は、P2WPKH のアドレスに対して 39〜42 と、圧縮公開鍵の 31〜34（種類を区別しない実装の署名）を受け付ける。

import { secp256k1 } from '@noble/curves/secp256k1.js';
import { equalBytes, numberToBytesLE } from '@noble/curves/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { base64 } from '@scure/base';
import { decodeAddress, hash160, type AccountType } from './address.ts';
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

/** 署名（Base64、65 バイト）。公開鍵は圧縮形式として署名する。`type` は署名するアカウントのアドレスの種類（header が変わる）。 */
export function signMessage(privateKey: Uint8Array, message: string, type: AccountType = 'p2pkh'): string {
  // noble の 'recovered' は [回復 ID, r, s] の順。Bitcoin の署名は [27 + 回復 ID + 4, r, s]（P2WPKH は 39 + 回復 ID。BIP137）。
  const sig = secp256k1.sign(messageHash(message), privateKey, { prehash: false, format: 'recovered' });
  return base64.encode(concatBytes(Uint8Array.of(sig[0]! + (type === 'p2wpkh' ? 39 : 31)), sig.subarray(1)));
}

/**
 * 署名の検証。署名から公開鍵を回復し、そのアドレスが `address` と一致するかを見る。
 * アドレスのネットワークは、アドレス自身のバージョンバイトから決める（参照実装と同じ）。
 * 不正な入力（アドレス・Base64・長さ・header）は、参照実装は例外だが、ここでは false を返す。
 */
export function verifyMessage(address: string, message: string, signature: string): boolean {
  try {
    const decoded = decodeAddress(address);
    if (decoded === null || (decoded.type !== 'p2pkh' && decoded.type !== 'p2wpkh')) return false; // P2SH・P2TR は検証できない
    const sig = base64.decode(signature.replace(/\s+/gu, ''));
    const header = sig[0];
    if (sig.length !== 65 || header === undefined) return false;
    // P2PKH: 27〜34（31 以上は圧縮）。P2WPKH: 39〜42（BIP137）か 31〜34（圧縮公開鍵）。どちらも、ほかの値は不正
    const accepted = decoded.type === 'p2pkh' ? header >= 27 && header <= 34 : (header >= 31 && header <= 34) || (header >= 39 && header <= 42);
    if (!accepted) return false;
    const compressed = header >= 31;
    const recovered = secp256k1.recoverPublicKey(
      concatBytes(Uint8Array.of((header - 27) & 3), sig.subarray(1)),
      messageHash(message),
      { prehash: false },
    );
    // 圧縮フラグのない署名は、圧縮なしの公開鍵のアドレスに対応する（bitcore と同じ）。
    const pub = compressed ? recovered : secp256k1.Point.fromBytes(recovered).toBytes(false);
    return equalBytes(decoded.hash, hash160(pub));
  } catch {
    return false;
  }
}

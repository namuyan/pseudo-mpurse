// BIP32 の子鍵導出（06 章 2.3）。参照実装（Mpurse）が使う bitcore の `derive()` は
// `deriveNonCompliantChild()` で、硬化導出のとき親の秘密鍵の先頭の 0x00 を取り除いてから連結する。
// 既存のウォレットのアドレスはこの挙動に依存するので、既定は非準拠（互換）にする。
// 準拠（BIP32 どおり）の導出は、2.5 の「影響の検出」と生成時のシード選別のために用意する。

import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToNumberBE, numberToBytesBE } from '@noble/curves/utils.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { mnemonicToSeedSync } from '@scure/bip39';

const ORDER = secp256k1.Point.Fn.ORDER;
const HARDENED = 0x80000000;

export interface HDKey {
  /** 秘密鍵（32 バイト）。 */
  readonly key: Uint8Array;
  readonly chainCode: Uint8Array;
}

export interface DeriveOptions {
  /** true なら BIP32 どおり（32 バイトにゼロ詰め）。既定は false（Mpurse 互換の非準拠）。 */
  readonly compliant?: boolean;
}

/** BIP39 のシード（パスフレーズは常に空。06 章 2.1）。NFKD の正規化はライブラリが行う。 */
export function bip39Seed(mnemonic: string): Uint8Array {
  return mnemonicToSeedSync(mnemonic);
}

export function masterKey(seed: Uint8Array): HDKey {
  const i = hmac(sha512, utf8ToBytes('Bitcoin seed'), seed);
  return { key: i.slice(0, 32), chainCode: i.slice(32) };
}

/** 先頭の 0x00 を取り除く（最後の 1 バイトは残す）。bitcore の非準拠導出の再現。 */
function stripLeadingZeros(bytes: Uint8Array): Uint8Array {
  let i = 0;
  while (i < bytes.length - 1 && bytes[i] === 0) i++;
  return bytes.subarray(i);
}

/** `index` は 0 以上 2³¹ 未満。`hardened` なら index + 2³¹ で導出する。 */
export function childKey(
  parent: HDKey,
  index: number,
  hardened: boolean,
  { compliant = false }: DeriveOptions = {},
): HDKey {
  if (!Number.isInteger(index) || index < 0 || index >= HARDENED) throw new Error('hd: invalid index');
  const ser32 = numberToBytesBE(hardened ? index + HARDENED : index, 4);
  const data = hardened
    ? concatBytes(Uint8Array.of(0), compliant ? parent.key : stripLeadingZeros(parent.key), ser32)
    : concatBytes(secp256k1.getPublicKey(parent.key, true), ser32);
  const i = hmac(sha512, parent.chainCode, data);
  const il = bytesToNumberBE(i.subarray(0, 32));
  const key = (il + bytesToNumberBE(parent.key)) % ORDER;
  // BIP32 では導出できない場合（確率 2^-127）。次の index へ進む仕様だが、起こり得ないので失敗にする。
  if (il >= ORDER || key === 0n) throw new Error('hd: invalid derived key');
  return { key: numberToBytesBE(key, 32), chainCode: i.slice(32) };
}

/** `m/44'/22'/0'/0/3` のような経路。 */
export function parsePath(path: string): { index: number; hardened: boolean }[] {
  const [m, ...parts] = path.split('/');
  if (m !== 'm') throw new Error(`hd: invalid path: ${path}`);
  return parts.map((part) => {
    const hardened = part.endsWith("'");
    const digits = hardened ? part.slice(0, -1) : part;
    if (!/^\d+$/.test(digits)) throw new Error(`hd: invalid path: ${path}`);
    return { index: Number(digits), hardened };
  });
}

export function derive(seed: Uint8Array, path: string, options: DeriveOptions = {}): HDKey {
  let k = masterKey(seed);
  for (const { index, hardened } of parsePath(path)) k = childKey(k, index, hardened, options);
  return k;
}

/** 基本パス（`m/44'/22'/0'/0/`）+ index のアカウント鍵。Mpurse と同じ導出（非準拠）。 */
export function accountKey(seed: Uint8Array, basePath: string, index: number): Uint8Array {
  return derive(seed, basePath + index).key;
}

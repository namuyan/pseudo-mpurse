// 公開鍵・アドレス・WIF（06 章 2.4）。公開鍵は常に圧縮形式。WIF は圧縮フラグ付きで出力する。

import { secp256k1 } from '@noble/curves/secp256k1.js';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes } from '@noble/hashes/utils.js';
import { createBase58check } from '@scure/base';
import { getNetwork, type NetworkName } from './networks.ts';

const base58check = createBase58check(sha256);

/** 圧縮公開鍵（33 バイト）。秘密鍵が不正（0・曲線の位数以上・32 バイトでない）なら例外。 */
export function publicKey(privateKey: Uint8Array): Uint8Array {
  return secp256k1.getPublicKey(privateKey, true);
}

export function hash160(data: Uint8Array): Uint8Array {
  return ripemd160(sha256(data));
}

/** P2PKH アドレス（mainnet は `M…`）。 */
export function address(privateKey: Uint8Array, network: NetworkName): string {
  return base58check.encode(
    concatBytes(Uint8Array.of(getNetwork(network).pubkeyhash), hash160(publicKey(privateKey))),
  );
}

/** WIF（圧縮フラグ付き。mainnet は `T…`）。 */
export function wif(privateKey: Uint8Array, network: NetworkName): string {
  publicKey(privateKey); // 鍵の妥当性を検査する
  return base58check.encode(concatBytes(Uint8Array.of(getNetwork(network).wif), privateKey, Uint8Array.of(1)));
}

/**
 * WIF → 秘密鍵。現行のバージョンバイト（mainnet 176、testnet 239）の、圧縮フラグ付きだけを受け付ける。
 * 旧バージョン（178）は、参照実装（bitcore）も受け付けないので拒否する（12 章 V4）。
 * 圧縮フラグのない WIF は、アドレスが（圧縮形式と）変わってしまうので受け付けない。
 */
export function privateKeyFromWif(text: string, network: NetworkName): Uint8Array {
  const payload = base58check.decode(text); // チェックサム不一致・不正な文字は例外
  if (payload.length !== 34 || payload[33] !== 1) throw new Error('wif: not a compressed WIF');
  if (payload[0] !== getNetwork(network).wif) throw new Error('wif: invalid network');
  const key = payload.slice(1, 33);
  publicKey(key); // 0・曲線の位数以上の鍵を拒否する
  return key;
}

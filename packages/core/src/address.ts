// 公開鍵・アドレス・WIF（06 章 2.4）。公開鍵は常に圧縮形式。WIF は圧縮フラグ付きで出力する。

import { secp256k1 } from '@noble/curves/secp256k1.js';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes } from '@noble/hashes/utils.js';
import { createBase58check } from '@scure/base';
import { getNetwork, MAINNET, TESTNET, type NetworkName } from './networks.ts';
import { OP_EQUAL, OP_HASH160, p2pkhScript } from './script.ts';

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

/** hash160 から、アドレスの文字列を作る（P2PKH・P2SH）。 */
export function encodeAddress(hash: Uint8Array, type: 'p2pkh' | 'p2sh', network: NetworkName): string {
  if (hash.length !== 20) throw new Error('address: invalid hash length');
  const n = getNetwork(network);
  return base58check.encode(concatBytes(Uint8Array.of(type === 'p2pkh' ? n.pubkeyhash : n.scripthash), hash));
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

export interface DecodedAddress {
  readonly network: NetworkName;
  readonly type: 'p2pkh' | 'p2sh';
  /** hash160（20 バイト）。 */
  readonly hash: Uint8Array;
}

/**
 * Base58Check のアドレス（P2PKH・P2SH）を読む。バージョンバイトからネットワークを決める。
 * チェックサム・長さ・バージョンバイトが合わなければ null（segwit の bech32 は v2）。
 */
export function decodeAddress(text: string): DecodedAddress | null {
  let payload: Uint8Array;
  try {
    payload = base58check.decode(text);
  } catch {
    return null;
  }
  if (payload.length !== 21) return null;
  const version = payload[0];
  for (const net of [MAINNET, TESTNET]) {
    if (version === net.pubkeyhash) return { network: net.name, type: 'p2pkh', hash: payload.slice(1) };
    if (version === net.scripthash) return { network: net.name, type: 'p2sh', hash: payload.slice(1) };
  }
  return null;
}

/**
 * アドレスの目印の色（`#rrggbb`）。DeAskMona と同じ規則: scriptPubKey の SHA-256 の先頭 3 バイト（WEB_API 2.1）。
 * 色は目印で、本人確認には使えない（同じ色のアドレスは容易に作れる）。読めないアドレスは null。
 */
export function addressColor(text: string): string | null {
  const d = decodeAddress(text);
  if (d === null) return null;
  const script = d.type === 'p2pkh' ? p2pkhScript(d.hash) : concatBytes(Uint8Array.of(OP_HASH160, 20), d.hash, Uint8Array.of(OP_EQUAL));
  return `#${bytesToHex(sha256(script).slice(0, 3))}`;
}

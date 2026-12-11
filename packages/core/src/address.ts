// 公開鍵・アドレス・WIF（06 章 2.4）。公開鍵は常に圧縮形式。WIF は圧縮フラグ付きで出力する。
// アカウントのアドレスの種類は 2 つ: 従来（P2PKH、`M…`）と segwit（P2WPKH、`mona1q…`。06 章 2.6）。同じ鍵から両方を作れるが、
// 別のアドレス（別の残高・別の投稿者）である。読み取るアドレスは、ほかに P2SH（`P…`）と P2TR（Taproot、`mona1p…`。宛先だけ。
// アカウントにはしない。送れるのは Taproot の有効化の後だけ（`networks.ts` の `taprootActive`。15 章 6））。

import { secp256k1 } from '@noble/curves/secp256k1.js';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes } from '@noble/hashes/utils.js';
import { bech32, bech32m, createBase58check } from '@scure/base';
import { getNetwork, MAINNET, TESTNET, type NetworkName } from './networks.ts';
import { p2pkhScript, p2shScript, p2trScript, p2wpkhScript } from './script.ts';

const base58check = createBase58check(sha256);

/** 圧縮公開鍵（33 バイト）。秘密鍵が不正（0・曲線の位数以上・32 バイトでない）なら例外。 */
export function publicKey(privateKey: Uint8Array): Uint8Array {
  return secp256k1.getPublicKey(privateKey, true);
}

export function hash160(data: Uint8Array): Uint8Array {
  return ripemd160(sha256(data));
}

/** アカウントのアドレスの種類。 */
export type AccountType = 'p2pkh' | 'p2wpkh';
/** 読み書きできるアドレスの種類。 */
export type AddressType = AccountType | 'p2sh' | 'p2tr';

/** アカウントのアドレス（既定は P2PKH。mainnet は `M…`。`p2wpkh` は `mona1q…`）。 */
export function address(privateKey: Uint8Array, network: NetworkName, type: AccountType = 'p2pkh'): string {
  return encodeAddress(hash160(publicKey(privateKey)), type, network);
}

/**
 * hash160（P2TR は 32 バイトの出力鍵）から、アドレスの文字列を作る（P2PKH・P2SH は Base58Check、P2WPKH は bech32 の witness v0、
 * P2TR は bech32m の witness v1。BIP350）。
 */
export function encodeAddress(hash: Uint8Array, type: AddressType, network: NetworkName): string {
  if (hash.length !== (type === 'p2tr' ? 32 : 20)) throw new Error('address: invalid hash length');
  const n = getNetwork(network);
  if (type === 'p2wpkh') return bech32.encode(n.bech32, [0, ...bech32.toWords(hash)]);
  if (type === 'p2tr') return bech32m.encode(n.bech32, [1, ...bech32m.toWords(hash)]);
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
  readonly type: AddressType;
  /** hash160（20 バイト）。P2WPKH は witness program（20 バイト）、P2TR は出力鍵（32 バイト）。 */
  readonly hash: Uint8Array;
}

/**
 * アドレスを読む。P2PKH・P2SH（Base58Check。バージョンバイトからネットワークを決める）、P2WPKH（bech32 の witness v0、20 バイト）、
 * P2TR（bech32m の witness v1、32 バイト。BIP350）。bech32 系は人間可読部からネットワークを決める。チェックサム・長さ・バージョンが
 * 合わないもの、大文字と小文字が混ざったもの、v0 を bech32m で・v1 を bech32 で書いたもの、P2WSH・witness v2 以降は null。
 * **P2TR が読めることは、送ってよいことではない**（`taprootActive`）。
 */
export function decodeAddress(text: string): DecodedAddress | null {
  if (typeof text !== 'string') return null;
  const segwit = decodeSegwit(text);
  if (segwit !== undefined) return segwit;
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

/** bech32 の形（`<hrp>1…`）なら読む（読めなければ null）。bech32 の形でなければ undefined（Base58Check として読む）。 */
function decodeSegwit(text: string): DecodedAddress | null | undefined {
  const lower = text.toLowerCase();
  const net = [MAINNET, TESTNET].find((n) => lower.startsWith(`${n.bech32}1`));
  if (net === undefined) return undefined;
  if (text !== lower && text !== text.toUpperCase()) return null; // 大文字と小文字が混ざったものは不正（BIP173）
  const addr = lower as `${string}1${string}`;
  // v0 は bech32、v1 は bech32m だけ（BIP350。どちらのチェックサムで読めたかと、バージョンが合わなければ不正）
  const v0 = tryDecode(() => bech32.decode(addr), bech32);
  if (v0 !== null) {
    if (v0.prefix !== net.bech32 || v0.version !== 0 || v0.program.length !== 20) return null;
    return { network: net.name, type: 'p2wpkh', hash: v0.program };
  }
  const v1 = tryDecode(() => bech32m.decode(addr), bech32m);
  if (v1 !== null) {
    if (v1.prefix !== net.bech32 || v1.version !== 1 || v1.program.length !== 32) return null;
    return { network: net.name, type: 'p2tr', hash: v1.program };
  }
  return null;
}

function tryDecode(
  decode: () => { prefix: string; words: number[] },
  coder: typeof bech32,
): { prefix: string; version: number; program: Uint8Array } | null {
  try {
    const { prefix, words } = decode();
    if (words.length === 0) return null;
    return { prefix, version: words[0]!, program: coder.fromWords(words.slice(1)) };
  } catch {
    return null;
  }
}

/** アドレスの scriptPubKey。 */
export function addressScript(d: Pick<DecodedAddress, 'type' | 'hash'>): Uint8Array {
  if (d.type === 'p2pkh') return p2pkhScript(d.hash);
  if (d.type === 'p2wpkh') return p2wpkhScript(d.hash);
  if (d.type === 'p2tr') return p2trScript(d.hash);
  return p2shScript(d.hash);
}

/**
 * アドレスの目印の色（`#rrggbb`）。DeAskMona と同じ規則: scriptPubKey の SHA-256 の先頭 3 バイト（WEB_API 2.1）。
 * 色は目印で、本人確認には使えない（同じ色のアドレスは容易に作れる）。読めないアドレスは null。
 */
export function addressColor(text: string): string | null {
  const d = decodeAddress(text);
  if (d === null) return null;
  return `#${bytesToHex(sha256(addressScript(d)).slice(0, 3))}`;
}

// scriptPubKey の分類（07 章）。厳格に読み、標準の形に完全に一致するものだけを分類する。
// それ以外（余分なバイト、最短でない push、想定外の長さ）は `nonstandard`。07 章の検証は、
// 分類できない出力を「判定不能」として扱う。
//
// 分類は形だけを見る（公開鍵が曲線上の点かどうかは見ない。counterparty の multisig 運搬は、データを公開鍵の
// 位置に入れる）。

export const OP_RETURN = 0x6a;
export const OP_DUP = 0x76;
export const OP_HASH160 = 0xa9;
export const OP_EQUAL = 0x87;
export const OP_EQUALVERIFY = 0x88;
export const OP_CHECKSIG = 0xac;
export const OP_CHECKMULTISIG = 0xae;
export const OP_PUSHDATA1 = 0x4c;
const OP_1 = 0x51;
const OP_16 = 0x60;

export type ScriptInfo =
  | { readonly type: 'p2pkh'; readonly hash: Uint8Array }
  | { readonly type: 'p2sh'; readonly hash: Uint8Array }
  | { readonly type: 'p2pk'; readonly pubkey: Uint8Array }
  | { readonly type: 'multisig'; readonly m: number; readonly pubkeys: readonly Uint8Array[] }
  | { readonly type: 'nulldata'; readonly data: Uint8Array }
  | { readonly type: 'p2wpkh'; readonly hash: Uint8Array }
  | { readonly type: 'p2wsh'; readonly hash: Uint8Array }
  /** witness v1（Taproot）。`hash` は 32 バイトの出力鍵（x-only）。 */
  | { readonly type: 'p2tr'; readonly hash: Uint8Array }
  | { readonly type: 'nonstandard' };

const NONSTANDARD: ScriptInfo = { type: 'nonstandard' };
/** OP_RETURN の後ろのデータの上限（標準の relay 規則と、counterparty の OP_RETURN_MAX_SIZE）。 */
export const MAX_NULLDATA_BYTES = 80;

const isPubkeySize = (n: number): boolean => n === 33 || n === 65;

/** `script` の `from` から、直接の push（1〜75 バイト）を 1 つ読む。読めなければ null。 */
function directPush(script: Uint8Array, from: number): Uint8Array | null {
  const len = script[from];
  if (len === undefined || len < 1 || len > 75 || from + 1 + len > script.length) return null;
  return script.subarray(from + 1, from + 1 + len);
}

export function classifyScript(script: Uint8Array): ScriptInfo {
  const n = script.length;
  // P2PKH: OP_DUP OP_HASH160 <20> OP_EQUALVERIFY OP_CHECKSIG
  if (n === 25 && script[0] === OP_DUP && script[1] === OP_HASH160 && script[2] === 20 && script[23] === OP_EQUALVERIFY && script[24] === OP_CHECKSIG) {
    return { type: 'p2pkh', hash: script.slice(3, 23) };
  }
  // P2SH: OP_HASH160 <20> OP_EQUAL
  if (n === 23 && script[0] === OP_HASH160 && script[1] === 20 && script[22] === OP_EQUAL) {
    return { type: 'p2sh', hash: script.slice(2, 22) };
  }
  // witness v0: OP_0 <20> / OP_0 <32>
  if (n === 22 && script[0] === 0 && script[1] === 20) return { type: 'p2wpkh', hash: script.slice(2) };
  if (n === 34 && script[0] === 0 && script[1] === 32) return { type: 'p2wsh', hash: script.slice(2) };
  // witness v1（Taproot）: OP_1 <32>
  if (n === 34 && script[0] === OP_1 && script[1] === 32) return { type: 'p2tr', hash: script.slice(2) };
  // P2PK: <33|65> OP_CHECKSIG
  if ((n === 35 || n === 67) && script[0] === n - 2 && script[n - 1] === OP_CHECKSIG) {
    return { type: 'p2pk', pubkey: script.slice(1, n - 1) };
  }
  // OP_RETURN と、最短の push 1 つ（または push なし）
  if (script[0] === OP_RETURN) return classifyNulldata(script);
  // bare multisig: OP_m <pubkey>... OP_n OP_CHECKMULTISIG
  if (n >= 3 && script[n - 1] === OP_CHECKMULTISIG) return classifyMultisig(script);
  return NONSTANDARD;
}

function classifyNulldata(script: Uint8Array): ScriptInfo {
  if (script.length === 1) return { type: 'nulldata', data: new Uint8Array(0) };
  const direct = directPush(script, 1);
  if (direct && script.length === 2 + direct.length) return { type: 'nulldata', data: direct.slice() };
  // OP_PUSHDATA1 <len> <data>。最短でない形（len ≤ 75）は拒否する。
  if (script[1] === OP_PUSHDATA1) {
    const len = script[2];
    if (len !== undefined && len > 75 && len <= MAX_NULLDATA_BYTES && script.length === 3 + len) {
      return { type: 'nulldata', data: script.slice(3) };
    }
  }
  return NONSTANDARD;
}

function classifyMultisig(script: Uint8Array): ScriptInfo {
  const m = script[0]! - OP_1 + 1;
  const count = script[script.length - 2]! - OP_1 + 1;
  if (script[0]! < OP_1 || script[0]! > OP_16 || script[script.length - 2]! < OP_1 || script[script.length - 2]! > OP_16) return NONSTANDARD;
  if (m < 1 || m > count) return NONSTANDARD;
  const pubkeys: Uint8Array[] = [];
  let pos = 1;
  const end = script.length - 2;
  while (pos < end) {
    const key = directPush(script, pos);
    if (!key || !isPubkeySize(key.length)) return NONSTANDARD;
    pubkeys.push(key.slice());
    pos += 1 + key.length;
  }
  if (pos !== end || pubkeys.length !== count) return NONSTANDARD;
  return { type: 'multisig', m, pubkeys };
}

/** P2PKH の scriptPubKey を作る。 */
export function p2pkhScript(hash: Uint8Array): Uint8Array {
  if (hash.length !== 20) throw new Error('script: invalid hash length');
  const out = new Uint8Array(25);
  out.set([OP_DUP, OP_HASH160, 20], 0);
  out.set(hash, 3);
  out.set([OP_EQUALVERIFY, OP_CHECKSIG], 23);
  return out;
}

/** P2SH の scriptPubKey を作る。 */
export function p2shScript(hash: Uint8Array): Uint8Array {
  if (hash.length !== 20) throw new Error('script: invalid hash length');
  return Uint8Array.of(OP_HASH160, 20, ...hash, OP_EQUAL);
}

/** P2WPKH（witness v0）の scriptPubKey を作る（`OP_0 <20>`）。 */
export function p2wpkhScript(hash: Uint8Array): Uint8Array {
  if (hash.length !== 20) throw new Error('script: invalid hash length');
  return Uint8Array.of(0, 20, ...hash);
}

/** P2TR（witness v1）の scriptPubKey を作る（`OP_1 <32>`）。 */
export function p2trScript(outputKey: Uint8Array): Uint8Array {
  if (outputKey.length !== 32) throw new Error('script: invalid taproot output key length');
  return Uint8Array.of(OP_1, 32, ...outputKey);
}

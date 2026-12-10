// Monaparty（counterparty）のデータの抽出とデコード（07 章 5.1）。
// 手順は、ノード（`monaparty/counterparty-lib`、`monaparty` ブランチ、commit `cda983a`）の `blocks.py` の
// `get_tx_info2` と同じ。出力を先頭から見て、宛先の出力はデータの前、データの後ろの宛先はおつり。
// データの運び方は OP_RETURN・pubkeyhash（P2PKH の形）・bare multisig。P2SH エンコード（`P2SH` で始まる）は v1 では解釈しない。
//
// 結果は 3 通り:
//   - `not-mp`: ノードが MP として読まない（データが無い・認識できない出力がある）。MP ではない取引として扱ってよい。
//   - `undecodable`: MP のデータはあるが、この実装は解釈しない（P2SH エンコード、未対応の種別など）。署名してはならない。
//   - `mp`: 解釈できた。

import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { utf8 } from '@scure/base';
import { encodeAddress } from './address.ts';
import { arc4 } from './arc4.ts';
import { getNetwork, type NetworkName } from './networks.ts';
import { classifyScript } from './script.ts';
import type { Tx } from './tx.ts';

export const MP_PREFIX = Uint8Array.from('CNTRPRTY', (c) => c.charCodeAt(0));

const B26 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const B26_3 = 26n ** 3n;
const B26_12 = 26n ** 12n;
const MAX_U64 = 2n ** 64n - 1n;

/** アセット ID → 名前（ノードの `generate_asset_name`）。不正な ID は null。 */
export function assetName(id: bigint): string | null {
  if (id === 0n) return 'MONA';
  if (id === 1n) return 'XMP';
  if (id < B26_3 || id > MAX_U64) return null;
  if (id >= B26_12 + 1n) return `A${id}`;
  let name = '';
  for (let n = id; n > 0n; n /= 26n) name = B26[Number(n % 26n)]! + name;
  return name;
}

/** メモ（enhanced_send・mpma）。`isHex` なら、バイト列をそのまま 16 進で見せる。 */
export interface MpMemo {
  readonly bytes: Uint8Array;
  readonly isHex: boolean;
}

/** mpma の 1 件の送金。送り先は 21 バイトの短い形（バージョン + hash160）。 */
export interface MpmaSend {
  readonly asset: string;
  readonly destinationVersion: number;
  readonly destinationHash: Uint8Array;
  readonly quantity: bigint;
  readonly memo: MpMemo | null;
}

export type MpMessage =
  | { readonly type: 'send'; readonly asset: string; readonly quantity: bigint }
  | { readonly type: 'enhanced_send'; readonly asset: string; readonly quantity: bigint; readonly destinationHash: Uint8Array; readonly destinationVersion: number; readonly memo: Uint8Array }
  | { readonly type: 'mpma'; readonly sends: readonly MpmaSend[] }
  | { readonly type: 'issuance'; readonly asset: string; readonly quantity: bigint; readonly divisible: boolean; readonly flags: number; readonly description: string }
  | { readonly type: 'subasset_issuance'; readonly asset: string; readonly subasset: string; readonly quantity: bigint; readonly divisible: boolean; readonly flags: number; readonly description: string }
  | { readonly type: 'sweep'; readonly destinationHash: Uint8Array; readonly destinationVersion: number; readonly flags: number }
  | { readonly type: 'order'; readonly giveAsset: string; readonly giveQuantity: bigint; readonly getAsset: string; readonly getQuantity: bigint; readonly expiration: number; readonly feeRequired: bigint }
  | { readonly type: 'btcpay'; readonly tx0Hash: string; readonly tx1Hash: string }
  | { readonly type: 'cancel'; readonly offerHash: string }
  | { readonly type: 'dividend'; readonly asset: string; readonly dividendAsset: string; readonly quantityPerUnit: bigint }
  | { readonly type: 'destroy'; readonly asset: string; readonly quantity: bigint; readonly tag: string }
  | { readonly type: 'broadcast'; readonly timestamp: number; readonly value: number; readonly feeFraction: number; readonly text: string }
  | { readonly type: 'dispenser'; readonly asset: string; readonly giveQuantity: bigint; readonly escrowQuantity: bigint; readonly mainchainRate: bigint; readonly status: 'open' | 'closed' }
  | { readonly type: 'unsupported'; readonly id: number };

export type MpDecode =
  | { readonly kind: 'not-mp' }
  | { readonly kind: 'undecodable'; readonly reason: string }
  | {
      readonly kind: 'mp';
      readonly message: MpMessage;
      /** データを運ぶ出力の位置。 */
      readonly dataOutputs: readonly number[];
      /** 宛先として読まれた出力の位置（データの前にある。issuance の移転先など）。 */
      readonly destinationOutputs: readonly number[];
    };

const startsWith = (data: Uint8Array, prefix: Uint8Array, from: number): boolean => prefix.every((b, i) => data[from + i] === b);

/** 1 つのデータ出力から、データ部分（PREFIX の後ろ）を取り出す。宛先なら null。`'bad'` は、ノードが DecodeError にするもの。 */
function chunkData(chunk: Uint8Array): Uint8Array | null {
  if (!startsWith(chunk, MP_PREFIX, 1)) return null; // 宛先
  const length = chunk[0]!;
  return chunk.slice(1 + MP_PREFIX.length, 1 + length);
}

export function decodeMp(tx: Tx): MpDecode {
  if (tx.inputs.length === 0) return { kind: 'not-mp' };
  const key = hexToBytes(tx.inputs[0]!.txid);
  const destinationOutputs: number[] = [];
  const dataOutputs: number[] = [];
  const parts: Uint8Array[] = [];
  let dataLength = 0;
  for (let i = 0; i < tx.outputs.length; i++) {
    const info = classifyScript(tx.outputs[i]!.script);
    let isData = false;
    let newData: Uint8Array = new Uint8Array(0);
    switch (info.type) {
      case 'nulldata': {
        const chunk = arc4(key, info.data);
        if (!startsWith(chunk, MP_PREFIX, 0)) return { kind: 'not-mp' }; // ノード: unrecognised OP_RETURN output
        isData = true;
        newData = chunk.slice(MP_PREFIX.length);
        break;
      }
      case 'p2pkh': {
        const d = chunkData(arc4(key, info.hash));
        if (d !== null) { isData = true; newData = d; }
        break;
      }
      case 'multisig': {
        // 最後の公開鍵にはデータが無い。各鍵の 2〜(長さ−1) バイト目（符号のバイトと nonce を除く）を連結する
        const joined = new Uint8Array(info.pubkeys.slice(0, -1).reduce((n, k) => n + Math.max(0, k.length - 2), 0));
        let at = 0;
        for (const k of info.pubkeys.slice(0, -1)) { joined.set(k.subarray(1, k.length - 1), at); at += Math.max(0, k.length - 2); }
        const d = chunkData(arc4(key, joined));
        if (d !== null) { isData = true; newData = d; }
        break;
      }
      case 'p2sh':
      case 'p2wpkh':
      case 'p2wsh':
        break; // 宛先
      default:
        return { kind: 'not-mp' }; // ノード: unrecognised output type
    }
    if (dataLength === 0 && !isData) {
      destinationOutputs.push(i);
    } else if (!isData) {
      break; // データのあとの宛先は、おつり。以降は見ない
    } else {
      parts.push(newData);
      dataLength += newData.length;
      dataOutputs.push(i);
    }
  }
  if (dataLength === 0) return { kind: 'not-mp' };
  const data = new Uint8Array(dataLength);
  let at = 0;
  for (const p of parts) { data.set(p, at); at += p.length; }
  if (startsWith(data, Uint8Array.from('P2SH', (c) => c.charCodeAt(0)), 0) && data.length === 4) return { kind: 'undecodable', reason: 'p2sh encoding' };
  return { kind: 'mp', message: decodeMessage(data), dataOutputs, destinationOutputs };
}

/** UTF-8 として読む。読めなければ空（ノードは置換文字で読むが、説明文は表示用で、判定に使わない）。 */
function text(bytes: Uint8Array): string {
  try {
    return utf8.encode(bytes);
  } catch {
    return '';
  }
}

/** バイト列を UTF-8 として厳密に読む（不正なら null）。 */
function strictText(bytes: Uint8Array): string | null {
  try {
    return utf8.encode(bytes);
  } catch {
    return null;
  }
}

const SUBASSET_DIGITS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-_@!';

/** サブアセットの名前（ノードの `expand_subasset_longname`。底 68。1〜67 が各文字）。空・0 は null。 */
function expandSubasset(raw: Uint8Array): string | null {
  let n = 0n;
  for (const b of raw) n = (n << 8n) | BigInt(b);
  if (n === 0n) return null;
  let name = '';
  for (; n !== 0n; n /= 68n) {
    const digit = Number(n % 68n);
    if (digit === 0) return null; // ノードは Python の `[-1]`（'!'）として読むが、圧縮の側が作らない形なので、読めない取引にする
    name = SUBASSET_DIGITS[digit - 1]! + name;
  }
  return name;
}

/** ビット単位の読み取り（mpma。ノードの bitstring と同じ並び: 上位ビットから）。足りなければ null を返す。 */
class Bits {
  private pos = 0;
  private readonly bytes: Uint8Array;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }
  get left(): number {
    return this.bytes.length * 8 - this.pos;
  }
  bit(): number | null {
    if (this.left < 1) return null;
    const b = (this.bytes[this.pos >> 3]! >> (7 - (this.pos & 7))) & 1;
    this.pos++;
    return b;
  }
  /** n ビット（n ≤ 32）の符号なし整数。 */
  uint(n: number): number | null {
    if (this.left < n) return null;
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 2 + this.bit()!;
    return v;
  }
  big64(): bigint | null {
    if (this.left < 64) return null;
    let v = 0n;
    for (let i = 0; i < 64; i++) v = (v << 1n) | BigInt(this.bit()!);
    return v;
  }
  bytesOf(n: number): Uint8Array | null {
    if (this.left < n * 8) return null;
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = this.uint(8)!;
    return out;
  }
  /** 残りのビットがすべて 0 か（末尾の詰め物）。 */
  restIsZero(): boolean {
    while (this.left > 0) if (this.bit() !== 0) return false;
    return true;
  }
}

function readMemo(bits: Bits): MpMemo | null | 'bad' {
  const has = bits.bit();
  if (has === null) return 'bad';
  if (has === 0) return null;
  const hex = bits.bit();
  const length = bits.uint(6);
  if (hex === null || length === null) return 'bad';
  const bytes = bits.bytesOf(length);
  return bytes === null ? 'bad' : { bytes, isHex: hex === 1 };
}

/**
 * mpma（ID 3）。`>H` の宛先の数、宛先（21 バイトずつ）、ビット列（共通のメモ、アセットごとの送金の並び、終端の 0、0 の詰め物）。
 * ノードは終端の後ろを検査しないが、ここでは余りがあれば読めない取引にする（署名時は厳しく読む）。
 */
function decodeMpma(data: Uint8Array): MpMessage | null {
  if (data.length < 2) return null;
  const count = (data[0]! << 8) | data[1]!;
  if (count === 0 || data.length < 2 + count * 21) return null;
  const lut: { version: number; hash: Uint8Array }[] = [];
  for (let i = 0; i < count; i++) {
    const at = 2 + i * 21;
    lut.push({ version: data[at]!, hash: data.slice(at + 1, at + 21) });
  }
  let nbits = 0;
  while (2 ** nbits < count) nbits++;
  const bits = new Bits(data.subarray(2 + count * 21));
  const common = readMemo(bits);
  if (common === 'bad') return null;
  const sends: MpmaSend[] = [];
  for (;;) {
    const more = bits.bit();
    if (more === null) return null;
    if (more === 0) break;
    const assetId = bits.big64();
    if (assetId === null) return null;
    const asset = assetName(assetId);
    if (asset === null) return null;
    let recipients = 1;
    if (nbits > 0) {
      const n = bits.uint(nbits);
      if (n === null) return null;
      recipients = n + 1;
    }
    for (let k = 0; k < recipients; k++) {
      const idx = nbits > 0 ? bits.uint(nbits) : 0;
      const quantity = bits.big64();
      if (idx === null || quantity === null || idx >= count) return null;
      const memo = readMemo(bits);
      if (memo === 'bad') return null;
      const to = lut[idx]!;
      sends.push({ asset, destinationVersion: to.version, destinationHash: to.hash, quantity, memo: memo ?? common });
    }
  }
  if (bits.left >= 8 || !bits.restIsZero() || sends.length === 0) return null;
  return { type: 'mpma', sends };
}

/** CompactSize を先頭から 1 つ読む（最短の形だけ）。 */
function compactSize(b: Uint8Array): { value: number; size: number } | null {
  const first = b[0];
  if (first === undefined) return null;
  if (first <= 0xfc) return { value: first, size: 1 };
  if (first === 0xfd && b.length >= 3) {
    const v = b[1]! | (b[2]! << 8);
    return v > 0xfc ? { value: v, size: 3 } : null;
  }
  return null; // 80 バイト以下のデータには収まらない長さ（0xFE・0xFF）や、最短でない形
}

function decodeMessage(data: Uint8Array): MpMessage {
  // 種別: 先頭の 1 バイトが 0 でなければそれ（short_tx_type_id）。0 なら 4 バイト
  let id: number;
  let body: Uint8Array;
  if (data.length > 1 && data[0]! > 0) {
    id = data[0]!;
    body = data.subarray(1);
  } else if (data.length > 4) {
    id = new DataView(data.buffer, data.byteOffset).getUint32(0);
    body = data.subarray(4);
  } else {
    return { type: 'unsupported', id: -1 };
  }
  const view = new DataView(body.buffer, body.byteOffset, body.length);
  const unsupported: MpMessage = { type: 'unsupported', id };
  const asset = (at: number): string | null => assetName(view.getBigUint64(at));
  // 注: どの種別も、ノードが読めない長さ・値なら `unsupported`（署名しない）。ノードが余りを無視する形も、ここでは読めない取引にする。
  switch (id) {
    case 0: {
      if (body.length !== 16) return unsupported;
      const a = asset(0);
      return a === null ? unsupported : { type: 'send', asset: a, quantity: view.getBigUint64(8) };
    }
    case 2: {
      // '>QQ21s' + メモ（34 バイト以下）
      if (body.length < 8 + 8 + 21 || body.length > 8 + 8 + 21 + 34) return unsupported;
      const a = asset(0);
      if (a === null || a === 'MONA') return unsupported;
      return { type: 'enhanced_send', asset: a, quantity: view.getBigUint64(8), destinationVersion: body[16]!, destinationHash: body.slice(17, 37), memo: body.slice(37) };
    }
    case 3:
      return decodeMpma(body) ?? unsupported;
    case 4: {
      if (body.length !== 22) return unsupported;
      return { type: 'sweep', destinationVersion: body[0]!, destinationHash: body.slice(1, 21), flags: body[21]! };
    }
    case 10: {
      // '>QQQQHQ'
      if (body.length !== 42) return unsupported;
      const give = asset(0);
      const get = asset(16);
      if (give === null || get === null) return unsupported;
      return { type: 'order', giveAsset: give, giveQuantity: view.getBigUint64(8), getAsset: get, getQuantity: view.getBigUint64(24), expiration: view.getUint16(32), feeRequired: view.getBigUint64(34) };
    }
    case 11:
      // '>32s32s'
      return body.length === 64 ? { type: 'btcpay', tx0Hash: bytesToHex(body.subarray(0, 32)), tx1Hash: bytesToHex(body.subarray(32)) } : unsupported;
    case 12: {
      // '>QQQQB'。状態は 0（開く）か 10（閉じる）
      if (body.length !== 33) return unsupported;
      const a = asset(0);
      const status = body[32];
      if (a === null || (status !== 0 && status !== 10)) return unsupported;
      return { type: 'dispenser', asset: a, giveQuantity: view.getBigUint64(8), escrowQuantity: view.getBigUint64(16), mainchainRate: view.getBigUint64(24), status: status === 0 ? 'open' : 'closed' };
    }
    case 20: {
      // FORMAT_2 '>QQB?If' + 説明（42 バイト以下は pascal 文字列。先頭 1 バイトが長さ）。FORMAT_1 '>QQ?' は 17 バイトちょうど
      let flags: number;
      let description: Uint8Array;
      if (body.length >= 26) {
        flags = body[16]!;
        const rest = body.subarray(26);
        description = body.length - 26 <= 42 ? rest.subarray(1, 1 + Math.min(rest[0] ?? 0, Math.max(0, rest.length - 1))) : rest;
      } else if (body.length === 17) {
        flags = body[16]!;
        description = new Uint8Array(0);
      } else {
        return unsupported;
      }
      const a = asset(0);
      if (a === null) return unsupported;
      return { type: 'issuance', asset: a, quantity: view.getBigUint64(8), divisible: (flags & 1) !== 0, flags, description: text(description) };
    }
    case 21: {
      // サブアセットの発行 '>QQBB' + 圧縮した名前（長さは最後の B）+ 説明
      if (body.length < 18) return unsupported;
      const a = asset(0);
      const flags = body[16]!;
      const nameLength = body[17]!;
      if (a === null || 18 + nameLength > body.length) return unsupported;
      const subasset = expandSubasset(body.subarray(18, 18 + nameLength));
      if (subasset === null) return unsupported;
      return { type: 'subasset_issuance', asset: a, subasset, quantity: view.getBigUint64(8), divisible: (flags & 1) !== 0, flags, description: text(body.subarray(18 + nameLength)) };
    }
    case 30: {
      // '>IdI' + CompactSize の長さ + 本文（本文は、長さの指定どおりに末尾まで。ノードは長さの後ろの余りを無視するが、ここでは不可）
      if (body.length < 16 + 1) return unsupported;
      const len = compactSize(body.subarray(16));
      if (len === null || 16 + len.size + len.value !== body.length) return unsupported;
      const t = strictText(body.subarray(16 + len.size));
      if (t === null) return unsupported;
      return { type: 'broadcast', timestamp: view.getUint32(0), value: view.getFloat64(4), feeFraction: view.getUint32(12), text: t };
    }
    case 50: {
      // '>QQQ'（配当するアセット・配当に使うアセット）。XCP 固定の旧い形（'>QQ'）は、メインネットの現在の高さでは使えない
      if (body.length !== 24) return unsupported;
      const a = asset(8);
      const d = asset(16);
      return a === null || d === null ? unsupported : { type: 'dividend', asset: a, dividendAsset: d, quantityPerUnit: view.getBigUint64(0) };
    }
    case 70:
      return body.length === 32 ? { type: 'cancel', offerHash: bytesToHex(body) } : unsupported;
    case 110: {
      // '>QQ8s'
      if (body.length !== 24) return unsupported;
      const a = asset(0);
      return a === null ? unsupported : { type: 'destroy', asset: a, quantity: view.getBigUint64(8), tag: bytesToHex(body.subarray(16)) };
    }
    default:
      return unsupported;
  }
}

/**
 * メッセージが名指しする送り先（21 バイトの短い形）を、アドレスの文字列にする。
 * そのネットワークの P2PKH・P2SH と、segwit v0（0x80。P2WPKH）だけ。ほかのバージョンは、誰も使えないアドレスへ送ることになるので null。
 */
export function mpAddress(version: number, hash: Uint8Array, network: NetworkName): string | null {
  if (hash.length !== 20) return null;
  const n = getNetwork(network);
  if (version === n.pubkeyhash) return encodeAddress(hash, 'p2pkh', network);
  if (version === n.scripthash) return encodeAddress(hash, 'p2sh', network);
  if (version === 0x80) return encodeAddress(hash, 'p2wpkh', network); // counterparty の短い形: 0x80 + witness のバージョン（0）
  return null;
}

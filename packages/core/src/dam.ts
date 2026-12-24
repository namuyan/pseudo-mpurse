// DeAskMona（DAM）のデータストリームの解析（仕様 `REFERENCE.md` v1.1。07 章 5.2）。
// 署名の前の検証用。規則は「有効か無効か」だけを定め、**少しでも仕様と違えば `null`（署名不可）** を返す。
// 仕様の「無効な Tx は黙って無視する」は indexer の規則で、署名時は「判定できない」として扱う（07 章 5.2 の注意 5）。
// 投稿者（vin[0] の scriptPubKey）と、チェーン上の前後関係（スレッドの有無など）は、ここでは見ない（取引だけで決まる範囲）。

import { utf8 } from '@scure/base';
import type { NetworkName } from './networks.ts';
import { classifyScript, type ScriptInfo } from './script.ts';
import type { Tx } from './tx.ts';

export const DAM_PROTO_VERSION = 1;
export const DAM_MAINNET_MAGIC = 0xdede;
export const DAM_MAX_BODY = 362;
export const DAM_MAX_BLOB = 8192;
const HEADER = 6;

export type DamMessage =
  | { readonly type: 'thread_create'; readonly title: string; readonly description: string }
  | { readonly type: 'thread_meta'; readonly threadId: number; readonly entries: readonly (readonly [string, string])[] }
  | { readonly type: 'thread_post'; readonly threadId: number; readonly text: string }
  | { readonly type: 'thread_tipping'; readonly threadId: number; readonly targetStxid: string; readonly comment: string }
  | { readonly type: 'profile_meta'; readonly entries: readonly (readonly [string, string])[] };

export interface DamParse {
  readonly message: DamMessage;
  /** データを運ぶ出力の数 k（vout 0〜k-1）。vout k は THREAD_TIPPING の投げ銭先。 */
  readonly dataOutputCount: number;
}

export interface DamOptions {
  /** 接続先のネットワーク（既定は mainnet）。受け付ける magic が変わる（`isDamMagic`）。 */
  readonly network?: NetworkName;
}

/**
 * 受け付ける magic（REFERENCE 2.3）。メインネットは 0xDEDE だけ。
 * テストネットは 0xDEXX（XX ≠ 0xDE。掲示板を作り直すたびに XX を変えるので、世代は問わない）。0xDEDE（メインネット）は受け付けない。
 */
export function isDamMagic(magic: number, network: NetworkName = 'mainnet'): boolean {
  if (network === 'mainnet') return magic === DAM_MAINNET_MAGIC;
  return magic >> 8 === 0xde && (magic & 0xff) !== 0xde;
}

/** データ出力の中身（32 バイトずつ）。OP_RETURN は vout 0 のときだけ、1〜80 バイト。multisig は鍵 1〜3 個、すべて 33 バイト。 */
function outputData(info: ScriptInfo, vout: number): Uint8Array | null {
  if (info.type === 'nulldata') return vout === 0 && info.data.length >= 1 && info.data.length <= 80 ? info.data : null;
  if (info.type === 'multisig') {
    if (info.pubkeys.length < 1 || info.pubkeys.length > 3 || info.pubkeys.some((k) => k.length !== 33)) return null;
    const out = new Uint8Array(info.pubkeys.length * 32);
    info.pubkeys.forEach((k, i) => out.set(k.subarray(1), i * 32));
    return out;
  }
  return null;
}

export function parseDam(tx: Tx, options: DamOptions = {}): DamParse | null {
  // データストリーム: vout 0 から連続するデータ出力。Header + body_size に達したら止める
  const chunks: Uint8Array[] = [];
  let length = 0;
  let total: number | null = null;
  let k = 0;
  for (; k < tx.outputs.length; ) {
    const data = outputData(classifyScript(tx.outputs[k]!.script), k);
    if (data === null) break;
    chunks.push(data);
    length += data.length;
    k++;
    if (total === null && length >= HEADER) {
      const head = concat(chunks);
      total = HEADER + ((head[4]! << 8) | head[5]!);
    }
    if (total !== null && length >= total) break;
  }
  if (total === null || length < total) return null;
  const stream = concat(chunks);
  const magic = (stream[0]! << 8) | stream[1]!;
  const type = stream[2]!;
  if (!isDamMagic(magic, options.network) || stream[3] !== DAM_PROTO_VERSION) return null;
  const bodySize = total - HEADER;
  if (bodySize > DAM_MAX_BODY) return null;
  // 末尾の余り（Q32）: total より後ろは、最後の multisig の埋め（すべて 0x00）だけを許す。それ以外は無効
  if (stream.subarray(total).some((x) => x !== 0)) return null;
  // vout k 以降（投げ銭先など）に、データ出力（OP_RETURN・bare multisig）が付いていれば無効
  for (let i = k; i < tx.outputs.length; i++) {
    const type = classifyScript(tx.outputs[i]!.script).type;
    if (type === 'nulldata' || type === 'multisig') return null;
  }
  const body = stream.subarray(HEADER, total);
  const message = parseBody(type, body);
  return message === null ? null : { message, dataOutputCount: k };
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const u32 = (b: Uint8Array, at: number): number => ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;
const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** 共通の検査（3 章）: 有効な UTF-8 で、U+000A 以外の制御文字（U+0000〜U+001F、U+007F）を含まない。 */
function checkedText(bytes: Uint8Array, allowNewline = false): string | null {
  if (bytes.some((x) => (x < 0x20 && !(allowNewline && x === 0x0a)) || x === 0x7f)) return null;
  try {
    return utf8.encode(bytes); // @scure/base の utf8 は、不正な UTF-8 で例外を投げる（fatal なデコード）
  } catch {
    return null;
  }
}

/** compress_ver（0 のみ）の blob。復号後 8,192 バイト以下。 */
const blobOf = (b: Uint8Array): Uint8Array | null => (b.length >= 1 && b[0] === 0 && b.length - 1 <= DAM_MAX_BLOB ? b.subarray(1) : null);

function parseBody(type: number, body: Uint8Array): DamMessage | null {
  switch (type) {
    case 0x01: {
      const blob = blobOf(body);
      if (blob === null) return null;
      const nl = blob.indexOf(0x0a);
      if (nl < 0) return null;
      const title = blob.subarray(0, nl);
      if (title.length < 1 || title.length > 96) return null;
      const t = checkedText(title);
      const d = checkedText(blob.subarray(nl + 1), true);
      return t === null || d === null ? null : { type: 'thread_create', title: t, description: d };
    }
    case 0x02: {
      if (body.length < 5) return null;
      const entries = parseEntries(body.subarray(4));
      return entries === null ? null : { type: 'thread_meta', threadId: u32(body, 0), entries };
    }
    case 0x10: {
      if (body.length < 5) return null;
      const blob = blobOf(body.subarray(4));
      const text = blob !== null && blob.length >= 1 ? checkedText(blob, true) : null;
      return text === null ? null : { type: 'thread_post', threadId: u32(body, 0), text };
    }
    case 0x11: {
      if (body.length < 9) return null;
      const blob = blobOf(body.subarray(8));
      const comment = blob !== null ? checkedText(blob, true) : null;
      return comment === null ? null : { type: 'thread_tipping', threadId: u32(body, 0), targetStxid: hex(body.subarray(4, 8)), comment };
    }
    case 0x20: {
      const entries = parseEntries(body);
      return entries === null ? null : { type: 'profile_meta', entries };
    }
    default:
      return null;
  }
}

/** key-value blob（3.1）。先頭は compress_ver。1 つでも規則に反すれば null。 */
function parseEntries(rest: Uint8Array): (readonly [string, string])[] | null {
  const blob = blobOf(rest);
  if (blob === null) return null;
  const entries: [string, string][] = [];
  const seen = new Set<string>();
  let at = 0;
  while (at < blob.length) {
    // CompactSize（最短の形だけ）
    const first = blob[at]!;
    let len: number;
    if (first <= 0xfc) {
      len = first;
      at += 1;
    } else if (first === 0xfd && at + 3 <= blob.length) {
      len = blob[at + 1]! | (blob[at + 2]! << 8);
      if (len <= 0xfc) return null;
      at += 3;
    } else {
      return null; // 8,192 バイト以下の blob に収まらない長さ（0xFE・0xFF）、または欠け
    }
    if (len > blob.length - at) return null;
    const entry = blob.subarray(at, at + len);
    const nl = entry.indexOf(0x0a);
    if (nl < 1 || nl > 252) return null; // 区切りが無い・key が空・key が 252 バイト超
    const key = checkedText(entry.subarray(0, nl));
    const value = checkedText(entry.subarray(nl + 1), true);
    if (key === null || value === null || seen.has(key)) return null;
    seen.add(key);
    entries.push([key, value]);
    at += len;
  }
  return entries.length > 0 ? entries : null; // エントリが 0 個は無効。最後のエントリの後ろの余りは、上のループで 1 エントリとして読めなければ null
}

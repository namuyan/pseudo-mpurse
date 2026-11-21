// Monaparty（counterparty）のデータの抽出とデコード（07 章 5.1）。
// 手順は、ノード（`monaparty/counterparty-lib`、`monaparty` ブランチ、commit `cda983a`）の `blocks.py` の
// `get_tx_info2` と同じ。出力を先頭から見て、宛先の出力はデータの前、データの後ろの宛先はおつり。
// データの運び方は OP_RETURN・pubkeyhash（P2PKH の形）・bare multisig。P2SH エンコード（`P2SH` で始まる）は v1 では解釈しない。
//
// 結果は 3 通り:
//   - `not-mp`: ノードが MP として読まない（データが無い・認識できない出力がある）。MP ではない取引として扱ってよい。
//   - `undecodable`: MP のデータはあるが、この実装は解釈しない（P2SH エンコード、未対応の種別など）。署名してはならない。
//   - `mp`: 解釈できた。

import { hexToBytes } from '@noble/hashes/utils.js';
import { utf8 } from '@scure/base';
import { arc4 } from './arc4.ts';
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

export type MpMessage =
  | { readonly type: 'send'; readonly asset: string; readonly quantity: bigint }
  | { readonly type: 'enhanced_send'; readonly asset: string; readonly quantity: bigint; readonly destinationHash: Uint8Array; readonly destinationVersion: number; readonly memo: Uint8Array }
  | { readonly type: 'issuance'; readonly asset: string; readonly quantity: bigint; readonly divisible: boolean; readonly flags: number; readonly description: string }
  | { readonly type: 'sweep'; readonly destinationHash: Uint8Array; readonly destinationVersion: number; readonly flags: number }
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
  switch (id) {
    case 0: {
      if (body.length !== 16) return unsupported;
      const asset = assetName(view.getBigUint64(0));
      return asset === null ? unsupported : { type: 'send', asset, quantity: view.getBigUint64(8) };
    }
    case 2: {
      if (body.length < 8 + 8 + 21) return unsupported;
      const asset = assetName(view.getBigUint64(0));
      if (asset === null || asset === 'MONA') return unsupported;
      return { type: 'enhanced_send', asset, quantity: view.getBigUint64(8), destinationVersion: body[16]!, destinationHash: body.slice(17, 37), memo: body.slice(37) };
    }
    case 4: {
      if (body.length !== 22) return unsupported;
      return { type: 'sweep', destinationVersion: body[0]!, destinationHash: body.slice(1, 21), flags: body[21]! };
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
      const asset = assetName(view.getBigUint64(0));
      if (asset === null) return unsupported;
      return { type: 'issuance', asset, quantity: view.getBigUint64(8), divisible: (flags & 1) !== 0, flags, description: text(description) };
    }
    default:
      return unsupported;
  }
}

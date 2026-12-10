// tx のパーサとシリアライザ（07 章。P2PKH・bare multisig・OP_RETURN を含む tx。segwit の入力の witness も扱う）。
//
// 厳格に読む（07 章の検証は、読めた内容だけを信じるため）。次は例外にする:
// - witness 付きの形式（マーカー 0x00 + フラグ）は、`{ witness: true }` のときだけ読む（入力が 0 個の tx も同じ形になるので、
//   指定が無ければまとめて拒否する）。witness は入力ごとに `witness` に入れる。用途は 2 つ:
//   - 前の出力の元の取引（segwit の送り主から受け取った取引）を読む。`txid` は witness を含まないので、そのまま照合に使える
//   - サーバーが組み立てた未署名の tx。counterparty 9.x（counterblock）は、segwit の入力があると witness 付きの形で返す
//     （scriptSig 欄に使う UTXO の scriptPubKey、witness に空の値 2 つの置き場所）。署名で置き換える（`tx-sign.ts`）
// - 最短でない CompactSize、バイト列の欠け・余り、桁あふれする長さ
// - 入力 0 個・出力 0 個、金額が 2^63 以上
// 読んだ結果は、`serializeTx` で元のバイト列に戻る（往復で一致する）。
//
// 例外のメッセージは `tx: <理由>`。

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils.js';

export interface TxInput {
  /** 前の tx の txid（16 進、表示順）。 */
  readonly txid: string;
  readonly vout: number;
  /** scriptSig。counterparty 形式の未署名 tx では、使う UTXO の scriptPubKey が入っている。 */
  readonly script: Uint8Array;
  readonly sequence: number;
  /** witness（segwit の入力の署名と公開鍵。未署名の tx では置き場所の空の値）。無い・空の配列は witness なし。 */
  readonly witness?: readonly Uint8Array[];
}

export interface TxOutput {
  /** 最小単位（satoshi）。 */
  readonly value: bigint;
  readonly script: Uint8Array;
}

export interface Tx {
  readonly version: number;
  readonly inputs: readonly TxInput[];
  readonly outputs: readonly TxOutput[];
  readonly lockTime: number;
}

/** 読み込む tx の大きさの上限（バイト）。 */
export const MAX_TX_BYTES = 1_000_000;
const MAX_VALUE = (1n << 63n) - 1n;
const UINT32_MAX = 0xffff_ffff;

const fail = (reason: string): never => {
  throw new Error(`tx: ${reason}`);
};

// ---- 読み取り
class Reader {
  private pos = 0;
  private readonly bytes: Uint8Array;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  get remaining(): number {
    return this.bytes.length - this.pos;
  }

  take(n: number): Uint8Array {
    if (n > this.remaining) return fail('truncated');
    const out = this.bytes.slice(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  private view(n: number): DataView {
    const b = this.take(n);
    return new DataView(b.buffer, b.byteOffset, n);
  }

  u8(): number {
    return this.take(1)[0]!;
  }

  u32(): number {
    return this.view(4).getUint32(0, true);
  }

  u64(): bigint {
    return this.view(8).getBigUint64(0, true);
  }

  /** CompactSize。最短の形だけを受け付ける。 */
  compactSize(): number {
    const first = this.u8();
    if (first < 0xfd) return first;
    let v: number;
    let min: number;
    if (first === 0xfd) {
      v = this.view(2).getUint16(0, true);
      min = 0xfd;
    } else if (first === 0xfe) {
      v = this.u32();
      min = 0x1_0000;
    } else {
      const big = this.u64();
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) return fail('invalid length');
      v = Number(big);
      min = 0x1_0000_0000;
    }
    if (v < min) return fail('non-canonical length');
    return v;
  }

  /** 長さの前置きがあるバイト列（残りより長ければ欠けとして拒否する）。 */
  varBytes(): Uint8Array {
    return this.take(this.compactSize());
  }

  done(): void {
    if (this.remaining !== 0) fail('trailing bytes');
  }
}

/** 16 進（大小どちらも可）またはバイト列の tx を読む。`options.witness`: witness 付きの形式も読む（witness は捨てる）。 */
export function parseTx(data: string | Uint8Array, options: { readonly witness?: boolean } = {}): Tx {
  let bytes: Uint8Array;
  if (typeof data === 'string') {
    const text = data.trim();
    if (!/^(?:[0-9a-fA-F]{2})*$/u.test(text)) return fail('invalid hex');
    bytes = hexToBytes(text);
  } else {
    bytes = data;
  }
  if (bytes.length === 0) return fail('empty');
  if (bytes.length > MAX_TX_BYTES) return fail('too large');

  const r = new Reader(bytes);
  const version = r.u32();
  let inputCount = r.compactSize();
  const witness = inputCount === 0;
  if (witness) {
    if (options.witness !== true) return fail('segwit or empty inputs are not supported');
    if (r.u8() !== 1) return fail('invalid witness flag');
    inputCount = r.compactSize();
    if (inputCount === 0) return fail('no inputs');
  }
  // 入力 1 つは最低 41 バイト。残りに収まらない個数は、確保する前に拒否する。
  if (inputCount * 41 > r.remaining) return fail('truncated');
  const inputs: TxInput[] = [];
  for (let i = 0; i < inputCount; i++) {
    const txid = bytesToHex(r.take(32).reverse());
    const vout = r.u32();
    const script = r.varBytes();
    const sequence = r.u32();
    inputs.push({ txid, vout, script, sequence });
  }
  const outputCount = r.compactSize();
  if (outputCount === 0) return fail('no outputs');
  if (outputCount * 9 > r.remaining) return fail('truncated');
  const outputs: TxOutput[] = [];
  for (let i = 0; i < outputCount; i++) {
    const value = r.u64();
    if (value > MAX_VALUE) return fail('invalid amount');
    outputs.push({ value, script: r.varBytes() });
  }
  if (witness) {
    for (let i = 0; i < inputCount; i++) {
      const count = r.compactSize();
      if (count > r.remaining) return fail('truncated');
      const items: Uint8Array[] = [];
      for (let j = 0; j < count; j++) items.push(r.varBytes());
      inputs[i] = { ...inputs[i]!, witness: items };
    }
    // witness がすべて空なら、witness なしの形で書くべきもの（BIP144。ノードも受け付けない）
    if (inputs.every((i) => i.witness!.length === 0)) return fail('empty witness');
  }
  const lockTime = r.u32();
  r.done();
  return { version, inputs, outputs, lockTime };
}

// ---- 書き出し
function u32(n: number): Uint8Array {
  if (!Number.isInteger(n) || n < 0 || n > UINT32_MAX) return fail('invalid number');
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n, true);
  return out;
}

function compactSize(n: number): Uint8Array {
  if (n < 0xfd) return Uint8Array.of(n);
  const out = new Uint8Array(n <= 0xffff ? 3 : 5);
  const view = new DataView(out.buffer);
  if (n <= 0xffff) {
    out[0] = 0xfd;
    view.setUint16(1, n, true);
  } else {
    out[0] = 0xfe;
    view.setUint32(1, n, true);
  }
  return out;
}

/** 長さ（CompactSize）を前置きしたバイト列。 */
export const varBytes = (b: Uint8Array): Uint8Array => concatBytes(compactSize(b.length), b);

const hasWitness = (tx: Tx): boolean => tx.inputs.some((i) => (i.witness?.length ?? 0) > 0);

/**
 * tx をバイト列にする。範囲外の値や不正な txid は例外。witness のある入力があれば witness 付きの形（BIP144）で書く。
 * `{ witness: false }` は witness を除いた形（txid・旧来の sighash・vsize の計算に使う）。
 */
export function serializeTx(tx: Tx, options: { readonly witness?: boolean } = {}): Uint8Array {
  if (tx.inputs.length === 0) return fail('no inputs');
  if (tx.outputs.length === 0) return fail('no outputs');
  const withWitness = options.witness !== false && hasWitness(tx);
  const parts: Uint8Array[] = [u32(tx.version)];
  if (withWitness) parts.push(Uint8Array.of(0, 1));
  parts.push(compactSize(tx.inputs.length));
  for (const i of tx.inputs) {
    if (!/^[0-9a-f]{64}$/u.test(i.txid)) return fail('invalid txid');
    parts.push(hexToBytes(i.txid).reverse(), u32(i.vout), varBytes(i.script), u32(i.sequence));
  }
  parts.push(compactSize(tx.outputs.length));
  for (const o of tx.outputs) {
    if (o.value < 0n || o.value > MAX_VALUE) return fail('invalid amount');
    const value = new Uint8Array(8);
    new DataView(value.buffer).setBigUint64(0, o.value, true);
    parts.push(value, varBytes(o.script));
  }
  if (withWitness) {
    for (const i of tx.inputs) {
      const items = i.witness ?? [];
      parts.push(compactSize(items.length), ...items.map(varBytes));
    }
  }
  parts.push(u32(tx.lockTime));
  return concatBytes(...parts);
}

export const serializeTxHex = (tx: Tx): string => bytesToHex(serializeTx(tx));

/** txid（16 進、表示順）。witness を除いた形の SHA256d を逆順にしたもの。 */
export function txid(tx: Tx): string {
  return bytesToHex(sha256(sha256(serializeTx(tx, { witness: false }))).reverse());
}

/** 仮想サイズ（BIP141。`ceil(weight / 4)`、weight = witness なしの大きさ × 3 + 全体の大きさ）。witness が無ければバイト数と同じ。 */
export function vsize(tx: Tx): number {
  const base = serializeTx(tx, { witness: false }).length;
  return Math.ceil((base * 3 + serializeTx(tx).length) / 4);
}

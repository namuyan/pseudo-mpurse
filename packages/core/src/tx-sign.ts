// 入力への署名（06 章 5。SIGHASH_ALL のみ）。自分の鍵の P2PKH（旧来の sighash）と P2WPKH（BIP143。06 章 2.6）。
//
// 入口は `signInputs`: 入力の種類を、**照合済みの前の出力の scriptPubKey**（`raw.ts` の `loadPrevOuts`）で決める。tx の scriptSig 欄は
// 見ない（counterparty 9.x は使う UTXO の scriptPubKey を入れ、11.x は空にする。どちらの形でも同じに署名する）。P2WPKH の署名は
// 入力の金額を含むので、金額を偽った tx の署名はチェーンで無効になる（BIP143）。
//
// `signP2pkhInputs`（旧来の入口）は、scriptSig 欄の scriptPubKey で P2PKH の入力だけを選ぶ（counterparty 9.x の形が前提）。
//
// 入力の未署名 tx は counterparty-lib 形式: 各入力の scriptSig 欄に、使う UTXO の scriptPubKey が入っている。
// 署名するのは、scriptPubKey が **自分の鍵の P2PKH** である入力だけ。scriptSig 欄を `<署名> <公開鍵>` に置き換える。
// それ以外の入力（他人の P2PKH、P2PK・multisig・P2SH など）は触らずに残す。参照実装（bitcore）も、他人の P2PKH と
// P2SH は残す。**P2PK・multisig の入力は、参照実装は署名するが、ここでは署名しない（v1 は P2PKH だけ。06 章 5）。**
//
// 返す `signed` は、署名した入力の位置。**呼び出し側は、すべての入力が署名されたかを確かめてから送る**
// （残った入力があると、tx は無効になる）。SIGHASH は ALL 固定。
//
// 署名は RFC6979 の決定的な nonce と low-S（参照実装の bitcore も同じなので、署名済みの hex が完全に一致する）。

import { secp256k1 } from '@noble/curves/secp256k1.js';
import { equalBytes } from '@noble/curves/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, hexToBytes } from '@noble/hashes/utils.js';
import { hash160, publicKey } from './address.ts';
import { classifyScript, p2pkhScript } from './script.ts';
import { parseTx, serializeTx, serializeTxHex, varBytes, type Tx, type TxInput } from './tx.ts';
import type { PrevOut } from './verdict.ts';

export const SIGHASH_ALL = 1;

/** SIGHASH_ALL の署名の対象になるハッシュ（旧形式）。`subscript` は、署名する入力が使う UTXO の scriptPubKey。 */
export function sighashAll(tx: Tx, index: number, subscript: Uint8Array): Uint8Array {
  if (!Number.isInteger(index) || index < 0 || index >= tx.inputs.length) throw new Error('tx: invalid input index');
  const inputs: TxInput[] = tx.inputs.map((input, i) => ({ ...input, script: i === index ? subscript : new Uint8Array(0) }));
  return sha256d(concatBytes(serializeTx({ ...tx, inputs }, { witness: false }), u32le(SIGHASH_ALL)));
}

const sha256d = (b: Uint8Array): Uint8Array => sha256(sha256(b));

function u32le(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n, true);
  return out;
}

function u64le(n: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
}

/** 入力の参照（前の txid（内部の順）+ vout）。 */
const outpoint = (i: TxInput): Uint8Array => concatBytes(hexToBytes(i.txid).reverse(), u32le(i.vout));

/**
 * SIGHASH_ALL の、witness v0 の署名の対象になるハッシュ（BIP143）。`scriptCode` は P2WPKH なら、その鍵の P2PKH の scriptPubKey。
 * `value` は、その入力が使う UTXO の金額（satoshi）。
 */
export function sighashWitnessV0(tx: Tx, index: number, scriptCode: Uint8Array, value: bigint): Uint8Array {
  const input = tx.inputs[index];
  if (!Number.isInteger(index) || input === undefined) throw new Error('tx: invalid input index');
  const hashPrevouts = sha256d(concatBytes(...tx.inputs.map(outpoint)));
  const hashSequence = sha256d(concatBytes(...tx.inputs.map((i) => u32le(i.sequence))));
  // 出力の並び（金額 + scriptPubKey）は、witness なしの tx の出力の部分と同じバイト列
  const hashOutputs = sha256d(concatBytes(...tx.outputs.map((o) => concatBytes(u64le(o.value), varBytes(o.script)))));
  return sha256d(concatBytes(
    u32le(tx.version), hashPrevouts, hashSequence, outpoint(input),
    varBytes(scriptCode), u64le(value), u32le(input.sequence),
    hashOutputs, u32le(tx.lockTime), u32le(SIGHASH_ALL),
  ));
}

const derWithType = (digest: Uint8Array, privateKey: Uint8Array): Uint8Array =>
  concatBytes(secp256k1.sign(digest, privateKey, { prehash: false, format: 'der' }), Uint8Array.of(SIGHASH_ALL));

export interface SignResult {
  readonly tx: Tx;
  readonly hex: string;
  /** 署名した入力の位置。 */
  readonly signed: readonly number[];
}

/** 秘密鍵に対応する P2PKH の入力すべてに、SIGHASH_ALL で署名する。 */
export function signP2pkhInputs(tx: Tx | string | Uint8Array, privateKey: Uint8Array): SignResult {
  const parsed = typeof tx === 'object' && !(tx instanceof Uint8Array) ? tx : parseTx(tx);
  const pub = publicKey(privateKey);
  const mine = hash160(pub);
  const signed: number[] = [];
  const inputs = parsed.inputs.map((input, i): TxInput => {
    const info = classifyScript(input.script);
    if (info.type !== 'p2pkh' || !equalBytes(info.hash, mine)) return input;
    // 署名は、元の tx（他の入力の scriptSig 欄は、使う UTXO の scriptPubKey のまま）に対して作る。
    // sighash は他の入力の scriptSig を空にするので、署名の順序や、すでに署名した入力の影響を受けない。
    const sig = secp256k1.sign(sighashAll(parsed, i, input.script), privateKey, { prehash: false, format: 'der' });
    const withType = concatBytes(sig, Uint8Array.of(SIGHASH_ALL));
    signed.push(i);
    return { ...input, script: concatBytes(Uint8Array.of(withType.length), withType, Uint8Array.of(pub.length), pub) };
  });
  const result = { ...parsed, inputs };
  return { tx: result, hex: serializeTxHex(result), signed };
}

/**
 * 秘密鍵に対応する入力すべてに、SIGHASH_ALL で署名する。入力の種類は `prevouts`（照合済みの前の出力。入力と同じ順）で決める:
 * 自分の P2PKH → scriptSig に `<署名> <公開鍵>`、自分の P2WPKH → scriptSig を空にし、witness に `[署名, 公開鍵]`（BIP143）。
 * それ以外の入力は触らない（呼び出し側が、すべての入力が署名されたかを確かめる）。
 * 署名する入力の、サーバーが入れた scriptSig 欄・witness の置き場所は捨てる。
 */
export function signInputs(tx: Tx, prevouts: readonly PrevOut[], privateKey: Uint8Array): SignResult {
  if (prevouts.length !== tx.inputs.length) throw new Error('tx: prevouts do not match inputs');
  const pub = publicKey(privateKey);
  const mine = hash160(pub);
  const signed: number[] = [];
  // 旧来の sighash は、署名する入力の scriptSig 欄だけに前の scriptPubKey を入れ、他は空にする（`sighashAll`）。
  // BIP143 は scriptSig 欄を含まない。どちらも、他の入力の署名の有無に影響されない。
  const inputs = tx.inputs.map((input, i): TxInput => {
    const prev = prevouts[i]!;
    const info = classifyScript(prev.script);
    if ((info.type !== 'p2pkh' && info.type !== 'p2wpkh') || !equalBytes(info.hash, mine)) return input;
    signed.push(i);
    if (info.type === 'p2pkh') {
      const sig = derWithType(sighashAll(tx, i, prev.script), privateKey);
      return { txid: input.txid, vout: input.vout, sequence: input.sequence, script: concatBytes(Uint8Array.of(sig.length), sig, Uint8Array.of(pub.length), pub) };
    }
    const sig = derWithType(sighashWitnessV0(tx, i, p2pkhScript(mine), prev.value), privateKey);
    return { txid: input.txid, vout: input.vout, sequence: input.sequence, script: new Uint8Array(0), witness: [sig, pub] };
  });
  // 署名しなかった入力に、置き場所の witness だけが残ると不正な tx になる。置き場所（空の値だけ）は捨てる
  const result: Tx = { ...tx, inputs: inputs.map((i, k) => (signed.includes(k) || !(i.witness ?? []).every((w) => w.length === 0) ? i : withoutWitness(i))) };
  return { tx: result, hex: serializeTxHex(result), signed };
}

function withoutWitness(i: TxInput): TxInput {
  return { txid: i.txid, vout: i.vout, script: i.script, sequence: i.sequence };
}

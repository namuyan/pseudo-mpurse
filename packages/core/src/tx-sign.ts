// P2PKH の入力への署名（06 章 5。SIGHASH_ALL のみ）。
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
import { concatBytes } from '@noble/hashes/utils.js';
import { hash160, publicKey } from './address.ts';
import { classifyScript } from './script.ts';
import { parseTx, serializeTx, serializeTxHex, type Tx, type TxInput } from './tx.ts';

export const SIGHASH_ALL = 1;

/** SIGHASH_ALL の署名の対象になるハッシュ（旧形式）。`subscript` は、署名する入力が使う UTXO の scriptPubKey。 */
export function sighashAll(tx: Tx, index: number, subscript: Uint8Array): Uint8Array {
  if (!Number.isInteger(index) || index < 0 || index >= tx.inputs.length) throw new Error('tx: invalid input index');
  const inputs: TxInput[] = tx.inputs.map((input, i) => ({ ...input, script: i === index ? subscript : new Uint8Array(0) }));
  const flag = new Uint8Array(4);
  new DataView(flag.buffer).setUint32(0, SIGHASH_ALL, true);
  return sha256(sha256(concatBytes(serializeTx({ ...tx, inputs }), flag)));
}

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

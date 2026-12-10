// 生の取引（`signRawTransaction` / `sendRawTransaction`）の検証と署名（07 章）。
// 前の出力（scriptPubKey と金額）を counterblock の `get_script_pub_key` で取得し、`verifyTx` の判定が「署名可」のときだけ署名する。

import { equalBytes } from '@noble/curves/utils.js';
import { hexToBytes } from '@noble/hashes/utils.js';
import { hash160, publicKey } from './address.ts';
import type { Counterblock } from './counterblock.ts';
import { parseDecimal, toBigInt } from './decimal.ts';
import { signP2pkhInputs } from './tx-sign.ts';
import { parseTx, serializeTxHex, txid, type Tx } from './tx.ts';
import { verifyTx, type PrevOut, type Verdict, type VerifyOptions } from './verdict.ts';

/** 前の出力を取得する入力の上限（counterblock への呼び出しが入力ごとに 1 回なので）。 */
export const MAX_RAW_INPUTS = 20;

export interface Inspected {
  readonly tx: Tx;
  readonly verdict: Verdict;
}

const fail = (reason: string): never => {
  throw new Error(`raw: ${reason}`);
};

/** `get_script_pub_key` の応答 `{ value（MONA 単位）, scriptPubKey: { hex } }` を、scriptPubKey と satoshi にする。 */
function toPrevOut(result: unknown): PrevOut {
  const r = result as { value?: unknown; scriptPubKey?: { hex?: unknown } } | null;
  const hex = r?.scriptPubKey?.hex;
  const dec = parseDecimal(r?.value);
  const sat = dec === null ? null : toBigInt({ n: dec.n * 100_000_000n, scale: dec.scale }); // MONA → satoshi（小数部が残れば null）
  if (typeof hex !== 'string' || !/^(?:[0-9a-f]{2})*$/u.test(hex) || sat === null || sat < 0n) return fail('unexpected previous output');
  return { script: hexToBytes(hex), value: sat };
}

/** 取得済みの前の出力（`<txid>:<vout>` → 前の出力）。前の出力は変わらないので、同じ入力を取り直さないために使う。 */
export type PrevOutCache = Map<string, PrevOut>;

/**
 * tx の各入力の前の出力を取得する（入力ごとに `get_script_pub_key` を 1 回。`cache` にあるものは取らない）。
 * 入力が `maxInputs` を超える tx は例外。
 */
export async function loadPrevOuts(
  cb: Pick<Counterblock, 'getScriptPubKey'>,
  tx: Tx,
  maxInputs: number = MAX_RAW_INPUTS,
  cache?: PrevOutCache,
): Promise<PrevOut[]> {
  if (tx.inputs.length > maxInputs) return fail('too many inputs');
  const prevouts: PrevOut[] = [];
  for (const input of tx.inputs) {
    const key = `${input.txid}:${input.vout}`;
    let prev = cache?.get(key);
    if (prev === undefined) {
      prev = toPrevOut(await cb.getScriptPubKey(input.txid, input.vout));
      cache?.set(key, prev);
    }
    prevouts.push(prev);
  }
  return prevouts;
}

/** tx を読み、前の出力を取得して、判定する。形が不正な tx・API の失敗は例外。 */
export async function inspectRaw(cb: Pick<Counterblock, 'getScriptPubKey'>, txHex: string, options: VerifyOptions): Promise<Inspected> {
  let tx: Tx;
  try {
    tx = parseTx(txHex);
  } catch {
    return fail('invalid transaction');
  }
  return { tx, verdict: verifyTx(tx, await loadPrevOuts(cb, tx), options) };
}

/** 判定が署名可のときだけ、すべての入力に署名する（署名できない入力が残れば例外）。署名済みの hex を返す。 */
export function signInspected(inspected: Inspected, privateKey: Uint8Array, options: Pick<VerifyOptions, 'selfHash'>): { tx: Tx; hex: string } {
  if (!inspected.verdict.allowed) return fail('rejected');
  if (!equalBytes(hash160(publicKey(privateKey)), options.selfHash)) return fail('the key does not match the address');
  const signed = signP2pkhInputs(inspected.tx, privateKey);
  if (signed.signed.length !== inspected.tx.inputs.length) return fail('could not sign all inputs');
  return { tx: signed.tx, hex: serializeTxHex(signed.tx) };
}

/** 署名して送る。返ってきた txid が、自分で計算した値と一致することを確かめる。 */
export async function sendInspected(
  cb: Pick<Counterblock, 'sendTx'>,
  inspected: Inspected,
  privateKey: Uint8Array,
  options: Pick<VerifyOptions, 'selfHash'>,
): Promise<{ tx_hash: string }> {
  const signed = signInspected(inspected, privateKey, options);
  const sent = await cb.sendTx(signed.hex);
  const expected = txid(signed.tx);
  if (sent.tx_hash !== expected) return fail(`txid mismatch (sent ${expected}, server returned ${String(sent.tx_hash)})`);
  return sent;
}

// 生の取引（`signRawTransaction` / `sendRawTransaction`）の検証と署名（07 章）。送金（`send.ts`）も、同じ前の出力の取得と判定を使う。
// 前の出力（scriptPubKey と金額）は、その出力を作った取引の生データを `getrawtransaction_batch` で取り、
// **txid がハッシュで一致することを確かめてから**、その取引の出力から読む。署名する入力の種類（P2PKH・P2WPKH）も、この前の出力で決める。
// P2PKH の署名（旧来の sighash）は入力の金額を含まないので、
// 金額を API の申告のまま使うと、サーバーは「入力を少なく申告して、手数料に回した分を隠す」ことができる。ハッシュで確かめれば、
// どのサーバーから取っても中身は改ざんできない。`verifyTx` の判定が「署名可」のときだけ署名する。

import { equalBytes } from '@noble/curves/utils.js';
import { hash160, publicKey } from './address.ts';
import type { Counterblock } from './counterblock.ts';
import { classifyScript } from './script.ts';
import { signInputs } from './tx-sign.ts';
import { parseTx, serializeTxHex, txid, type Tx } from './tx.ts';
import { verifyTx, type PrevOut, type Verdict, type VerifyOptions } from './verdict.ts';

/** 前の出力を取得する入力の上限（入力ごとに元の取引を取るので）。 */
export const MAX_RAW_INPUTS = 20;
/** `getrawtransaction_batch` の 1 回で取る取引の数。 */
export const PREV_TX_BATCH = 20;

export interface Inspected {
  readonly tx: Tx;
  /** 照合済みの前の出力（入力と同じ順）。署名で使う。 */
  readonly prevouts: readonly PrevOut[];
  readonly verdict: Verdict;
}

const fail = (reason: string): never => {
  throw new Error(`raw: ${reason}`);
};

/** 取得済みの前の出力（`<txid>:<vout>` → 前の出力）。ハッシュを確かめたものだけを入れる。前の出力は変わらないので、同じ入力を取り直さないために使う。 */
export type PrevOutCache = Map<string, PrevOut>;

/** 応答の 1 件（16 進の生データ）を読み、txid が `id` と一致することを確かめる。witness 付きの取引（segwit の送り主）も読む。 */
function verifiedTx(id: string, hex: unknown): Tx {
  if (typeof hex !== 'string') return fail('previous transaction not found');
  let tx: Tx;
  try {
    tx = parseTx(hex, { witness: true });
  } catch {
    return fail('invalid previous transaction');
  }
  if (txid(tx) !== id) return fail('previous transaction mismatch');
  return tx;
}

/**
 * tx の各入力の前の出力を取得する（元の取引を `getrawtransaction_batch` で `PREV_TX_BATCH` 件ずつ取り、txid を照合する。`cache` にあるものは取らない）。
 * 入力が `maxInputs` を超える tx・元の取引が取れない・txid が合わない・その番号の出力が無いときは例外。
 */
export async function loadPrevOuts(
  cb: Pick<Counterblock, 'getRawTransactions'>,
  tx: Tx,
  maxInputs: number = MAX_RAW_INPUTS,
  cache?: PrevOutCache,
): Promise<PrevOut[]> {
  if (tx.inputs.length > maxInputs) return fail('too many inputs');
  const key = (i: { txid: string; vout: number }): string => `${i.txid}:${i.vout}`;
  const found = new Map<string, PrevOut>();
  for (const input of tx.inputs) {
    const hit = cache?.get(key(input));
    if (hit !== undefined) found.set(key(input), hit);
  }
  const ids = [...new Set(tx.inputs.filter((i) => !found.has(key(i))).map((i) => i.txid))];
  for (let n = 0; n < ids.length; n += PREV_TX_BATCH) {
    const batch = ids.slice(n, n + PREV_TX_BATCH);
    const result: unknown = await cb.getRawTransactions(batch);
    if (result === null || typeof result !== 'object' || Array.isArray(result)) return fail('unexpected previous transactions');
    for (const id of batch) {
      const prev = verifiedTx(id, Object.hasOwn(result, id) ? (result as Record<string, unknown>)[id] : undefined);
      for (const input of tx.inputs) {
        if (input.txid !== id) continue;
        const out = prev.outputs[input.vout] ?? fail('previous output not found');
        found.set(key(input), out);
        cache?.set(key(input), out);
      }
    }
  }
  return tx.inputs.map((i) => found.get(key(i)) ?? fail('previous output not found'));
}

/**
 * tx を読み、前の出力を取得して、判定する。形が不正な tx・API の失敗は例外。
 * witness 付きの形も読む（counterparty 9.x は、segwit の入力があると置き場所の witness を付けて返す。中身のある witness は判定が拒否する）。
 */
export async function inspectRaw(
  cb: Pick<Counterblock, 'getRawTransactions'>,
  txHex: string,
  options: VerifyOptions,
  /** 今のブロック高（P2TR への出力があり、`options.height` が無いときだけ呼ぶ。Taproot の有効化を確かめるため）。 */
  heightOf?: () => Promise<number | null>,
): Promise<Inspected> {
  let tx: Tx;
  try {
    tx = parseTx(txHex, { witness: true });
  } catch {
    return fail('invalid transaction');
  }
  const prevouts = await loadPrevOuts(cb, tx);
  let opts = options;
  if (opts.height === undefined && heightOf && tx.outputs.some((o) => classifyScript(o.script).type === 'p2tr')) {
    opts = { ...opts, height: await heightOf() };
  }
  return { tx, prevouts, verdict: verifyTx(tx, prevouts, opts) };
}

/** 判定が署名可のときだけ、すべての入力に署名する（署名できない入力が残れば例外）。署名済みの hex を返す。 */
export function signInspected(inspected: Inspected, privateKey: Uint8Array, options: Pick<VerifyOptions, 'selfHash'>): { tx: Tx; hex: string } {
  if (!inspected.verdict.allowed) return fail('rejected');
  if (!equalBytes(hash160(publicKey(privateKey)), options.selfHash)) return fail('the key does not match the address');
  const signed = signInputs(inspected.tx, inspected.prevouts, privateKey);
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

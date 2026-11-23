// `sendAsset` の処理（05 章）: 数量の変換 → `create_send` → 署名 → `broadcast_tx`。
//
// `create_send` が返す tx は、サーバーが組み立てたもので、信用しない。署名の前に、
//  - 入力がすべて自分の P2PKH であること（署名できた入力の数で確かめる）
//  - 出力が、宛先・自分（おつり）・データ運搬（OP_RETURN・multisig。MONA だけの送金には無いはず）だけで、宛先への金額が依頼どおりであること
// を確かめる（`checkSendOutputs`）。手数料は、前の出力の金額が tx に無いので、ここでは確かめない
// （07 章の検証。Phase 5）。エラーは `sendAsset: <理由>` の Error。counterblock のエラーは `{ error }` のまま通す。

import { address, decodeAddress, type DecodedAddress } from './address.ts';
import { toFeePerKb, toQuantity } from './amount.ts';
import type { Counterblock } from './counterblock.ts';
import type { NetworkName } from './networks.ts';
import { classifyScript } from './script.ts';
import { parseTx, txid, type Tx } from './tx.ts';
import { signP2pkhInputs } from './tx-sign.ts';

export type MemoType = 'no' | 'hex' | 'plain';

export interface SendParams {
  readonly network: NetworkName;
  readonly source: string;
  readonly destination: string;
  readonly asset: string;
  /** 表示単位（divisible なら 1 = 1e8）。 */
  readonly amount: unknown;
  readonly memoType?: MemoType;
  readonly memoValue?: string;
  /** 手数料率（watoshi/byte。既定の目安は 101）。 */
  readonly feeRate: unknown;
}

export interface BuiltSend {
  readonly tx: Tx;
  readonly txHex: string;
  /** サーバーが見積もった手数料（satoshi）。 */
  readonly fee: number;
  /** `create_send` に渡した数量（最小単位）。 */
  readonly quantity: number;
}

/** データ運搬の出力（multisig）と、トークン送信の宛先の出力に許す金額の上限（satoshi）。 */
export const MAX_DATA_OUTPUT_SAT = 100_000n;

const fail = (reason: string): never => {
  throw new Error(`sendAsset: ${reason}`);
};

interface Checked {
  readonly source: DecodedAddress;
  readonly destination: DecodedAddress;
  readonly quantity: number;
  readonly feePerKb: number;
  readonly memo: string;
  readonly memoIsHex: boolean;
}

async function checkParams(cb: Counterblock, p: SendParams): Promise<Checked> {
  const source = decodeAddress(p.source);
  if (!source || source.type !== 'p2pkh' || source.network !== p.network) return fail('invalid source address');
  const destination = decodeAddress(p.destination);
  if (!destination || destination.network !== p.network) return fail('invalid destination address');
  if (typeof p.asset !== 'string' || p.asset === '') return fail('invalid asset');
  const memoType = p.memoType ?? 'no';
  if (memoType !== 'no' && memoType !== 'hex' && memoType !== 'plain') return fail('invalid memo type');
  const memo = memoType === 'no' ? '' : (p.memoValue ?? '');
  if (typeof memo !== 'string') return fail('invalid memo');
  if (memoType === 'hex' && !/^(?:[0-9a-fA-F]{2})*$/u.test(memo)) return fail('invalid hex memo');
  const feePerKb = toFeePerKb(p.feeRate);
  if (feePerKb === null) return fail('invalid fee rate');
  const info = await cb.getAsset(p.asset);
  const quantity = toQuantity(p.amount, info.divisible !== false);
  if (quantity === null) return fail('invalid amount');
  return { source, destination, quantity, feePerKb, memo, memoIsHex: memoType === 'hex' };
}

/**
 * サーバーが組み立てた tx の出力が、依頼と合っているかを確かめる。合わなければ例外。
 * MONA の送金は、宛先への出力の合計が数量と等しいこと。トークンの送金は、宛先への出力が `MAX_DATA_OUTPUT_SAT` 以下。
 */
export function checkSendOutputs(
  tx: Tx,
  ctx: { source: DecodedAddress; destination: DecodedAddress; asset: string; quantity: number },
): void {
  const same = (a: DecodedAddress, type: string, hash: Uint8Array): boolean =>
    a.type === type && a.hash.length === hash.length && a.hash.every((b, i) => b === hash[i]);
  const toSelf = same(ctx.source, ctx.destination.type, ctx.destination.hash);
  let toDestination = 0n;
  for (const out of tx.outputs) {
    const info = classifyScript(out.script);
    if (info.type === 'nulldata' || info.type === 'multisig') {
      // MONA だけの送金に、データ（OP_RETURN・multisig）は要らない: 1 入力・宛先とおつりの出力だけ。付いていたら、署名しない
      if (ctx.asset === 'MONA') return fail('unexpected data output in a MONA transfer');
      if (info.type === 'nulldata' ? out.value !== 0n : out.value > MAX_DATA_OUTPUT_SAT) return fail('unexpected output');
    } else if ((info.type === 'p2pkh' || info.type === 'p2sh') && same(ctx.source, info.type, info.hash)) {
      // おつり
    } else if ((info.type === 'p2pkh' || info.type === 'p2sh') && same(ctx.destination, info.type, info.hash)) {
      toDestination += out.value;
    } else {
      return fail('unexpected output');
    }
  }
  if (toSelf) return; // 自分宛て: 宛先への出力は、おつりと区別できない
  if (ctx.asset === 'MONA' ? toDestination !== BigInt(ctx.quantity) : toDestination > MAX_DATA_OUTPUT_SAT) {
    return fail('unexpected amount to the destination');
  }
}

/**
 * 未署名の送金 tx を作る（`create_send`）。画面での確認・手数料の表示・「全額」の探索に使う。
 * 既定では UTXO をロックしない（`disable_utxo_locks: true`）。
 */
export async function buildSend(cb: Counterblock, params: SendParams, disableUtxoLocks = true): Promise<BuiltSend> {
  const c = await checkParams(cb, params);
  const result = await cb.createSend(params.source, params.destination, params.asset, c.quantity, c.memo, c.memoIsHex, c.feePerKb, disableUtxoLocks);
  const txHex: unknown = result?.tx_hex;
  const fee: unknown = result?.btc_fee;
  if (typeof txHex !== 'string' || typeof fee !== 'number' || !Number.isSafeInteger(fee) || fee < 0) {
    return fail('unexpected create_send response');
  }
  const tx = parseTx(txHex);
  checkSendOutputs(tx, { source: c.source, destination: c.destination, asset: params.asset, quantity: c.quantity });
  return { tx, txHex, fee, quantity: c.quantity };
}

/** 送金する: tx を作り、署名し、ブロードキャストする。送った tx の txid を返す。 */
export async function sendAsset(cb: Counterblock, params: SendParams, privateKey: Uint8Array): Promise<{ txHash: string; fee: number }> {
  if (address(privateKey, params.network) !== params.source) return fail('the key does not match the source address');
  const built = await buildSend(cb, params, false);
  const signed = signP2pkhInputs(built.tx, privateKey);
  if (signed.signed.length !== built.tx.inputs.length) return fail('could not sign all inputs');
  const sent = await cb.sendTx(signed.hex);
  const expected = txid(signed.tx);
  if (sent.tx_hash !== expected) return fail(`txid mismatch (sent ${expected}, server returned ${String(sent.tx_hash)})`);
  return { txHash: expected, fee: built.fee };
}

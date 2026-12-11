// `sendAsset` の処理（05 章）: 数量の変換 → `create_send` → 署名 → `broadcast_tx`。
//
// `create_send` が返す tx は、サーバーが組み立てたもので、信用しない。署名の前に、
//  1. 出力の形（`checkSendOutputs`）: 宛先・自分（おつり）・データ運搬（OP_RETURN・multisig）だけで、宛先への金額が依頼どおり
//  2. 生の取引と同じ判定（`verifyTx`。07 章）: 入力がすべて送り元のアドレス（P2PKH か P2WPKH）、説明のつかない出力が無い、手数料が上限内
//  3. 依頼との照合（`checkSendIntent`）: MONA の送金にデータが無い。アセットの送金は、埋め込まれた Monaparty のメッセージが
//     依頼と同じアセット・数量・送り先・メモの送金で、ほかへは払わない
// を確かめる（`buildSend`）。2 と 3 が無いと、サーバーは、形だけ合った別の中身（別のアセットを第三者へ送るメッセージ、
// おつりを減らして手数料に回した取引）に署名させられる。
// 前の出力（金額）は、元の取引を `getrawtransaction_batch` で取り、txid をハッシュで照合してから読む（`raw.ts` の `loadPrevOuts`。
// 金額をサーバーの申告のまま使うと、2 の手数料の検査をすり抜けられる）。「全額」の探索のように何度も試すところは、
// 1 だけを確かめる `estimateSendFee` を使う（**その結果には署名しない**）。
//
// 数量の換算（表示単位 → 最小単位）は、サーバーが答えるアセットの分割の可否で決まり、3 の照合もその数量で行う。分割できないアセットを
// 「分割できる」と偽られると、「3」の送金が 300,000,000 単位の送金になる。そのため、アセットの送金では、
//  - 分割の可否が真偽値で返ること、以前に見た分割の可否（`SendOptions.knownDivisible`。発行後に変わらない）と同じであること
//  - 送る数量が、そのアドレスの残高（最小単位）以下であること（偽るなら、残高も同時に偽らなければならない）
// も確かめる。分割の可否・サブアセットの `A…` の名前は、証明できる情報ではないので、サーバーへの信頼が残る（07 章）。
// 送り元は P2PKH か P2WPKH（segwit のアカウント。06 章 2.6）。宛先の P2TR（Taproot）は、MONA だけ、かつ Taproot の有効化の後だけ
// （有効化の前の P2TR は誰でも使える出力。Monaparty の今の形は 32 バイトの送り先を入れられない。15 章 6）。署名は、照合済みの前の出力で入力の種類を決める（`signInputs`）。
// counterparty 9.x は、segwit の送り元の tx を witness 付きの形（置き場所あり）で返すので、その形も読む。
// エラーは `sendAsset: <理由>` の Error。counterblock のエラーは `{ error }` のまま通す。

import { hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { address, decodeAddress, encodeAddress, type AccountType, type DecodedAddress } from './address.ts';
import { taprootActive, type NetworkName } from './networks.ts';
import { toFeePerKb, toQuantity } from './amount.ts';
import type { Counterblock } from './counterblock.ts';
import { parseDecimal, toBigInt } from './decimal.ts';
import { loadPrevOuts, type PrevOutCache } from './raw.ts';
import { classifyScript } from './script.ts';
import { parseTx, txid, type Tx } from './tx.ts';
import { signInputs } from './tx-sign.ts';
import { verifyTx, type PrevOut, type Verdict } from './verdict.ts';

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
  /** 手数料（satoshi）。`buildSend` は、入力の金額 − 出力の金額で計算した値（サーバーの申告ではない）。`estimateSendFee` はサーバーの見積もり。 */
  readonly fee: number;
  /** `create_send` に渡した数量（最小単位）。 */
  readonly quantity: number;
  /** 照合済みの前の出力（入力と同じ順。`buildSend` だけ）。署名で使う。 */
  readonly prevouts?: readonly PrevOut[];
}

/** データ運搬の出力（multisig）と、トークン送信の宛先の出力に許す金額の上限（satoshi）。 */
export const MAX_DATA_OUTPUT_SAT = 100_000n;
/** 送金の tx の入力の上限（前の出力を、入力ごとに 1 回の API で取るので）。 */
export const MAX_SEND_INPUTS = 100;
/** 送金のデータ運搬の出力の合計の上限（satoshi）。送金のメッセージは 80 バイト以下で、multisig で運んでも出力は 2 つまで。 */
export const MAX_SEND_DATA_TOTAL_SAT = 2n * MAX_DATA_OUTPUT_SAT;

const fail = (reason: string): never => {
  throw new Error(`sendAsset: ${reason}`);
};

interface Checked {
  readonly source: DecodedAddress & { readonly type: AccountType };
  /** 宛先が P2TR のときに確かめたブロック高（それ以外は undefined）。 */
  readonly height?: number | null | undefined;
  readonly destination: DecodedAddress;
  readonly quantity: number;
  readonly feePerKb: number;
  readonly memo: string;
  readonly memoIsHex: boolean;
  /** Monaparty のメッセージに入る、アセットの名前（サブアセットを表示名で指定したときは、`A…` の名前）。 */
  readonly messageAsset: string;
}

/** サブアセットの、メッセージの中での名前（`A` + 数字）。 */
const NUMERIC_ASSET = /^A\d{17,20}$/u;

/**
 * 依頼のアセットが、メッセージの中でどの名前になるか。ふつうは同じ名前。サブアセットを表示名（`PARENT.child`）で指定したときだけ、
 * サーバーが答えた `A…` の名前（ノードは表示名を `A…` に直してから組み立てる）。それ以外の食い違いは受け付けない。
 */
function messageAssetOf(requested: string, info: { asset?: unknown; asset_longname?: unknown } | null): string {
  const name = info?.asset;
  if (typeof name !== 'string' || name === requested) return requested;
  if (requested.includes('.') && info?.asset_longname === requested && NUMERIC_ASSET.test(name)) return name;
  return fail('unexpected asset info');
}

/** `buildSend`・`sendAsset` の追加の指定。 */
export interface SendOptions {
  /** 取得済みの前の出力（ハッシュを確かめたもの）。渡すと、同じ入力を取り直さない。 */
  readonly prevouts?: PrevOutCache;
  /**
   * 以前に見た、アセットの分割の可否（知らなければ undefined）。引数は Monaparty のメッセージの中の名前（サブアセットは `A…`）。
   * 分割の可否は発行後に変わらないので、今回の応答と違えば送らない。
   */
  readonly knownDivisible?: (asset: string) => boolean | undefined;
  /** 今のブロック高を返す（宛先が P2TR のときだけ呼ぶ。Taproot の有効化を確かめるため）。無ければ P2TR へは送らない。 */
  readonly height?: () => Promise<number | null>;
}

/** 送る数量（最小単位）が、そのアドレスの残高以下か。残高が読めなければ送らない。 */
async function checkAssetBalance(cb: Counterblock, source: string, asset: string, quantity: number): Promise<void> {
  const held = (await cb.getAllBalances(source)).find((b) => b.asset === asset);
  const d = parseDecimal(held?.quantity);
  const balance = d === null ? null : toBigInt(d);
  if (balance === null || balance < BigInt(quantity)) return fail('insufficient asset balance');
}

async function checkParams(cb: Counterblock, p: SendParams, options: SendOptions = {}): Promise<Checked> {
  const source = decodeAddress(p.source);
  if (!source || (source.type !== 'p2pkh' && source.type !== 'p2wpkh') || source.network !== p.network) return fail('invalid source address');
  const destination = decodeAddress(p.destination);
  if (!destination || destination.network !== p.network) return fail('invalid destination address');
  let height: number | null | undefined;
  if (destination.type === 'p2tr') {
    if (p.asset !== 'MONA') return fail('taproot destination supports MONA only');
    height = options.height ? await options.height() : null;
    if (!taprootActive(p.network, height)) return fail('taproot is not active');
  }
  if (typeof p.asset !== 'string' || p.asset === '') return fail('invalid asset');
  const memoType = p.memoType ?? 'no';
  if (memoType !== 'no' && memoType !== 'hex' && memoType !== 'plain') return fail('invalid memo type');
  const memo = memoType === 'no' ? '' : (p.memoValue ?? '');
  if (typeof memo !== 'string') return fail('invalid memo');
  if (memoType === 'hex' && !/^(?:[0-9a-fA-F]{2})*$/u.test(memo)) return fail('invalid hex memo');
  const feePerKb = toFeePerKb(p.feeRate);
  if (feePerKb === null) return fail('invalid fee rate');
  const info = await cb.getAsset(p.asset);
  if (typeof info?.divisible !== 'boolean') return fail('unexpected asset info');
  const messageAsset = messageAssetOf(p.asset, info);
  const known = p.asset === 'MONA' ? undefined : options.knownDivisible?.(messageAsset);
  if (known !== undefined && known !== info.divisible) return fail('unexpected asset info (divisibility changed)');
  const quantity = toQuantity(p.amount, info.divisible);
  if (quantity === null) return fail('invalid amount');
  if (p.asset !== 'MONA') await checkAssetBalance(cb, p.source, messageAsset, quantity);
  return { source: { ...source, type: source.type }, destination, quantity, feePerKb, memo, memoIsHex: memoType === 'hex', messageAsset, height };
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
    const isAddress = info.type === 'p2pkh' || info.type === 'p2sh' || info.type === 'p2wpkh' || info.type === 'p2tr';
    if (info.type === 'nulldata' || info.type === 'multisig') {
      // MONA だけの送金に、データ（OP_RETURN・multisig）は要らない: 1 入力・宛先とおつりの出力だけ。付いていたら、署名しない
      if (ctx.asset === 'MONA') return fail('unexpected data output in a MONA transfer');
      if (info.type === 'nulldata' ? out.value !== 0n : out.value > MAX_DATA_OUTPUT_SAT) return fail('unexpected output');
    } else if (isAddress && same(ctx.source, info.type, info.hash)) {
      // おつり
    } else if (isAddress && same(ctx.destination, info.type, info.hash)) {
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

export interface SendIntent {
  /** 送り先のアドレス（正規の表記）。 */
  readonly destination: string;
  /** 送り先が送り元と同じ（自分宛て）。 */
  readonly toSelf: boolean;
  /** `MONA`、または Monaparty のメッセージの中でのアセットの名前。 */
  readonly asset: string;
  /** 最小単位の数量。 */
  readonly quantity: bigint;
  /** メモのバイト列（無ければ空）。 */
  readonly memo: Uint8Array;
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * 判定（`verifyTx`）の結果が、依頼した送金そのものか。違えば例外。判定が署名不可でも例外。
 * - MONA: データの無い取引で、他人への出力は送り先だけ、合計が数量と等しい（自分宛ては、他人への出力が無い）。
 * - アセット: Monaparty の enhanced_send（ノードが `create_send` で作る形）か、旧い send（送り先の出力が 1 つ）。
 *   アセット・数量・送り先・メモが依頼と同じで、送り先のほかへは払わない。データ運搬の出力の合計は少額まで。
 */
export function checkSendIntent(v: Verdict, intent: SendIntent): void {
  if (!v.allowed) return fail(`rejected (${v.problems.join(', ')})`);
  if (v.flow.toOthers.some((r) => r.address !== intent.destination)) return fail('pays others');
  if (intent.asset === 'MONA') {
    if (v.kind !== 'plain') return fail('unexpected data output in a MONA transfer');
    const paid = v.flow.toOthers.reduce((n, r) => n + r.value, 0n);
    if (!intent.toSelf && paid !== intent.quantity) return fail('unexpected amount to the destination');
    return;
  }
  const m = v.mp;
  if (v.kind !== 'mp' || m === undefined) return fail('not a Monaparty transaction');
  const r = v.recipients;
  if (r.length !== 1 || r[0]!.address !== intent.destination || r[0]!.asset !== intent.asset || r[0]!.quantity !== intent.quantity) {
    return fail('unexpected recipient');
  }
  if (m.type === 'enhanced_send') {
    // 送り先はデータの中にある。送り先への出力は要らない
    if (m.asset !== intent.asset || m.quantity !== intent.quantity || !sameBytes(m.memo, intent.memo) || v.flow.toOthers.length !== 0) {
      return fail('unexpected send');
    }
  } else if (m.type === 'send') {
    // 旧い形: 送り先は出力（1 つ）。メモは運べない
    if (m.asset !== intent.asset || m.quantity !== intent.quantity || intent.memo.length !== 0 || v.flow.toOthers.length > 1) {
      return fail('unexpected send');
    }
  } else {
    return fail('unexpected message');
  }
  if (v.flow.dataTotal > MAX_SEND_DATA_TOTAL_SAT) return fail('unexpected data outputs');
}

/** `create_send` を呼び、応答の形と、出力の形（`checkSendOutputs`）を確かめる。 */
async function createChecked(
  cb: Counterblock,
  params: SendParams,
  disableUtxoLocks: boolean,
  options: SendOptions = {},
): Promise<BuiltSend & { readonly checked: Checked }> {
  const c = await checkParams(cb, params, options);
  // 宛先は正規の表記で渡す（bech32 は小文字。QR などの大文字の表記も受け付けるが、サーバーには小文字で渡す）
  const destination = encodeAddress(c.destination.hash, c.destination.type, params.network);
  const result = await cb.createSend(params.source, destination, params.asset, c.quantity, c.memo, c.memoIsHex, c.feePerKb, disableUtxoLocks);
  const txHex: unknown = result?.tx_hex;
  const fee: unknown = result?.btc_fee;
  if (typeof txHex !== 'string' || typeof fee !== 'number' || !Number.isSafeInteger(fee) || fee < 0) {
    return fail('unexpected create_send response');
  }
  const tx = parseTx(txHex, { witness: true }); // segwit の送り元: 9.x は置き場所の witness を付ける（中身があれば判定が拒否する）
  checkSendOutputs(tx, { source: c.source, destination: c.destination, asset: params.asset, quantity: c.quantity });
  return { tx, txHex, fee, quantity: c.quantity, checked: c };
}

/**
 * 手数料の見積もりだけを取る（`create_send` で試しの tx を作り、サーバーの見積もりを返す。UTXO はロックしない）。
 * 「全額」の探索のように、何度も試すところで使う。前の出力を取らないので、**この結果の tx には署名しない**（署名するのは `buildSend` の結果だけ）。
 */
export async function estimateSendFee(cb: Counterblock, params: SendParams, options: Pick<SendOptions, 'height'> = {}): Promise<number> {
  return (await createChecked(cb, params, true, options)).fee;
}

/**
 * 未署名の送金 tx を作り（`create_send`）、署名してよいかを確かめる。画面での確認・手数料の表示と、送金に使う。
 * 既定では UTXO をロックしない（`disable_utxo_locks: true`）。
 * 返す `fee` は、入力の金額 − 出力の金額（入力の金額は、ハッシュを確かめた元の取引から読む。サーバーの申告は使わない）。
 */
export async function buildSend(cb: Counterblock, params: SendParams, disableUtxoLocks = true, options: SendOptions = {}): Promise<BuiltSend> {
  const { checked: c, tx, txHex, quantity } = await createChecked(cb, params, disableUtxoLocks, options);
  const prevouts = await loadPrevOuts(cb, tx, MAX_SEND_INPUTS, options.prevouts);
  const verdict = verifyTx(tx, prevouts, { network: params.network, selfHash: c.source.hash, selfType: c.source.type, height: c.height });
  checkSendIntent(verdict, {
    destination: encodeAddress(c.destination.hash, c.destination.type, params.network),
    toSelf: c.source.type === c.destination.type && sameBytes(c.source.hash, c.destination.hash),
    asset: params.asset === 'MONA' ? 'MONA' : c.messageAsset,
    quantity: BigInt(quantity),
    memo: c.memoIsHex ? hexToBytes(c.memo) : utf8ToBytes(c.memo),
  });
  const fee = Number(verdict.flow.fee); // 判定が通っているので、0 以上・上限（0.1 MONA）以下
  return { tx, txHex, fee, quantity, prevouts };
}

/** 送金する: tx を作って確かめ、署名し、ブロードキャストする。送った tx の txid を返す。 */
export async function sendAsset(
  cb: Counterblock,
  params: SendParams,
  privateKey: Uint8Array,
  options: SendOptions = {},
): Promise<{ txHash: string; fee: number }> {
  const type = decodeAddress(params.source)?.type;
  if ((type !== 'p2pkh' && type !== 'p2wpkh') || address(privateKey, params.network, type) !== params.source) {
    return fail('the key does not match the source address');
  }
  const built = await buildSend(cb, params, false, options);
  const signed = signInputs(built.tx, built.prevouts!, privateKey);
  if (signed.signed.length !== built.tx.inputs.length) return fail('could not sign all inputs');
  const sent = await cb.sendTx(signed.hex);
  const expected = txid(signed.tx);
  if (sent.tx_hash !== expected) return fail(`txid mismatch (sent ${expected}, server returned ${String(sent.tx_hash)})`);
  return { txHash: expected, fee: built.fee };
}

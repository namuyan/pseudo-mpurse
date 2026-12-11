// 生の取引（`signRawTransaction` / `sendRawTransaction`）に署名してよいかの判定（07 章。段階 A・B・C）。
// 純関数: 前の出力（scriptPubKey と金額。元の取引の txid を照合して読んだもの。`raw.ts` の `loadPrevOuts`）は、呼び出し側が渡す。**判定できないものは署名不可。**
//
// 規則（07 章の推奨を、Q10・Q13・Q14 の既定として採用）
// - 入力はすべて「自分のアドレス」（P2PKH、または segwit のアカウントなら P2WPKH。06 章 2.6）で、tx の scriptSig 欄は前の出力の
//   scriptPubKey か空（counterparty 9.x は前者、11.x は後者）。witness は空の置き場所だけ（Q10: 他人・multisig の入力は v1 では不可）
// - 出力はすべて説明がつく: おつり（自分のアドレス）、MP か DAM のデータ出力、宛先（P2PKH・P2SH・P2WPKH、Taproot の有効化の後は
//   P2TR）。説明のつかない出力があれば不可。**有効化の前の P2TR への出力は不可**（`taproot-inactive`。誰でも使える出力になる）
// - データは MP か DAM のどちらか 1 つとして、完全に解釈できる。どちらにも読める tx、P2SH エンコード、未対応の種別は不可
// - MP の sweep は既定で不可（Q14）。他人宛ての MONA は、データのある取引では少額（データの出力の上限）まで、
//   DAM の THREAD_TIPPING の投げ銭先（vout k）だけ任意の額。データの無い取引は、宛先と額を承認画面に出して利用者が決める
// - 手数料は 0 以上、かつ `min(0.1 MONA, サイズ × 10,000 sat/byte)` 以下（Q13）。サイズは署名後の仮想サイズの見積もり（`estimateSignedVsize`）

import { addressScript, encodeAddress, type AccountType } from './address.ts';
import { parseDam, type DamMessage } from './dam.ts';
import { decodeMp, mpAddress, type MpMessage } from './mp.ts';
import { classifyScript, type ScriptInfo } from './script.ts';
import { MAX_DATA_OUTPUT_SAT } from './send.ts';
import { taprootActive, type NetworkName } from './networks.ts';
import { vsize, type Tx, type TxInput } from './tx.ts';

export interface PrevOut {
  readonly script: Uint8Array;
  /** satoshi。 */
  readonly value: bigint;
}

export type Problem =
  | 'input-count' // 前の出力の数が、入力の数と合わない
  | 'foreign-input' // 自分のアドレスではない入力（他人・multisig・P2SH・自分の別の種類のアドレスなど）
  | 'input-script-mismatch' // 入力の scriptSig 欄が、前の出力の scriptPubKey でも空でもない。witness に中身がある
  | 'unexplained-output' // おつり・データ・宛先のどれでもない出力
  | 'taproot-inactive' // Taproot の有効化の前（または高さが分からないとき）に、P2TR へ送る出力（誰でも使える出力になる）
  | 'data-ambiguous' // MP と DAM のどちらにも読める
  | 'data-undecodable' // MP のデータがあるが解釈できない（P2SH エンコードなど）
  | 'mp-unsupported' // 未対応の MP の種別
  | 'mp-sweep' // MP の sweep（全残高・全発行権の移転）
  | 'mp-destination' // MP の送り先が、このネットワークで使えない形・数（誰も使えないアドレスへ送ることになる）
  | 'pays-others' // データのある取引で、他人へ多額の MONA を払う
  | 'data-output-value' // データの出力に、多額の MONA が載っている
  | 'fee-negative'
  | 'fee-too-high';

export interface Recipient {
  readonly address: string;
  readonly value: bigint;
}

/** アセットの送り先（メッセージが名指しする、または宛先の出力が示すもの）。`quantity` が null は数量の無い移転（発行権・全資産）。 */
export interface AssetRecipient {
  readonly address: string;
  readonly asset: string;
  readonly quantity: bigint | null;
}

export interface Verdict {
  readonly allowed: boolean;
  readonly problems: readonly Problem[];
  readonly kind: 'plain' | 'mp' | 'dam';
  readonly mp?: MpMessage;
  readonly dam?: DamMessage;
  /** MP のメッセージが、アセットを送る・移す先。承認画面で必ず見せる（送り先がデータの中にあるものがあるため）。 */
  readonly recipients: readonly AssetRecipient[];
  /** 承認画面の資金移動の要約（07 章 4）。 */
  readonly flow: {
    readonly inputTotal: bigint;
    readonly toSelf: bigint;
    readonly toOthers: readonly Recipient[];
    readonly dataTotal: bigint;
    readonly fee: bigint;
    /** 署名後の仮想サイズ（vB）の見積もり。 */
    readonly size: number;
  };
}

export interface VerifyOptions {
  readonly network: NetworkName;
  /** 自分のアドレスの hash160。 */
  readonly selfHash: Uint8Array;
  /** 自分のアドレスの種類（既定は P2PKH）。 */
  readonly selfType?: AccountType;
  /** 今のブロック高（P2TR への出力があるときだけ要る。無ければ、P2TR への出力は `taproot-inactive`）。 */
  readonly height?: number | null | undefined;
  /** MP の sweep を許す（既定は不可。Q14）。 */
  readonly allowSweep?: boolean;
  /** 手数料の上限（satoshi）の絶対値と、1 バイトあたりの上限。 */
  readonly maxFee?: bigint;
  readonly maxFeePerByte?: bigint;
}

export const MAX_FEE_SAT = 10_000_000n; // 0.1 MONA
export const MAX_FEE_PER_BYTE = 10_000n; // DAM の最低手数料率（1,000 sat/byte）の 10 倍

const equal = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** 署名の大きさの見積もり（DER の署名は最大 72 バイト + SIGHASH の 1 バイト、圧縮公開鍵は 33 バイト）。 */
const DUMMY_SIG = new Uint8Array(73);
const DUMMY_PUB = new Uint8Array(33);
const DUMMY_SCRIPT_SIG = Uint8Array.of(73, ...DUMMY_SIG, 33, ...DUMMY_PUB);

/**
 * 署名したあとの仮想サイズ（vB）の見積もり。前の出力が P2WPKH の入力は witness に、それ以外は scriptSig に、最大の大きさの
 * 署名と公開鍵を入れて計る（P2PKH 以外の入力は、署名しないので大きさは目安）。前の出力の数が合わなければ、今の tx の大きさ。
 */
export function estimateSignedVsize(tx: Tx, prevouts: readonly PrevOut[]): number {
  if (prevouts.length !== tx.inputs.length) return vsize(tx);
  const inputs = tx.inputs.map((input, i): TxInput => {
    const base = { txid: input.txid, vout: input.vout, sequence: input.sequence };
    return classifyScript(prevouts[i]!.script).type === 'p2wpkh'
      ? { ...base, script: new Uint8Array(0), witness: [DUMMY_SIG, DUMMY_PUB] }
      : { ...base, script: DUMMY_SCRIPT_SIG };
  });
  return vsize({ ...tx, inputs });
}

export function verifyTx(tx: Tx, prevouts: readonly PrevOut[], options: VerifyOptions): Verdict {
  const problems = new Set<Problem>();
  const size = estimateSignedVsize(tx, prevouts);
  const selfScript = addressScript({ type: options.selfType ?? 'p2pkh', hash: options.selfHash });

  // 段階 A: 入力
  if (prevouts.length !== tx.inputs.length || tx.inputs.length === 0) problems.add('input-count');
  let inputTotal = 0n;
  tx.inputs.forEach((input, i) => {
    const prev = prevouts[i];
    if (prev === undefined) return;
    inputTotal += prev.value;
    if (!equal(prev.script, selfScript)) problems.add('foreign-input');
    if (input.script.length !== 0 && !equal(input.script, prev.script)) problems.add('input-script-mismatch');
    if ((input.witness ?? []).some((w) => w.length !== 0)) problems.add('input-script-mismatch');
  });

  // 段階 B: データ（MP か DAM）
  const mp = decodeMp(tx);
  const dam = parseDam(tx, { network: options.network });
  let kind: Verdict['kind'] = 'plain';
  let message: MpMessage | undefined;
  let damMessage: DamMessage | undefined;
  const dataOutputs = new Set<number>();
  let tippingOutput = -1;
  const recipients: AssetRecipient[] = [];
  const paymentOutputs = new Set<number>(); // データのある取引でも、額を制限しない出力（btcpay の支払い）
  if (mp.kind === 'undecodable') {
    problems.add('data-undecodable');
  } else if (mp.kind === 'mp' && dam !== null) {
    problems.add('data-ambiguous');
  } else if (mp.kind === 'mp') {
    kind = 'mp';
    message = mp.message;
    mp.dataOutputs.forEach((i) => dataOutputs.add(i));
    if (mp.message.type === 'unsupported') problems.add('mp-unsupported');
    if (mp.message.type === 'sweep' && options.allowSweep !== true) problems.add('mp-sweep');
    const found = mpRecipients(tx, mp.message, mp.destinationOutputs, options.network);
    if (found === null) problems.add('mp-destination');
    else recipients.push(...found);
    // btcpay は、注文の相手へ MONA を払う取引（宛先の出力がちょうど 1 つ）。この支払いだけは額を制限しない（承認画面で見せる）
    if (mp.message.type === 'btcpay' && mp.destinationOutputs.length === 1) paymentOutputs.add(mp.destinationOutputs[0]!);
  } else if (dam !== null) {
    kind = 'dam';
    damMessage = dam.message;
    for (let i = 0; i < dam.dataOutputCount; i++) dataOutputs.add(i);
    if (dam.message.type === 'thread_tipping') tippingOutput = dam.dataOutputCount;
  }

  // 出力の説明
  let toSelf = 0n;
  let dataTotal = 0n;
  const toOthers: Recipient[] = [];
  tx.outputs.forEach((out, i) => {
    if (dataOutputs.has(i)) {
      dataTotal += out.value;
      if (out.value > MAX_DATA_OUTPUT_SAT) problems.add('data-output-value');
      return;
    }
    const info: ScriptInfo = classifyScript(out.script);
    if (equal(out.script, selfScript)) {
      toSelf += out.value;
    } else if (info.type === 'p2pkh' || info.type === 'p2sh' || info.type === 'p2wpkh' || info.type === 'p2tr') {
      // 自分の鍵の、別の種類のアドレス（P2PKH ⇄ P2WPKH）も「他人」として見せる（別のアドレス・別の残高）
      if (info.type === 'p2tr' && !taprootActive(options.network, options.height)) problems.add('taproot-inactive');
      toOthers.push({ address: encodeAddress(info.hash, info.type, options.network), value: out.value });
      const limited = kind !== 'plain' && i !== tippingOutput && !paymentOutputs.has(i);
      if (limited && out.value > MAX_DATA_OUTPUT_SAT) problems.add('pays-others');
    } else {
      problems.add('unexplained-output'); // OP_RETURN・multisig（データとして読めないもの）・P2PK・P2WSH・非標準
    }
  });

  // 手数料
  const outputTotal = tx.outputs.reduce((n, o) => n + o.value, 0n);
  const fee = inputTotal - outputTotal;
  const limit = (() => {
    const byRate = BigInt(size) * (options.maxFeePerByte ?? MAX_FEE_PER_BYTE);
    const abs = options.maxFee ?? MAX_FEE_SAT;
    return byRate < abs ? byRate : abs;
  })();
  if (fee < 0n) problems.add('fee-negative');
  if (fee > limit) problems.add('fee-too-high');

  return {
    allowed: problems.size === 0,
    problems: [...problems],
    kind,
    ...(message ? { mp: message } : {}),
    ...(damMessage ? { dam: damMessage } : {}),
    recipients,
    flow: { inputTotal, toSelf, toOthers, dataTotal, fee, size },
  };
}

/** 出力の送り先（P2PKH・P2SH・P2WPKH）。ほかは null。 */
function outputAddress(script: Uint8Array, network: NetworkName): string | null {
  const info = classifyScript(script);
  if (info.type === 'p2pkh' || info.type === 'p2sh' || info.type === 'p2wpkh' || info.type === 'p2tr') return encodeAddress(info.hash, info.type, network);
  return null;
}

/**
 * MP のメッセージの送り先。数・形が合わなければ null（送り先が誰にも使えない、またはノードがどう読むか分からない）。
 * - send: 宛先の出力がちょうど 1 つ（アセットの送り先はその出力）
 * - issuance・subasset: 宛先の出力は 0 または 1（1 つなら発行権の移転先）
 * - enhanced_send・mpma・sweep: データの中の送り先
 * - btcpay: 宛先の出力がちょうど 1 つ（MONA の支払い先。アセットは動かない）
 */
function mpRecipients(tx: Tx, message: MpMessage, destinationOutputs: readonly number[], network: NetworkName): AssetRecipient[] | null {
  const outputTo = destinationOutputs.map((i) => outputAddress(tx.outputs[i]!.script, network));
  switch (message.type) {
    case 'send': {
      const to = outputTo[0];
      return outputTo.length === 1 && typeof to === 'string' ? [{ address: to, asset: message.asset, quantity: message.quantity }] : null;
    }
    case 'issuance':
    case 'subasset_issuance': {
      if (outputTo.length > 1 || outputTo.includes(null)) return null;
      const name = message.type === 'subasset_issuance' ? message.subasset : message.asset;
      return outputTo.length === 0 ? [] : [{ address: outputTo[0]!, asset: name, quantity: null }];
    }
    case 'btcpay':
      return outputTo.length === 1 && outputTo[0] !== null ? [] : null;
    case 'enhanced_send': {
      const to = mpAddress(message.destinationVersion, message.destinationHash, network);
      return to === null ? null : [{ address: to, asset: message.asset, quantity: message.quantity }];
    }
    case 'sweep': {
      const to = mpAddress(message.destinationVersion, message.destinationHash, network);
      return to === null ? null : [{ address: to, asset: '*', quantity: null }];
    }
    case 'mpma': {
      const out: AssetRecipient[] = [];
      for (const send of message.sends) {
        const to = mpAddress(send.destinationVersion, send.destinationHash, network);
        if (to === null) return null;
        out.push({ address: to, asset: send.asset, quantity: send.quantity });
      }
      return out;
    }
    default:
      return []; // order・cancel・dividend・destroy・broadcast・dispenser・未対応: 送り先はない
  }
}

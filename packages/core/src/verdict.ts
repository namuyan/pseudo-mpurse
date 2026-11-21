// 生の取引（`signRawTransaction` / `sendRawTransaction`）に署名してよいかの判定（07 章。段階 A・B・C）。
// 純関数: 前の出力（`get_script_pub_key` で取得した scriptPubKey と金額）は、呼び出し側が渡す。**判定できないものは署名不可。**
//
// 規則（07 章の推奨を、Q10・Q13・Q14 の既定として採用）
// - 入力はすべて「自分の P2PKH」で、tx の scriptSig 欄が前の出力の scriptPubKey と一致する（Q10: 他人・multisig の入力は v1 では不可）
// - 出力はすべて説明がつく: おつり（自分の P2PKH）、MP か DAM のデータ出力、宛先（P2PKH・P2SH・P2WPKH）。説明のつかない出力があれば不可
// - データは MP か DAM のどちらか 1 つとして、完全に解釈できる。どちらにも読める tx、P2SH エンコード、未対応の種別は不可
// - MP の sweep は既定で不可（Q14）。他人宛ての MONA は、データのある取引では少額（データの出力の上限）まで、
//   DAM の THREAD_TIPPING の投げ銭先（vout k）だけ任意の額。データの無い取引は、宛先と額を承認画面に出して利用者が決める
// - 手数料は 0 以上、かつ `min(0.1 MONA, サイズ × 10,000 sat/byte)` 以下（Q13）

import { encodeAddress } from './address.ts';
import { parseDam, type DamMessage, type DamOptions } from './dam.ts';
import { decodeMp, type MpMessage } from './mp.ts';
import { classifyScript, type ScriptInfo } from './script.ts';
import { MAX_DATA_OUTPUT_SAT } from './send.ts';
import type { NetworkName } from './networks.ts';
import { serializeTx, type Tx } from './tx.ts';

export interface PrevOut {
  readonly script: Uint8Array;
  /** satoshi。 */
  readonly value: bigint;
}

export type Problem =
  | 'input-count' // 前の出力の数が、入力の数と合わない
  | 'foreign-input' // 自分の P2PKH ではない入力（他人・multisig・P2SH など）
  | 'input-script-mismatch' // 入力の scriptSig 欄が、前の出力の scriptPubKey と違う
  | 'unexplained-output' // おつり・データ・宛先のどれでもない出力
  | 'data-ambiguous' // MP と DAM のどちらにも読める
  | 'data-undecodable' // MP のデータがあるが解釈できない（P2SH エンコードなど）
  | 'mp-unsupported' // 未対応の MP の種別
  | 'mp-sweep' // MP の sweep（全残高・全発行権の移転）
  | 'pays-others' // データのある取引で、他人へ多額の MONA を払う
  | 'data-output-value' // データの出力に、多額の MONA が載っている
  | 'fee-negative'
  | 'fee-too-high';

export interface Recipient {
  readonly address: string;
  readonly value: bigint;
}

export interface Verdict {
  readonly allowed: boolean;
  readonly problems: readonly Problem[];
  readonly kind: 'plain' | 'mp' | 'dam';
  readonly mp?: MpMessage;
  readonly dam?: DamMessage;
  /** 承認画面の資金移動の要約（07 章 4）。 */
  readonly flow: {
    readonly inputTotal: bigint;
    readonly toSelf: bigint;
    readonly toOthers: readonly Recipient[];
    readonly dataTotal: bigint;
    readonly fee: bigint;
    readonly size: number;
  };
}

export interface VerifyOptions {
  readonly network: NetworkName;
  /** 自分のアドレスの hash160。 */
  readonly selfHash: Uint8Array;
  readonly dam?: DamOptions;
  /** MP の sweep を許す（既定は不可。Q14）。 */
  readonly allowSweep?: boolean;
  /** 手数料の上限（satoshi）の絶対値と、1 バイトあたりの上限。 */
  readonly maxFee?: bigint;
  readonly maxFeePerByte?: bigint;
}

export const MAX_FEE_SAT = 10_000_000n; // 0.1 MONA
export const MAX_FEE_PER_BYTE = 10_000n; // DAM の最低手数料率（1,000 sat/byte）の 10 倍

const equal = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

export function verifyTx(tx: Tx, prevouts: readonly PrevOut[], options: VerifyOptions): Verdict {
  const problems = new Set<Problem>();
  const size = serializeTx(tx).length;

  // 段階 A: 入力
  if (prevouts.length !== tx.inputs.length || tx.inputs.length === 0) problems.add('input-count');
  let inputTotal = 0n;
  tx.inputs.forEach((input, i) => {
    const prev = prevouts[i];
    if (prev === undefined) return;
    inputTotal += prev.value;
    const info = classifyScript(prev.script);
    if (info.type !== 'p2pkh' || !equal(info.hash, options.selfHash)) problems.add('foreign-input');
    if (!equal(input.script, prev.script)) problems.add('input-script-mismatch');
  });

  // 段階 B: データ（MP か DAM）
  const mp = decodeMp(tx);
  const dam = parseDam(tx, options.dam);
  let kind: Verdict['kind'] = 'plain';
  let message: MpMessage | undefined;
  let damMessage: DamMessage | undefined;
  const dataOutputs = new Set<number>();
  let tippingOutput = -1;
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
    if (info.type === 'p2pkh' && equal(info.hash, options.selfHash)) {
      toSelf += out.value;
    } else if (info.type === 'p2pkh' || info.type === 'p2sh') {
      toOthers.push({ address: encodeAddress(info.hash, info.type, options.network), value: out.value });
      const limited = kind !== 'plain' && i !== tippingOutput;
      if (limited && out.value > MAX_DATA_OUTPUT_SAT) problems.add('pays-others');
    } else if (info.type === 'p2wpkh') {
      toOthers.push({ address: `p2wpkh:${Array.from(info.hash, (b) => b.toString(16).padStart(2, '0')).join('')}`, value: out.value });
      if (kind !== 'plain' && i !== tippingOutput && out.value > MAX_DATA_OUTPUT_SAT) problems.add('pays-others');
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
    flow: { inputTotal, toSelf, toOthers, dataTotal, fee, size },
  };
}

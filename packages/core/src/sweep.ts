// 引っ越し（sweep）: 1 つのアドレスの MONA・MP のアセット・MP の発行権を、別のアドレスへ移す（13 章、Q43）。
//
// 計画（`planSweep`）は、チェーンの状態（`loadSweepState`）だけから毎回計算する純関数。保存した進み具合からは計算しない
// （途中で閉じても、計算し直せば残りが分かる）。取引は 1 件ずつ作り（`buildSweepStep`）、サーバーが組み立てた tx を
// 判定（`inspectRaw` → `verifyTx`）し、さらに依頼どおりの中身か（`checkSweepIntent`）を確かめてから署名する。
//
// ノードの実装（counterparty-lib の monaparty ブランチ `cda983a`）で確かめた事実:
// - MP の sweep（ID 4）は送り元に 0.5 XMP が要る（手数料として消える）。flags: 1 = 残高、2 = 発行権。
// - sweep の発行権の移転は、送り元の残高の行（数量 0 を含む）にあるアセットだけ。行の無い所有アセットは issuance で移す。
// - 発行権の移転（issuance、数量 0、移転先あり）は再発行なので XMP は要らない。divisible・listed・reassignable・vendable を
//   現在と同じにする。説明は上書きされるので現在の説明を渡す。非代替（fungible = 0）は issuance では移せない。

import { decodeAddress, type AccountType } from './address.ts';
import { toFeePerKb } from './amount.ts';
import type { Counterblock } from './counterblock.ts';
import { findMaxSendAmount } from './max-send.ts';
import type { NetworkName } from './networks.ts';
import { inspectRaw, signInspected, type Inspected } from './raw.ts';
import { buildSend, estimateSendFee } from './send.ts';
import { signInputs } from './tx-sign.ts';
import type { PrevOut } from './verdict.ts';
import { serializeTxHex, txid, type Tx } from './tx.ts';

/** MP の sweep に要る XMP（最小単位）。 */
export const SWEEP_XMP_FEE = 50_000_000n;
/** sweep の flags: 残高 + 発行権。 */
export const SWEEP_FLAGS = 3;

/** 自分が現在の発行者のアセット（発行権の移転に要る項目）。 */
export interface OwnedAsset {
  readonly asset: string;
  /** 表示名（サブアセットの `NAME.SPACE`。無ければ空）。 */
  readonly longname: string;
  readonly divisible: boolean;
  readonly listed: boolean;
  readonly reassignable: boolean;
  readonly vendable: boolean;
  readonly fungible: boolean;
  readonly description: string;
}

export interface SweepState {
  /** MONA の残高（satoshi。承認済み）。 */
  readonly monaSat: number;
  /** 残高の行（数量 0 の行を含む。MONA は含まない。XMP は含む）。 */
  readonly balances: readonly { readonly asset: string; readonly quantity: bigint }[];
  readonly owned: readonly OwnedAsset[];
  /** 開いている DEX の注文・ディスペンサーがある（預けた分は移らない）。 */
  readonly openOrders: boolean;
  readonly openDispensers: boolean;
}

export type SweepStep =
  | { readonly kind: 'mp-sweep' }
  | { readonly kind: 'send'; readonly asset: string; readonly quantity: bigint }
  | { readonly kind: 'transfer'; readonly owned: OwnedAsset }
  | { readonly kind: 'mona' };

export interface SweepPlan {
  readonly mode: 'sweep' | 'individual';
  /** 残りの取引（この順に 1 件ずつ）。空なら完了。 */
  readonly steps: readonly SweepStep[];
  /** 移せない発行権（非代替で、sweep でも移らないもの）。 */
  readonly unmovable: readonly string[];
}

/** 同じ段階か（再計算した計画に、承認された取引の段階がまだ残っているかを見る）。 */
export function sameStep(a: SweepStep, b: SweepStep): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'send' && b.kind === 'send') return a.asset === b.asset;
  if (a.kind === 'transfer' && b.kind === 'transfer') return a.owned.asset === b.owned.asset;
  return true;
}

/**
 * 計画を立てる。XMP が 0.5 以上で、個別なら MP の取引が 2 件以上になるときは sweep モード（1 件 + 行の無い発行権の移転）。
 * それ以外は個別モード（アセットごとの送信 + 発行権ごとの移転）。最後に MONA の全額（`minMonaSat` 以下なら無し）。
 */
export function planSweep(state: SweepState, minMonaSat = 0): SweepPlan {
  const positive = state.balances.filter((b) => b.quantity > 0n);
  const rows = new Set(state.balances.map((b) => b.asset));
  const xmp = state.balances.find((b) => b.asset === 'XMP')?.quantity ?? 0n;
  const transferable = state.owned.filter((o) => o.fungible);
  const individualCount = positive.length + transferable.length;
  const steps: SweepStep[] = [];
  const unmovable: string[] = [];
  let mode: SweepPlan['mode'];
  if (xmp >= SWEEP_XMP_FEE && individualCount >= 2) {
    mode = 'sweep';
    steps.push({ kind: 'mp-sweep' });
    for (const o of state.owned) {
      if (rows.has(o.asset)) continue; // sweep で移る
      if (o.fungible) steps.push({ kind: 'transfer', owned: o });
      else unmovable.push(o.asset);
    }
  } else {
    mode = 'individual';
    for (const b of positive) steps.push({ kind: 'send', asset: b.asset, quantity: b.quantity });
    for (const o of state.owned) {
      if (o.fungible) steps.push({ kind: 'transfer', owned: o });
      else unmovable.push(o.asset);
    }
  }
  if (state.monaSat > minMonaSat) steps.push({ kind: 'mona' });
  return { mode, steps, unmovable };
}

const fail = (reason: string): never => {
  throw new Error(`sweep: ${reason}`);
};

type Row = Record<string, unknown>;
const PAGE = 1000;

/** counterparty の表（`get_<table>`）を、条件で全件取る（1,000 件ずつ）。 */
async function table(cb: Counterblock, name: string, filters: { field: string; op: string; value: unknown }[]): Promise<Row[]> {
  const out: Row[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page: unknown = await cb.cp(`get_${name}`, { filters, filterop: 'AND', limit: PAGE, offset });
    if (!Array.isArray(page)) return fail(`unexpected ${name} response`);
    out.push(...(page as Row[]));
    if (page.length < PAGE) return out;
  }
}

const quantityOf = (v: unknown): bigint => {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  return fail('unexpected quantity');
};

/** そのアドレスの状態をチェーンから読む（counterblock・counterparty）。 */
export async function loadSweepState(cb: Counterblock, address: string): Promise<SweepState> {
  const monaSat = await cb.monaBalanceSat(address);
  const rest = (await cb.apiVersion()) === 'v2' ? await loadV2(cb, address) : await loadV1(cb, address);
  return { monaSat, ...rest, owned: [...rest.owned].sort((a, b) => (a.asset < b.asset ? -1 : a.asset > b.asset ? 1 : 0)) };
}

/** API v2 で読む。発行権は、現在の所有者（owner）が自分のアセット。 */
async function loadV2(cb: Counterblock, address: string): Promise<Omit<SweepState, 'monaSat'>> {
  const path = `/addresses/${encodeURIComponent(address)}`;
  const balances = (await cb.v2All(`${path}/balances`))
    .filter((r) => r['address'] === address && typeof r['asset'] === 'string' && r['asset'] !== 'MONA')
    .map((r) => ({ asset: r['asset'] as string, quantity: quantityOf(r['quantity']) }));
  const owned: OwnedAsset[] = (await cb.v2All(`${path}/assets/owned`))
    .filter((r) => r['owner'] === address && typeof r['asset'] === 'string')
    .map((r) => ({
      asset: r['asset'] as string,
      longname: typeof r['asset_longname'] === 'string' ? r['asset_longname'] : '',
      divisible: r['divisible'] === true,
      listed: r['listed'] === true,
      reassignable: r['reassignable'] === true,
      vendable: r['vendable'] === true,
      fungible: r['fungible'] !== false,
      description: typeof r['description'] === 'string' ? r['description'] : '',
    }));
  const orders: unknown = await cb.v2(`${path}/orders`, { status: 'open', limit: 1 });
  const dispensers: unknown = await cb.v2(`${path}/dispensers`, { status: 'open', limit: 1 });
  return { balances, owned, openOrders: Array.isArray(orders) && orders.length > 0, openDispensers: Array.isArray(dispensers) && dispensers.length > 0 };
}

/** API v1（`proxy_to_counterpartyd` のテーブル）で読む。 */
async function loadV1(cb: Counterblock, address: string): Promise<Omit<SweepState, 'monaSat'>> {
  const balances = (await table(cb, 'balances', [{ field: 'address', op: '==', value: address }]))
    .filter((r) => r['address'] === address && typeof r['asset'] === 'string' && r['asset'] !== 'MONA')
    .map((r) => ({ asset: r['asset'] as string, quantity: quantityOf(r['quantity']) }));
  // 発行権: 自分が発行者だったことのあるアセット → 現在の発行者が自分のものだけ
  const issuances = await table(cb, 'issuances', [
    { field: 'issuer', op: '==', value: address },
    { field: 'status', op: '==', value: 'valid' },
  ]);
  const fungible = new Map<string, boolean>();
  for (const r of issuances) {
    if (r['issuer'] === address && typeof r['asset'] === 'string') fungible.set(r['asset'], r['fungible'] !== 0 && r['fungible'] !== false);
  }
  const owned: OwnedAsset[] = [];
  const names = [...fungible.keys()];
  for (let i = 0; i < names.length; i += 50) {
    const infos: unknown = await cb.cp('get_asset_info', { assets: names.slice(i, i + 50) });
    if (!Array.isArray(infos)) return fail('unexpected asset info response');
    for (const info of infos as Row[]) {
      const asset = info['asset'];
      if (typeof asset !== 'string' || info['owner'] !== address || !fungible.has(asset)) continue;
      owned.push({
        asset,
        longname: typeof info['asset_longname'] === 'string' ? info['asset_longname'] : '',
        divisible: info['divisible'] === true,
        listed: info['listed'] === true,
        reassignable: info['reassignable'] === true,
        vendable: info['vendable'] === true,
        fungible: fungible.get(asset)!,
        description: typeof info['description'] === 'string' ? info['description'] : '',
      });
    }
  }
  const orders = await cb.cp('get_orders', { filters: [{ field: 'source', op: '==', value: address }, { field: 'status', op: '==', value: 'open' }], filterop: 'AND', limit: 1 });
  const dispensers = await cb.cp('get_dispensers', { filters: [{ field: 'source', op: '==', value: address }, { field: 'status', op: '==', value: 0 }], filterop: 'AND', limit: 1 });
  return {
    balances,
    owned,
    openOrders: Array.isArray(orders) && orders.length > 0,
    openDispensers: Array.isArray(dispensers) && dispensers.length > 0,
  };
}

/** issuance のフラグのバイト（ノードの `compose` と同じ）。 */
export function issuanceFlags(o: OwnedAsset): number {
  return (o.divisible ? 1 : 0) | (o.listed ? 0 : 2) | (o.reassignable ? 0 : 4) | (o.vendable ? 0 : 8) | (o.fungible ? 0 : 16);
}

/** MP の取引が、依頼どおりか（種別・アセット・数量・送り先）。違えば例外。判定（`verifyTx`）が署名不可でも例外。 */
export function checkSweepIntent(inspected: Inspected, step: SweepStep, destination: string): void {
  const v = inspected.verdict;
  if (!v.allowed) return fail(`rejected (${v.problems.join(', ')})`);
  const m = v.mp;
  if (v.kind !== 'mp' || m === undefined) return fail('not a Monaparty transaction');
  const only = (asset: string, quantity: bigint | null): boolean =>
    v.recipients.length === 1 && v.recipients[0]!.address === destination && v.recipients[0]!.asset === asset && v.recipients[0]!.quantity === quantity;
  // MONA は、データの運搬（と sweep の宛先の無い形）以外に他人へ払わない
  if (v.flow.toOthers.some((r) => r.address !== destination)) return fail('pays others');
  switch (step.kind) {
    case 'mp-sweep':
      if (m.type !== 'sweep' || m.flags !== SWEEP_FLAGS || !only('*', null)) fail('unexpected sweep');
      return;
    case 'send':
      if (m.type !== 'enhanced_send' || m.asset !== step.asset || m.quantity !== step.quantity || m.memo.length !== 0 || !only(step.asset, step.quantity)) {
        fail('unexpected send');
      }
      return;
    case 'transfer': {
      const o = step.owned;
      if (m.type !== 'issuance' || m.asset !== o.asset || m.quantity !== 0n || m.flags !== issuanceFlags(o) || m.description !== o.description || !only(o.asset, null)) {
        fail('unexpected transfer');
      }
      return;
    }
    default:
      fail('not a Monaparty step');
  }
}

export interface SweepContext {
  readonly network: NetworkName;
  readonly source: string;
  readonly destination: string;
  /** 手数料率（satoshi/byte）。 */
  readonly feeRate: number;
}

/** 作った取引（未署名）。`inspected` は MP の取引だけ（MONA は `buildSend` の確認を通したもの）。 */
export interface BuiltStep {
  readonly step: SweepStep;
  readonly tx: Tx;
  readonly inspected?: Inspected;
  /** MONA の段階: 送る額（satoshi）。 */
  readonly amountSat?: number;
  /** MONA の段階: 照合済みの前の出力（署名で使う）。 */
  readonly prevouts?: readonly PrevOut[];
}

function checkContext(ctx: SweepContext): { selfHash: Uint8Array; selfType: AccountType; feePerKb: number } {
  const source = decodeAddress(ctx.source);
  if (!source || (source.type !== 'p2pkh' && source.type !== 'p2wpkh') || source.network !== ctx.network) return fail('invalid source address');
  const destination = decodeAddress(ctx.destination);
  if (!destination || destination.network !== ctx.network) return fail('invalid destination address');
  // 引っ越しはアセット・発行権も移す。Monaparty の今の形は 32 バイトの送り先を入れられないので、P2TR へは引っ越せない
  if (destination.type === 'p2tr') return fail('taproot destination is not supported');
  if (ctx.source === ctx.destination) return fail('the destination is the source');
  const feePerKb = toFeePerKb(ctx.feeRate);
  if (feePerKb === null) return fail('invalid fee rate');
  return { selfHash: source.hash, selfType: source.type, feePerKb };
}

const satToAmount = (sat: number): string => `${Math.floor(sat / 1e8)}.${String(sat % 1e8).padStart(8, '0')}`;

/** 1 件の取引を作り、確かめる（署名はしない。UTXO はロックする）。 */
export async function buildSweepStep(cb: Counterblock, step: SweepStep, ctx: SweepContext, monaSat?: number): Promise<BuiltStep> {
  const { selfHash, selfType, feePerKb } = checkContext(ctx);
  if (step.kind === 'send' && (step.quantity <= 0n || step.quantity > BigInt(Number.MAX_SAFE_INTEGER))) return fail('invalid quantity');
  let hex: string;
  switch (step.kind) {
    case 'mona': {
      if (monaSat === undefined) return fail('the MONA balance is required');
      const params = { network: ctx.network, source: ctx.source, destination: ctx.destination, asset: 'MONA', feeRate: ctx.feeRate };
      // 額の探索は見積もりだけ（署名しない）。送る tx は、下の `buildSend` で確かめる
      const amountSat = await findMaxSendAmount(monaSat, ctx.feeRate, (sat) => estimateSendFee(cb, { ...params, amount: satToAmount(sat) }));
      const built = await buildSend(cb, { ...params, amount: satToAmount(amountSat) }, false);
      return { step, tx: built.tx, amountSat, prevouts: built.prevouts ?? [] };
    }
    case 'mp-sweep':
      ({ hex } = await cb.compose(ctx.source, 'sweep', { destination: ctx.destination, flags: SWEEP_FLAGS }, feePerKb, true));
      break;
    case 'send':
      ({ hex } = await cb.compose(ctx.source, 'send', { destination: ctx.destination, asset: step.asset, quantity: Number(step.quantity) }, feePerKb, true));
      break;
    case 'transfer': {
      const o = step.owned;
      ({ hex } = await cb.compose(ctx.source, 'issuance', {
        asset: o.asset,
        quantity: 0,
        divisible: o.divisible,
        description: o.description,
        transfer_destination: ctx.destination,
        listed: o.listed,
        reassignable: o.reassignable,
        vendable: o.vendable,
        fungible: o.fungible,
      }, feePerKb, true));
      break;
    }
  }
  const inspected = await inspectRaw(cb, hex, { network: ctx.network, selfHash, selfType, allowSweep: step.kind === 'mp-sweep' });
  checkSweepIntent(inspected, step, ctx.destination);
  return { step, tx: inspected.tx, inspected };
}

/** 署名する（すべての入力に署名できなければ例外）。送る前に txid と hex を保存するために、送信とは分ける。 */
export function signSweepStep(built: BuiltStep, privateKey: Uint8Array, ctx: SweepContext): { txid: string; hex: string } {
  const { selfHash } = checkContext(ctx);
  if (built.inspected) {
    const signed = signInspected(built.inspected, privateKey, { selfHash });
    return { txid: txid(signed.tx), hex: signed.hex };
  }
  if (built.prevouts === undefined) return fail('the previous outputs are required');
  const signed = signInputs(built.tx, built.prevouts, privateKey);
  if (signed.signed.length !== built.tx.inputs.length) return fail('could not sign all inputs');
  return { txid: txid(signed.tx), hex: serializeTxHex(signed.tx) };
}

/** 署名済みの取引を送る。返った txid を照合する。 */
export async function broadcastSweepStep(cb: Pick<Counterblock, 'sendTx'>, signed: { txid: string; hex: string }): Promise<void> {
  const sent = await cb.sendTx(signed.hex);
  if (sent.tx_hash !== signed.txid) fail(`txid mismatch (sent ${signed.txid}, server returned ${String(sent.tx_hash)})`);
}

/** ノードのブロック高（`get_chain_block_height`）。取れなければ null。 */
export function blockHeight(cb: Pick<Counterblock, 'blockHeight'>): Promise<number | null> {
  return cb.blockHeight();
}

/** 取引の承認数（`get_chain_txns_status`）。見つからなければ null（未送信・破棄）。 */
export async function txConfirmations(cb: Counterblock, txHash: string): Promise<number | null> {
  const result: unknown = await cb.cb('get_chain_txns_status', { txn_hashes: [txHash] });
  if (!Array.isArray(result)) return fail('unexpected status response');
  const entry = (result as Row[]).find((r) => r['tx_hash'] === txHash);
  if (!entry) return null;
  const c = entry['confirmations'];
  return typeof c === 'number' && c > 0 ? c : 0;
}

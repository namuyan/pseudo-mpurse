// 引っ越し（sweep）の進み具合の保存と、1 回分の処理（13 章 4）。画面に依存しない。
//
// 保存するのは、送り元・送り先・保留中の取引（txid・署名済みの hex）・終わった取引の一覧だけ（秘密は含まない）。
// **残りの作業は保存から計算しない。** 毎回チェーンの状態から計画し直す（`planSweep`）。保存は、送った取引を
// 作り直さないため（送る前に txid と hex を保存する）と、承認・反映を待つためにだけ使う。

import { type BuiltStep, type NetworkName, type SweepPlan, type SweepStep } from '@pseudo-mpurse/core';
import type { KeyValue } from './settings.ts';

/** 見つからない取引を待つ時間（これを超えたら利用者に選ばせる）。 */
export const MISSING_LIMIT_MS = 30 * 60_000;
/** 承認された取引が、ノードの状態に反映されるのを待つ時間。 */
export const SETTLE_LIMIT_MS = 10 * 60_000;
/** これ以下の MONA は送らない（手数料に満たない）。 */
export const SWEEP_MIN_MONA_SAT = 100_000;

/** 保存できる形の段階（種別とアセット）。 */
export interface StepRef {
  readonly kind: SweepStep['kind'];
  readonly asset: string;
}

export const stepRef = (s: SweepStep): StepRef => ({
  kind: s.kind,
  asset: s.kind === 'send' ? s.asset : s.kind === 'transfer' ? s.owned.asset : '',
});
const matches = (s: SweepStep, r: StepRef): boolean => s.kind === r.kind && stepRef(s).asset === r.asset;

export interface SweepJob {
  readonly source: string;
  readonly destination: string;
  readonly feeRate: number;
  readonly startedAt: number;
  /** 開始時のブロック高（進み具合の表示。最初の処理で記録する。取れなければ null）。 */
  readonly startBlock: number | null;
  /** 送った（送ろうとした）が、まだ承認されていない取引。 */
  readonly pending: { readonly txid: string; readonly hex: string; readonly step: StepRef; readonly sentAt: number } | null;
  /** 承認されたが、ノードの状態への反映を待っている段階。 */
  readonly settle: { readonly step: StepRef; readonly since: number } | null;
  readonly done: readonly { readonly txid: string; readonly step: StepRef }[];
}

export function newJob(source: string, destination: string, feeRate: number, now: number): SweepJob {
  return { source, destination, feeRate, startedAt: now, startBlock: null, pending: null, settle: null, done: [] };
}

// ---- 保存

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const KINDS = new Set(['mp-sweep', 'send', 'transfer', 'mona']);
const parseRef = (v: unknown): StepRef | null =>
  isObject(v) && typeof v['kind'] === 'string' && KINDS.has(v['kind']) && typeof v['asset'] === 'string' ? { kind: v['kind'] as StepRef['kind'], asset: v['asset'] } : null;
const isTxid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/u.test(v);

function parseJob(v: unknown): SweepJob | null {
  if (!isObject(v)) return null;
  const { source, destination, feeRate, startedAt, pending, settle, done } = v;
  if (typeof source !== 'string' || typeof destination !== 'string' || typeof feeRate !== 'number' || typeof startedAt !== 'number') return null;
  const startBlock = typeof v['startBlock'] === 'number' ? v['startBlock'] : null; // 無い（前の版の保存）は null
  let p: SweepJob['pending'] = null;
  if (pending !== null) {
    if (!isObject(pending) || !isTxid(pending['txid']) || typeof pending['hex'] !== 'string' || typeof pending['sentAt'] !== 'number') return null;
    const step = parseRef(pending['step']);
    if (!step) return null;
    p = { txid: pending['txid'], hex: pending['hex'], step, sentAt: pending['sentAt'] };
  }
  let s: SweepJob['settle'] = null;
  if (settle !== null) {
    const step = isObject(settle) ? parseRef(settle['step']) : null;
    if (!step || !isObject(settle) || typeof settle['since'] !== 'number') return null;
    s = { step, since: settle['since'] };
  }
  if (!Array.isArray(done)) return null;
  const d = done.map((e) => (isObject(e) && isTxid(e['txid']) && parseRef(e['step']) ? { txid: e['txid'], step: parseRef(e['step'])! } : null));
  if (d.includes(null)) return null;
  return { source, destination, feeRate, startedAt, startBlock, pending: p, settle: s, done: d as SweepJob['done'] };
}

/** ネットワークごとに 1 件。壊れた値は読まない（null）。 */
export class SweepJobStore {
  private readonly kv: KeyValue;
  constructor(kv: KeyValue) {
    this.kv = kv;
  }
  private key(network: NetworkName): string {
    return `pseudo-mpurse/sweep-${network}`;
  }
  load(network: NetworkName): SweepJob | null {
    const raw = this.kv.get(this.key(network));
    if (raw === null) return null;
    try {
      return parseJob(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  save(network: NetworkName, job: SweepJob): void {
    this.kv.set(this.key(network), JSON.stringify(job));
  }
  clear(network: NetworkName): void {
    this.kv.remove(this.key(network));
  }
  /** 新しいシードへの引っ越しの組（旧 → 新。公開のアドレスだけ）。 */
  loadPairs(network: NetworkName): { from: string; to: string }[] {
    try {
      const v: unknown = JSON.parse(this.kv.get(`pseudo-mpurse/sweep-pairs-${network}`) ?? '[]');
      return Array.isArray(v) ? v.filter((p): p is { from: string; to: string } => isObject(p) && typeof p['from'] === 'string' && typeof p['to'] === 'string') : [];
    } catch {
      return [];
    }
  }
  savePairs(network: NetworkName, pairs: readonly { from: string; to: string }[]): void {
    if (pairs.length === 0) this.kv.remove(`pseudo-mpurse/sweep-pairs-${network}`);
    else this.kv.set(`pseudo-mpurse/sweep-pairs-${network}`, JSON.stringify(pairs));
  }
}

// ---- 1 回分の処理

export type SweepStatus =
  | { readonly kind: 'waiting'; readonly txid: string } // 承認待ち
  | { readonly kind: 'settling' } // 承認済み、ノードの反映待ち
  | { readonly kind: 'sent'; readonly txid: string } // いま送った
  | { readonly kind: 'done' }
  | { readonly kind: 'stuck'; readonly reason: 'missing' | 'not-reflected' | 'broadcast-failed'; readonly detail?: string };

export interface SweepDeps {
  /** ノードのブロック高（進み具合の表示だけに使う）。取れなければ null。 */
  height(): Promise<number | null>;
  /** 承認数。見つからなければ null。 */
  confirmations(txid: string): Promise<number | null>;
  /** 保存した取引をもう一度送る（失敗は無視してよい）。 */
  rebroadcast(hex: string): Promise<void>;
  /** チェーンの状態から計画する。 */
  plan(): Promise<{ readonly plan: SweepPlan; readonly monaSat: number }>;
  build(step: SweepStep, monaSat: number): Promise<BuiltStep>;
  /** 署名する（鍵を使う。ロック中は例外）。 */
  sign(built: BuiltStep): Promise<{ txid: string; hex: string }>;
  broadcast(signed: { txid: string; hex: string }): Promise<void>;
  save(job: SweepJob): void;
  now(): number;
}

/**
 * 1 回分進める。保留中の取引があれば承認を確かめ、無ければ計画し直して、次の 1 件を作って送る。
 * 送る前に、txid と hex を保存する（送った直後に閉じても、同じ取引を作り直さない）。
 * 計画・作成・署名の失敗は例外（画面が知らせ、しばらくしてやり直す）。
 */
export async function advance(job: SweepJob, deps: SweepDeps): Promise<{ job: SweepJob; status: SweepStatus; height: number | null }> {
  let height: number | null = null;
  try {
    height = await deps.height();
  } catch {
    // 表示だけなので、取れなくても進める
  }
  let j = job;
  if (j.startBlock === null && height !== null) {
    j = { ...j, startBlock: height };
    deps.save(j);
  }
  const r = await advanceOnce(j, deps);
  return { ...r, height };
}

async function advanceOnce(job: SweepJob, deps: SweepDeps): Promise<{ job: SweepJob; status: SweepStatus }> {
  let j = job;
  if (j.pending) {
    const p = j.pending;
    const c = await deps.confirmations(p.txid);
    if (c === null) {
      if (deps.now() - p.sentAt > MISSING_LIMIT_MS) return { job: j, status: { kind: 'stuck', reason: 'missing' } };
      try {
        await deps.rebroadcast(p.hex);
      } catch {
        // 送れなくても、期限までは待つ
      }
      return { job: j, status: { kind: 'waiting', txid: p.txid } };
    }
    if (c === 0) return { job: j, status: { kind: 'waiting', txid: p.txid } };
    j = { ...j, pending: null, settle: { step: p.step, since: deps.now() }, done: [...j.done, { txid: p.txid, step: p.step }] };
    deps.save(j);
  }

  const { plan, monaSat } = await deps.plan();
  if (j.settle) {
    const settle = j.settle;
    if (plan.steps.some((s) => matches(s, settle.step))) {
      if (deps.now() - settle.since > SETTLE_LIMIT_MS) return { job: j, status: { kind: 'stuck', reason: 'not-reflected' } };
      return { job: j, status: { kind: 'settling' } };
    }
    j = { ...j, settle: null };
    deps.save(j);
  }
  const step = plan.steps[0];
  if (step === undefined) return { job: j, status: { kind: 'done' } };

  const built = await deps.build(step, monaSat);
  const signed = await deps.sign(built);
  j = { ...j, pending: { txid: signed.txid, hex: signed.hex, step: stepRef(step), sentAt: deps.now() } };
  deps.save(j);
  try {
    await deps.broadcast(signed);
  } catch (e) {
    return { job: j, status: { kind: 'stuck', reason: 'broadcast-failed', detail: e instanceof Error ? e.message : JSON.stringify(e) } };
  }
  return { job: j, status: { kind: 'sent', txid: signed.txid } };
}

/** 利用者の選択: 保留中の取引を捨てる（送られていないと判断したとき）。次の処理で計画し直す。 */
export const discardPending = (job: SweepJob): SweepJob => ({ ...job, pending: null });
/** 利用者の選択: 反映を待たずに続ける（ノードで無効だった取引など。計画し直して、残っていれば作り直す）。 */
export const skipSettle = (job: SweepJob): SweepJob => ({ ...job, settle: null });


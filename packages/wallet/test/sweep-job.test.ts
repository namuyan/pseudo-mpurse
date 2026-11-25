import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BuiltStep, SweepPlan, SweepStep } from '@pseudo-mpurse/core';
import { MemoryKeyValue } from '../src/settings.ts';
import { advance, discardPending, MISSING_LIMIT_MS, newJob, SETTLE_LIMIT_MS, skipSettle, SweepJobStore, type SweepDeps, type SweepJob } from '../src/sweep-job.ts';

const TX = (n: number): string => n.toString(16).padStart(64, '0');
const send = (asset: string): SweepStep => ({ kind: 'send', asset, quantity: 1n });

/** 計画を差し替えられる偽の依存。承認数は txid ごとに設定する。 */
function fakeDeps(steps: SweepStep[]) {
  const log: string[] = [];
  let clock = 1_000_000;
  let n = 0;
  const confirmations = new Map<string, number | null>();
  const saved: SweepJob[] = [];
  const state = { steps, broadcastError: null as Error | null, height: null as number | null | 'error' };
  const deps: SweepDeps = {
    async height() {
      if (state.height === 'error') throw new Error('down');
      return state.height;
    },
    async confirmations(txid) {
      log.push(`status ${txid.slice(-2)}`);
      return confirmations.has(txid) ? confirmations.get(txid)! : null;
    },
    async rebroadcast(hex) {
      log.push(`rebroadcast ${hex}`);
    },
    async plan() {
      log.push('plan');
      return { plan: { mode: 'individual', steps: state.steps, unmovable: [] } satisfies SweepPlan, monaSat: 0 };
    },
    async build(step) {
      log.push(`build ${step.kind === 'send' ? step.asset : step.kind}`);
      return { step } as unknown as BuiltStep;
    },
    async sign() {
      n += 1;
      return { txid: TX(n), hex: `hex${n}` };
    },
    async broadcast(signed) {
      log.push(`broadcast ${signed.hex}`);
      if (state.broadcastError) throw state.broadcastError;
    },
    save(job) {
      saved.push(job);
    },
    now: () => clock,
  };
  return { deps, log, saved, confirmations, state, tick: (ms: number) => (clock += ms) };
}

test('advance: 送る前に txid と hex を保存し、承認を待ち、反映を確かめてから次へ。計画が空なら完了', async () => {
  const f = fakeDeps([send('A'), { kind: 'mona' }]);
  let job = newJob('src', 'dst', 101, 0);

  let r = await advance(job, f.deps);
  assert.deepEqual(r.status, { kind: 'sent', txid: TX(1) });
  assert.deepEqual(f.log, ['plan', 'build A', 'broadcast hex1']);
  assert.equal(f.saved.at(-1)!.pending!.hex, 'hex1'); // 送る前に保存
  job = r.job;

  f.log.length = 0;
  f.confirmations.set(TX(1), 0);
  r = await advance(job, f.deps);
  assert.deepEqual(r.status, { kind: 'waiting', txid: TX(1) });
  assert.deepEqual(f.log, ['status 01']);

  // 承認されたが、ノードの計画にまだ残っている → 反映待ち
  f.confirmations.set(TX(1), 1);
  r = await advance(r.job, f.deps);
  assert.deepEqual(r.status, { kind: 'settling' });
  assert.equal(r.job.pending, null);
  assert.deepEqual(r.job.done, [{ txid: TX(1), step: { kind: 'send', asset: 'A' } }]);

  // 反映された → 次（MONA）
  f.state.steps = [{ kind: 'mona' }];
  f.log.length = 0;
  r = await advance(r.job, f.deps);
  assert.deepEqual(r.status, { kind: 'sent', txid: TX(2) });
  assert.deepEqual(f.log, ['plan', 'build mona', 'broadcast hex2']);
  assert.equal(r.job.settle, null);

  f.confirmations.set(TX(2), 2);
  f.state.steps = [];
  r = await advance(r.job, f.deps);
  assert.deepEqual(r.status, { kind: 'done' });
  assert.equal(r.job.done.length, 2);
});

test('advance: 見つからない取引は保存した hex を送り直し、30 分を超えたら利用者に選ばせる。捨てれば作り直す', async () => {
  const f = fakeDeps([send('A')]);
  let r = await advance(newJob('src', 'dst', 101, 0), f.deps);
  f.log.length = 0;
  r = await advance(r.job, f.deps);
  assert.deepEqual(r.status, { kind: 'waiting', txid: TX(1) });
  assert.deepEqual(f.log, ['status 01', 'rebroadcast hex1']);
  f.tick(MISSING_LIMIT_MS + 1);
  r = await advance(r.job, f.deps);
  assert.deepEqual(r.status, { kind: 'stuck', reason: 'missing' });
  r = await advance(discardPending(r.job), f.deps);
  assert.deepEqual(r.status, { kind: 'sent', txid: TX(2) });
});

test('advance: 送信の失敗は保留を残して止まる（送られたかもしれないので作り直さない）', async () => {
  const f = fakeDeps([send('A')]);
  f.state.broadcastError = new Error('boom');
  const r = await advance(newJob('src', 'dst', 101, 0), f.deps);
  assert.deepEqual(r.status, { kind: 'stuck', reason: 'broadcast-failed', detail: 'boom' });
  assert.equal(r.job.pending!.txid, TX(1));
});

test('advance: 反映を 10 分待っても残っていれば止まる。続けると作り直す', async () => {
  const f = fakeDeps([send('A')]);
  let r = await advance(newJob('src', 'dst', 101, 0), f.deps);
  f.confirmations.set(TX(1), 1);
  r = await advance(r.job, f.deps);
  assert.deepEqual(r.status, { kind: 'settling' });
  f.tick(SETTLE_LIMIT_MS + 1);
  r = await advance(r.job, f.deps);
  assert.deepEqual(r.status, { kind: 'stuck', reason: 'not-reflected' });
  r = await advance(skipSettle(r.job), f.deps);
  assert.deepEqual(r.status, { kind: 'sent', txid: TX(2) });
});

test('SweepJobStore: 往復。壊れた値・形の違う値は読まない。ネットワークごと', () => {
  const kv = new MemoryKeyValue();
  const store = new SweepJobStore(kv);
  const job: SweepJob = {
    ...newJob('src', 'dst', 101, 5),
    pending: { txid: TX(1), hex: 'aa', step: { kind: 'send', asset: 'A' }, sentAt: 7 },
    settle: { step: { kind: 'mona', asset: '' }, since: 8 },
    done: [{ txid: TX(2), step: { kind: 'mp-sweep', asset: '' } }],
  };
  store.save('mainnet', job);
  assert.deepEqual(store.load('mainnet'), job);
  assert.equal(store.load('testnet'), null);
  kv.set('pseudo-mpurse/sweep-testnet', '{bad');
  assert.equal(store.load('testnet'), null);
  kv.set('pseudo-mpurse/sweep-testnet', JSON.stringify({ ...job, pending: { ...job.pending, txid: 'x' } }));
  assert.equal(store.load('testnet'), null);
  store.clear('mainnet');
  assert.equal(store.load('mainnet'), null);
});

test('advance: 最初に取れたブロック高を開始時の高さとして保存し、毎回の高さを返す。取れなくても進む', async () => {
  const f = fakeDeps([send('A')]);
  f.state.height = 'error';
  let r = await advance(newJob('src', 'dst', 101, 0), f.deps);
  assert.equal(r.height, null);
  assert.equal(r.job.startBlock, null);
  assert.equal(r.status.kind, 'sent');
  f.state.height = 100;
  r = await advance(r.job, f.deps);
  assert.equal(r.height, 100);
  assert.equal(r.job.startBlock, 100);
  assert.equal(f.saved.at(-1)!.startBlock, 100);
  f.state.height = 103;
  r = await advance(r.job, f.deps);
  assert.equal(r.height, 103);
  assert.equal(r.job.startBlock, 100); // 開始時の高さは変えない
});

test('SweepJobStore: startBlock の無い（前の版の）保存は null として読む', () => {
  const kv = new MemoryKeyValue();
  const store = new SweepJobStore(kv);
  const { startBlock: _, ...old } = { ...newJob('src', 'dst', 101, 5), startBlock: 1 };
  kv.set('pseudo-mpurse/sweep-mainnet', JSON.stringify(old));
  assert.equal(store.load('mainnet')!.startBlock, null);
  store.save('mainnet', { ...newJob('src', 'dst', 101, 5), startBlock: 42 });
  assert.equal(store.load('mainnet')!.startBlock, 42);
});

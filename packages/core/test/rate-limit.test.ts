import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter, rateLimited } from '../src/rate-limit.ts';

/** 偽の時計。`sleep` は時計を進める（実際には待たない）。 */
function clock() {
  const c = { t: 1_000_000, slept: [] as number[] };
  return {
    c,
    options: {
      now: () => c.t,
      sleep: async (ms: number) => {
        c.slept.push(ms);
        c.t += ms;
      },
    },
  };
}

test('20 回までは待たない（同じ瞬間に 20 回）', async () => {
  const { c, options } = clock();
  const limiter = new RateLimiter(options);
  for (let i = 0; i < 20; i++) await limiter.run(async () => i);
  assert.deepEqual(c.slept, []);
});

test('60 秒に 20 回を超えると、直前の呼び出しから 2 秒あける', async () => {
  const { c, options } = clock();
  const limiter = new RateLimiter(options);
  for (let i = 0; i < 25; i++) await limiter.run(async () => i);
  assert.deepEqual(c.slept, [2000, 2000, 2000, 2000, 2000]); // 21〜25 回目が、それぞれ 2 秒後
});

test('ちょうど 2 秒あけて呼べば待たない。窓（60 秒）が過ぎれば、また 20 回まで待たない', async () => {
  const { c, options } = clock();
  const limiter = new RateLimiter(options);
  for (let i = 0; i < 20; i++) await limiter.run(async () => i);
  c.t += 2000;
  await limiter.run(async () => 0);
  assert.deepEqual(c.slept, []);
  c.t += 61_000;
  for (let i = 0; i < 20; i++) await limiter.run(async () => i);
  assert.deepEqual(c.slept, []);
});

test('同時に呼んでも、順番に待つ（開始は 2 秒おき。結果は呼んだ順に使える）', async () => {
  const { c, options } = clock();
  const limiter = new RateLimiter(options);
  const starts: number[] = [];
  const results = await Promise.all(Array.from({ length: 23 }, (_, i) => limiter.run(async () => (starts.push(c.t), i))));
  assert.deepEqual(results, Array.from({ length: 23 }, (_, i) => i));
  assert.equal(starts[19], starts[0]); // 20 回目までは同じ瞬間
  assert.deepEqual([starts[20]! - starts[19]!, starts[21]! - starts[20]!, starts[22]! - starts[21]!], [2000, 2000, 2000]);
  assert.equal(limiter.waiting, 0);
});

test('fn が失敗しても、次の呼び出しは続く。失敗はそのまま投げる', async () => {
  const { options } = clock();
  const limiter = new RateLimiter(options);
  await assert.rejects(limiter.run(async () => { throw new Error('boom'); }), /boom/u);
  assert.equal(await limiter.run(async () => 'ok'), 'ok');
});

test('rateLimited: 引数と戻り値をそのまま通す', async () => {
  const { options } = clock();
  const add = rateLimited(new RateLimiter(options), async (a: number, b: number) => a + b);
  assert.equal(await add(1, 2), 3);
});

test('stats: 始めた数・終わった数（失敗も数える）と、待っている数', async () => {
  const { options } = clock();
  const limiter = new RateLimiter(options);
  let release!: () => void;
  const slow = limiter.run(() => new Promise<void>((resolve) => { release = resolve; }));
  const failed = limiter.run(async () => { throw new Error('x'); }).catch(() => undefined);
  await failed;
  assert.deepEqual(limiter.stats, { started: 2, completed: 1 });
  release();
  await slow;
  assert.deepEqual(limiter.stats, { started: 2, completed: 2 });
});

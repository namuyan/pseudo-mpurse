import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUTO_LOCK_MS, UnlockSession } from '../src/unlock.ts';

function setup(timeout = AUTO_LOCK_MS) {
  let t = 1_000_000;
  const clock = { now: () => t, advance: (ms: number) => { t += ms; } };
  const session = new UnlockSession(timeout, clock.now);
  const key = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  return { clock, session, key };
}

test('解錠すると鍵を使え、最後の操作から 10 分で自動ロックする', async () => {
  const { clock, session, key } = setup();
  session.unlock(new Map([['M1', key]]));
  assert.equal(session.check(), true);
  clock.advance(AUTO_LOCK_MS - 1);
  assert.equal(session.check(), true);
  clock.advance(1);
  assert.equal(session.check(), false);
  await assert.rejects(session.withKey('M1', () => 1), /unlock: locked/);
});

test('操作（touch）で時間が延びる。画面を離れただけ（時間が進まない）ではロックしない', () => {
  const { clock, session, key } = setup();
  session.unlock(new Map([['M1', key]]));
  clock.advance(AUTO_LOCK_MS - 1000);
  session.touch();
  clock.advance(AUTO_LOCK_MS - 1000);
  assert.equal(session.check(), true);
});

test('ロックすると、保持していた鍵のバイト列を 0 で上書きする', () => {
  const { session, key } = setup();
  session.unlock(new Map([['M1', key]]));
  session.lock();
  assert.ok(key.every((b) => b === 0));
  assert.equal(session.check(), false);
  assert.deepEqual(session.addresses(), []);
});

test('自動ロックのときも 0 で上書きする', () => {
  const { clock, session, key } = setup();
  session.unlock(new Map([['M1', key]]));
  clock.advance(AUTO_LOCK_MS);
  session.check();
  assert.ok(key.every((b) => b === 0));
});

test('withKey は鍵のコピーを渡し、終わったら（失敗しても）コピーを 0 で上書きする。元の鍵は残る', async () => {
  const { session, key } = setup();
  session.unlock(new Map([['M1', key]]));
  let seen: Uint8Array | undefined;
  const result = await session.withKey('M1', (k) => { seen = k; return k[0]; });
  assert.equal(result, 1);
  assert.ok(seen && seen.every((b) => b === 0));
  assert.equal(key[0], 1);

  let seen2: Uint8Array | undefined;
  await assert.rejects(session.withKey('M1', (k) => { seen2 = k; throw new Error('boom'); }), /boom/);
  assert.ok(seen2 && seen2.every((b) => b === 0));
  assert.equal(key[31], 32);
});

test('withKey は、未知のアドレスを拒否する', async () => {
  const { session, key } = setup();
  session.unlock(new Map([['M1', key]]));
  await assert.rejects(session.withKey('M2', () => 1), /unlock: unknown address/);
});

test('再び解錠すると、前の鍵を 0 で上書きする', () => {
  const { session, key } = setup();
  const other = Uint8Array.from({ length: 32 }, () => 9);
  session.unlock(new Map([['M1', key]]));
  session.unlock(new Map([['M2', other]]));
  assert.ok(key.every((b) => b === 0));
  assert.deepEqual(session.addresses(), ['M2']);
});

test('不正なタイムアウトは拒否する', () => {
  assert.throws(() => new UnlockSession(0), /invalid timeout/);
  assert.throws(() => new UnlockSession(Number.NaN), /invalid timeout/);
});

test('自動ロックの時間を変えると、次の判定から効く。不正な値は拒否', () => {
  const { clock, session, key } = setup();
  session.unlock(new Map([['M1', key]]));
  session.setTimeoutMs(60_000);
  clock.advance(60_000);
  assert.equal(session.check(), false);
  assert.throws(() => session.setTimeoutMs(0), /invalid timeout/);
});

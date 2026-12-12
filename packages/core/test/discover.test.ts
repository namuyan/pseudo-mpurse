import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Counterblock, type FetchLike } from '../src/counterblock.ts';
import { countUsedAccounts, GAP_LIMIT } from '../src/discover.ts';

const addr = (i: number): string => `addr${i}`;
/** `used` の index のアドレスだけ、取引がある偽のサーバー。呼び出しの記録つき。 */
function server(used: number[], calls: any[] = []): Counterblock {
  const f: FetchLike = async (_u, init) => {
    const body = JSON.parse(init!.body);
    calls.push(body.params);
    const result = (body.params.addresses as string[]).map((a) => ({
      addr: a, info: {}, last_txns: used.includes(Number(a.slice(4))) ? ['ab'.repeat(32)] : [],
    }));
    return { json: async () => ({ jsonrpc: '2.0', id: 0, result }) };
  };
  return new Counterblock('http://x', f);
}

test('探索: 取引のあった最後のアドレス + 1。20 個ずつ 1 回の呼び出しで調べる', async () => {
  const calls: any[] = [];
  assert.equal(await countUsedAccounts(server([0, 3], calls), addr), 4);
  assert.equal(calls.length, 2); // 0〜19、20〜39（最後の使用位置 3 から 20 個続けて未使用）
  assert.equal(calls[0].addresses.length, GAP_LIMIT);
  assert.deepEqual(calls[0], { addresses: Array.from({ length: 20 }, (_, i) => addr(i)), with_uxtos: false, with_last_txn_hashes: 1 });
});

test('探索: 何も使われていなければ 0（1 回で終わる）。使われた位置が空白の後ろなら届かない', async () => {
  const calls: any[] = [];
  assert.equal(await countUsedAccounts(server([], calls), addr), 0);
  assert.equal(calls.length, 1);
  assert.equal(await countUsedAccounts(server([25]), addr), 0); // 0〜19 が未使用で、20 個の空白になる
});

test('探索: 空白が 20 個未満なら続く。境界（19 と 39 と 40）', async () => {
  assert.equal(await countUsedAccounts(server([19]), addr), 20);
  assert.equal(await countUsedAccounts(server([19, 38]), addr), 39);
  assert.equal(await countUsedAccounts(server([19, 38, 57]), addr), 58);
  const calls: any[] = [];
  assert.equal(await countUsedAccounts(server([39], calls), addr), 0); // 20〜39 は、0〜19 の空白の後ろ
  assert.equal(calls.length, 1);
});

test('探索: 上限（maxScan）で止まる。応答が配列でなくても落ちない', async () => {
  const calls: any[] = [];
  assert.equal(await countUsedAccounts(server(Array.from({ length: 100 }, (_, i) => i), calls), addr, 20, 60), 60);
  assert.equal(calls.length, 3);
  const odd = new Counterblock('http://x', async () => ({ json: async () => ({ result: 'x' }) }));
  assert.equal(await countUsedAccounts(odd, addr), 0);
});

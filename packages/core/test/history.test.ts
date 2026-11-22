import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Counterblock, type FetchLike } from '../src/counterblock.ts';
import { formatUnits, loadHistory } from '../src/history.ts';

const ME = 'MMeAddress';
const X = 'MXAddress';
const Y = 'MYAddress';
const id = (c: string): string => c.repeat(64);
const [A, B, C, D, E, F, P1, P2] = ['a', 'b', 'c', 'd', 'e', 'f', '1', '2'].map(id) as [string, string, string, string, string, string, string, string];

const out = (n: number, value: number, address: string, type = 'pubkeyhash') => ({ n, value, scriptPubKey: { type, addresses: [address] } });
const tx = (vin: [string, number][], vout: unknown[], blocktime?: number) => ({
  vin: vin.map(([txid, vout]) => ({ txid, vout })),
  vout,
  ...(blocktime === undefined ? {} : { blocktime }),
});

// 取引の表（verbose）。P1: 自分の出力を持つ前の取引、P2: 他人の出力を持つ前の取引
const TXS: Record<string, unknown> = {
  [A]: tx([[P1, 0]], [out(0, 0.1, X), out(1, 0.2, ME)], 1000), // 自分の入力 → X へ 0.1、おつり
  [B]: tx([[P2, 0]], [out(0, 0.5, ME), out(1, 0.3, Y)], 2000), // 他人の入力 → 自分へ 0.5
  [C]: tx([[P1, 0]], [out(0, 0.00000546, X), out(1, 0.1, ME)], 3000), // MP の送金（MONA は少額とおつり）
  [D]: tx([[P1, 0]], [{ n: 0, value: 0, scriptPubKey: { type: 'nulldata' } }, out(1, 0.1, ME)], 4000), // データの取引
  [E]: tx([[P1, 0]], [out(0, 0.3, ME)], 500), // 自分から自分へ
  [F]: tx([[P2, 0]], [out(0, 0.4, ME)]), // 未承認の受取
  [P1]: tx([], [out(0, 1, ME)], 1),
  [P2]: tx([], [out(0, 1, Y)], 1),
};

// 実 API と同じく、承認済みの取引でも blocktime を返さない（`TXS` の blocktime は、返す API の場合の試験用）
function server(txids: string[], log: string[] = [], flaky: Set<string> = new Set()): FetchLike {
  return async (_url, init) => {
    const body = JSON.parse(init.body);
    const method = body.method === 'proxy_to_counterpartyd' ? body.params.method : body.method;
    log.push(method);
    let result: unknown;
    if (method === 'get_chain_address_info') result = [{ addr: ME, last_txns: txids }];
    else if (method === 'getrawtransaction_batch') {
      result = Object.fromEntries(
        (body.params.params.txhash_list as string[]).filter((h) => h in TXS && !flaky.delete(h)).map((h) => [h, TXS[h]]), // flaky: 1 回目は「存在しない」と答える
      );
    } else if (method === 'get_mempool') result = [{ tx_hash: F, command: 'insert' }];
    else if (method === 'get_blocks') result = (body.params.params.block_indexes as number[]).map((b) => ({ block_index: b, block_time: 9000 + b }));
    else if (method === 'get_sends') {
      result = [
        { status: 'valid', tx_hash: C, source: ME, destination: X, asset: 'XMP', quantity: 1000000, block_index: 7 },
        { status: 'valid', tx_hash: C, source: ME, destination: Y, asset: 'ZZZ', quantity: 7 }, // MPMA: 同じ txid の 2 行目
        { status: 'invalid', tx_hash: B, source: Y, destination: ME, asset: 'XMP', quantity: 1 }, // 無効な送金は無視
      ];
    } else if (method === 'get_assets_info') result = [{ asset: 'XMP', divisible: true }, { asset: 'ZZZ', divisible: false }];
    return { json: async () => ({ jsonrpc: '2.0', id: 0, result }) };
  };
}

test('formatUnits: 小数 8 桁', () => {
  assert.equal(formatUnits(0n), '0.00000000');
  assert.equal(formatUnits(1n), '0.00000001');
  assert.equal(formatUnits(1234567890n), '12.34567890');
});

test('履歴: MONA の送金・受取・自分宛て・データの取引・MP の送金（複数）。新しい順で、未承認が先頭', async () => {
  const calls: string[] = [];
  const cb = new Counterblock('http://x', server([F, D, C, B, E, A], calls));
  const items = await loadHistory(cb, ME, 20);
  assert.deepEqual(items.map((i) => [i.txid, i.direction, i.kind]), [
    [F, 'in', 'mona'], // 未承認
    [D, 'out', 'other'],
    [C, 'out', 'asset'],
    [B, 'in', 'mona'],
    [E, 'self', 'mona'], // API の順（新しい順）を保つ
    [A, 'out', 'mona'],
  ]);
  const by = (t: string) => items.find((i) => i.txid === t)!;
  assert.equal(by(F).time, null);
  assert.deepEqual(items.map((i) => i.pending), [true, false, false, false, false, false]);
  assert.equal(by(C).time, 9007); // MP の送金は、get_sends の block_index から get_blocks で引く
  assert.deepEqual(by(A).legs, [{ counterparty: X, asset: 'MONA', amount: '0.10000000' }]); // おつりは含めない
  assert.deepEqual(by(B).legs, [{ counterparty: Y, asset: 'MONA', amount: '0.50000000' }]); // 相手は入力の元の送り主
  assert.deepEqual(by(C).legs, [
    { counterparty: X, asset: 'XMP', amount: '0.01000000' },
    { counterparty: Y, asset: 'ZZZ', amount: '7' }, // 分割できないアセットは整数
  ]);
  assert.deepEqual(by(D).legs, []);
  assert.deepEqual(by(E).legs, [{ counterparty: ME, asset: 'MONA', amount: '0.30000000' }]);
  // 呼び出しの回数は少ない（info・取引・入力の元・sends・アセット情報）
  assert.deepEqual(calls, ['get_chain_address_info', 'getrawtransaction_batch', 'getrawtransaction_batch', 'get_sends', 'get_mempool', 'get_blocks', 'get_assets_info']);
});

test('履歴: blocktime が無くても（実 API）、mempool に無ければ未承認にしない', async () => {
  const items = await loadHistory(new Counterblock('http://x', server([A])), ME);
  assert.equal(items[0]!.pending, false);
});

test('履歴: API が一時的に「存在しない」と答えた取引は、1 回やり直して取る', async () => {
  const calls: string[] = [];
  const items = await loadHistory(new Counterblock('http://x', server([B, A], calls, new Set([A]))), ME);
  assert.deepEqual(items.map((i) => i.txid), [B, A]);
  assert.equal(calls.filter((c) => c === 'getrawtransaction_batch').length, 3); // 本体 + やり直し + 入力の元
});

test('履歴: 取引が無ければ空（以降の呼び出しをしない）。不正な txid・中身が取れない取引は出さない', async () => {
  const calls: string[] = [];
  assert.deepEqual(await loadHistory(new Counterblock('http://x', server([], calls)), ME), []);
  assert.deepEqual(calls, ['get_chain_address_info']);
  const items = await loadHistory(new Counterblock('http://x', server(['zz', id('9'), A])), ME);
  assert.deepEqual(items.map((i) => i.txid), [A]);
});

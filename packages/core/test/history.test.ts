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
// `search_raw_transactions` の 1 件（実 API と同じく、承認済みは blocktime と confirmations を持ち、未承認は持たない）
const found = (txid: string, blocktime?: number) => ({ txid, ...TXS[txid] as object, ...(blocktime === undefined ? {} : { blocktime, confirmations: 10 }) });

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
function server(txids: string[], log: string[] = [], flaky: Set<string> = new Set(), search: unknown[] | 'error' = []): FetchLike {
  return async (_url, init) => {
    const body = JSON.parse(init!.body);
    const method = body.method === 'proxy_to_counterpartyd' ? body.params.method : body.method;
    log.push(method);
    let result: unknown;
    if (method === 'search_raw_transactions') {
      if (search === 'error') return { json: async () => ({ jsonrpc: '2.0', id: 0, error: { code: -32000, message: 'Server error' } }) };
      result = search;
    } else if (method === 'get_chain_address_info') result = [{ addr: ME, last_txns: txids }];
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
  const cb = new Counterblock('http://x', server([F, D, C, B, E, A], calls), { version: 'v1' });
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
  // 呼び出しの回数は少ない（info・sends・全取引・取引・入力の元・アセット情報）
  assert.deepEqual(calls, ['get_chain_address_info', 'get_sends', 'search_raw_transactions', 'getrawtransaction_batch', 'getrawtransaction_batch', 'get_mempool', 'get_blocks', 'get_assets_info']);
});

test('履歴: blocktime が無くても（実 API）、mempool に無ければ未承認にしない', async () => {
  const items = await loadHistory(new Counterblock('http://x', server([A]), { version: 'v1' }), ME);
  assert.equal(items[0]!.pending, false);
});

test('履歴: API が一時的に「存在しない」と答えた取引は、1 回やり直して取る', async () => {
  const calls: string[] = [];
  const items = await loadHistory(new Counterblock('http://x', server([B, A], calls, new Set([A])), { version: 'v1' }), ME);
  assert.deepEqual(items.map((i) => i.txid), [B, A]);
  assert.equal(calls.filter((c) => c === 'getrawtransaction_batch').length, 3); // 本体 + やり直し + 入力の元
});

test('履歴: 取引が無ければ空（以降の呼び出しをしない）。不正な txid・中身が取れない取引は出さない', async () => {
  const calls: string[] = [];
  assert.deepEqual(await loadHistory(new Counterblock('http://x', server([], calls), { version: 'v1' }), ME), []);
  assert.deepEqual(calls, ['get_chain_address_info']);
  const items = await loadHistory(new Counterblock('http://x', server(['zz', id('9'), A]), { version: 'v1' }), ME);
  assert.deepEqual(items.map((i) => i.txid), [A]);
});

test('履歴: search_raw_transactions の blocktime で、MONA だけの取引の時刻が分かる。MP の送金は block_index の時刻を優先する', async () => {
  const search = [found(A, 1000), found(B, 2000), found(C, 3000)]; // 古い順
  const items = await loadHistory(new Counterblock('http://x', server([C, B, A], [], new Set(), search), { version: 'v1' }), ME);
  const by = (t: string) => items.find((i) => i.txid === t)!;
  assert.equal(by(A).time, 1000);
  assert.equal(by(B).time, 2000);
  assert.equal(by(C).time, 9007); // get_sends の block_index → get_blocks
  assert.deepEqual(items.map((i) => i.pending), [false, false, false]);
});

test('履歴: MP の送金だけが新しいときは、重い search_raw_transactions を呼ばない（get_blocks が失敗すれば時刻は null。次の更新で取り直す）', async () => {
  const calls: string[] = [];
  const base = server([C], calls, new Set(), [found(C, 3000)]);
  const failBlocks: FetchLike = async (url, init) => (JSON.parse(init!.body).params?.method === 'get_blocks' ? { json: async () => ({ jsonrpc: '2.0', id: 0, error: { code: -32000, message: 'x' } }) } : base(url, init));
  const items = await loadHistory(new Counterblock('http://x', failBlocks, { version: 'v1' }), ME);
  assert.equal(items[0]!.time, null);
  assert.ok(!calls.includes('search_raw_transactions'));
  assert.ok(!calls.includes('getrawtransaction_batch')); // MP の送金の中身は、get_sends の行で足りる
});

test('履歴: search_raw_transactions で blocktime も confirmations も無い取引は未承認。last_txns に無くても先頭に出す（MONA だけでも）', async () => {
  const search = [found(A, 1000), found(F)]; // F は未承認（blocktime なし）。last_txns には A だけ
  const items = await loadHistory(new Counterblock('http://x', server([A], [], new Set(), search), { version: 'v1' }), ME);
  assert.deepEqual(items.map((i) => [i.txid, i.pending, i.time]), [[F, true, null], [A, false, 1000]]);
});

test('履歴: search_raw_transactions が失敗しても履歴は出す（未承認にはしない）', async () => {
  const items = await loadHistory(new Counterblock('http://x', server([B, A], [], new Set(), 'error'), { version: 'v1' }), ME);
  assert.deepEqual(items.map((i) => [i.txid, i.pending]), [[B, false], [A, false]]);
});

// 保存済みの履歴（known）を使う取得: 新しい取引が無ければ info の 1 回だけ。新しい取引だけを取り直す
test('履歴: 保存済みに新しい取引が無ければ、get_chain_address_info の 1 回で終わる（全取引を取らない）', async () => {
  const first = await loadHistory(new Counterblock('http://x', server([B, A]), { version: 'v1' }), ME);
  const calls: string[] = [];
  const again = await loadHistory(new Counterblock('http://x', server([B, A], calls), { version: 'v1' }), ME, 20, first);
  assert.deepEqual(calls, ['get_chain_address_info']);
  assert.deepEqual(again, first);
});

test('履歴: 新しい MONA だけの取引があるときだけ全取引を取り、保存済みの取引は取り直さない', async () => {
  const first = await loadHistory(new Counterblock('http://x', server([E, A], [], new Set(), [found(A, 1000), found(E, 500)]), { version: 'v1' }), ME);
  const calls: string[] = [];
  const search = [found(A, 1000), found(E, 500), found(B, 2000)];
  const again = await loadHistory(new Counterblock('http://x', server([B, E, A], calls, new Set(), search), { version: 'v1' }), ME, 20, first);
  assert.deepEqual(again.map((i) => [i.txid, i.time]), [[B, 2000], [E, 500], [A, 1000]]);
  assert.equal(calls.filter((c) => c === 'search_raw_transactions').length, 1);
  // B の中身は全取引の応答にあるので、取り直したのは B の入力の元（P2）だけ
  assert.equal(calls.filter((c) => c === 'getrawtransaction_batch').length, 1);
});

test('履歴: 保存済みの未承認は、承認されれば時刻つきの承認済みになる。search_raw_transactions を 1 回呼ぶ', async () => {
  const stored = [{ txid: B, time: null, pending: true, direction: 'in', kind: 'mona', legs: [] }] as const;
  const calls: string[] = [];
  const items = await loadHistory(new Counterblock('http://x', server([B], calls, new Set(), [found(B, 2000)]), { version: 'v1' }), ME, 20, stored);
  assert.deepEqual(items.map((i) => [i.txid, i.pending, i.time]), [[B, false, 2000]]);
  assert.equal(calls.filter((c) => c === 'search_raw_transactions').length, 1);
});

test('履歴: 保存済みの未承認が API に無ければ（流れた）捨てる。全取引が取れなかったときは、確かめられないので残す', async () => {
  const stored = [{ txid: F, time: null, pending: true, direction: 'in', kind: 'mona', legs: [] }] as const;
  const gone = await loadHistory(new Counterblock('http://x', server([A], [], new Set(), [found(A, 1000)]), { version: 'v1' }), ME, 20, stored);
  assert.deepEqual(gone.map((i) => i.txid), [A]);
  const kept = await loadHistory(new Counterblock('http://x', server([A], [], new Set(), 'error'), { version: 'v1' }), ME, 20, stored);
  assert.deepEqual(kept.map((i) => [i.txid, i.pending]), [[F, true], [A, false]]);
});

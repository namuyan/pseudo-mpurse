import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Esplora, EsploraError, ESPLORA_PAGE } from '../src/esplora.ts';
import { Counterblock, type FetchLike } from '../src/counterblock.ts';
import { HistoryLedgerStopped, loadHistory, type HistoryItem } from '../src/history.ts';
import { fakeServer, type Call } from './_server.ts';

const ME = 'MMeAddress';
const X = 'MXAddress';
const Y = 'MYAddress';
const id = (c: string): string => c.repeat(64);
const [A, B, C, D, F] = ['a', 'b', 'c', 'd', 'f'].map(id) as [string, string, string, string, string];

// esplora の取引（実 API の形。入力は `prevout`、出力は `scriptpubkey_address`（データの出力は無し）、`status`）
const vin = (address?: string) => (address === undefined ? { is_coinbase: true } : { is_coinbase: false, prevout: { scriptpubkey_address: address, value: 1 } });
const vout = (sat: number, address: string) => ({ scriptpubkey_type: 'p2pkh', scriptpubkey_address: address, value: sat });
const data = () => ({ scriptpubkey_type: 'op_return', value: 0 });
const tx = (txid: string, vins: unknown[], vouts: unknown[], blockTime?: number) => ({
  txid,
  vin: vins,
  vout: vouts,
  status: blockTime === undefined ? { confirmed: false } : { confirmed: true, block_height: 100, block_time: blockTime },
});

const TXS = [
  tx(F, [vin(Y)], [vout(40000000, ME)]), // 未承認の受取
  tx(D, [vin(ME)], [data(), vout(10000000, ME)]), // データの取引
  tx(C, [vin(ME)], [vout(546, X), vout(10000000, ME)], 3000), // MP の送金（MONA は少額とおつり）
  tx(B, [vin(Y)], [vout(50000000, ME), vout(30000000, Y)], 2000), // 他人からの受取
  tx(A, [vin(ME)], [vout(10000000, X), vout(20000000, ME)], 1000), // X への送金とおつり
];

/** `bodies`: 呼ぶたびに、順に返す応答。 */
const es = (bodies: unknown | unknown[], log: string[] = [], status = 200): Esplora => {
  const queue = Array.isArray(bodies) && bodies.length > 0 && Array.isArray(bodies[0]) ? [...(bodies as unknown[])] : [bodies];
  return new Esplora('https://es.example/api/', async (url) => {
    log.push(url);
    const body = queue.length > 1 ? queue.shift() : queue[0];
    return { ok: status === 200, status, json: async () => body };
  });
};

const SENDS = [
  { status: 'valid', tx_hash: C, source: ME, destination: X, asset: 'XMP', quantity: 1000000, block_index: 7 },
  { status: 'valid', tx_hash: C, source: ME, destination: Y, asset: 'ZZZ', quantity: 7 },
];

function server(calls: string[] = [], sends: unknown[] = SENDS): FetchLike {
  return async (_url, init) => {
    const body = JSON.parse(init!.body);
    const method = body.method === 'proxy_to_counterpartyd' ? body.params.method : body.method;
    calls.push(method);
    let result: unknown;
    if (method === 'get_sends') {
      result = sends;
    } else if (method === 'get_blocks') result = [{ block_index: 150, block_time: 2500 }];
    else if (method === 'get_assets_info') result = [{ asset: 'XMP', divisible: true }, { asset: 'ZZZ', divisible: false }];
    return { json: async () => ({ jsonrpc: '2.0', id: 0, result }) };
  };
}

test('esplora: 取引を読む（承認済みは時刻、未承認は null。データの出力は hasData）。URL の形', async () => {
  const log: string[] = [];
  const txs = await es(TXS, log).addressTxs(ME, 20);
  assert.equal(log.length, 1); // 25 件に満たないので、続きは取らない
  assert.equal(log[0], `https://es.example/api/address/${ME}/txs`);
  assert.deepEqual(txs.map((t) => [t.txid, t.pending, t.time, t.hasData]), [[F, true, null, false], [D, true, null, true], [C, false, 3000, false], [B, false, 2000, false], [A, false, 1000, false]]);
  assert.deepEqual(txs[3]!.inputs, [[Y]]);
  assert.deepEqual(txs[3]!.outputs.map((o) => [o.addresses[0], o.sat]), [[ME, 50000000n], [Y, 30000000n]]);
});

test('esplora: 取引が無いアドレスは空。コインベースの入力は空', async () => {
  assert.deepEqual(await es([]).addressTxs(ME, 20), []);
  const txs = await es([tx(A, [vin()], [vout(1, ME)], 1)]).addressTxs(ME, 20);
  assert.deepEqual(txs[0]!.inputs, [[]]);
});

test('esplora: 未承認の判定は広め（confirmed でない、または高さ・時刻が無い）', async () => {
  const noHeight = { txid: A, vin: [], vout: [], status: { confirmed: true, block_time: 9 } };
  const noTime = { txid: B, vin: [], vout: [], status: { confirmed: true, block_height: 5 } };
  const notYet = { txid: C, vin: [], vout: [], status: { confirmed: false, block_height: null, block_time: null } };
  assert.deepEqual((await es([noHeight, noTime, notYet]).addressTxs(ME, 20)).map((t) => t.pending), [true, true, true]);
});

test('esplora: 承認済みが 25 件あれば、最後の txid の続きを取る（limit に届くか、25 件に満たなくなるまで）', async () => {
  const hex = (n: number): string => n.toString(16).padStart(64, '0');
  const confirmed = (from: number, n: number) => Array.from({ length: n }, (_, i) => tx(hex(from + i), [vin(Y)], [vout(1, ME)], 1000 - from - i));
  const first = [tx(F, [vin(Y)], [vout(1, ME)]), ...confirmed(1, ESPLORA_PAGE)]; // 未承認 1 + 承認済み 25
  const log: string[] = [];
  let txs = await es([first, confirmed(100, ESPLORA_PAGE), confirmed(200, 3)], log).addressTxs(ME, 100);
  assert.deepEqual(log, [`https://es.example/api/address/${ME}/txs`, `https://es.example/api/address/${ME}/txs/chain/${hex(25)}`, `https://es.example/api/address/${ME}/txs/chain/${hex(124)}`]);
  assert.equal(txs.length, 1 + 25 + 25 + 3);
  // limit に届けば、続きは取らない
  const log2: string[] = [];
  txs = await es([first, confirmed(100, ESPLORA_PAGE)], log2).addressTxs(ME, 25);
  assert.equal(log2.length, 1);
  assert.equal(txs.length, 26);
});

test('esplora: 形が違う応答・HTTP エラー・接続の失敗は EsploraError', async () => {
  const fails = async (b: Esplora) => assert.rejects(b.addressTxs(ME, 20), EsploraError);
  await fails(es({ x: 1 }));
  await fails(es([], [], 500));
  await fails(es([{ txid: 'zz', vin: [], vout: [], status: { confirmed: true, block_height: 1, block_time: 1 } }]));
  await fails(es([{ txid: A, vin: [], vout: [{ scriptpubkey_address: ME, value: 1.5 }], status: { confirmed: false } }]));
  await fails(es([{ txid: A, vin: [], vout: [] }])); // status が無い
  await fails(new Esplora('https://es.example', async () => { throw new Error('net'); }));
});

test('履歴（esplora）: 送金・受取・データ・MP の送金（複数）・未承認。esplora の順を保つ。Counterblock は 2 回だけ', async () => {
  const calls: string[] = [];
  const items = await loadHistory(new Counterblock('http://x', server(calls), { version: 'v1' }), ME, 20, [], es(TXS));
  assert.deepEqual(items.map((i) => [i.txid, i.direction, i.kind, i.pending, i.time]), [
    [F, 'in', 'mona', true, null],
    [D, 'out', 'other', true, null],
    [C, 'out', 'asset', false, 3000], // 時刻は esplora の block_time
    [B, 'in', 'mona', false, 2000],
    [A, 'out', 'mona', false, 1000],
  ]);
  const by = (t: string) => items.find((i) => i.txid === t)!;
  assert.deepEqual(by(A).legs, [{ counterparty: X, asset: 'MONA', amount: '0.10000000' }]);
  assert.deepEqual(by(B).legs, [{ counterparty: Y, asset: 'MONA', amount: '0.50000000' }]);
  assert.deepEqual(by(C).legs, [
    { counterparty: X, asset: 'XMP', amount: '0.01000000' },
    { counterparty: Y, asset: 'ZZZ', amount: '7' },
  ]);
  assert.deepEqual(calls, ['get_sends', 'get_assets_info']); // last_txns・search_raw_transactions・取引の取得は要らない
});

test('履歴（esplora）: 取引が無ければ Counterblock は get_sends だけ。保存済みの未承認（アセット）は、esplora が見せるデータの取引より優先する', async () => {
  const calls: string[] = [];
  assert.deepEqual(await loadHistory(new Counterblock('http://x', server(calls, []), { version: 'v1' }), ME, 20, [], es([])), []);
  assert.deepEqual(calls, ['get_sends']); // アセットは esplora に出ないことがあるので、get_sends だけは見る
  const local: HistoryItem = { txid: D, time: null, pending: true, direction: 'out', kind: 'asset', legs: [{ counterparty: X, asset: 'XMP', amount: '1.00000000' }] };
  const items = await loadHistory(new Counterblock('http://x', server(), { version: 'v1' }), ME, 20, [local], es(TXS));
  assert.deepEqual(items.find((i) => i.txid === D), local);
});

test('履歴（esplora）: esplora が使えなければ EsploraError を投げる（勝手に別の経路へ切り替えない）', async () => {
  const calls: string[] = [];
  await assert.rejects(loadHistory(new Counterblock('http://x', server(calls), { version: 'v1' }), ME, 20, [], es([], [], 503)), EsploraError);
  assert.deepEqual(calls, []);
});

test('履歴（esplora）: enhanced_send で受け取ったアセット（自分宛ての出力が無く、esplora に出ない）も、高さの順に足す。esplora が空でも出る', async () => {
  const E = id('e');
  const received = { status: 'valid', tx_hash: E, source: Y, destination: ME, asset: 'ZZZ', quantity: 5, block_index: 150 };
  const calls: string[] = [];
  const items = await loadHistory(new Counterblock('http://x', server(calls, [...SENDS, received]), { version: 'v1' }), ME, 20, [], es(TXS));
  assert.deepEqual(items.map((i) => i.txid), [F, D, E, C, B, A]); // 未承認が先頭、次に高さ 150 の E、高さ 100 の C・B・A
  const got = items.find((i) => i.txid === E)!;
  assert.deepEqual([got.direction, got.kind, got.pending, got.time], ['in', 'asset', false, 2500]);
  assert.deepEqual(got.legs, [{ counterparty: Y, asset: 'ZZZ', amount: '5' }]);
  // limit で切る（esplora・get_sends とも新しい順に取るので、合わせた上位 limit 件は正しい）
  assert.deepEqual((await loadHistory(new Counterblock('http://x', server([], [received]), { version: 'v1' }), ME, 20, [], es([]))).map((i) => i.txid), [E]);
  assert.deepEqual((await loadHistory(new Counterblock('http://x', server([], [...SENDS, received]), { version: 'v1' }), ME, 3, [], es(TXS))).map((i) => i.txid), [F, D, E]);
});

// ---- API v2 のサーバー（monapablock）
const v2Server = (calls: Call[], sends: unknown[], status: unknown[] = []) =>
  fakeServer(({ method, params }) => {
    if (method === 'addresses/sends') return params.address === ME ? sends : [];
    if (method === 'get_assets_info') return [{ asset: 'XMP', divisible: true }, { asset: 'ZZZ', divisible: false }];
    if (method === 'get_chain_txns_status') return status;
    return undefined;
  }, calls);

test('履歴（v2）: アセットの送金は /addresses/<a>/sends（行の時刻を使い、get_blocks は呼ばない）', async () => {
  const calls: Call[] = [];
  const received = { status: 'valid', tx_hash: id('e'), source: Y, destination: ME, asset: 'ZZZ', quantity: 5, block_index: 150, block_time: 2500 };
  const items = await loadHistory(v2Server(calls, [received]), ME, 20, [], es([]));
  assert.deepEqual(items.map((i) => [i.txid, i.time, i.legs.map((l) => l.amount)]), [[id('e'), 2500, ['5']]]);
  assert.deepEqual(calls.map((c) => c.method), ['addresses/sends', 'addresses/mempool', 'get_assets_info']); // 未承認の送金（mempool）も見る
  assert.deepEqual([calls[0]!.params.limit, calls[0]!.params.verbose], ['20', 'true']);
});

test('履歴: esplora に出ない保存済みの未承認は、まだ未承認（承認数 0）なら先頭に残す。承認済み・見つからないものは捨てる', async () => {
  const mk = (txid: string): HistoryItem => ({ txid, time: null, pending: true, direction: 'out', kind: 'asset', legs: [] });
  const [P, Q, R] = [id('1'), id('2'), id('3')];
  const status = [{ tx_hash: P, confirmations: 0 }, { tx_hash: Q, confirmations: 3 }]; // R は見つからない
  const items = await loadHistory(v2Server([], [], status), ME, 20, [mk(P), mk(Q), mk(R)], es([tx(A, [vin(ME)], [vout(10000000, X)], 1000)]));
  assert.deepEqual(items.map((i) => [i.txid, i.pending]), [[P, true], [A, false]]);
});

test('履歴（v2）: esplora の無い経路（API v1 だけ）は使えない', async () => {
  await assert.rejects(loadHistory(v2Server([], []), ME, 20, []), { error: 'history needs esplora' });
});

test('履歴（v2）: 未承認の MP の送金（mempool のイベント）は、esplora に出なくても先頭に未承認として出す。esplora の未承認のデータ取引はアセットの行にする', async () => {
  const [IN, OUT] = [id('7'), id('8')];
  const mempool = [
    { tx_hash: IN, event: 'ENHANCED_SEND', params: { source: Y, destination: ME, asset: 'ZZZ', quantity: 3, status: 'valid' } }, // 自分宛ての出力なし
    { tx_hash: OUT, event: 'ENHANCED_SEND', params: { source: ME, destination: X, asset: 'XMP', quantity: 150000000, status: 'valid' } },
    { tx_hash: id('9'), event: 'ENHANCED_SEND', params: { source: Y, destination: ME, asset: 'ZZZ', quantity: 1, status: 'invalid: insufficient funds' } },
  ];
  const server = fakeServer(({ method }) => {
    if (method === 'addresses/sends') return [];
    if (method === 'addresses/mempool') return mempool;
    if (method === 'get_assets_info') return [{ asset: 'XMP', divisible: true }, { asset: 'ZZZ', divisible: false }];
    return undefined;
  });
  const pendingData = { ...tx(OUT, [vin(ME)], [{ scriptpubkey_type: 'op_return', value: 0 }, vout(5000000, ME)]), status: { confirmed: false } };
  const items = await loadHistory(server, ME, 20, [], es([pendingData, tx(A, [vin(ME)], [vout(10000000, X)], 1000)]));
  assert.deepEqual(items.map((i) => [i.txid, i.pending, i.kind, i.direction, i.legs.map((l) => `${l.asset}:${l.amount}`).join()]), [
    [OUT, true, 'asset', 'out', 'XMP:1.50000000'],
    [IN, true, 'asset', 'in', 'ZZZ:3'],
    [A, false, 'mona', 'out', 'MONA:0.10000000'],
  ]);
});

test('履歴（v2）: 台帳の API が止まっている（v9 との照合）: MONA の取引だけの途中の結果を HistoryLedgerStopped で返す。MP の取引は other', async () => {
  const guard = { status: 'mismatch', blocking: true };
  const calls: string[] = [];
  const fetchFn: FetchLike = async (url, init) => {
    calls.push(init === undefined ? new URL(url).pathname : JSON.parse(init.body).method);
    // 台帳を読む API は 503 と v9_guard（MONA だけのものは止まらない）
    if (init === undefined) return { json: async () => ({ error: 'Stopped by the v9 reference check: test', v9_guard: guard }) };
    return { json: async () => ({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Stopped by the v9 reference check: test', data: { v9_guard: guard } } }) };
  };
  const cb = new Counterblock('http://fake/api', fetchFn, { version: 'v2' });
  const MP = id('e');
  const txs = [tx(MP, [vin(ME)], [data(), vout(10000000, ME)], 3000), tx(A, [vin(ME)], [vout(10000000, X), vout(20000000, ME)], 1000)];
  const error = await loadHistory(cb, ME, 20, [], es(txs)).then(
    () => assert.fail('should throw'),
    (e: unknown) => e,
  );
  assert.ok(error instanceof HistoryLedgerStopped);
  assert.deepEqual(error.items.map((i) => [i.txid, i.kind, i.direction]), [[MP, 'other', 'out'], [A, 'mona', 'out']]);
  assert.deepEqual(calls, ['/v2/addresses/MMeAddress/sends']); // 未承認の送金（mempool）・分割の可否は問い合わせない
});

test('履歴（v2）: 台帳の API 以外の失敗は、そのまま投げる', async () => {
  const cb = new Counterblock('http://fake/api', (async () => ({ json: async () => ({ error: 'boom' }) })) as FetchLike, { version: 'v2' });
  await assert.rejects(loadHistory(cb, ME, 20, [], es([])), { error: 'boom' });
});

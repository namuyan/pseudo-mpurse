import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Blockbook, BlockbookError } from '../src/blockbook.ts';
import { Counterblock, type FetchLike } from '../src/counterblock.ts';
import { loadHistory, type HistoryItem } from '../src/history.ts';

const ME = 'MMeAddress';
const X = 'MXAddress';
const Y = 'MYAddress';
const id = (c: string): string => c.repeat(64);
const [A, B, C, D, F] = ['a', 'b', 'c', 'd', 'f'].map(id) as [string, string, string, string, string];

const vin = (address?: string) => (address === undefined ? { n: 0, isAddress: false, coinbase: '00' } : { n: 0, isAddress: true, addresses: [address] });
const vout = (n: number, sat: number, address: string) => ({ n, value: String(sat), isAddress: true, addresses: [address] });
const data = (n: number) => ({ n, value: '0', isAddress: false, addresses: ['OP_RETURN 00'] });
// Blockbook の取引（実 API の形。承認済みは blockHeight・confirmations・blockTime、未承認は confirmations 0・blockHeight -1）
const tx = (txid: string, vins: unknown[], vouts: unknown[], blockTime?: number) =>
  blockTime === undefined
    ? { txid, vin: vins, vout: vouts, blockHeight: -1, confirmations: 0, blockTime: 5 }
    : { txid, vin: vins, vout: vouts, blockHeight: 100, confirmations: 3, blockTime };

const TXS = [
  tx(F, [vin(Y)], [vout(0, 40000000, ME)]), // 未承認の受取
  tx(D, [vin(ME)], [data(0), vout(1, 10000000, ME)]), // データの取引
  tx(C, [vin(ME)], [vout(0, 546, X), vout(1, 10000000, ME)], 3000), // MP の送金（MONA は少額とおつり）
  tx(B, [vin(Y)], [vout(0, 50000000, ME), vout(1, 30000000, Y)], 2000), // 他人からの受取
  tx(A, [vin(ME)], [vout(0, 10000000, X), vout(1, 20000000, ME)], 1000), // X への送金とおつり
];

const bb = (body: unknown, log: string[] = [], status = 200): Blockbook =>
  new Blockbook('https://bb.example/api/v2/', async (url) => {
    log.push(url);
    return { ok: status === 200, status, json: async () => body };
  });
const page = (transactions?: unknown[]) => ({ page: 1, totalPages: 1, ...(transactions === undefined ? {} : { transactions }) });

const SENDS = [
  { status: 'valid', tx_hash: C, source: ME, destination: X, asset: 'XMP', quantity: 1000000, block_index: 7 },
  { status: 'valid', tx_hash: C, source: ME, destination: Y, asset: 'ZZZ', quantity: 7 },
];

function server(calls: string[] = [], sends: unknown[] = SENDS): FetchLike {
  return async (_url, init) => {
    const body = JSON.parse(init.body);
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

test('Blockbook: 取引を読む（承認済みは時刻、未承認は null。データの出力は hasData）。URL の形', async () => {
  const log: string[] = [];
  const { txs, totalPages } = await bb(page(TXS), log).addressTxs(ME, 20, 2);
  assert.equal(log[0], `https://bb.example/api/v2/address/${ME}?details=txs&pageSize=20&page=2`);
  assert.equal(totalPages, 1);
  assert.deepEqual(txs.map((t) => [t.txid, t.pending, t.time, t.hasData]), [[F, true, null, false], [D, true, null, true], [C, false, 3000, false], [B, false, 2000, false], [A, false, 1000, false]]);
});

test('Blockbook: 取引が無いアドレス（transactions が無い）は空。コインベースの入力は空', async () => {
  assert.deepEqual((await bb(page()).addressTxs(ME, 20)).txs, []);
  const { txs } = await bb(page([tx(A, [vin()], [vout(0, 1, ME)], 1)])).addressTxs(ME, 20);
  assert.deepEqual(txs[0]!.inputs, [[]]);
});

test('Blockbook: 未承認の判定は広め（承認数 0、または高さが無い・0 以下）', async () => {
  const noHeight = { txid: A, vin: [], vout: [], confirmations: 2, blockTime: 9 };
  const zero = { txid: B, vin: [], vout: [], confirmations: 0, blockHeight: -1 };
  const { txs } = await bb(page([noHeight, zero])).addressTxs(ME, 20);
  assert.deepEqual(txs.map((t) => t.pending), [true, true]);
});

test('Blockbook: 形が違う応答・HTTP エラー・接続の失敗は BlockbookError', async () => {
  const fails = async (b: Blockbook) => assert.rejects(b.addressTxs(ME, 20), BlockbookError);
  await fails(bb('x'));
  await fails(bb(page(), [], 500));
  await fails(bb({ transactions: 'x' }));
  await fails(bb(page([{ txid: 'zz', vin: [], vout: [], confirmations: 1, blockHeight: 1, blockTime: 1 }])));
  await fails(bb(page([{ txid: A, vin: [], vout: [{ n: 0, value: '1.5', isAddress: true, addresses: [ME] }], confirmations: 1, blockHeight: 1, blockTime: 1 }])));
  await fails(bb(page([{ txid: A, vin: [], vout: [], confirmations: 1, blockHeight: 1 }]))); // blockTime が無い
  await fails(new Blockbook('https://bb.example', async () => { throw new Error('net'); }));
});

test('履歴（Blockbook）: 送金・受取・データ・MP の送金（複数）・未承認。Blockbook の順を保つ。Counterblock は 2 回だけ', async () => {
  const calls: string[] = [];
  const items = await loadHistory(new Counterblock('http://x', server(calls)), ME, 20, [], bb(page(TXS)));
  assert.deepEqual(items.map((i) => [i.txid, i.direction, i.kind, i.pending, i.time]), [
    [F, 'in', 'mona', true, null],
    [D, 'out', 'other', true, null],
    [C, 'out', 'asset', false, 3000], // 時刻は Blockbook の blockTime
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

test('履歴（Blockbook）: 取引が無ければ Counterblock を呼ばない。保存済みの未承認（アセット）は、Blockbook が見せるデータの取引より優先する', async () => {
  const calls: string[] = [];
  assert.deepEqual(await loadHistory(new Counterblock('http://x', server(calls, [])), ME, 20, [], bb(page())), []);
  assert.deepEqual(calls, ['get_sends']); // アセットは Blockbook に出ないことがあるので、get_sends だけは見る
  const local: HistoryItem = { txid: D, time: null, pending: true, direction: 'out', kind: 'asset', legs: [{ counterparty: X, asset: 'XMP', amount: '1.00000000' }] };
  const items = await loadHistory(new Counterblock('http://x', server()), ME, 20, [local], bb(page(TXS)));
  assert.deepEqual(items.find((i) => i.txid === D), local);
});

test('履歴（Blockbook）: Blockbook が使えなければ BlockbookError を投げる（勝手に別の経路へ切り替えない）', async () => {
  const calls: string[] = [];
  await assert.rejects(loadHistory(new Counterblock('http://x', server(calls)), ME, 20, [], bb(page(), [], 503)), BlockbookError);
  assert.deepEqual(calls, []);
});

test('履歴（Blockbook）: enhanced_send で受け取ったアセット（自分宛ての出力が無く、Blockbook に出ない）も、高さの順に足す。Blockbook が空でも出る', async () => {
  const E = id('e');
  const received = { status: 'valid', tx_hash: E, source: Y, destination: ME, asset: 'ZZZ', quantity: 5, block_index: 150 };
  const calls: string[] = [];
  const items = await loadHistory(new Counterblock('http://x', server(calls, [...SENDS, received])), ME, 20, [], bb(page(TXS)));
  assert.deepEqual(items.map((i) => i.txid), [F, D, E, C, B, A]); // 未承認が先頭、次に高さ 150 の E、高さ 100 の C・B・A
  const got = items.find((i) => i.txid === E)!;
  assert.deepEqual([got.direction, got.kind, got.pending, got.time], ['in', 'asset', false, 2500]);
  assert.deepEqual(got.legs, [{ counterparty: Y, asset: 'ZZZ', amount: '5' }]);
  // limit で切る（Blockbook・get_sends とも新しい順の limit 件を取るので、合わせた上位 limit 件は正しい）
  assert.deepEqual((await loadHistory(new Counterblock('http://x', server([], [received])), ME, 20, [], bb(page()))).map((i) => i.txid), [E]);
  assert.deepEqual((await loadHistory(new Counterblock('http://x', server([], [...SENDS, received])), ME, 3, [], bb(page(TXS)))).map((i) => i.txid), [F, D, E]);
});

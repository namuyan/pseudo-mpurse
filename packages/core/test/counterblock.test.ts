import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Counterblock, type FetchLike } from '../src/counterblock.ts';
import { isLedgerStopped } from '../src/ledger-stop.ts';
import { ApiError, fakeFetch, fakeServer, type Call } from './_server.ts';

const ADDR = 'MTestAddress1';

/** メソッドごとの `result` を返す偽のサーバー。送られた要求（JSON）を `log` に残す。 */
function server(results: Record<string, unknown>, log: any[] = []): FetchLike {
  return async (_url, init) => {
    const body = JSON.parse(init!.body);
    log.push(body);
    if (body.method === 'get_assets_info') {
      const list: string[] = body.params.assetsList;
      return { json: async () => ({ jsonrpc: '2.0', id: 0, result: (results['get_assets_info'] as any[]).filter((a) => list.includes(a.asset)) }) };
    }
    const key = body.method === 'proxy_to_counterpartyd' ? `cp:${body.params.method}` : body.method;
    return { json: async () => ({ jsonrpc: '2.0', id: 0, result: results[key] }) };
  };
}
const raw = (json: unknown | (() => Promise<unknown>)): FetchLike => async () => ({ json: typeof json === 'function' ? (json as () => Promise<unknown>) : async () => json });

const results = {
  get_chain_address_info: [{ addr: ADDR, info: { balanceSat: 98568725, unconfirmedBalanceSat: -1234 } }],
  get_normalized_balances: [
    { asset: 'MONA', quantity: 98568725 },
    { asset: 'XMP', quantity: 12345678901 },
    { asset: 'ZZZ', quantity: 7, owner: true },
    { asset: 'AAA', quantity: 250000000 },
    { asset: 'EMPTY', quantity: 0 },
  ],
  get_assets_info: [
    { asset: 'XMP', divisible: true },
    { asset: 'ZZZ', divisible: false, description: 'z', asset_longname: 'PARENT.ZZZ' },
    { asset: 'AAA', divisible: true, description: 'a' },
  ],
  'cp:get_mempool': [{ tx: ADDR }, { other: 'M2' }, { tx: ADDR, n: 2 }],
};

test('mp: address — MONA・XMP の残高と、持っているアセットの数（参照実装と同じ形）', async () => {
  const cb = new Counterblock('http://x', server(results));
  assert.deepEqual(await cb.mp('address', { address: ADDR }), {
    address: ADDR,
    assets: { held: 2, owned: 1 },
    mona_balance: '0.98568725',
    unconfirmed_mona_balance: '-0.00001234',
    xmp_balance: '123.45678901',
    unconfirmed_xmp_balance: '0.00000000',
  });
});

test('mp: balances — MONA・XMP を除き、名前順。ページ分割。divisible の違いで表示が変わる', async () => {
  const cb = new Counterblock('http://x', server(results));
  assert.deepEqual(await cb.mp('balances', { address: ADDR }), {
    address: ADDR,
    total: 2,
    data: [
      { asset: 'AAA', asset_longname: '', description: 'a', quantity: '2.50000000', unconfirmed_quantity: '0.00000000' },
      { asset: 'ZZZ', asset_longname: 'PARENT.ZZZ', description: 'z', quantity: '7', unconfirmed_quantity: '0.00000000' },
    ],
  });
  const page2 = await cb.mp('balances', { address: ADDR, page: 2, limit: 1 });
  assert.equal(page2.total, 2);
  assert.deepEqual(page2.data.map((d: any) => d.asset), ['ZZZ']);
});

test('mp: balance / asset / mempool（v1 は get_mempool をアドレスで絞る）', async () => {
  const cb = new Counterblock('http://x', server(results), { version: 'v1' });
  assert.deepEqual(await cb.mp('balance', { address: ADDR, asset: 'MONA' }), { address: ADDR, asset: 'MONA', quantity: '0.98568725' });
  assert.deepEqual(await cb.mp('balance', { address: ADDR, asset: 'AAA' }), { address: ADDR, asset: 'AAA', quantity: '2.50000000' });
  assert.deepEqual(await cb.mp('balance', { address: ADDR, asset: 'NONE' }), { address: ADDR, asset: 'NONE', quantity: '0.00000000' });
  assert.equal((await cb.mp('asset', { asset: 'MONA' })).divisible, true);
  assert.equal((await cb.mp('asset', { asset: 'ZZZ' })).divisible, false);
  const mem = await cb.mp('mempool', { address: ADDR, page: 1, limit: 1 });
  assert.equal(mem.total, 2);
  assert.equal(mem.data.length, 1);
});

test('mp: send_tx は broadcast_tx を呼び、`{ tx_hash }` で返す（文字列・tx_hash・txid のどの応答でも）', async () => {
  const log: any[] = [];
  assert.deepEqual(await new Counterblock('http://x', server({ broadcast_tx: 'abcd' }, log)).mp('send_tx', { tx_hex: '00ff' }), { tx_hash: 'abcd' });
  assert.deepEqual(log[0], { jsonrpc: '2.0', id: 0, method: 'broadcast_tx', params: { signed_tx_hex: '00ff' } });
  assert.deepEqual(await new Counterblock('http://x', server({ broadcast_tx: { tx_hash: 'h' } })).sendTx('00'), { tx_hash: 'h' });
  assert.deepEqual(await new Counterblock('http://x', server({ broadcast_tx: { txid: 't' } })).sendTx('00'), { tx_hash: 't' });
  await assert.rejects(new Counterblock('http://x', server({ broadcast_tx: 5 })).sendTx('00'), { error: 'Unexpected broadcast response' });
});

test('reject の値: 文字列ではなく { error } のオブジェクト。引数の不備・未対応のメソッド', async () => {
  const cb = new Counterblock('http://x', server(results));
  for (const [m, p] of [['address', {}], ['address', null], ['address', []], ['address', 'x'], ['asset', {}], ['balances', {}], ['balance', { address: ADDR }], ['mempool', {}], ['send_tx', {}]] as const) {
    await assert.rejects(cb.mp(m, p), { error: 'Invalid argument' }, `${m} ${JSON.stringify(p)}`);
  }
  await assert.rejects(cb.mp('history', {}), { error: 'Method not supported: history. Use counterBlock() or counterParty() instead.' });
  await assert.rejects(cb.cb('x', 'str'), { error: 'Invalid argument' });
  await assert.rejects(cb.cp('x', []), { error: 'Invalid argument' });
  await assert.rejects(cb.mp('asset', { asset: 'NOPE' }), { error: 'Asset not found: NOPE' });
});

test('api の失敗: JSON でない・null・ネットワーク例外は { error: "api dead" }。JSON-RPC のエラーはそのまま reject', async () => {
  for (const f of [raw(async () => { throw new SyntaxError('bad json'); }), raw(null), raw('text'), raw(5)]) {
    await assert.rejects(new Counterblock('http://x', f).cb('m', {}), { error: 'api dead' });
  }
  const offline: FetchLike = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(new Counterblock('http://x', offline).cb('m', {}), { error: 'api dead' });
  const rpcError = { jsonrpc: '2.0', error: { code: -32000, message: 'Insufficient', data: null }, id: 0 };
  await assert.rejects(new Counterblock('http://x', raw(rpcError)).cb('m', {}), (e) => {
    assert.deepEqual(e, rpcError);
    return true;
  });
  // `code` だけがあっても reject（参照実装と同じ）
  await assert.rejects(new Counterblock('http://x', raw({ code: 1 })).cb('m', {}), { code: 1 });
});

test('cp / getRawTransactions（v1）: proxy_to_counterpartyd で送る要求の形', async () => {
  const log: any[] = [];
  const cb = new Counterblock('http://x', server({ 'cp:getrawtransaction_batch': {} }, log), { version: 'v1' });
  const [a, b] = ['ab'.repeat(32), 'cd'.repeat(32)];
  await cb.getRawTransactions([a, b]);
  assert.deepEqual(log[0], {
    jsonrpc: '2.0', id: 0, method: 'proxy_to_counterpartyd',
    params: { method: 'getrawtransaction_batch', params: { txhash_list: [a, b], verbose: false } },
  });
  await assert.rejects(cb.getRawTransactions(['../x']), { error: 'Invalid argument' });
});

// ---- API の判定（v1 / v2）
/** 判定の材料を答える偽のサーバー。`height`: get_chain_block_height、`v2`: /v2/ の result（undefined なら 404 相当）、`v1`: get_running_info が答えるか。 */
function detecting(opts: { height?: unknown; v2?: unknown; v1?: boolean }, log: Call[] = []): FetchLike {
  return fakeFetch(({ method }) => {
    if (method === 'get_chain_block_height') return opts.height ?? 4186299;
    if (method === '') return opts.v2 === undefined ? new ApiError('Not Found') : opts.v2;
    if (method === 'get_running_info') return opts.v1 ? { last_block: {} } : new ApiError('proxy_to_counterpartyd is disabled');
    return undefined;
  }, log);
}

test('apiVersion: counterblock か → /v2/ が答えれば v2（ネットワークを照合）→ proxy_to_counterpartyd が答えれば v1 → どれも無ければエラー', async () => {
  const log: Call[] = [];
  const v2 = new Counterblock('https://mb.example/api', detecting({ v2: { server_ready: true, network: 'mainnet' } }, log), { network: 'mainnet' });
  assert.equal(await v2.apiVersion(), 'v2');
  assert.equal(await v2.apiVersion(), 'v2');
  assert.deepEqual(log.map((c) => c.method), ['get_chain_block_height', '']); // 2 回目は判定し直さない
  assert.equal(v2.v2Url, 'https://mb.example/v2');

  assert.equal(await new Counterblock('https://cb.example/_api', detecting({ v1: true })).apiVersion(), 'v1');
  await assert.rejects(new Counterblock('http://x/api', detecting({ v2: { network: 'testnet' } }), { network: 'mainnet' }).apiVersion(), { error: 'API network mismatch' });
  await assert.rejects(new Counterblock('http://x/api', detecting({ height: 'x', v1: true })).apiVersion(), { error: 'Not a Counterblock API' });
  await assert.rejects(new Counterblock('http://x/api', detecting({})).apiVersion(), { error: 'No Counterparty API' });
  // /v2/ が JSON を返さない（404 の HTML・CORS で失敗）ときは v2 ではない
  const html: FetchLike = async (url, init) => (init === undefined ? { json: async () => { throw new SyntaxError('html'); } } : detecting({ v1: true })(url, init));
  assert.equal(await new Counterblock('http://x/api', html).apiVersion(), 'v1');
});

test('apiVersion: 失敗は覚えず、次の呼び出しで判定し直す', async () => {
  let up = false;
  const f: FetchLike = async (url, init) => (up ? detecting({ v2: { network: 'mainnet' } })(url, init) : Promise.reject(new TypeError('offline')));
  const cb = new Counterblock('http://x/api', f);
  await assert.rejects(cb.apiVersion(), { error: 'api dead' });
  up = true;
  assert.equal(await cb.apiVersion(), 'v2');
});

test('compose: v2 は compose を GET（手数料は sat/vbyte）、v1 は create_*（memo を省けないので null）。応答の形が違えば例外', async () => {
  const v2: Call[] = [];
  const c2 = fakeServer(() => ({ rawtransaction: '01', btc_fee: 22600, psbt: 'x' }), v2);
  assert.deepEqual(await c2.compose('MA', 'send', { destination: 'MB', asset: 'XMP', quantity: 150_000_000, memo: undefined }, 101_000), { hex: '01', fee: 22600 });
  assert.deepEqual(v2[0], {
    method: 'compose/send',
    params: { source: 'MA', destination: 'MB', asset: 'XMP', quantity: '150000000', sat_per_vbyte: '101', allow_unconfirmed_inputs: 'true', disable_utxo_locks: 'true', verbose: 'true' },
  });
  const v1: Call[] = [];
  const c1 = fakeServer(() => ({ tx_hex: '02', btc_fee: 1 }), v1, 'v1');
  assert.deepEqual(await c1.compose('MA', 'send', { destination: 'MB', asset: 'XMP', quantity: 5 }, 101_000, true), { hex: '02', fee: 1 });
  assert.deepEqual(v1[0], {
    method: 'create_send',
    params: { source: 'MA', destination: 'MB', asset: 'XMP', quantity: 5, memo: null, fee_per_kb: 101_000, allow_unconfirmed_inputs: true, extended_tx_info: true, disable_utxo_locks: false },
  });
  await c1.compose('MA', 'issuance', { asset: 'A', quantity: 0 }, 1000);
  assert.equal('memo' in v1[1]!.params, false);
  for (const bad of [{ rawtransaction: 1, btc_fee: 1 }, { rawtransaction: '01' }, { rawtransaction: '01', btc_fee: -1 }, null]) {
    await assert.rejects(fakeServer(() => bad).compose('MA', 'send', {}, 1000), { error: 'Unexpected compose response' });
  }
});

test('v2: エラーの応答（{ error }）はそのまま reject。JSON でない・ネットワーク例外は api dead。v2All は next_cursor をたどる', async () => {
  await assert.rejects(fakeServer(() => new ApiError('insufficient funds')).v2('/x'), { error: 'insufficient funds' });
  await assert.rejects(new Counterblock('http://x/api', raw('text')).v2('/x'), { error: 'api dead' });
  const urls: string[] = [];
  const f: FetchLike = async (url) => {
    urls.push(url);
    const body = url.includes('cursor=') ? { result: [{ n: 3 }], next_cursor: null } : { result: [{ n: 1 }, { n: 2 }], next_cursor: 9 };
    return { json: async () => body };
  };
  assert.deepEqual(await new Counterblock('http://x/api', f).v2All('/addresses/MA/balances', { verbose: true }), [{ n: 1 }, { n: 2 }, { n: 3 }]);
  assert.deepEqual(urls, ['http://x/v2/addresses/MA/balances?verbose=true&limit=1000', 'http://x/v2/addresses/MA/balances?verbose=true&limit=1000&cursor=9']);
});

test('v2: getRawTransactions は /bitcoin/transactions を 1 件ずつ。mempool は /addresses/mempool。blockHeight は get_chain_block_height', async () => {
  const log: Call[] = [];
  const id = 'ab'.repeat(32);
  const cb = fakeServer(({ method, params }) => {
    if (method === 'transaction') return { txid: params.txid, hex: '00' };
    if (method === 'addresses/mempool') return [{ tx_hash: 'a' }, { tx_hash: 'b' }];
    if (method === 'get_chain_block_height') return 4186299;
    return undefined;
  }, log);
  assert.deepEqual(await cb.getRawTransactions([id]), { [id]: '00' });
  const mem = await cb.mp('mempool', { address: ADDR, page: 2, limit: 1 });
  assert.deepEqual([mem.total, mem.data], [2, [{ tx_hash: 'b' }]]);
  assert.equal(await cb.blockHeight(), 4186299);
  assert.deepEqual(log.map((c) => c.method), ['transaction', 'addresses/mempool', 'get_chain_block_height']);
  assert.equal(log[1]!.params.addresses, ADDR);
});

test('要求は POST・JSON（Content-Type と URL）', async () => {
  let seen: any;
  const f: FetchLike = async (url, init) => { seen = { url, init }; return { json: async () => ({ result: 1 }) }; };
  assert.equal(await new Counterblock('https://example.test/_api', f).cb('m', {}), 1);
  assert.equal(seen.url, 'https://example.test/_api');
  assert.equal(seen.init.method, 'POST');
  assert.deepEqual(seen.init.headers, { 'Content-Type': 'application/json' });
});

test('getAssetInfos・getBalances: キャッシュにあるアセットは get_assets_info を呼ばず、取ったものはキャッシュに入れる', async () => {
  const log: any[] = [];
  const cb = new Counterblock('http://x', server(results, log));
  const store = new Map<string, any>([['AAA', { asset: 'AAA', longname: '', description: 'cached', divisible: true }]]);
  const cache = { get: (a: string) => store.get(a), put: (i: any) => void store.set(i.asset, i) };
  const infos = await cb.getAssetInfos(['AAA', 'ZZZ', 'NOPE'], cache);
  assert.deepEqual(infos.map((i) => i.asset), ['AAA', 'ZZZ']); // 見つからないものは含めない
  assert.equal(infos[0]!.description, 'cached');
  assert.deepEqual(infos[1], { asset: 'ZZZ', longname: 'PARENT.ZZZ', description: 'z', divisible: false });
  assert.deepEqual(log.filter((b) => b.method === 'get_assets_info').map((b) => b.params.assetsList), [['ZZZ', 'NOPE']]);
  assert.equal(store.get('ZZZ').longname, 'PARENT.ZZZ');

  // 全部保存済みなら、API は残高の 1 回だけ
  log.length = 0;
  const page = await cb.getBalances(ADDR, 1, 10, cache);
  assert.deepEqual(page.data.map((d: any) => [d.asset, d.asset_longname, d.description, d.quantity]), [['AAA', '', 'cached', '2.50000000'], ['ZZZ', 'PARENT.ZZZ', 'z', '7']]);
  assert.deepEqual(log.map((b) => b.method), ['get_normalized_balances']);
});

test('getBalances: 300 件を 50 件ずつ（`all` を渡せば残高は取り直さない）。getAssetInfos は 50 件ごとに進みを知らせる', async () => {
  const names = Array.from({ length: 120 }, (_, i) => `ASSET${String(i).padStart(3, '0')}`);
  const methods: string[] = [];
  const f: FetchLike = async (_url, init) => {
    const body = JSON.parse(init!.body);
    methods.push(body.method);
    const result =
      body.method === 'get_normalized_balances'
        ? [{ asset: 'MONA', quantity: 1 }, { asset: 'XMP', quantity: 1 }, ...[...names].reverse().map((asset) => ({ asset, quantity: 100000000 }))]
        : body.method === 'get_assets_info'
          ? (body.params.assetsList as string[]).map((asset) => ({ asset, divisible: true, description: '', asset_longname: '' }))
          : null;
    return { json: async () => ({ jsonrpc: '2.0', id: 0, result }) };
  };
  const cb = new Counterblock('http://x', f);
  const all = await cb.getAllBalances(ADDR);
  const progress: [number, number][] = [];
  const p1 = await cb.getBalances(ADDR, 1, 50, undefined, { all, onProgress: (d, t) => progress.push([d, t]) });
  const p3 = await cb.getBalances(ADDR, 3, 50, undefined, { all });
  assert.equal(p1.total, 120); // MONA・XMP は除く
  assert.deepEqual([p1.data[0].asset, p1.data.length, p3.data.length, p3.data[0].asset], ['ASSET000', 50, 20, 'ASSET100']); // 名前順
  assert.deepEqual(progress, [[0, 1], [1, 1]]); // 50 件 = 1 回
  assert.deepEqual(methods, ['get_normalized_balances', 'get_assets_info', 'get_assets_info']); // 残高は 1 回だけ
  const seen: [number, number][] = [];
  await cb.getAssetInfos(names, undefined, (d, t) => seen.push([d, t]));
  assert.deepEqual(seen, [[0, 3], [1, 3], [2, 3], [3, 3]]);
});

test('monaBalanceSat: 承認済みの MONA の残高（satoshi）', async () => {
  const cb = new Counterblock('http://x', server(results));
  assert.equal(await cb.monaBalanceSat(ADDR), 98568725);
  const coin = new Counterblock('http://x', server({ get_chain_address_info: [{ addr: ADDR, info: { balance: 1.5 } }] }));
  assert.equal(await coin.monaBalanceSat(ADDR), 150_000_000);
});

test('isLedgerStopped: monapablock の v9 との照合で止まっているときのエラーを見分ける', async () => {
  const guard = { status: 'mismatch', blocking: true };
  const rpcBody = { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Stopped by the v9 reference check: …', data: { v9_guard: guard } } };
  assert.equal(isLedgerStopped(rpcBody), true);
  assert.equal(isLedgerStopped({ error: 'Stopped by the v9 reference check: …', v9_guard: guard }), true);
  assert.equal(isLedgerStopped({ error: { code: -32000, message: 'Server error', data: { message: 'x' } } }), false);
  assert.equal(isLedgerStopped(new Error('api dead')), false);
  assert.equal(isLedgerStopped(null), false);
  // 実際の cb() は、503 の本文をそのまま投げる
  const cb = new Counterblock('https://mb.example/api', (async () => ({ json: async () => rpcBody })) as unknown as FetchLike);
  await assert.rejects(cb.getAllBalances('MTestAddress1'), (e: unknown) => isLedgerStopped(e));
});

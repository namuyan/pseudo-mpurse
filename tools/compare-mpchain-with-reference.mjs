// counterblock クライアント（packages/core/src/counterblock.ts）を、参照実装 `util.mpchain.ts`（decimal.js 使用）と
// 同じ偽のサーバーで動かし、`mpchain()` の結果・reject の値・サーバーへ送る要求が一致することを確かめる。
// 参照実装と decimal.js は依存に入れない。作業用ディレクトリに置いて実行する（Node 22.18 以上）:
//
//   mkdir /tmp/ref && cd /tmp/ref && npm init -y && npm i decimal.js@10
//   git -C <namuyan/mpurse の clone> show origin/maint/mainnet-fixes:extension_scripts/util.mpchain.ts > /tmp/ref/mpchain.ts
//   node tools/compare-mpchain-with-reference.mjs /tmp/ref/mpchain.ts
//
// 結果: 「same: N of N」なら一致。差があれば DIFF として表示する。
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const refPath = process.argv[2];
if (!refPath) { console.error('usage: node tools/compare-mpchain-with-reference.mjs <util.mpchain.ts>'); process.exit(2); }
const { MpchainUtil } = await import(pathToFileURL(resolve(refPath)).href);
const { Counterblock } = await import('../packages/core/src/counterblock.ts');
import assert from 'node:assert/strict';

const ADDR = 'MTestAddress1';
const rich = {
  get_chain_address_info: [{ addr: ADDR, info: { balanceSat: 98568725, unconfirmedBalanceSat: -1234, balance: 0.98568725 } }],
  get_normalized_balances: [
    { asset: 'MONA', quantity: 98568725, normalized_quantity: '0.98568725', owner: false },
    { asset: 'XMP', quantity: 12345678901, normalized_quantity: '123.45678901', owner: false },
    { asset: 'ZZZ', quantity: 7, owner: true },
    { asset: 'AAA', quantity: 250000000, owner: false },
    { asset: 'BBB', normalized_quantity: '3', owner: false },
    { asset: 'EMPTY', quantity: 0 },
  ],
  get_assets_info: [
    { asset: 'XMP', divisible: true, description: 'xmp', asset_longname: null },
    { asset: 'ZZZ', divisible: false, description: 'z', asset_longname: 'PARENT.ZZZ' },
    { asset: 'AAA', divisible: true, description: 'a' },
    { asset: 'BBB', divisible: false },
  ],
  proxy_to_counterpartyd: [{ tx: ADDR, x: 1 }, { other: 'M2' }, { tx: ADDR }, { y: ADDR }],
  broadcast_tx: 'abcdef',
};
const alt = { ...rich, get_chain_address_info: [{ addr: 'other', info: {} }, { addr: ADDR, info: { balance: '1.234567895', unconfirmedBalance: -0.5 } }] };
const empty = { get_chain_address_info: 'oops', get_normalized_balances: null, get_assets_info: null, proxy_to_counterpartyd: null, broadcast_tx: { txid: 'T' } };

function mkFetch(data, log) {
  return async (url, init) => {
    const body = JSON.parse(init.body); log.push(body);
    let m = body.method;
    if (m === 'get_assets_info') {
      const list = body.params.assetsList;
      return { json: async () => ({ result: (data.get_assets_info ?? []).filter((a) => list.includes(a.asset)) }) };
    }
    if (m === 'proxy_to_counterpartyd') m = body.params.method === 'get_mempool' ? 'proxy_to_counterpartyd' : 'x';
    return { json: async () => ({ jsonrpc: '2.0', id: 0, result: data[m] }) };
  };
}
const calls = [
  ['address', { address: ADDR }], ['asset', { asset: 'MONA' }], ['asset', { asset: 'XMP' }], ['asset', { asset: 'NOPE' }],
  ['balances', { address: ADDR }], ['balances', { address: ADDR, page: 2, limit: 2 }], ['balances', { address: ADDR, page: 0, limit: 1 }],
  ['balance', { address: ADDR, asset: 'MONA' }], ['balance', { address: ADDR, asset: 'XMP' }], ['balance', { address: ADDR, asset: 'ZZZ' }],
  ['balance', { address: ADDR, asset: 'BBB' }], ['balance', { address: ADDR, asset: 'NONE' }],
  ['mempool', { address: ADDR }], ['mempool', { address: ADDR, page: 2, limit: 1 }],
  ['send_tx', { tx_hex: '00' }], ['send_tx', {}], ['nope', {}], ['address', {}], ['address', 5], ['address', null], ['address', []],
];
const norm = (v) => JSON.parse(JSON.stringify(v));
async function run(f, data) {
  const out = [];
  for (const [m, p] of calls) {
    const log = [];
    const impl = f(mkFetch(data, log));
    let r;
    try { r = { ok: norm(await impl(m, p)) }; } catch (e) { r = { err: norm(e instanceof Error ? { message: e.message } : e) }; }
    out.push([m, p, r, log]);
  }
  return out;
}
let n = 0;
for (const [name, data] of [['rich', rich], ['alt', alt], ['empty', empty]]) {
  const ref = await run((fetch) => { globalThis.fetch = fetch; return (m, p) => MpchainUtil.mp(m, p); }, data);
  const mine = await run((fetch) => { const c = new Counterblock('http://x', fetch, { version: 'v1' }); // 参照実装と同じ API v1 return (m, p) => c.mp(m, p); }, data);
  for (let i = 0; i < ref.length; i++) {
    try { assert.deepEqual(mine[i], ref[i]); n++; } catch (e) { console.log('DIFF', name, JSON.stringify(ref[i][0]), JSON.stringify(ref[i][1]), '\nref ', JSON.stringify(ref[i][2]), '\nmine', JSON.stringify(mine[i][2])); }
  }
}
console.log('same:', n, 'of', calls.length * 3);

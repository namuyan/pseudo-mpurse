// counterblock のエンドポイントが、core（`packages/core/src/counterblock.ts` など）の想定どおりに答えるかを確かめる。
// 参照実装の `tools/check-counterblock.js` の移植に、Phase 2 で使う呼び出し（アカウント探索の `last_txns`、
// 生の tx の取得）と、使う API（v2 / v1 の判定）と、CORS のプリフライトの確認を足した。取引の組み立て・broadcast_tx は呼ばない。
//
//   node tools/check-counterblock.mjs <MONA アドレス> [エンドポイント] [txid]
//
// 例:  node tools/check-counterblock.mjs MBHesbYxwZeBU5CCsrsvQzEcjeit5U62ca
//      node tools/check-counterblock.mjs <アドレス> https://monapa.electrum-mona.org/_api   （旧来の Counterblock。API v1）
//      node tools/check-counterblock.mjs <testnet アドレス> https://mb-t.monachaya.party/api
// 各応答と、OK / NG（任意の項目は WARN）を表示する。呼び出しは 10 回ほど（サーバーに負担をかけないよう、3 秒おく）。
// 終了コード: 必須の項目がすべて OK なら 0、そうでなければ 1。
import { Counterblock } from '../packages/core/src/counterblock.ts';

const DEFAULT_ENDPOINT = 'https://mb.monachaya.party/api';
const PAUSE_MS = 3000;
const isNumberLike = (v) => v !== undefined && v !== null && v !== '' && !Number.isNaN(Number(v));
const isHex = (v) => typeof v === 'string' && /^(?:[0-9a-f]{2})+$/u.test(v);

/** [メソッド, 引数, 結果を検査する関数(result, address) → [[ラベル, ok, 任意か]]] */
function checks(address, txid) {
  const list = [
    ['get_chain_address_info', { addresses: [address], with_uxtos: false, with_last_txn_hashes: 0 }, (list) => {
      const entry = Array.isArray(list) ? list.find((e) => e && e.addr === address) ?? list[0] : undefined;
      const info = entry && entry.info && typeof entry.info === 'object' ? entry.info : {};
      return [
        ['returns a list', Array.isArray(list)],
        ['has an entry with `info`', !!(entry && entry.info && typeof entry.info === 'object')],
        ['`info` has balanceSat or balance (MONA balance)', isNumberLike(info.balanceSat) || isNumberLike(info.balance)],
        ['`info` has unconfirmedBalanceSat or unconfirmedBalance (optional: otherwise 0 is shown)', isNumberLike(info.unconfirmedBalanceSat) || isNumberLike(info.unconfirmedBalance), true],
      ];
    }],
    ['get_chain_address_info', { addresses: [address], with_uxtos: false, with_last_txn_hashes: 1 }, (list) => {
      const entry = Array.isArray(list) ? list.find((e) => e && e.addr === address) ?? list[0] : undefined;
      return [['entry has `last_txns` (a list; used by account discovery)', !!entry && Array.isArray(entry.last_txns)]];
    }],
    ['get_normalized_balances', { addresses: [address] }, (list) => {
      const out = [['returns a list', Array.isArray(list)]];
      if (Array.isArray(list) && list.length > 0) {
        out.push(['entries have `asset`', list.every((b) => typeof b.asset === 'string')]);
        out.push(['entries have an integer-like `quantity` (satoshi)', list.every((b) => isNumberLike(b.quantity))]);
      } else {
        out.push(['(address holds no assets: entry fields not checked)', true, true]);
      }
      return out;
    }],
    ['get_assets_info', { assetsList: ['XMP'] }, (list) => {
      const xmp = Array.isArray(list) ? list.find((a) => a && a.asset === 'XMP') : undefined;
      return [['returns a list', Array.isArray(list)], ['contains XMP', !!xmp], ['XMP has boolean `divisible`', !!xmp && typeof xmp.divisible === 'boolean']];
    }],
    ['apiVersion', {}, (v) => [[`uses Counterparty API ${v} (v2: monapablock, v1: proxy_to_counterpartyd)`, v === 'v2' || v === 'v1']]],
    ['mempool', { address }, (r) => [['mempool returns a list', Array.isArray(r?.data)]]],
  ];
  if (txid) {
    list.push(['raw', { txid }, (map) => [['the raw transaction is a hex string', isHex(map?.[txid])]]]);
  }
  return list;
}

async function cors(endpoint) {
  try {
    const r = await fetch(endpoint, { method: 'OPTIONS', headers: { Origin: 'https://example.com', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
    const origin = r.headers.get('access-control-allow-origin');
    const headers = (r.headers.get('access-control-allow-headers') ?? '').toLowerCase();
    return [
      [`CORS preflight: Access-Control-Allow-Origin is set (${origin})`, origin === '*' || origin === 'https://example.com'],
      ['CORS preflight: Access-Control-Allow-Headers includes content-type', headers.includes('content-type') || headers === '*'],
    ];
  } catch (e) {
    return [[`CORS preflight request failed: ${String(e)}`, false]];
  }
}

async function main() {
  const [address, endpoint = DEFAULT_ENDPOINT, txid] = process.argv.slice(2);
  if (!address) {
    console.error('usage: node tools/check-counterblock.mjs <address> [endpoint] [txid]');
    process.exit(2);
  }
  console.log(`endpoint: ${endpoint}\n`);
  const cb = new Counterblock(endpoint);
  const rows = [];
  for (const [method, params, assess] of checks(address, txid)) {
    let items;
    try {
      const result =
        method === 'apiVersion' ? await cb.apiVersion()
        : method === 'mempool' ? await cb.mp('mempool', { address: params.address, limit: 5 })
        : method === 'raw' ? await cb.getRawTransactions([params.txid])
        : await cb.cb(method, params);
      const text = JSON.stringify(result);
      console.log(`=== ${method} ${params.method ?? ''} ===\n${text.length > 1500 ? `${text.slice(0, 1500)}\n... (truncated)` : text}\n`);
      items = assess(result);
    } catch (e) {
      console.log(`=== ${method} ${params.method ?? ''} ===\nERROR ${JSON.stringify(e)}\n`);
      items = [['answers without an error', false]];
    }
    rows.push(...items.map(([label, ok, optional]) => ({ label: `${method}: ${label}`, ok: !!ok, optional: !!optional })));
    await new Promise((r) => setTimeout(r, PAUSE_MS));
  }
  rows.push(...(await cors(endpoint)).map(([label, ok]) => ({ label, ok: !!ok, optional: false })));
  console.log('=== Result ===');
  for (const r of rows) console.log(`${r.ok ? 'OK  ' : r.optional ? 'WARN' : 'NG  '} ${r.label}`);
  const ng = rows.filter((r) => !r.ok && !r.optional);
  console.log('\nNot called here (they compose or change state): compose / create_send, broadcast_tx');
  console.log(ng.length ? `\n${ng.length} required check(s) failed.` : '\nAll required checks passed.');
  process.exit(ng.length ? 1 : 0);
}

main();

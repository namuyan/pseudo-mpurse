// アドレスの送受金履歴（ウォレットの「履歴」画面）。専用の API は無いので、counterblock・counterparty の次の呼び出しを組み合わせる:
//   1. `get_chain_address_info`（`with_last_txn_hashes`）: 新しい順の txid
//   2. `getrawtransaction_batch`（verbose）: 取引の中身（出力のアドレス・額、ブロックの時刻）と、入力の元の取引
//   3. `get_sends`: MP（アセット）の送金。1 つの取引で複数送る（MPMA）ときは同じ txid の行が複数ある。`block_index` から `get_blocks` で時刻を引く
//   4. `get_mempool`: 未承認の MP の取引
//   5. `search_raw_transactions`（アドレスの全取引。古い順、未承認を含む）: 各取引に `blocktime`・`confirmations` が付く。
//      MONA だけの取引の時刻と、未承認の判定に使う（2026-11-23 に実 API で確認）
// 注意（実 API で確認）: `getrawtransaction_batch` の verbose は `blocktime`・`confirmations` を返さず、`get_chain_txns_status` も
// 承認済みの取引で `confirmations: 0` を返す。これらで「未承認」を判定してはいけない（全件が未承認に見えた不具合の原因）。
// 未承認と分かるのは、`get_mempool` にある MP の取引と、`search_raw_transactions` で `blocktime`・`confirmations` が無い取引。
// `search_raw_transactions` は件数を絞れず、そのアドレスの全取引を返す（取引の多いアドレスでは重い）。そのため、保存済みの履歴（`known`）に無い
// MONA だけの取引か、保存済みの未承認があるときだけ呼ぶ。取れなければ使わない（時刻は分からない）。
// （Counterblock の `get_raw_transactions` は、`start_ts`・`end_ts` で絞れるが MP の取引だけで、MONA だけの取引を含まない。2026-11-23 に実 API で確認）
// MONA の情報源は 2 通り。`esplora` を渡すと esplora（`esplora.ts`）の 1 回の取得で、MONA の取引の時刻・未承認・入出力が揃う（アセットは 3 の
// `get_sends`）。esplora を使えないとき（呼び出し側が利用者に確かめたあと）は、上の `last_txns` + `search_raw_transactions` の経路（重い）。
// 参照実装の拡張機能にはこの画面は無い。表示用の読み取りだけで、署名・検証には使わない（07 章の検証とは別）。
//
// 表示の方針:
// - MP の送金（`get_sends` にある取引）は、アセットの行だけを出す（MONA の出力は、受取人への少額と、おつり）。
// - MONA だけの取引は、自分の入力があれば「送金」（自分以外への出力の額）、なければ「受取」（自分への出力の額。相手は入力の元の送り主）。
// - MP・DAM の他の取引（OP_RETURN・マルチシグのデータを持つもの）は、額を出さず `other` にする（意味を取り違えないため）。
// - monapablock が v9 との照合で台帳の API を止めているとき（`isLedgerStopped`）は、MONA の取引だけの途中の結果を
//   `HistoryLedgerStopped` で投げる（アセットの送金は分からないので、MP の取引は `other`。呼び出し側は保存しない）。

import type { Esplora, EsploraTx } from './esplora.ts';
import type { Counterblock } from './counterblock.ts';
import { isLedgerStopped } from './ledger-stop.ts';
import { loadPendingAssets, type PendingSend } from './pending.ts';

export interface HistoryLeg {
  /** 相手のアドレス（送金は受取人、受取は送り主）。分からなければ ''。 */
  readonly counterparty: string;
  /** 'MONA' またはアセット名。 */
  readonly asset: string;
  /** 表示用の数量（分割可能なアセットと MONA は小数 8 桁）。 */
  readonly amount: string;
}

export interface HistoryItem {
  readonly txid: string;
  /** ブロックの時刻（UNIX 秒）。分からないときは null（未承認とは限らない。`pending` を見る）。 */
  readonly time: number | null;
  /** 未承認と分かっている（`get_mempool` にある）か。 */
  readonly pending: boolean;
  readonly direction: 'in' | 'out' | 'self';
  /** `mona`: MONA だけ。`asset`: MP の送金。`other`: それ以外の MP・DAM の取引（額は出さない）。 */
  readonly kind: 'mona' | 'asset' | 'other';
  /** 同時に複数送ることがあるので、複数の行を持つ。`other` は空。 */
  readonly legs: readonly HistoryLeg[];
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => Object.prototype.toString.call(v) === '[object Object]';
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const TXID = /^[0-9a-f]{64}$/u;
const BATCH = 40;

const sat = (value: unknown): bigint => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? BigInt(Math.round(value * 1e8)) : 0n);

/** 小数 8 桁の表示（`12.34000000`）。 */
export function formatUnits(quantity: bigint): string {
  const s = quantity.toString().padStart(9, '0');
  return `${s.slice(0, -8)}.${s.slice(-8)}`;
}

interface Output {
  readonly addresses: readonly string[];
  readonly sat: bigint;
}

interface Tx {
  readonly time: number | null;
  readonly inputs: readonly { txid: string; vout: number }[];
  readonly outputs: readonly (Output | undefined)[]; // vout の n で引く
  readonly hasData: boolean; // OP_RETURN・マルチシグ（MP・DAM などのデータ）
  readonly confirmations: number | null;
}

function parseTx(v: unknown): Tx | null {
  if (!isObject(v)) return null;
  const outputs: (Output | undefined)[] = [];
  let hasData = false;
  for (const o of asArray(v['vout'])) {
    if (!isObject(o) || typeof o['n'] !== 'number') continue;
    const spk = isObject(o['scriptPubKey']) ? o['scriptPubKey'] : {};
    const type = typeof spk['type'] === 'string' ? spk['type'] : '';
    if (type === 'nulldata' || type === 'multisig') hasData = true;
    outputs[o['n']] = { addresses: asArray(spk['addresses']).filter((a): a is string => typeof a === 'string'), sat: sat(o['value']) };
  }
  const inputs = asArray(v['vin']).flatMap((i) => (isObject(i) && typeof i['txid'] === 'string' && typeof i['vout'] === 'number' ? [{ txid: i['txid'], vout: i['vout'] }] : []));
  const time = typeof v['blocktime'] === 'number' ? v['blocktime'] : null;
  const confirmations = typeof v['confirmations'] === 'number' ? v['confirmations'] : null;
  return { time, inputs, outputs, hasData, confirmations };
}

type Client = Pick<Counterblock, 'cb' | 'cp' | 'v2' | 'v2All' | 'apiVersion'>;

async function fetchBatches(client: Client, txids: readonly string[], out: Map<string, Tx>): Promise<void> {
  for (let i = 0; i < txids.length; i += BATCH) {
    const result = await client.cp('getrawtransaction_batch', { txhash_list: txids.slice(i, i + BATCH), verbose: true });
    if (!isObject(result)) continue;
    for (const [txid, v] of Object.entries(result)) {
      const tx = parseTx(v);
      if (tx !== null) out.set(txid, tx);
    }
  }
}

/**
 * 取引（verbose）をまとめて取る（`out` にあるものは取らない）。API は不安定で、存在する取引を「存在しない」と答える（応答から欠ける）ことがあるので、
 * 取れなかったものだけ 1 回やり直す。それでも取れなければ含めない。
 */
async function fetchTxs(client: Client, txids: readonly string[], out = new Map<string, Tx>()): Promise<Map<string, Tx>> {
  const todo = txids.filter((t) => !out.has(t));
  await fetchBatches(client, todo, out);
  const missing = todo.filter((t) => !out.has(t));
  if (missing.length > 0) await fetchBatches(client, missing, out);
  return out;
}

/**
 * アドレスの全取引（`search_raw_transactions`）。承認済みの取引は時刻（`blocktime`）を持ち、未承認は持たない。
 * `unconfirmed`: 未承認の txid（古い順）。`ok`: 取れたか。取れなければ空（履歴の表示を止めない）。
 */
async function fetchAddressTxs(client: Client, address: string): Promise<{ txs: Map<string, Tx>; unconfirmed: string[]; ok: boolean }> {
  const txs = new Map<string, Tx>();
  const unconfirmed: string[] = [];
  try {
    const list = await client.cp('search_raw_transactions', { address });
    for (const v of asArray(list)) {
      const tx = parseTx(v);
      const txid = isObject(v) ? v['txid'] : undefined;
      if (tx === null || typeof txid !== 'string' || !TXID.test(txid)) continue;
      txs.set(txid, tx);
      if (tx.time === null && !(tx.confirmations !== null && tx.confirmations > 0)) unconfirmed.push(txid);
    }
  } catch {
    return { txs, unconfirmed, ok: false }; // 時刻が無くても履歴は出す
  }
  return { txs, unconfirmed, ok: true };
}

/** 未承認の MP の取引の txid。取れなければ空（履歴の表示を止めない）。 */
async function fetchPending(client: Client): Promise<Set<string>> {
  try {
    const list = await client.cp('get_mempool', {});
    return new Set(asArray(list).flatMap((e) => (isObject(e) && typeof e['tx_hash'] === 'string' ? [e['tx_hash']] : [])));
  } catch {
    return new Set();
  }
}

/** ブロックの時刻（UNIX 秒）。取れなければ入れない。 */
async function fetchBlockTimes(client: Client, blocks: readonly number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (blocks.length === 0) return out;
  try {
    const list = await client.cp('get_blocks', { block_indexes: blocks });
    for (const b of asArray(list)) {
      if (isObject(b) && typeof b['block_index'] === 'number' && typeof b['block_time'] === 'number') out.set(b['block_index'], b['block_time']);
    }
  } catch {
    // 時刻が無くても履歴は出す
  }
  return out;
}

interface Send {
  readonly source: string;
  readonly destination: string;
  readonly asset: string;
  readonly quantity: bigint;
  readonly block: number | null;
  /** ブロックの時刻（API v2 の行にある。v1 は無いので `get_blocks` で取る）。 */
  readonly time: number | null;
}

const SENDS_FILTER = (address: string) => ({
  filters: [{ field: 'source', op: '==', value: address }, { field: 'destination', op: '==', value: address }],
  filterop: 'or',
  order_by: 'block_index',
  order_dir: 'desc',
});

/** そのアドレスが送った・受け取った MP の送金（新しい順に `limit` 件。API v2 は `/addresses/<a>/sends`、v1 は `get_sends`）。 */
async function fetchSends(client: Client, address: string, limit: number): Promise<unknown> {
  if ((await client.apiVersion()) === 'v2') return client.v2(`/addresses/${encodeURIComponent(address)}/sends`, { limit, verbose: true });
  return client.cp('get_sends', { ...SENDS_FILTER(address), limit });
}

/** 送金の行（`get_sends`・API v2 の `sends`）を、txid ごとにまとめる（無効な送金は除く）。 */
function parseSends(rows: unknown): Map<string, Send[]> {
  const sends = new Map<string, Send[]>();
  for (const r of asArray(rows)) {
    if (!isObject(r) || typeof r['tx_hash'] !== 'string' || r['status'] !== 'valid') continue;
    const quantity = typeof r['quantity'] === 'number' && Number.isSafeInteger(r['quantity']) ? BigInt(r['quantity']) : null;
    if (quantity === null || typeof r['source'] !== 'string' || typeof r['destination'] !== 'string' || typeof r['asset'] !== 'string') continue;
    const list = sends.get(r['tx_hash']) ?? [];
    list.push({
      source: r['source'],
      destination: r['destination'],
      asset: r['asset'],
      quantity,
      block: typeof r['block_index'] === 'number' ? r['block_index'] : null,
      time: typeof r['block_time'] === 'number' ? r['block_time'] : null,
    });
    sends.set(r['tx_hash'], list);
  }
  return sends;
}

/** アセットが分割可能か（表示の桁数）。取れなければ、分割可能として扱う。 */
async function fetchDivisible(client: Client, assetNames: readonly string[]): Promise<Map<string, boolean>> {
  const divisible = new Map<string, boolean>();
  const assets = [...new Set(assetNames)];
  if (assets.length > 0) {
    const list = await client.cb('get_assets_info', { assetsList: assets });
    for (const a of asArray(list)) if (isObject(a) && typeof a['asset'] === 'string') divisible.set(a['asset'], a['divisible'] !== false);
  }
  return divisible;
}

/** MP（アセット）の送金の行。 */
function assetItem(txid: string, time: number | null, pending: boolean, address: string, sent: readonly Send[], divisible: ReadonlyMap<string, boolean>): HistoryItem {
  const legs: HistoryLeg[] = [];
  let out = false;
  let inn = false;
  for (const s of sent) {
    const amount = divisible.get(s.asset) === false ? s.quantity.toString() : formatUnits(s.quantity);
    if (s.source === address) {
      out = true;
      legs.push({ counterparty: s.destination, asset: s.asset, amount });
    } else {
      inn = true;
      legs.push({ counterparty: s.source, asset: s.asset, amount });
    }
  }
  return { txid, time, pending, direction: out && !inn && legs.every((l) => l.counterparty === address) ? 'self' : out ? 'out' : 'in', kind: 'asset', legs };
}

/**
 * MONA の取引の行（MP の送金でない取引）。`inputs`: 入力ごとの元の出力のアドレス。`outs`: アドレスを持つ出力。`hasData`: データの出力（OP_RETURN・マルチシグ）がある。
 * 自分に関係する出力が無ければ（インデックスの都合で混ざった）null。
 */
function monaItem(txid: string, time: number | null, pending: boolean, address: string, inputs: readonly (readonly string[])[], outputs: readonly Output[], hasData: boolean): HistoryItem | null {
  const senders: string[] = [];
  let mine = false;
  for (const addrs of inputs) {
    if (addrs.includes(address)) mine = true;
    for (const a of addrs) if (!senders.includes(a)) senders.push(a);
  }
  if (hasData) return { txid, time, pending, direction: mine ? 'out' : 'in', kind: 'other', legs: [] };
  const outs = outputs.filter((o) => o.sat > 0n && o.addresses.length > 0);
  if (mine) {
    const toOthers = outs.filter((o) => o.addresses[0] !== address);
    if (toOthers.length === 0) {
      return { txid, time, pending, direction: 'self', kind: 'mona', legs: [{ counterparty: address, asset: 'MONA', amount: formatUnits(outs.reduce((n, o) => n + o.sat, 0n)) }] };
    }
    const byAddress = new Map<string, bigint>();
    for (const o of toOthers) byAddress.set(o.addresses[0]!, (byAddress.get(o.addresses[0]!) ?? 0n) + o.sat);
    return { txid, time, pending, direction: 'out', kind: 'mona', legs: [...byAddress].map(([counterparty, n]) => ({ counterparty, asset: 'MONA', amount: formatUnits(n) })) };
  }
  const received = outs.filter((o) => o.addresses[0] === address).reduce((n, o) => n + o.sat, 0n);
  if (received === 0n) return null;
  return { txid, time, pending, direction: 'in', kind: 'mona', legs: [{ counterparty: senders[0] ?? '', asset: 'MONA', amount: formatUnits(received) }] };
}

/**
 * esplora の経路。取引の一覧（新しい順・時刻・未承認）は esplora、アセットの送金は `get_sends`。
 * MP の送金は、アセットの行だけを出す（MONA の出力は、受取人への少額とおつり）。`known` にある保存済みの未承認は、esplora がまだデータの取引
 * としか見せない（アセットが分からない）ので、そのまま使う。esplora が使えなければ `EsploraError`（Counterblock の失敗はそのまま投げる）。
 * 注意: `enhanced_send`・MPMA で受け取ったアセットは、取引に自分宛ての出力が無い（宛先はデータの中）ので、esplora のアドレスの履歴に出ない。
 * そのため `get_sends` にあって esplora の一覧に無い取引も足し、ブロックの高さの新しい順（未承認が先頭）に並べて、`limit` 件に切る。
 */
async function loadViaEsplora(client: Client, esplora: Esplora, address: string, limit: number, known: readonly HistoryItem[]): Promise<HistoryItem[]> {
  const txs = await esplora.addressTxs(address, limit);
  // 台帳の API が止まっていれば、アセットの送金は無しとして MONA の取引だけを並べ、最後に `HistoryLedgerStopped` で返す
  let stopped = false;
  let sends: Map<string, Send[]>;
  try {
    sends = parseSends(await fetchSends(client, address, limit));
  } catch (e) {
    if (!isLedgerStopped(e)) throw e;
    stopped = true;
    sends = new Map();
  }
  // 未承認の MP の送金（API v2 の mempool のイベント。取れなければ無し）。承認済みの行が先にあれば、そちらを使う
  const pendingSends = stopped ? new Map<string, Send[]>() : await fetchPendingSends(client, address, sends);
  const result = await esploraItems(client, txs, sends, pendingSends, address, limit, known);
  if (stopped) throw new HistoryLedgerStopped(result);
  return result;
}

async function esploraItems(
  client: Client,
  txs: readonly EsploraTx[],
  sends: ReadonlyMap<string, Send[]>,
  pendingSends: ReadonlyMap<string, Send[]>,
  address: string,
  limit: number,
  known: readonly HistoryItem[],
): Promise<HistoryItem[]> {
  if (txs.length === 0 && sends.size === 0 && pendingSends.size === 0) return stillPending(client, known.filter((i) => i.pending));
  const inEsplora = new Set(txs.map((t) => t.txid));
  const extra = [...sends].filter(([txid]) => !inEsplora.has(txid));
  const divisible = await fetchDivisible(client, [...sends.values(), ...pendingSends.values()].flat().map((s) => s.asset));
  // 時刻の無い行（v1）だけ、ブロックの時刻を取る
  const blockTimes = await fetchBlockTimes(client, [...new Set(extra.flatMap(([, list]) => list.flatMap((s) => (s.block === null || s.time !== null ? [] : [s.block]))))]);
  const local = new Map(known.filter((i) => i.pending).map((i) => [i.txid, i]));
  const entries: { height: number; item: HistoryItem }[] = txs.flatMap((t) => {
    const height = t.height ?? Infinity; // 未承認は先頭
    const sent = sends.get(t.txid) ?? (t.pending ? pendingSends.get(t.txid) : undefined);
    if (sent !== undefined) return [{ height, item: assetItem(t.txid, t.time, t.pending, address, sent, divisible) }];
    const saved = t.pending ? local.get(t.txid) : undefined;
    if (saved !== undefined) return [{ height, item: saved }];
    const item = monaItem(t.txid, t.time, t.pending, address, t.inputs, t.outputs, t.hasData);
    return item === null ? [] : [{ height, item }];
  });
  for (const [txid, list] of extra) {
    const first = list.find((s) => s.block !== null);
    if (first === undefined || first.block === null) continue;
    entries.push({ height: first.block, item: assetItem(txid, first.time ?? blockTimes.get(first.block) ?? null, false, address, list, divisible) });
  }
  // esplora に出ない未承認の MP の送金（自分宛ての出力の無い enhanced_send・MPMA の受取など）は先頭に
  for (const [txid, list] of pendingSends) {
    if (!inEsplora.has(txid)) entries.push({ height: Infinity, item: assetItem(txid, null, true, address, list, divisible) });
  }
  const found = entries.sort((a, b) => b.height - a.height).slice(0, limit).map((e) => e.item); // sort は安定（同じ高さは esplora の順）
  // esplora に出ない保存済みの未承認（承認済みだけを返す esplora もある）は、まだ未承認なら先頭に残す
  const seen = new Set(found.map((i) => i.txid));
  return [...(await stillPending(client, known.filter((i) => i.pending && !seen.has(i.txid)))), ...found];
}

/**
 * 台帳の API が止まっていて（monapablock の v9 との照合）、アセットの送金を取れなかった。`items` は MONA の取引（esplora）だけの途中の結果で、
 * MP の取引はデータを持つ `other` として並ぶ。表示だけに使い、保存しない（台帳が戻れば、正しい行で取り直せる）。
 */
export class HistoryLedgerStopped extends Error {
  readonly items: HistoryItem[];
  constructor(items: HistoryItem[]) {
    super('history: ledger stopped');
    this.name = 'HistoryLedgerStopped';
    this.items = items;
  }
}

/** 未承認の MP の送金（`Send` の形。承認済みの `sends` にある取引は除く）。API v1・失敗は空。 */
async function fetchPendingSends(client: Client, address: string, confirmed: ReadonlyMap<string, readonly Send[]>): Promise<Map<string, Send[]>> {
  const pending = await loadPendingAssets(client, address);
  const out = new Map<string, Send[]>();
  if (pending === null) return out;
  for (const [txid, list] of pending.sends) {
    if (!confirmed.has(txid)) out.set(txid, list.map((p: PendingSend) => ({ ...p, block: null, time: null })));
  }
  return out;
}

/** 保存済みの未承認のうち、まだ未承認（`get_chain_txns_status` で承認数 0）のもの。確かめられなければ残さない。 */
async function stillPending(client: Client, items: readonly HistoryItem[]): Promise<HistoryItem[]> {
  if (items.length === 0) return [];
  try {
    const result: unknown = await client.cb('get_chain_txns_status', { txn_hashes: items.map((i) => i.txid) });
    const waiting = new Set(asArray(result).flatMap((r) => (isObject(r) && typeof r['tx_hash'] === 'string' && !(Number(r['confirmations']) > 0) ? [r['tx_hash']] : [])));
    return items.filter((i) => waiting.has(i.txid));
  } catch {
    return [];
  }
}

/**
 * 新しい順に、最大 `limit` 件の履歴。`known`（保存済みの履歴）にある承認済みの取引は、取り直さずにそのまま使う。
 * 取引の多いアドレスで重くならないよう、重い `search_raw_transactions`（全取引）は、時刻が要る取引（`known` に無い MONA だけの取引、
 * 保存済みの未承認）があるときだけ呼ぶ。新しい取引が無ければ、`get_chain_address_info` の 1 回で終わる。
 * `esplora` があれば esplora の経路（`loadViaEsplora`。`known` は保存済みの未承認の引き継ぎだけに使う）。
 * esplora の無い経路は API v1（`search_raw_transactions` など）だけで、API v2 のサーバーでは `{ error: 'history needs esplora' }`。
 * （`get_raw_transactions` は MP の取引だけで、MONA だけの取引を含まず、内部で多数の問い合わせをするので使わない。12 章 V16）
 */
export async function loadHistory(client: Client, address: string, limit = 20, known: readonly HistoryItem[] = [], esplora?: Esplora): Promise<HistoryItem[]> {
  if (esplora !== undefined) return loadViaEsplora(client, esplora, address, limit, known);
  if ((await client.apiVersion()) === 'v2') throw { error: 'history needs esplora' };
  const info = await client.cb('get_chain_address_info', { addresses: [address], with_uxtos: false, with_last_txn_hashes: limit });
  const last = isObject(asArray(info)[0]) ? (asArray(info)[0] as Json)['last_txns'] : [];
  const confirmedIds = asArray(last).filter((t): t is string => typeof t === 'string' && TXID.test(t)).slice(0, limit);
  if (confirmedIds.length === 0) return [];

  // 時刻まで分かっている承認済みの取引は取り直さない
  const done = new Map(known.filter((i) => !i.pending && i.time !== null).map((i) => [i.txid, i]));
  const newIds = confirmedIds.filter((t) => !done.has(t));
  const storedPending = known.filter((i) => i.pending);
  if (newIds.length === 0 && storedPending.length === 0) return confirmedIds.flatMap((t) => done.get(t) ?? []);

  const rows = await fetchSends(client, address, limit);
  const sends = parseSends(rows);

  // MONA だけの新しい取引、または保存済みの未承認があるときだけ、全取引から時刻と未承認を得る。
  // `last_txns` に無い未承認の取引（送金の直後）は、先頭（新しい方）に足す
  const needAll = storedPending.length > 0 || newIds.some((t) => !sends.has(t));
  const found = needAll ? await fetchAddressTxs(client, address) : { txs: new Map<string, Tx>(), unconfirmed: [] as string[], ok: true };
  const unconfirmedIds = new Set(found.unconfirmed);
  const freshIds = found.unconfirmed.filter((t) => !confirmedIds.includes(t)).reverse();
  const ids = [...freshIds, ...newIds];

  // 取引の中身は、MP の送金（`get_sends` の行で足りる）には要らない
  const bodies = ids.filter((t) => !sends.has(t));
  const txs = await fetchTxs(client, bodies, new Map(found.txs));
  const wanted = new Set<string>();
  for (const txid of bodies) for (const i of txs.get(txid)?.inputs ?? []) if (!txs.has(i.txid)) wanted.add(i.txid);
  const prev = await fetchTxs(client, [...wanted]);

  const sentIds = ids.filter((t) => sends.has(t));
  const [pendingIds, blockTimes] = await Promise.all([
    fetchPending(client),
    fetchBlockTimes(client, [...new Set(sentIds.flatMap((t) => (sends.get(t) ?? []).flatMap((s) => (s.block === null ? [] : [s.block]))))]),
  ]);
  const divisible = await fetchDivisible(client, sentIds.flatMap((t) => (sends.get(t) ?? []).map((s) => s.asset)));

  const items = new Map<string, HistoryItem>();
  for (const txid of ids) {
    const tx = txs.get(txid) ?? null;
    const pending = pendingIds.has(txid) || unconfirmedIds.has(txid);
    const sent = sends.get(txid);
    const block = sent?.find((s) => s.block !== null)?.block ?? null;
    const time = pending ? null : (block !== null ? blockTimes.get(block) : undefined) ?? tx?.time ?? null;
    if (sent !== undefined) {
      items.set(txid, assetItem(txid, time, pending, address, sent, divisible));
      continue;
    }
    if (tx === null) continue; // 中身が取れない取引は出さない
    const inputs = tx.inputs.map((i) => (txs.get(i.txid) ?? prev.get(i.txid))?.outputs[i.vout]?.addresses ?? []);
    const item = monaItem(txid, time, pending, address, inputs, tx.outputs.filter((o): o is Output => o !== undefined), tx.hasData);
    if (item !== null) items.set(txid, item);
  }
  // `get_chain_address_info` の順（新しい順）を保つ。未承認は先頭へ。（時刻が分からない取引があるので、時刻では並べ替えない）
  const all = [...freshIds, ...confirmedIds].flatMap((t) => items.get(t) ?? done.get(t) ?? []);
  // 全取引が取れなかったときは、保存済みの未承認を（確かめられないので）残す
  const kept = found.ok ? [] : storedPending.filter((p) => !all.some((a) => a.txid === p.txid));
  const result = [...kept, ...all];
  return [...result.filter((i) => i.pending), ...result.filter((i) => !i.pending)];
}

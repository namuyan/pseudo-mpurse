// アドレスの送受金履歴（ウォレットの「履歴」画面）。専用の API は無いので、次を組み合わせる:
//   1. esplora（`esplora.ts`。monapablock の `/esplora`）: MONA の取引の一覧（新しい順・時刻・入出力）。承認済みだけ（monapablock の仕様）
//   2. API v2 の `/addresses/<a>/sends`: MP（アセット）の送金。1 つの取引で複数送る（MPMA）ときは同じ txid の行が複数ある。行にブロックの時刻がある
//   3. counterblock 互換の `get_assets_info`（分割の可否）と `get_chain_txns_status`（保存済みの未承認が、まだ未承認か）
// 参照実装の拡張機能にはこの画面は無い。表示用の読み取りだけで、署名・検証には使わない（07 章の検証とは別）。
//
// 表示の方針:
// - MP の送金（`sends` にある取引）は、アセットの行だけを出す（MONA の出力は、受取人への少額と、おつり）。
// - MONA だけの取引は、自分の入力があれば「送金」（自分以外への出力の額）、なければ「受取」（自分への出力の額。相手は入力の元の送り主）。
// - MP・DAM の他の取引（OP_RETURN・マルチシグのデータを持つもの）は、額を出さず `other` にする（意味を取り違えないため）。

import type { Esplora, EsploraOutput } from './esplora.ts';
import type { Counterblock } from './counterblock.ts';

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
  /** 未承認と分かっているか。 */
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

/** 小数 8 桁の表示（`12.34000000`）。 */
export function formatUnits(quantity: bigint): string {
  const s = quantity.toString().padStart(9, '0');
  return `${s.slice(0, -8)}.${s.slice(-8)}`;
}

type Output = EsploraOutput;

type Client = Pick<Counterblock, 'cb' | 'v2'>;

interface Send {
  readonly source: string;
  readonly destination: string;
  readonly asset: string;
  readonly quantity: bigint;
  readonly block: number | null;
  readonly time: number | null;
}

/** そのアドレスが送った・受け取った MP の送金（新しい順に `limit` 件）。 */
function fetchSends(client: Client, address: string, limit: number): Promise<unknown> {
  return client.v2(`/addresses/${encodeURIComponent(address)}/sends`, { limit, verbose: true });
}

/** 送金の行を、txid ごとにまとめる（無効な送金は除く）。 */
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

/** 保存済みの未承認のうち、まだ未承認（承認数 0 で見つかる）のもの。取れなければ残さない（`mergeHistory` が捨てる）。 */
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
 * 新しい順に、最大 `limit` 件の履歴。取引の一覧（新しい順・時刻）は esplora、アセットの送金は API v2 の `sends`。
 * MP の送金は、アセットの行だけを出す（MONA の出力は、受取人への少額とおつり）。esplora が使えなければ `EsploraError`（API の失敗はそのまま投げる）。
 * `known` の保存済みの未承認（送金の直後に端末で足したもの）は、esplora に未承認として出ればそれを使い、出なければ（monapablock の esplora は
 * 承認済みだけを返す）まだ未承認かを確かめて、先頭に残す。
 * 注意: `enhanced_send`・MPMA で受け取ったアセットは、取引に自分宛ての出力が無い（宛先はデータの中）ので、esplora のアドレスの履歴に出ない。
 * そのため `sends` にあって esplora の一覧に無い取引も足し、ブロックの高さの新しい順に並べて、`limit` 件に切る。
 */
export async function loadHistory(client: Client, esplora: Esplora, address: string, limit = 20, known: readonly HistoryItem[] = []): Promise<HistoryItem[]> {
  const txs = await esplora.addressTxs(address, limit);
  const sends = parseSends(await fetchSends(client, address, limit));
  const inEsplora = new Set(txs.map((t) => t.txid));
  const extra = [...sends].filter(([txid]) => !inEsplora.has(txid));
  const divisible = await fetchDivisible(client, [...sends.values()].flat().map((s) => s.asset));
  const local = new Map(known.filter((i) => i.pending).map((i) => [i.txid, i]));
  const entries: { height: number; item: HistoryItem }[] = txs.flatMap((t) => {
    const height = t.height ?? Infinity; // 未承認は先頭
    const sent = sends.get(t.txid);
    if (sent !== undefined) return [{ height, item: assetItem(t.txid, t.time, t.pending, address, sent, divisible) }];
    // esplora が未承認を返すとき、保存済みの未承認（端末で足したアセットの送金）は、データの取引としか見えないので、そのまま使う
    const saved = t.pending ? local.get(t.txid) : undefined;
    if (saved !== undefined) return [{ height, item: saved }];
    const item = monaItem(t.txid, t.time, t.pending, address, t.inputs, t.outputs, t.hasData);
    return item === null ? [] : [{ height, item }];
  });
  for (const [txid, list] of extra) {
    const first = list.find((s) => s.block !== null);
    if (first === undefined || first.block === null) continue;
    entries.push({ height: first.block, item: assetItem(txid, first.time, false, address, list, divisible) });
  }
  const found = entries.sort((a, b) => b.height - a.height).slice(0, limit).map((e) => e.item); // sort は安定（同じ高さは esplora の順）
  const seen = new Set(found.map((i) => i.txid));
  const pending = await stillPending(client, known.filter((i) => i.pending && !seen.has(i.txid)));
  return [...pending, ...found];
}

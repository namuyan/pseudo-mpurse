// アドレスの送受金履歴（ウォレットの「履歴」画面）。専用の API は無いので、counterblock・counterparty の次の呼び出しを組み合わせる:
//   1. `get_chain_address_info`（`with_last_txn_hashes`）: 新しい順の txid
//   2. `getrawtransaction_batch`（verbose）: 取引の中身（出力のアドレス・額、ブロックの時刻）と、入力の元の取引
//   3. `get_sends`: MP（アセット）の送金。1 つの取引で複数送る（MPMA）ときは同じ txid の行が複数ある
// 参照実装の拡張機能にはこの画面は無い。表示用の読み取りだけで、署名・検証には使わない（07 章の検証とは別）。
//
// 表示の方針:
// - MP の送金（`get_sends` にある取引）は、アセットの行だけを出す（MONA の出力は、受取人への少額と、おつり）。
// - MONA だけの取引は、自分の入力があれば「送金」（自分以外への出力の額）、なければ「受取」（自分への出力の額。相手は入力の元の送り主）。
// - MP・DAM の他の取引（OP_RETURN・マルチシグのデータを持つもの）は、額を出さず `other` にする（意味を取り違えないため）。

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
  /** ブロックの時刻（UNIX 秒）。未承認は null。 */
  readonly time: number | null;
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
  readonly type: string;
}

interface Tx {
  readonly time: number | null;
  readonly inputs: readonly { txid: string; vout: number }[];
  readonly outputs: readonly (Output | undefined)[]; // vout の n で引く
  readonly hasData: boolean; // OP_RETURN・マルチシグ（MP・DAM などのデータ）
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
    outputs[o['n']] = { addresses: asArray(spk['addresses']).filter((a): a is string => typeof a === 'string'), sat: sat(o['value']), type };
  }
  const inputs = asArray(v['vin']).flatMap((i) => (isObject(i) && typeof i['txid'] === 'string' && typeof i['vout'] === 'number' ? [{ txid: i['txid'], vout: i['vout'] }] : []));
  const time = typeof v['blocktime'] === 'number' ? v['blocktime'] : null;
  return { time, inputs, outputs, hasData };
}

type Client = Pick<Counterblock, 'cb' | 'cp'>;

/** 取引（verbose）をまとめて取る。取れなかったものは含めない。 */
async function fetchTxs(client: Client, txids: readonly string[]): Promise<Map<string, Tx>> {
  const out = new Map<string, Tx>();
  for (let i = 0; i < txids.length; i += BATCH) {
    const result = await client.cp('getrawtransaction_batch', { txhash_list: txids.slice(i, i + BATCH), verbose: true });
    if (!isObject(result)) continue;
    for (const [txid, v] of Object.entries(result)) {
      const tx = parseTx(v);
      if (tx !== null) out.set(txid, tx);
    }
  }
  return out;
}

interface Send {
  readonly source: string;
  readonly destination: string;
  readonly asset: string;
  readonly quantity: bigint;
}

/** 新しい順に、最大 `limit` 件の履歴。呼び出しは 4〜5 回（counterblock の速度制限があるので、増やさない）。 */
export async function loadHistory(client: Client, address: string, limit = 20): Promise<HistoryItem[]> {
  const info = await client.cb('get_chain_address_info', { addresses: [address], with_uxtos: false, with_last_txn_hashes: limit });
  const last = isObject(asArray(info)[0]) ? (asArray(info)[0] as Json)['last_txns'] : [];
  const txids = asArray(last).filter((t): t is string => typeof t === 'string' && TXID.test(t)).slice(0, limit);
  if (txids.length === 0) return [];

  const txs = await fetchTxs(client, txids);
  const wanted = new Set<string>();
  for (const tx of txs.values()) for (const i of tx.inputs) if (!txs.has(i.txid)) wanted.add(i.txid);
  const prev = await fetchTxs(client, [...wanted]);

  const rows = await client.cp('get_sends', {
    filters: [{ field: 'source', op: '==', value: address }, { field: 'destination', op: '==', value: address }],
    filterop: 'or',
    order_by: 'block_index',
    order_dir: 'desc',
    limit,
  });
  const sends = new Map<string, Send[]>();
  for (const r of asArray(rows)) {
    if (!isObject(r) || typeof r['tx_hash'] !== 'string' || r['status'] !== 'valid') continue;
    const quantity = typeof r['quantity'] === 'number' && Number.isSafeInteger(r['quantity']) ? BigInt(r['quantity']) : null;
    if (quantity === null || typeof r['source'] !== 'string' || typeof r['destination'] !== 'string' || typeof r['asset'] !== 'string') continue;
    const list = sends.get(r['tx_hash']) ?? [];
    list.push({ source: r['source'], destination: r['destination'], asset: r['asset'], quantity });
    sends.set(r['tx_hash'], list);
  }
  const divisible = new Map<string, boolean>();
  const assets = [...new Set([...sends.values()].flat().map((s) => s.asset))];
  if (assets.length > 0) {
    const list = await client.cb('get_assets_info', { assetsList: assets });
    for (const a of asArray(list)) if (isObject(a) && typeof a['asset'] === 'string') divisible.set(a['asset'], a['divisible'] !== false);
  }

  const items: HistoryItem[] = [];
  for (const txid of txids) {
    const tx = txs.get(txid) ?? null;
    const time = tx?.time ?? null;
    const sent = sends.get(txid);
    if (sent !== undefined) {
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
      items.push({ txid, time, direction: out && !inn && legs.every((l) => l.counterparty === address) ? 'self' : out ? 'out' : 'in', kind: 'asset', legs });
      continue;
    }
    if (tx === null) continue; // 中身が取れない取引は出さない
    // 自分の入力があるか、入力の元の送り主
    const senders: string[] = [];
    let mine = false;
    for (const i of tx.inputs) {
      const addrs = (txs.get(i.txid) ?? prev.get(i.txid))?.outputs[i.vout]?.addresses ?? [];
      if (addrs.includes(address)) mine = true;
      for (const a of addrs) if (!senders.includes(a)) senders.push(a);
    }
    if (tx.hasData) {
      items.push({ txid, time, direction: mine ? 'out' : 'in', kind: 'other', legs: [] });
      continue;
    }
    const outs = tx.outputs.filter((o): o is Output => o !== undefined && o.sat > 0n && o.addresses.length > 0);
    if (mine) {
      const toOthers = outs.filter((o) => o.addresses[0] !== address);
      if (toOthers.length === 0) {
        items.push({ txid, time, direction: 'self', kind: 'mona', legs: [{ counterparty: address, asset: 'MONA', amount: formatUnits(outs.reduce((n, o) => n + o.sat, 0n)) }] });
      } else {
        const byAddress = new Map<string, bigint>();
        for (const o of toOthers) byAddress.set(o.addresses[0]!, (byAddress.get(o.addresses[0]!) ?? 0n) + o.sat);
        items.push({ txid, time, direction: 'out', kind: 'mona', legs: [...byAddress].map(([counterparty, n]) => ({ counterparty, asset: 'MONA', amount: formatUnits(n) })) });
      }
    } else {
      const received = outs.filter((o) => o.addresses[0] === address).reduce((n, o) => n + o.sat, 0n);
      if (received === 0n) continue; // 自分に関係する出力が無い（インデックスの都合で混ざった）
      items.push({ txid, time, direction: 'in', kind: 'mona', legs: [{ counterparty: senders[0] ?? '', asset: 'MONA', amount: formatUnits(received) }] });
    }
  }
  // 新しい順（未承認が先頭）。時刻が同じ（同じブロック）のものは、元の順を保つ。
  return items.map((item, i) => ({ item, i })).sort((a, b) => (b.item.time ?? Infinity) - (a.item.time ?? Infinity) || a.i - b.i).map((x) => x.item);
}

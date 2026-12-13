// 未承認（mempool）の Monaparty の取引の読み取り。表示だけに使う（署名・検証・送れる額の判断には使わない）。
//
// API v2（monapablock / counterparty-core 11.x）の `/v2/addresses/mempool?addresses=<a>` は、mempool の取引を仮に解析したときの
// イベントを返す（counterparty-core の `parse_mempool_transactions`。承認済みの台帳には入っていない）。使うのは:
//   - CREDIT・DEBIT（`params.address`・`asset`・`quantity`）: アセットごとの未承認の増減（残高の画面）
//   - SEND・ENHANCED_SEND・MPMA_SEND（`source`・`destination`・`asset`・`quantity`・`status`）: 未承認の送金（履歴の画面）
// `addresses` は部分一致で探すので、`params.address`・`source`・`destination` が完全に一致するものだけを使う。UTXO に付いた残高
// （`address` が null で `utxo` がある）は数えない。API v1（旧来の counterblock）は対象外（null）。
//
// 注意: Monaparty の台帳は、ブロックに入って初めて変わる。未承認の増加分は、承認されるまで送れない（画面で分けて示す）。
// 未承認の取引は、取り込まれずに消えることがある。保存しない（毎回取り直す）。

import type { Counterblock } from './counterblock.ts';

type Client = Pick<Counterblock, 'apiVersion' | 'v2All' | 'cb'>;

/** 未承認の送金の 1 件（履歴の行の材料）。 */
export interface PendingSend {
  readonly source: string;
  readonly destination: string;
  readonly asset: string;
  readonly quantity: bigint;
}

export interface PendingAssets {
  /** アセットごとの未承認の増減（最小単位。マイナスあり。0 になったものは入れない）。XMP を含む。 */
  readonly deltas: ReadonlyMap<string, bigint>;
  /** 未承認の有効な送金（txid ごと）。 */
  readonly sends: ReadonlyMap<string, readonly PendingSend[]>;
  /** アセットが分割可能か（イベントの `asset_info` から。無いものは入らない）。 */
  readonly divisible: ReadonlyMap<string, boolean>;
}

const SEND_EVENTS = new Set(['SEND', 'ENHANCED_SEND', 'MPMA_SEND']);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function quantityOf(v: unknown): bigint | null {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  if (typeof v === 'string' && /^\d{1,20}$/u.test(v)) return BigInt(v);
  return null;
}

/** mempool のイベントの一覧を、未承認の増減と送金にまとめる（純関数。テスト用に公開）。 */
export function summarizeMempool(address: string, events: readonly unknown[]): PendingAssets {
  const deltas = new Map<string, bigint>();
  const sends = new Map<string, PendingSend[]>();
  const divisible = new Map<string, boolean>();
  for (const e of events) {
    if (!isObject(e) || !isObject(e['params']) || typeof e['tx_hash'] !== 'string') continue;
    const p = e['params'];
    const asset = p['asset'];
    const quantity = quantityOf(p['quantity']);
    if (typeof asset !== 'string' || quantity === null) continue;
    if (isObject(p['asset_info']) && typeof p['asset_info']['divisible'] === 'boolean') divisible.set(asset, p['asset_info']['divisible']);
    const event = e['event'];
    if ((event === 'CREDIT' || event === 'DEBIT') && p['address'] === address) {
      const next = (deltas.get(asset) ?? 0n) + (event === 'CREDIT' ? quantity : -quantity);
      if (next === 0n) deltas.delete(asset);
      else deltas.set(asset, next);
    } else if (typeof event === 'string' && SEND_EVENTS.has(event) && p['status'] === 'valid') {
      const source = p['source'];
      const destination = p['destination'];
      if (typeof source !== 'string' || typeof destination !== 'string') continue;
      if (source !== address && destination !== address) continue;
      const list = sends.get(e['tx_hash']) ?? [];
      list.push({ source, destination, asset, quantity });
      sends.set(e['tx_hash'], list);
    }
  }
  return { deltas, sends, divisible };
}

/**
 * そのアドレスの未承認の Monaparty の増減と送金。API v1 なら null（取れない）。取得に失敗しても null（表示を止めない）。
 * `asset_info` の無いアセットの分割可否は `get_assets_info` で補う（取れなければ分割可能として扱う）。
 */
export async function loadPendingAssets(client: Client, address: string): Promise<PendingAssets | null> {
  try {
    if ((await client.apiVersion()) !== 'v2') return null;
    const events = await client.v2All('/addresses/mempool', { addresses: address, verbose: true });
    const summary = summarizeMempool(address, events);
    const names = new Set([...summary.deltas.keys(), ...[...summary.sends.values()].flat().map((s) => s.asset)]);
    const missing = [...names].filter((a) => a !== 'XMP' && !summary.divisible.has(a));
    const divisible = new Map(summary.divisible);
    divisible.set('XMP', true);
    if (missing.length > 0) {
      try {
        const list: unknown = await client.cb('get_assets_info', { assetsList: missing });
        for (const a of Array.isArray(list) ? list : []) {
          if (isObject(a) && typeof a['asset'] === 'string') divisible.set(a['asset'], a['divisible'] !== false);
        }
      } catch {
        // 分割可能として扱う
      }
    }
    return { ...summary, divisible };
  } catch {
    return null;
  }
}

/** 未承認の増減の表示（`+1.5`・`-3`。分割可能なら小数 8 桁、そうでなければ整数）。 */
export function formatDelta(quantity: bigint, divisible: boolean): string {
  const sign = quantity < 0n ? '-' : '+';
  const abs = quantity < 0n ? -quantity : quantity;
  if (!divisible) return `${sign}${abs}`;
  const s = abs.toString().padStart(9, '0');
  return `${sign}${s.slice(0, -8)}.${s.slice(-8)}`;
}

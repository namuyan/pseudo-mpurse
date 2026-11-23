// 履歴の保存（アプリの文脈だけ。ブラウザでは使わない）。毎回 API から取ると負荷がかかるので、取った履歴をストレージに残し、
// 更新ボタンで新しいものだけ取り込む。ネットワークとアドレスごとに別の項目。読み取り用の公開情報だけで、秘密は含まない。
// 壊れた値・形の違う値は捨てる（履歴は取り直せる）。

import type { HistoryItem } from '@pseudo-mpurse/core';
import type { NetworkName } from '@pseudo-mpurse/core';
import type { KeyValue } from './settings.ts';

/** 1 つのアドレスで保存する最大件数。 */
export const HISTORY_MAX = 100;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function parseItem(v: unknown): HistoryItem | null {
  if (!isObject(v)) return null;
  const { txid, time, pending, direction, kind, legs } = v;
  if (typeof txid !== 'string' || !/^[0-9a-f]{64}$/u.test(txid)) return null;
  if (time !== null && typeof time !== 'number') return null;
  if (typeof pending !== 'boolean') return null;
  if (direction !== 'in' && direction !== 'out' && direction !== 'self') return null;
  if (kind !== 'mona' && kind !== 'asset' && kind !== 'other') return null;
  if (!Array.isArray(legs)) return null;
  const parsed = legs.map((l) => (isObject(l) && typeof l['counterparty'] === 'string' && typeof l['asset'] === 'string' && typeof l['amount'] === 'string' ? { counterparty: l['counterparty'], asset: l['asset'], amount: l['amount'] } : null));
  if (parsed.includes(null)) return null;
  return { txid, time, pending, direction, kind, legs: parsed as HistoryItem['legs'] };
}

/**
 * 新しく取った履歴（新しい順）に、保存済みの履歴を足す。同じ txid は新しい方を使う。
 * 保存済みの未承認は、新しい履歴に無ければ（取り消された・流れた）捨てる。承認済みは、古いものとして残す。
 */
export function mergeHistory(fresh: readonly HistoryItem[], stored: readonly HistoryItem[], max = HISTORY_MAX): HistoryItem[] {
  const seen = new Set(fresh.map((i) => i.txid));
  const older = stored.filter((i) => !seen.has(i.txid) && !i.pending);
  return [...fresh, ...older].slice(0, max);
}

export class HistoryStore {
  private readonly kv: KeyValue;
  constructor(kv: KeyValue) {
    this.kv = kv;
  }

  private key(network: NetworkName, address: string): string {
    return `pseudo-mpurse/history-${network}-${address}`;
  }

  /** 保存済みの履歴。無い・壊れているときは null。 */
  load(network: NetworkName, address: string): HistoryItem[] | null {
    const raw = this.kv.get(this.key(network, address));
    if (raw === null) return null;
    try {
      const list: unknown = JSON.parse(raw);
      if (!Array.isArray(list)) return null;
      return list.flatMap((v) => {
        const item = parseItem(v);
        return item === null ? [] : [item];
      });
    } catch {
      return null;
    }
  }

  save(network: NetworkName, address: string, items: readonly HistoryItem[]): void {
    this.kv.set(this.key(network, address), JSON.stringify(items.slice(0, HISTORY_MAX)));
  }

  /**
   * 送金の直後に、未承認の 1 件を先頭へ足す。履歴を保存していないとき（一度も開いていない）は足さない。
   * 足すと保存が「ある」扱いになり、最初の取得（開いたとき）が行われなくなるため。その場合は最初の取得で API から出る。
   */
  addPending(network: NetworkName, address: string, item: HistoryItem): void {
    const saved = this.load(network, address);
    if (saved === null) return;
    this.save(network, address, [item, ...saved.filter((i) => i.txid !== item.txid)]);
  }
}

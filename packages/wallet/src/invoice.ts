// 受け取りの請求書（QR）: `monacoin:<アドレス>?amount=<数量>&asset=<アセット>`。
// 既定ではアドレスだけ。利用者がアセット・数量を指定したときだけ、BIP21 の形に属性を足す。
// `amount` はアセットの数量（`asset` が無い・`MONA` のときは MONA の数量。BIP21 と同じ）。
// 直前の 1 件だけを、ネットワークごとに保存する（「以前の請求書を復元する」）。秘密は含まない。

import { toDecimal, type NetworkName } from '@pseudo-mpurse/core';
import type { KeyValue } from './settings.ts';

export interface Invoice {
  /** アセット名（サブアセットは `PARENT.child`）。空文字・`MONA` は Mona。 */
  readonly asset: string;
  /** 数量（表示単位）。空文字は指定なし。 */
  readonly amount: string;
}

const AMOUNT = /^(?:\d+(?:\.\d{1,8})?|\.\d{1,8})$/u;
// 名前付き（B〜Z で始まる英大文字 4〜12 字）・数値（A + 17〜20 桁）・XMP。サブアセットは `.` の後に英数字と `.-_@!`
const ASSET = /^(?:XMP|[B-Z][A-Z]{3,11}|A\d{17,20})(?:\.[a-zA-Z0-9.\-_@!]+)?$/u;

/** アセット名として使える形か（Mona は含まない。存在するかは見ない）。 */
export function isAssetName(name: string): boolean {
  return name !== 'MONA' && name.length <= 250 && ASSET.test(name) && !name.includes('..') && !name.endsWith('.');
}

/** 正の数量（小数 8 桁まで）か。 */
export function isAmount(amount: string): boolean {
  if (!AMOUNT.test(amount)) return false;
  const d = toDecimal(amount);
  return d !== null && d.n > 0n;
}

const isMona = (asset: string): boolean => asset === '' || asset.toUpperCase() === 'MONA';

/** 入力を整える（前後の空白。Mona は空文字に）。 */
export function normalizeInvoice(inv: Invoice): Invoice {
  const asset = inv.asset.trim();
  return { asset: isMona(asset) ? '' : asset, amount: inv.amount.trim() };
}

/** 入力の問題。無ければ null。 */
export function invoiceProblem(inv: Invoice): 'asset' | 'amount' | null {
  const n = normalizeInvoice(inv);
  if (n.asset !== '' && !isAssetName(n.asset)) return 'asset';
  if (n.amount !== '' && !isAmount(n.amount)) return 'amount';
  return null;
}

/** QR にする文字列。指定が無ければアドレスだけ。 */
export function invoiceUri(address: string, inv: Invoice): string {
  const n = normalizeInvoice(inv);
  const params: string[] = [];
  if (n.amount !== '') params.push(`amount=${n.amount}`);
  if (n.asset !== '') params.push(`asset=${encodeURIComponent(n.asset)}`);
  return params.length === 0 ? address : `monacoin:${address}?${params.join('&')}`;
}

/** 直前の請求書（ネットワークごとに 1 件）。壊れた値は読まない。 */
export class InvoiceStore {
  private readonly kv: KeyValue;
  constructor(kv: KeyValue) {
    this.kv = kv;
  }
  private key(network: NetworkName): string {
    return `pseudo-mpurse/invoice-${network}`;
  }
  load(network: NetworkName): Invoice | null {
    try {
      const v: unknown = JSON.parse(this.kv.get(this.key(network)) ?? 'null');
      if (typeof v !== 'object' || v === null) return null;
      const { asset, amount } = v as Record<string, unknown>;
      if (typeof asset !== 'string' || typeof amount !== 'string') return null;
      const inv = { asset, amount };
      return invoiceProblem(inv) === null ? normalizeInvoice(inv) : null;
    } catch {
      return null;
    }
  }
  save(network: NetworkName, inv: Invoice): void {
    this.kv.set(this.key(network), JSON.stringify(normalizeInvoice(inv)));
  }
}

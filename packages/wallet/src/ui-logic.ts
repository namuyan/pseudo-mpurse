// 画面の判断ロジック（純関数）。描画から切り離して、Node の `node --test` で試験する。

import { checkPassword, decodeAddress, SATOSHI, toBigInt, toDecimal, type NetworkName, type PasswordProblem } from '@pseudo-mpurse/core';
import type { MessageKey } from './i18n.ts';

// ---- シードフレーズの控えの確認（08 章 1「バックアップ確認」）

/** 0〜n-1 から、重ならない `count` 個の位置を選ぶ（昇順）。`random(max)` は 0〜max-1 の整数。 */
export function pickPositions(n: number, count: number, random: (max: number) => number): number[] {
  if (!Number.isInteger(n) || n < count || count < 1) throw new Error('ui: invalid positions');
  const pool = Array.from({ length: n }, (_, i) => i);
  const picked: number[] = [];
  for (let i = 0; i < count; i++) picked.push(pool.splice(random(pool.length), 1)[0]!);
  return picked.sort((a, b) => a - b);
}

/** 入力した単語が合っているか（大文字小文字・前後の空白・合成の違いを無視する）。 */
export const wordMatches = (expected: string, input: string): boolean =>
  expected.normalize('NFKD').toLowerCase() === input.normalize('NFKD').trim().toLowerCase();

// ---- パスワード

export interface PasswordState {
  readonly ok: boolean;
  readonly problems: readonly PasswordProblem[];
  /** 確認入力が空でなく、一致しない。 */
  readonly mismatch: boolean;
}

export function passwordState(password: string, confirm: string): PasswordState {
  const c = checkPassword(password);
  const mismatch = confirm !== '' && confirm !== password;
  return { ok: c.ok && confirm === password, problems: c.problems, mismatch };
}

// ---- 金額・アドレスの表示

/** アドレスを、先頭 6 文字・中間・末尾 6 文字に分ける（先頭と末尾を強調表示する。08 章 4）。短いときは中間が空。 */
export function splitAddress(address: string): { head: string; middle: string; tail: string } {
  if (address.length <= 12) return { head: address, middle: '', tail: '' };
  return { head: address.slice(0, 6), middle: address.slice(6, -6), tail: address.slice(-6) };
}

/** MONA の数量（文字列・数値）を satoshi（BigInt）にする。数でない・負・小数 9 桁以上は null。0 は 0n。 */
export function monaToSat(value: unknown): bigint | null {
  const d = toDecimal(value);
  if (d === null) return null;
  const sat = toBigInt({ n: d.n * BigInt(SATOSHI), scale: d.scale });
  return sat !== null && sat >= 0n ? sat : null;
}

/** satoshi を「整数部.8 桁」の文字列にする。 */
export function satToMona(sat: bigint): string {
  const neg = sat < 0n;
  const abs = neg ? -sat : sat;
  const s = BigInt(SATOSHI);
  return `${neg ? '-' : ''}${abs / s}.${String(abs % s).padStart(8, '0')}`;
}

/** 送金後に残る MONA（残高 - 手数料 - 送る MONA）。計算できない・足りないときは null。 */
export function remainingMona(balance: unknown, feeSat: number, sentMona: unknown): string | null {
  const b = monaToSat(balance);
  const sent = sentMona === 0 ? 0n : monaToSat(sentMona);
  if (b === null || sent === null || !Number.isSafeInteger(feeSat) || feeSat < 0) return null;
  const rest = b - BigInt(feeSat) - sent;
  return rest < 0n ? null : satToMona(rest);
}

// ---- 送金フォーム

export type MemoType = 'no' | 'hex' | 'plain';

export interface SendForm {
  readonly to: string;
  readonly asset: string;
  readonly amount: string;
  readonly memoType: MemoType;
  readonly memoValue: string;
  readonly feeRate: string;
}

/** 入力の誤り（無ければ null）。細かい検査（数量の桁・サーバーの残高）は、`sendAsset` とサーバーが行う。 */
export function sendFormProblem(form: SendForm, network: NetworkName): MessageKey | null {
  const to = decodeAddress(form.to.trim());
  if (!to || to.network !== network) return 'error.invalidAddress';
  if (form.asset.trim() === '') return 'error.invalidAmount';
  const amount = toDecimal(form.amount);
  if (amount === null || amount.n <= 0n) return 'error.invalidAmount';
  if (form.memoType === 'hex' && !/^(?:[0-9a-fA-F]{2})*$/u.test(form.memoValue)) return 'error.invalidMemo';
  const fee = toDecimal(form.feeRate);
  if (fee === null || fee.n <= 0n) return 'error.invalidFee';
  return null;
}

export interface AssetBalance {
  readonly asset: string;
  readonly quantity: string;
}

const isZeroQuantity = (q: string): boolean => /^0*\.?0*$/u.test(q.trim());

/** 送れるアセットの一覧。XMP を先頭に置き（残高があるとき）、数量が 0 のものと MONA は除く。同じ名前は 1 つにする。 */
export function assetList(xmp: string, assets: readonly AssetBalance[]): AssetBalance[] {
  const out: AssetBalance[] = [];
  const seen = new Set<string>();
  const add = (a: AssetBalance): void => {
    if (a.asset === 'MONA' || seen.has(a.asset) || isZeroQuantity(a.quantity)) return;
    seen.add(a.asset);
    out.push(a);
  };
  const listed = assets.find((a) => a.asset === 'XMP');
  add(listed ?? { asset: 'XMP', quantity: xmp });
  for (const a of assets) add(a);
  return out;
}

/** 手数料率の既定（watoshi/byte。05 章）。 */
export const DEFAULT_FEE_RATE = '101';

// ---- 貼り付け・クリップボード

/** 貼り付けた文字列から、空白・改行を取り除く（Base58 の 1 本の文字列。折り返し・前後の空白を許す）。 */
export const cleanPasted = (text: string): string => text.replace(/\s+/gu, '');

/** 秘密鍵・シードを含みうる入力は、ログや URL に出さない（hash には画面名だけ。routes.ts）。ここでは文字列の長さの上限だけ確かめる。 */
export const MAX_PASTE_LENGTH = 1 << 16;

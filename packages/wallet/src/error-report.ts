// エラーの相談の案内（09 章 5.1）。**どこにも送らない。** 利用者が画面で中身を見て、自分でコピーして運営者に相談する。
// 文字列に入れるのは、決めた項目だけ（版・文脈・ネットワーク・画面・日時・エラーの文言・ブラウザ）。
// 入力値・残高・要求元のサイトは入れない。エラーの文言は、長い英数字の並び（鍵・取引の hex・アドレスなど）を伏せて、短く切る。

import type { ErrorText } from './errors.ts';

/** 相談の案内を出すエラー（利用者の操作では直せない、想定外のもの）。 */
const ASK_ADMIN: ReadonlySet<string> = new Set(['error.unknown', 'error.badResponse', 'error.suspiciousTx']);

export const needsHelp = (e: ErrorText): boolean => ASK_ADMIN.has(e.key);

const MAX_MESSAGE = 300;

/**
 * エラーの文言を、相談に貼ってよい形にする。
 * 25 文字以上の英数字の並び（WIF・秘密鍵・取引の hex・転送の文字列・アドレス）は `[…]` に置き換える。
 * アドレスも伏せるのは、公開の場（GitHub）に貼られたとき、相談した人とアドレスが結び付かないようにするため。
 * 改行・制御文字は空白にし、長ければ切る。
 */
export function sanitizeMessage(message: string): string {
  const masked = message.replace(/[0-9A-Za-z]{25,}/gu, '[…]').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  return masked.length > MAX_MESSAGE ? `${masked.slice(0, MAX_MESSAGE)}…` : masked;
}

export interface ReportInfo {
  readonly version: string;
  readonly context: string;
  readonly network: string;
  /** 画面の名前（hash の先頭の英字だけを使う）。 */
  readonly hash: string;
  readonly time: Date;
  readonly userAgent: string;
}

/** エラーの種類と文言（翻訳の前のキーと、生の文言）。 */
export function errorSummary(e: ErrorText): string {
  const raw = e.params?.['message'];
  return raw === undefined ? e.key : `${e.key}: ${sanitizeMessage(raw)}`;
}

/** 相談に貼る文字列。 */
export function buildReport(summary: string, info: ReportInfo): string {
  const screen = /^#\/?([a-z-]*)/u.exec(info.hash)?.[1] || '-';
  return [
    `monakeys ${info.version}`,
    `context: ${info.context} / network: ${info.network} / screen: ${screen}`,
    `time: ${info.time.toISOString()}`,
    `error: ${summary}`,
    `browser: ${sanitizeMessage(info.userAgent)}`,
  ].join('\n');
}

/** 捕まえなかった例外（`error`・`unhandledrejection`）の文言。 */
export function uncaughtSummary(reason: unknown): string {
  if (reason instanceof Error) return `uncaught: ${sanitizeMessage(`${reason.name}: ${reason.message}`)}`;
  return `uncaught: ${sanitizeMessage(String(reason))}`;
}

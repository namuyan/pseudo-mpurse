// 文言の取り出し（ja / en）。キーは `i18n/ja.ts` が正で、`en.ts` は同じキーを持つこと（型で確かめる）。
// 埋め込みは `{{name}}`（mpurse-mobile と同じ形）。

import { en } from './i18n/en.ts';
import { ja } from './i18n/ja.ts';
import type { ErrorText } from './errors.ts';

export type Lang = 'ja' | 'en';
export type MessageKey = keyof typeof ja;

const DICT: Record<Lang, Readonly<Record<MessageKey, string>>> = { ja, en };

export const isLang = (v: unknown): v is Lang => v === 'ja' || v === 'en';

/** ブラウザの言語設定から既定の言語を選ぶ（日本語以外は英語）。 */
export const detectLang = (languages: readonly string[]): Lang => (languages[0]?.toLowerCase().startsWith('ja') ? 'ja' : 'en');

export function format(template: string, params: Readonly<Record<string, string>> = {}): string {
  return template.replace(/\{\{(\w+)\}\}/gu, (_, name: string) => params[name] ?? '');
}

export type Translate = (key: MessageKey, params?: Readonly<Record<string, string>>) => string;

export const translator = (lang: Lang): Translate => (key, params) => format(DICT[lang][key], params);

/** `describeError` の結果を文言にする。未知のキーは `error.unknown`。 */
export function errorMessage(t: Translate, e: ErrorText): string {
  return t((e.key in ja ? e.key : 'error.unknown') as MessageKey, e.params);
}

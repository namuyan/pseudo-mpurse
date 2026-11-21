// シードフレーズの種類・言語・検証（06 章 1・2）。UI（生成・復元）が使う純関数。
//
// BIP39 の単語表は `@scure/bip39` の標準のものを使う（表を手で書かない。Q28）。復元では言語を指定させず、
// すべての言語で検証して、最初に合うものを使う（BIP39 の単語表は言語どうしで重ならないものが多いが、
// 重なる語は、最後の検証値で区別される）。

import { validateMnemonic } from '@scure/bip39';
import { wordlist as chineseSimplified } from '@scure/bip39/wordlists/simplified-chinese.js';
import { wordlist as chineseTraditional } from '@scure/bip39/wordlists/traditional-chinese.js';
import { wordlist as czech } from '@scure/bip39/wordlists/czech.js';
import { wordlist as english } from '@scure/bip39/wordlists/english.js';
import { wordlist as french } from '@scure/bip39/wordlists/french.js';
import { wordlist as italian } from '@scure/bip39/wordlists/italian.js';
import { wordlist as japanese } from '@scure/bip39/wordlists/japanese.js';
import { wordlist as korean } from '@scure/bip39/wordlists/korean.js';
import { wordlist as portuguese } from '@scure/bip39/wordlists/portuguese.js';
import { wordlist as spanish } from '@scure/bip39/wordlists/spanish.js';
import { isValidElectrum1, electrum1Seed, splitElectrum1 } from './electrum1.ts';
import { accountKey, bip39Seed, parsePath } from './hd.ts';

export type SeedVersion = 'Bip39' | 'Electrum1';

export const BIP39_WORDLISTS = {
  english,
  japanese,
  spanish,
  french,
  italian,
  portuguese,
  czech,
  korean,
  'chinese-simplified': chineseSimplified,
  'chinese-traditional': chineseTraditional,
} as const satisfies Record<string, string[]>;

export type Bip39Language = keyof typeof BIP39_WORDLISTS;

/** Vault の `hdkey` のうち、鍵の導出に必要なもの。 */
export interface SeedSpec {
  readonly seedVersion: SeedVersion;
  readonly mnemonic: string;
  /** 末尾の `/` までの基本パス（`m/44'/22'/0'/0/`）。アカウントの index を後ろに付ける。 */
  readonly basePath: string;
}

/** 空白を 1 つにそろえ、前後を削る（貼り付け・入力方法による違いを吸収する）。 */
export const normalizeMnemonic = (mnemonic: string): string => mnemonic.normalize('NFKD').trim().split(/\s+/u).join(' ');

/** 基本パスの形（`m/…/` で終わり、各段が数字（硬化は `'`））。 */
export function isValidBasePath(path: string): boolean {
  if (!path.endsWith('/')) return false;
  try {
    parsePath(`${path}0`);
    return true;
  } catch {
    return false;
  }
}

/** BIP39 の言語を判定する（合うものが無ければ null）。 */
export function detectBip39Language(mnemonic: string): Bip39Language | null {
  const m = normalizeMnemonic(mnemonic);
  for (const [name, list] of Object.entries(BIP39_WORDLISTS)) {
    if (validateMnemonic(m, list)) return name as Bip39Language;
  }
  return null;
}

export type SeedProblem = 'mnemonic' | 'path';

/** 復元の入力を検証する。問題が無ければ null。 */
export function seedProblem(spec: SeedSpec): SeedProblem | null {
  if (!isValidBasePath(spec.basePath)) return 'path';
  const ok = spec.seedVersion === 'Electrum1' ? isValidElectrum1(spec.mnemonic) : detectBip39Language(spec.mnemonic) !== null;
  return ok ? null : 'mnemonic';
}

/** シードの種類ごとのシード（バイト列）。呼び出し側が使い終わったら 0 で上書きする。 */
export const seedBytes = (spec: SeedSpec): Uint8Array =>
  spec.seedVersion === 'Electrum1' ? electrum1Seed(spec.mnemonic) : bip39Seed(normalizeMnemonic(spec.mnemonic));

/** index のアカウントの秘密鍵（Mpurse 互換の導出）。 */
export const deriveAccountKey = (spec: SeedSpec, index: number): Uint8Array => accountKey(seedBytes(spec), spec.basePath, index);

/** 表示用の語のリスト。 */
export const mnemonicWords = (spec: Pick<SeedSpec, 'seedVersion' | 'mnemonic'>): string[] =>
  spec.seedVersion === 'Electrum1' ? splitElectrum1(spec.mnemonic) : normalizeMnemonic(spec.mnemonic).split(' ');

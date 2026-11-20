// Electrum1（counterwallet 互換）のシードフレーズ（06 章 2.2）。
//
// 注意: 本家 Electrum の鍵伸長ではない。3 語ずつ 32 ビットの数に戻し、連結した 128 ビット
// （16 バイト）を、そのまま BIP32 のシードとして使う。参照実装の既存ウォレットがこの方式。

import { ELECTRUM1_WORDS } from './electrum1-words.ts';

const N = ELECTRUM1_WORDS.length; // 1626

const INDEX = new Map<string, number>();
ELECTRUM1_WORDS.forEach((w, i) => INDEX.set(w, i));

function mod(a: number, b: number): number {
  return ((a % b) + b) % b;
}

/** 入力を小文字にして空白で分割する。 */
export function splitElectrum1(mnemonic: string): string[] {
  const t = mnemonic.trim().toLowerCase();
  return t === '' ? [] : t.split(/\s+/u);
}

/** 単語列が妥当か（3 の倍数の語数で、すべて単語表にある）。 */
export function isValidElectrum1(mnemonic: string): boolean {
  const words = splitElectrum1(mnemonic);
  return words.length > 0 && words.length % 3 === 0 && words.every((w) => INDEX.has(w));
}

/** シードフレーズ → BIP32 のシード（4 バイトずつ big-endian、語数 ÷ 3 × 4 バイト）。 */
export function electrum1Seed(mnemonic: string): Uint8Array {
  const words = splitElectrum1(mnemonic);
  if (words.length === 0 || words.length % 3 !== 0) {
    throw new Error('electrum1: word count must be a multiple of 3');
  }
  const out = new Uint8Array((words.length / 3) * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < words.length / 3; i++) {
    const w1 = INDEX.get(words[3 * i]!);
    const w2 = INDEX.get(words[3 * i + 1]!);
    const w3 = INDEX.get(words[3 * i + 2]!);
    if (w1 === undefined || w2 === undefined || w3 === undefined) {
      throw new Error('electrum1: unknown word');
    }
    // 最大で約 4.299e9 になり、32 ビットを超えうる。参照実装（Uint32Array）と同じく下位 32 ビットを取る。
    const x = w1 + N * mod(w2 - w1, N) + N * N * mod(w3 - w2, N);
    view.setUint32(i * 4, x >>> 0);
  }
  return out;
}

/** 32 ビットの数 → 3 語（`mnemonic.js` の toWords と同じ）。生成と往復の検査に使う。 */
export function electrum1WordsFromSeed(seed: Uint8Array): string[] {
  if (seed.length === 0 || seed.length % 4 !== 0) {
    throw new Error('electrum1: seed length must be a multiple of 4');
  }
  const view = new DataView(seed.buffer, seed.byteOffset, seed.byteLength);
  const words: string[] = [];
  for (let i = 0; i < seed.length / 4; i++) {
    const x = view.getUint32(i * 4);
    const w1 = x % N;
    const w2 = (Math.floor(x / N) + w1) % N;
    const w3 = (Math.floor(Math.floor(x / N) / N) + w2) % N;
    words.push(ELECTRUM1_WORDS[w1]!, ELECTRUM1_WORDS[w2]!, ELECTRUM1_WORDS[w3]!);
  }
  return words;
}

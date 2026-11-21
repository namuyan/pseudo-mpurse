// 非準拠導出の影響の検出と、生成時のシードの選別（06 章 2.5、Q27）。
//
// Mpurse の導出（bitcore の `deriveNonCompliantChild`）は、硬化導出で親の秘密鍵が 0x00 で始まるときだけ
// BIP32 と結果が変わる。影響を受けるシードは、他のウォレットに読み込むと別のアドレスになる。
// 判定はシードとパスだけで決まり、アカウントの index には依らない。

import { equalBytes } from '@noble/curves/utils.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { generateMnemonic } from '@scure/bip39';
import { electrum1Seed, electrum1WordsFromSeed } from './electrum1.ts';
import { bip39Seed, childKey, masterKey, parsePath } from './hd.ts';
import { defaultBip39Path, ELECTRUM1_PATH, type NetworkName } from './networks.ts';

/**
 * 同じシードを BIP32 どおりに導出すると、Mpurse 互換の導出と鍵が変わるか（Vault の `differsFromBip32`）。
 * `path` はアカウントの経路（`m/44'/22'/0'/0/0` など）。差が出るのは硬化導出のときだけなので、
 * 最後の硬化導出までを両方の方式で導出して比べる（それ以降の導出は、鍵が同じなら結果も同じ）。
 */
export function differsFromBip32(seed: Uint8Array, path: string): boolean {
  const steps = parsePath(path);
  let end = 0;
  steps.forEach((step, i) => {
    if (step.hardened) end = i + 1;
  });
  let mpurse = masterKey(seed);
  let bip32 = mpurse;
  for (const { index, hardened } of steps.slice(0, end)) {
    mpurse = childKey(mpurse, index, hardened);
    bip32 = childKey(bip32, index, hardened, { compliant: true });
  }
  return !equalBytes(mpurse.key, bip32.key);
}

// 影響を受ける確率は BIP39 で約 1.2%、Electrum1 で約 0.4%。連続で当たる確率は無視できる。
const MAX_ATTEMPTS = 100;

/**
 * BIP39 のシードフレーズを生成する。準拠と非準拠の導出結果が一致するものだけを返す（作り直す）。
 * 期待される試行回数は約 1.01 回で、エントロピーの低下は無視できる。
 */
export function generateBip39Mnemonic(
  wordlist: string[],
  network: NetworkName,
  strength: 128 | 160 | 192 | 224 | 256 = 128,
): string {
  const path = `${defaultBip39Path(network)}0`;
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    const mnemonic = generateMnemonic(wordlist, strength);
    if (!differsFromBip32(bip39Seed(mnemonic), path)) return mnemonic;
  }
  throw new Error('generate: no unaffected seed found');
}

/** Electrum1 のシードフレーズ（既定は 16 バイト = 12 語）。選別は BIP39 と同じ。 */
export function generateElectrum1Mnemonic(bytes = 16): string {
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    const words = electrum1WordsFromSeed(randomBytes(bytes)).join(' ');
    if (!differsFromBip32(electrum1Seed(words), `${ELECTRUM1_PATH}0`)) return words;
  }
  throw new Error('generate: no unaffected seed found');
}

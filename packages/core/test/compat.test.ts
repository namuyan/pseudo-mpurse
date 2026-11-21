import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from '@noble/hashes/utils.js';
import { wordlist as english } from '@scure/bip39/wordlists/english.js';
import { wordlist as japanese } from '@scure/bip39/wordlists/japanese.js';
import { validateMnemonic } from '@scure/bip39';
import {
  bip39Seed, BIP39_PATH_MAINNET, BIP39_PATH_TESTNET, differsFromBip32, ELECTRUM1_PATH,
  electrum1Seed, generateBip39Mnemonic, generateElectrum1Mnemonic, isValidElectrum1,
} from '../src/index.ts';
import { vectors, type WalletVector } from './_vectors.ts';

const seedOf = (w: WalletVector): Uint8Array =>
  w.seedVersion === 'Bip39' ? bip39Seed(w.mnemonic) : electrum1Seed(w.mnemonic);

test('検出: 影響のあるシードは true、影響のないシードは false（固定ベクタ）', () => {
  for (const w of vectors.wallets) {
    const affected = w.name.includes('non-compliant');
    assert.equal(differsFromBip32(seedOf(w), `${w.basePath}0`), affected, w.name);
  }
});

test('検出: 結果は index に依らない（0〜20。非硬化の index だけが違う経路）', () => {
  for (const w of vectors.wallets) {
    const affected = w.name.includes('non-compliant');
    for (let i = 0; i <= 20; i++) assert.equal(differsFromBip32(seedOf(w), `${w.basePath}${i}`), affected, `${w.name} #${i}`);
  }
});

test('検出: ランダムなシードで、BIP39 は約 1.2%（3/256）、Electrum1 は約 0.4%（1/256）', () => {
  const rate = (len: number, base: string, n: number): number => {
    let hit = 0;
    for (let i = 0; i < n; i++) if (differsFromBip32(randomBytes(len), `${base}0`)) hit++;
    return hit / n;
  };
  const n = 30000;
  const bip39 = rate(64, BIP39_PATH_MAINNET, n);
  const electrum1 = rate(16, ELECTRUM1_PATH, n);
  assert.ok(bip39 > 0.008 && bip39 < 0.016, `bip39 ${bip39}`); // 期待値 0.0117、標準偏差 約 0.0006
  assert.ok(electrum1 > 0.002 && electrum1 < 0.006, `electrum1 ${electrum1}`); // 期待値 0.0039、標準偏差 約 0.0004
});

test('生成: Electrum1 は 10,000 回すべて影響なし（12 語、妥当な単語列）', () => {
  for (let i = 0; i < 10000; i++) {
    const m = generateElectrum1Mnemonic();
    assert.equal(differsFromBip32(electrum1Seed(m), `${ELECTRUM1_PATH}0`), false);
    if (i < 100) assert.ok(isValidElectrum1(m) && m.split(' ').length === 12);
  }
});

test('生成: BIP39 は 300 回すべて影響なし（mainnet・testnet、英語・日本語）', () => {
  // 1 回 約 9 ms（PBKDF2 2048 回）かかるので、10,000 回ではなく 300 回にしている（Electrum1 は 10,000 回）。
  for (let i = 0; i < 300; i++) {
    const network = i % 2 === 0 ? 'mainnet' : 'testnet';
    const base = network === 'mainnet' ? BIP39_PATH_MAINNET : BIP39_PATH_TESTNET;
    const words = i % 4 < 2 ? english : japanese;
    const m = generateBip39Mnemonic(words, network);
    assert.ok(validateMnemonic(m, words));
    assert.equal(differsFromBip32(bip39Seed(m), `${base}0`), false, m);
  }
});

test('生成: 影響を受けるシードが出たら作り直す（選別が働いている）', () => {
  // 選別なしのランダムなシードでは約 1.2% が影響を受ける（上のテスト）。選別ありで 0 件なら、選別が働いている。
  // ここでは MAX_ATTEMPTS の枯渇が起きないこと（100 回連続で当たらないこと）も兼ねる。
  assert.doesNotThrow(() => generateBip39Mnemonic(english, 'mainnet', 256));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { address, BIP39_PATH_MAINNET, deriveAccountKey, detectBip39Language, generateBip39Mnemonic, generateElectrum1Mnemonic, ELECTRUM1_PATH, BIP39_WORDLISTS, isValidBasePath, mnemonicWords, seedProblem } from '../src/index.ts';
import { vectors } from './_vectors.ts';

test('参照実装のベクタと同じアドレスを導出する（Bip39・Electrum1 の両方）', () => {
  for (const w of vectors.wallets) {
    const spec = { seedVersion: w.seedVersion, mnemonic: w.mnemonic, basePath: w.basePath } as const;
    assert.equal(seedProblem(spec), null, w.name);
    assert.equal(address(deriveAccountKey(spec, 0), 'mainnet'), w.accounts[0]?.[0], w.name);
  }
});

test('言語を判定する（英語・日本語）。余分な空白と全角空白は吸収する', () => {
  const en = generateBip39Mnemonic(BIP39_WORDLISTS.english, 'mainnet');
  assert.equal(detectBip39Language(`  ${en.split(' ').join('  ')} `), 'english');
  const ja = generateBip39Mnemonic(BIP39_WORDLISTS.japanese, 'mainnet');
  assert.equal(detectBip39Language(ja.split(' ').join('　')), 'japanese');
});

test('検証: 不正なシード・パスを見つける', () => {
  const m = generateElectrum1Mnemonic();
  assert.equal(seedProblem({ seedVersion: 'Electrum1', mnemonic: m, basePath: ELECTRUM1_PATH }), null);
  assert.equal(seedProblem({ seedVersion: 'Electrum1', mnemonic: `${m} zzz`, basePath: ELECTRUM1_PATH }), 'mnemonic');
  assert.equal(seedProblem({ seedVersion: 'Bip39', mnemonic: m, basePath: BIP39_PATH_MAINNET }), 'mnemonic');
  assert.equal(seedProblem({ seedVersion: 'Electrum1', mnemonic: m, basePath: "m/0'/0" }), 'path');
  assert.equal(isValidBasePath("m/44'/22'/0'/0/"), true);
  assert.equal(isValidBasePath('m/x/'), false);
  assert.deepEqual(mnemonicWords({ seedVersion: 'Electrum1', mnemonic: ' A  b c ' }), ['a', 'b', 'c']);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAINNET, TESTNET, getNetwork, defaultBip39Path, ELECTRUM1_PATH, BIP39_PATH_MAINNET,
} from '../src/index.ts';
import { vectors } from './_vectors.ts';

// maint/testnet の bitcore.test.js が検査していた定数（testnet の pubkeyhash 111・WIF 239）に加え、
// 06 章 2.4 の表の全項目を固定する。
test('ネットワーク定数（06 章 2.4）', () => {
  assert.deepEqual({ ...MAINNET }, {
    name: 'mainnet', pubkeyhash: 50, scripthash: 55, wif: 176, xprv: 76066276, xpub: 76067358, bech32: 'mona', taprootHeight: 999_999_999,
  });
  assert.deepEqual({ ...TESTNET }, {
    name: 'testnet', pubkeyhash: 111, scripthash: 117, wif: 239, xprv: 70615956, xpub: 70617039, bech32: 'tmona', taprootHeight: 0,
  });
  assert.equal(getNetwork('mainnet'), MAINNET);
  assert.equal(getNetwork('testnet'), TESTNET);
  assert.throws(() => getNetwork('regtest' as 'mainnet'));
});

test('定数は変更できない', () => {
  assert.throws(() => { (MAINNET as { pubkeyhash: number }).pubkeyhash = 0; }, TypeError);
});

test('既定の導出パスはベクタと一致する', () => {
  assert.equal(ELECTRUM1_PATH, vectors.ELECTRUM1_PATH);
  assert.equal(BIP39_PATH_MAINNET, vectors.BIP39_PATH);
  assert.equal(defaultBip39Path('mainnet'), "m/44'/22'/0'/0/");
  assert.equal(defaultBip39Path('testnet'), "m/44'/1'/0'/0/");
});

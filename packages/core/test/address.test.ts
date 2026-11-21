import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bytesToHex, hexToBytes, randomBytes } from '@noble/hashes/utils.js';
import { base58check as scureB58 } from './_base58.ts';
import {
  accountKey, address, bip39Seed, electrum1Seed, privateKeyFromWif, wif,
} from '../src/index.ts';
import { reference, vectors } from './_vectors.ts';

const refAddress = (k: Uint8Array, n: 'mainnet' | 'testnet'): string => reference.address(k, n);
const refWif = (k: Uint8Array, n: 'mainnet' | 'testnet'): string => reference.wif(k, n);

test('固定ベクタ: 全ウォレット・全アカウントのアドレスと WIF が一致する（mainnet）', () => {
  for (const w of vectors.wallets) {
    const seed = w.seedVersion === 'Bip39' ? bip39Seed(w.mnemonic) : electrum1Seed(w.mnemonic);
    w.accounts.forEach(([addr, wifText], i) => {
      const key = accountKey(seed, w.basePath, i);
      assert.equal(address(key, 'mainnet'), addr, `${w.name} #${i}`);
      assert.equal(wif(key, 'mainnet'), wifText, `${w.name} #${i}`);
      assert.deepEqual(privateKeyFromWif(wifText, 'mainnet'), key, `${w.name} #${i}`);
    });
  }
});

// maint/testnet の bitcore.test.js 相当: imported.hex から作った testnet のアドレス・WIF が
// 参照実装と一致し、mainnet と異なること。
test('インポート鍵: mainnet のベクタと、testnet の参照実装との一致', () => {
  const key = hexToBytes(vectors.imported.hex);
  assert.equal(address(key, 'mainnet'), vectors.imported.address);
  assert.equal(wif(key, 'mainnet'), vectors.imported.wif);
  assert.equal(address(key, 'testnet'), refAddress(key, 'testnet'));
  assert.equal(wif(key, 'testnet'), refWif(key, 'testnet'));
  assert.notEqual(address(key, 'testnet'), address(key, 'mainnet'));
  assert.match(address(key, 'testnet'), /^[mn]/);
  assert.match(wif(key, 'testnet'), /^c/);
  assert.deepEqual(privateKeyFromWif(wif(key, 'testnet'), 'testnet'), key);
});

test('ランダムな鍵 300 件: アドレスと WIF が参照実装と一致し、WIF が往復する', () => {
  for (let i = 0; i < 300; i++) {
    const key = randomBytes(32);
    for (const n of ['mainnet', 'testnet'] as const) {
      assert.equal(address(key, n), refAddress(key, n), bytesToHex(key));
      assert.equal(wif(key, n), refWif(key, n), bytesToHex(key));
      assert.deepEqual(privateKeyFromWif(wif(key, n), n), key);
    }
  }
});

test('WIF の取り込み: network 違い・旧バージョン 178・圧縮フラグなし・壊れた入力を拒否する', () => {
  const key = hexToBytes(vectors.imported.hex);
  const main = wif(key, 'mainnet');
  assert.throws(() => privateKeyFromWif(main, 'testnet'), /network/);
  assert.throws(() => privateKeyFromWif(wif(key, 'testnet'), 'mainnet'), /network/);
  // 参照実装（bitcore-lib 8.13.0）が拒否する、同じ鍵のバージョン 178 の WIF（12 章 V4）
  const v178 = scureB58.encode(Uint8Array.of(178, ...key, 1));
  assert.equal(v178, 'TSJ4SBKbESx5RoVd1ogCU4uZodcg4mLwxEwC41cSHhFk8bS9SeBN');
  assert.throws(() => privateKeyFromWif(v178, 'mainnet'), /network/);
  // 圧縮フラグなし（33 バイト）
  assert.throws(() => privateKeyFromWif(scureB58.encode(Uint8Array.of(176, ...key)), 'mainnet'), /compressed/);
  // チェックサム不一致（末尾の 1 文字を変える）・空・不正な文字
  const broken = main.slice(0, -1) + (main.endsWith('A') ? 'B' : 'A');
  assert.throws(() => privateKeyFromWif(broken, 'mainnet'));
  assert.throws(() => privateKeyFromWif('', 'mainnet'));
  assert.throws(() => privateKeyFromWif('0OIl', 'mainnet'));
  // 秘密鍵が 0・曲線の位数以上
  assert.throws(() => privateKeyFromWif(scureB58.encode(Uint8Array.of(176, ...new Uint8Array(32), 1)), 'mainnet'));
  assert.throws(() => privateKeyFromWif(scureB58.encode(Uint8Array.of(176, ...new Uint8Array(32).fill(0xff), 1)), 'mainnet'));
});

test('不正な秘密鍵（長さ違い・0）では、アドレスも WIF も作らない', () => {
  assert.throws(() => address(new Uint8Array(31), 'mainnet'));
  assert.throws(() => address(new Uint8Array(32), 'mainnet'));
  assert.throws(() => wif(new Uint8Array(32), 'mainnet'));
});

test('decodeAddress: P2PKH・P2SH・ネットワークの判別。不正なものは null', async () => {
  const { decodeAddress, address: addr, hash160: h160, publicKey: pub } = await import('../src/address.ts');
  const key = new Uint8Array(32).fill(1);
  for (const network of ['mainnet', 'testnet'] as const) {
    const d = decodeAddress(addr(key, network))!;
    assert.deepEqual([d.network, d.type], [network, 'p2pkh']);
    assert.deepEqual(d.hash, h160(pub(key)));
  }
  const { createBase58check } = await import('@scure/base');
  const { sha256 } = await import('@noble/hashes/sha2.js');
  const b58c = createBase58check(sha256);
  const p2sh = decodeAddress(b58c.encode(Uint8Array.of(55, ...new Uint8Array(20).fill(9))))!;
  assert.deepEqual([p2sh.network, p2sh.type], ['mainnet', 'p2sh']);
  assert.deepEqual(decodeAddress(b58c.encode(Uint8Array.of(117, ...new Uint8Array(20))))!.network, 'testnet');
  const good = addr(key, 'mainnet');
  for (const bad of ['', 'x', `${good}1`, good.slice(0, -1), good.slice(0, -1) + (good.endsWith('a') ? 'b' : 'a'), b58c.encode(Uint8Array.of(0, ...new Uint8Array(20))), b58c.encode(Uint8Array.of(50, ...new Uint8Array(19)))]) {
    assert.equal(decodeAddress(bad), null, bad);
  }
});

test('addressColor: scriptPubKey の SHA-256 の先頭 3 バイト（DAM。期待値は hashlib で独立に計算）', async () => {
  const { addressColor } = await import('../src/address.ts');
  assert.equal(addressColor('MQyyF9nXhYpsWHftB7V3nN8s36FkkNthw9'), '#1f8702');
  assert.equal(addressColor('MMqUwRJbAUA7UVybDederPLthcyXzZMQT2'), '#abea6a');
  assert.equal(addressColor('MQyyF9nXhYpsWHftB7V3nN8s36FkkNthw8'), null); // チェックサム不一致
  assert.equal(addressColor(''), null);
});

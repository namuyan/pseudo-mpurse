import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bytesToHex, hexToBytes, randomBytes } from '@noble/hashes/utils.js';
import { generateMnemonic } from '@scure/bip39';
import { wordlist as english } from '@scure/bip39/wordlists/english.js';
import { wordlist as japanese } from '@scure/bip39/wordlists/japanese.js';
import {
  accountKey, bip39Seed, derive, electrum1Seed, masterKey, parsePath,
} from '../src/index.ts';
import { reference, referenceWordList, vectors, type WalletVector } from './_vectors.ts';

const hex = (b: Uint8Array): string => bytesToHex(b);

function seedOf(w: WalletVector): Uint8Array {
  return w.seedVersion === 'Bip39' ? bip39Seed(w.mnemonic) : electrum1Seed(w.mnemonic);
}

test('BIP32 公開テストベクタ 1（準拠の導出）', () => {
  const seed = hexToBytes('000102030405060708090a0b0c0d0e0f');
  assert.equal(hex(masterKey(seed).key), 'e8f32e723decf4051aefac8e2c93c9c5b214313817cdb01a1494b917c8436b35');
  assert.equal(
    hex(derive(seed, "m/0'", { compliant: true }).key),
    'edb2e14f9ee77d26dd93b4ecede8d16ed408ce149b6cd80b0715a2d911a0afea',
  );
  assert.equal(
    hex(derive(seed, "m/0'/1", { compliant: true }).key),
    '3c6cb8d0f6a264c91ea8b5030fadaa8e538b020f0a387421a12de9319dc93368',
  );
});

test('固定ベクタ: アカウント鍵が参照実装と一致し、非準拠のケースだけ準拠と異なる', () => {
  for (const w of vectors.wallets) {
    const seed = seedOf(w);
    const nonCompliantCase = w.name.includes('non-compliant');
    w.accounts.forEach((_, i) => {
      const ours = accountKey(seed, w.basePath, i);
      assert.equal(hex(ours), hex(reference.mpurseKey(seed, w.basePath, i)), `${w.name} #${i}`);
      const compliant = derive(seed, w.basePath + i, { compliant: true }).key;
      assert.equal(hex(compliant) === hex(ours), !nonCompliantCase, `${w.name} #${i}`);
    });
  }
});

test('BIP39 のシード: 参照実装と一致する（英語・日本語、各 100 件）', () => {
  for (const list of [english, japanese]) {
    for (let i = 0; i < 100; i++) {
      const m = generateMnemonic(list);
      assert.equal(hex(bip39Seed(m)), hex(reference.bip39Seed(m)), m);
    }
  }
  const ja = generateMnemonic(japanese); // 単語間は全角スペース（U+3000）
  assert.equal(hex(bip39Seed(ja)), hex(bip39Seed(ja.replaceAll('　', ' '))));
});

test('ランダムなシード 3,000 件: 硬化導出の鍵が参照実装と一致する（非準拠・準拠の両方）', () => {
  let differing = 0;
  for (let n = 0; n < 3000; n++) {
    const seed = randomBytes(n % 2 === 0 ? 64 : 16); // BIP39 と Electrum1 の長さ
    const path = n % 2 === 0 ? "m/44'/22'/0'" : "m/0'";
    const msg = `seed=${hex(seed)} path=${path}`;
    const ours = derive(seed, path).key;
    const ourCompliant = derive(seed, path, { compliant: true }).key;
    assert.equal(hex(ours), hex(reference.derive(seed, path, true).key), msg);
    assert.equal(hex(ourCompliant), hex(reference.derive(seed, path, false).key), msg);
    if (hex(ours) !== hex(ourCompliant)) differing++;
  }
  assert.ok(differing > 0, '非準拠で結果が変わるケースが 1 件も当たらなかった');
});

test('ランダムなシード 40 件: 既定パスのアカウント鍵が参照実装と一致する', () => {
  const paths = [vectors.BIP39_PATH, vectors.ELECTRUM1_PATH];
  for (let n = 0; n < 40; n++) {
    const seed = randomBytes(n % 2 === 0 ? 64 : 16);
    const base = paths[n % 2]!;
    for (const i of [0, 1, 7]) {
      assert.equal(
        hex(accountKey(seed, base, i)),
        hex(reference.mpurseKey(seed, base, i)),
        `seed=${hex(seed)} ${base}${i}`,
      );
    }
  }
});

test('Electrum1 のシードを経由しても同じ（単語表は参照実装と共通）', () => {
  const w = vectors.wallets.find((x) => x.seedVersion === 'Electrum1')!;
  const refSeed = reference.electrum1Seed(w.mnemonic, referenceWordList.words);
  assert.equal(hex(accountKey(electrum1Seed(w.mnemonic), w.basePath, 0)), hex(reference.mpurseKey(refSeed, w.basePath, 0)));
});

test('経路の解析と不正な入力', () => {
  assert.deepEqual(parsePath("m/44'/22'/0'/0/3"), [
    { index: 44, hardened: true }, { index: 22, hardened: true }, { index: 0, hardened: true },
    { index: 0, hardened: false }, { index: 3, hardened: false },
  ]);
  assert.deepEqual(parsePath('m'), []);
  for (const bad of ['', '44/0', "m/x'", 'm/-1', "m/1''", 'm//0', 'M/0']) assert.throws(() => parsePath(bad), bad);
  assert.throws(() => derive(new Uint8Array(16), 'm/2147483648'));
});

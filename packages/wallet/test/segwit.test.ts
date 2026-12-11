import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bytesToHex } from '@noble/hashes/utils.js';
import { bech32 } from '@scure/base';
import { address, bip39Seed, derive, hash160, publicKey, wif, type SeedSpec, type VaultPlain } from '@pseudo-mpurse/core';
import { vectors } from '../../core/test/_vectors.ts';
import {
  accountEntries, accountInfos, addDerived, addSegwitDerived, addWif, newHdVault, removeAccount, reseedVault, transferAccounts, vaultFromBundle,
} from '../src/accounts.ts';
import { ApprovedOrigins } from '../src/approved-origins.ts';
import { MemoryKeyValue, Settings } from '../src/settings.ts';
import { accountLabel, parsePayment } from '../src/ui-logic.ts';

const ID = '00112233445566778899aabbccddeeff';
const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const bip39: SeedSpec = { seedVersion: 'Bip39', mnemonic: ABANDON, basePath: "m/44'/22'/0'/0/" };
const electrum = vectors.wallets.find((w) => w.seedVersion === 'Electrum1')!;

test('BIP84 の公式ベクタ（Bitcoin、m/84\'/0\'/0\'/0/0）: BIP32 どおりの導出と P2WPKH の program が一致する', () => {
  const key = derive(bip39Seed(ABANDON), "m/84'/0'/0'/0/0", { compliant: true }).key;
  assert.equal(bytesToHex(publicKey(key)), '0330d54fd0dd420a6e5f8d3624f5f3482cae350f79d5f0753bf5beef9c2d91af3c');
  assert.equal(bech32.encode('bc', [0, ...bech32.toWords(hash160(publicKey(key)))]), 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
});

test('シードから segwit のアカウントを作る: m/84\'/22\'/0\'/0/i（準拠）。P2PKH の導出アカウントの並びは変わらない', () => {
  let p: VaultPlain = newHdVault(bip39, ID, 1);
  p = addSegwitDerived(p, 'mainnet');
  p = addDerived(p); // P2PKH の 2 つめは、segwit の前に入る
  p = addSegwitDerived(p, 'mainnet', 'sw2');
  assert.equal(p.hdkey!.numberOfAccounts, 2); // P2PKH だけを数える（古い版でも開ける）
  const infos = accountInfos(p, 'mainnet');
  assert.deepEqual(infos.map((a) => [a.name, a.type, a.derived, a.path]), [
    ['Account 1', 'p2pkh', true, "m/44'/22'/0'/0/0"],
    ['Account 2', 'p2pkh', true, "m/44'/22'/0'/0/1"],
    ['SegWit 1', 'p2wpkh', false, "m/84'/22'/0'/0/0"],
    ['sw2', 'p2wpkh', false, "m/84'/22'/0'/0/1"],
  ]);
  const seed = bip39Seed(ABANDON);
  assert.equal(infos[2]!.address, address(derive(seed, "m/84'/22'/0'/0/0", { compliant: true }).key, 'mainnet', 'p2wpkh'));
  assert.ok(infos[2]!.address.startsWith('mona1q'));
  // testnet は m/84'/1'/0'/0/i で tmona1…
  const t = accountInfos(addSegwitDerived(newHdVault({ ...bip39, basePath: "m/44'/1'/0'/0/" }, ID, 1), 'testnet'), 'testnet')[1]!;
  assert.equal(t.path, "m/84'/1'/0'/0/0");
  assert.ok(t.address.startsWith('tmona1q'));
  // 削除して追加し直すと、空いた番号（同じアドレス）に戻る
  const removed = removeAccount(p, infos[2]!.address, 'mainnet');
  assert.equal(accountInfos(addSegwitDerived(removed, 'mainnet'), 'mainnet').at(-1)!.address, infos[2]!.address);
});

test('segwit の導出は BIP39 のシードだけ。シードの無い Vault も不可', () => {
  const e = newHdVault({ seedVersion: 'Electrum1', mnemonic: electrum.mnemonic, basePath: electrum.basePath }, ID, 1);
  assert.throws(() => addSegwitDerived(e, 'mainnet'), /segwit accounts need a BIP39 seed/);
  const none: VaultPlain = { hdkey: null, privatekeys: [], vaultId: ID, meta: { accounts: [] } };
  assert.throws(() => addSegwitDerived(none, 'mainnet'), /no seed/);
});

test('WIF を segwit として取り込む: 同じ鍵の P2PKH と P2WPKH は別のアカウント。重複は拒否', () => {
  const imp = vectors.imported;
  let p = addWif(newHdVault(bip39, ID, 1), imp.wif, 'legacy', 'mainnet');
  p = addWif(p, imp.wif, 'segwit', 'mainnet', 'p2wpkh');
  const infos = accountInfos(p, 'mainnet');
  assert.equal(infos[1]!.address, imp.address);
  assert.equal(infos[2]!.type, 'p2wpkh');
  assert.equal(infos[2]!.path, null);
  assert.equal(p.meta.accounts[1]!.type, undefined); // P2PKH は項目を付けない（古い形と同じ）
  assert.throws(() => addWif(p, imp.wif, undefined, 'mainnet', 'p2wpkh'), /already exists/);
  // 鍵は同じ（どちらの種類でも、同じ WIF で署名する）
  const entries = accountEntries(p, 'mainnet');
  assert.deepEqual(entries[1]!.key, entries[2]!.key);
});

test('転送: segwit のアカウントは type を付けて渡し、取り込んだ側でも同じアドレス・種類・パス', () => {
  const p = addSegwitDerived(newHdVault(bip39, ID, 1), 'mainnet');
  const infos = accountInfos(p, 'mainnet');
  const accounts = transferAccounts(p, 'mainnet', infos.map((a) => a.address));
  assert.equal(accounts[0]!.type, undefined);
  assert.equal(accounts[1]!.type, 'p2wpkh');
  const copy = vaultFromBundle({ v: 2, vaultId: ID, network: 'mainnet', createdAt: 0, accounts } as never);
  assert.deepEqual(accountInfos(copy, 'mainnet').map((a) => [a.address, a.type, a.path]), [
    [infos[0]!.address, 'p2pkh', null],
    [infos[1]!.address, 'p2wpkh', "m/84'/22'/0'/0/0"],
  ]);
});

test('引っ越しの作り替え: 旧のシードの segwit のアカウントは、取り込んだ鍵（wif）として残る', () => {
  const old = addSegwitDerived(newHdVault(bip39, ID, 1), 'mainnet');
  const oldInfos = accountInfos(old, 'mainnet');
  const fresh: SeedSpec = { seedVersion: 'Bip39', mnemonic: 'legal winner thank year wave sausage worth useful legal winner thank yellow', basePath: "m/44'/22'/0'/0/" };
  const { plain, pairs } = reseedVault(old, fresh, ID, 'mainnet', ' (old)');
  const infos = accountInfos(plain, 'mainnet');
  const kept = infos.find((a) => a.address === oldInfos[1]!.address)!;
  assert.equal(kept.type, 'p2wpkh');
  assert.equal(kept.source, 'wif');
  assert.equal(kept.path, null);
  assert.deepEqual(pairs.map((x) => x.from), [oldInfos[0]!.address]); // 引っ越しの組は P2PKH の導出アカウントだけ
});

test('設定: segwit は既定でオフ。オン・オフを保存し、初期化で消す', () => {
  const s = new Settings(new MemoryKeyValue());
  assert.equal(s.segwit, false);
  s.segwit = true;
  assert.equal(s.segwit, true);
  s.reset();
  assert.equal(s.segwit, false);
});

test('承認済みのサイト: segwit のアドレスも保存・読み込みできる', () => {
  const kv = new MemoryKeyValue();
  const a = new ApprovedOrigins(kv);
  const sw = address(Uint8Array.from({ length: 32 }, (_, i) => i + 1), 'mainnet', 'p2wpkh');
  a.approve('https://example.com', sw);
  assert.equal(new ApprovedOrigins(kv).get('https://example.com'), sw);
});

test('表示名と QR: segwit は名前の後ろに印。大文字の bech32 の QR は小文字にする', () => {
  assert.equal(accountLabel({ name: 'A', type: 'p2wpkh' }), 'A [SegWit]');
  assert.equal(accountLabel({ name: 'A', type: 'p2pkh' }), 'A');
  const sw = address(Uint8Array.from({ length: 32 }, (_, i) => i + 1), 'mainnet', 'p2wpkh');
  assert.equal(parsePayment(sw.toUpperCase(), 'mainnet')?.address, sw);
  assert.equal(parsePayment(`monacoin:${sw.toUpperCase()}?amount=1`, 'mainnet')?.address, sw);
  assert.equal(parsePayment(sw, 'testnet'), null);
  assert.equal(wif(Uint8Array.from({ length: 32 }, (_, i) => i + 1), 'mainnet').length > 0, true);
});

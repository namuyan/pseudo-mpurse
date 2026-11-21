import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { base64urlnopad } from '@scure/base';
import {
  address, calibrateIterations, createTransferBundle, decryptVault, encryptVault, generateTransferPassword,
  importTransferBundle, TRANSFER_MAX_AGE_MS, wif, type TransferAccount,
} from '../src/index.ts';

const mk = (n: number, network: 'mainnet' | 'testnet' = 'mainnet'): TransferAccount => {
  const key = randomBytes(32);
  return { address: address(key, network), wif: wif(key, network), name: `acct${n}`, source: n % 2 ? 'wif' : 'hd', index: n };
};
const base = { vaultId: 'ab'.repeat(16), network: 'mainnet' as const };
const NOW = 1_700_000_000_000;
const rejects = (p: Promise<unknown>, m: RegExp): Promise<void> => assert.rejects(p, m);

test('往復: 複数アカウント（HD 由来・WIF 由来）で、WIF・アドレス・名前・vaultId が一致する', async () => {
  const pw = generateTransferPassword();
  const accounts = [mk(0), mk(1), mk(2)];
  const text = await createTransferBundle({ ...base, accounts, createdAt: NOW }, pw.bytes);
  assert.ok(text.startsWith('pmt1.'));
  const got = await importTransferBundle(text, pw.text, 'mainnet', NOW + 1000);
  assert.equal(got.vaultId, base.vaultId);
  assert.deepEqual(got.accounts, accounts);
  // 読み替え: 小文字・区切りなし・前後の空白・バンドルの途中の改行
  const loose = pw.text.toLowerCase().replaceAll('-', ' ');
  assert.deepEqual((await importTransferBundle(` ${text.slice(0, 30)}\n${text.slice(30)} `, loose, 'mainnet', NOW)).accounts, accounts);
  // testnet
  const t = [mk(0, 'testnet')];
  const tt = await createTransferBundle({ vaultId: base.vaultId, network: 'testnet', accounts: t }, pw.bytes);
  assert.deepEqual((await importTransferBundle(tt, pw.text, 'testnet')).accounts, t);
});

test('平文にシードを含まない。作成のたびに salt・IV が変わる', async () => {
  const pw = generateTransferPassword();
  const accounts = [mk(0)];
  const a = await createTransferBundle({ ...base, accounts, createdAt: NOW }, pw.bytes);
  const b = await createTransferBundle({ ...base, accounts, createdAt: NOW }, pw.bytes);
  assert.notEqual(a, b);
  const raw = base64urlnopad.decode(a.slice(5));
  assert.notDeepEqual(raw.slice(0, 16), base64urlnopad.decode(b.slice(5)).slice(0, 16));
  // 手で復号して、平文のフィールドを確かめる
  const key = await crypto.subtle.importKey('raw', hkdf(sha256, pw.bytes, raw.slice(0, 16), utf8ToBytes('pseudo-mpurse/transfer/v1'), 32), 'AES-GCM', false, ['decrypt']);
  const plain = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: raw.slice(16, 28), additionalData: utf8ToBytes('pseudo-mpurse/transfer/v1/mainnet') }, key, raw.slice(28))));
  assert.deepEqual(Object.keys(plain).sort(), ['accounts', 'createdAt', 'network', 'v', 'vaultId']);
  assert.ok(!JSON.stringify(plain).includes('mnemonic'));
});

test('失敗: パスワードの 1 文字違い・別の乱数・書式違い', async () => {
  const pw = generateTransferPassword();
  const text = await createTransferBundle({ ...base, accounts: [mk(0)], createdAt: NOW }, pw.bytes);
  const other = generateTransferPassword();
  await rejects(importTransferBundle(text, other.text, 'mainnet', NOW), /decryption failed/);
  const flipped = pw.text.slice(0, -1) + (pw.text.endsWith('0') ? '1' : '0');
  await rejects(importTransferBundle(text, flipped, 'mainnet', NOW), /decryption failed/);
  await rejects(importTransferBundle(text, pw.text.slice(0, -5), 'mainnet', NOW), /invalid password format/);
  await rejects(importTransferBundle(text, 'U'.repeat(32), 'mainnet', NOW), /invalid password format/); // 不正な文字
});

test('失敗: 1 バイトの改ざん（salt・IV・暗号文・タグ）、末尾の欠け、接頭辞違い、network 違い', async () => {
  const pw = generateTransferPassword();
  const text = await createTransferBundle({ ...base, accounts: [mk(0), mk(1)], createdAt: NOW }, pw.bytes);
  const raw = base64urlnopad.decode(text.slice(5));
  for (const i of [0, 20, 40, raw.length - 1]) {
    const t = raw.slice();
    t[i] = t[i]! ^ 1;
    await rejects(importTransferBundle(`pmt1.${base64urlnopad.encode(t)}`, pw.text, 'mainnet', NOW), /decryption failed/);
  }
  await rejects(importTransferBundle(text.slice(0, -4), pw.text, 'mainnet', NOW), /decryption failed|invalid format/);
  await rejects(importTransferBundle(text.slice(0, 20), pw.text, 'mainnet', NOW), /invalid format|decryption failed/);
  await rejects(importTransferBundle(`pmt2.${text.slice(5)}`, pw.text, 'mainnet', NOW), /invalid format/);
  await rejects(importTransferBundle(text.slice(5), pw.text, 'mainnet', NOW), /invalid format/);
  await rejects(importTransferBundle('pmt1.!!!', pw.text, 'mainnet', NOW), /invalid format/);
  await rejects(importTransferBundle(text, pw.text, 'testnet', NOW), /decryption failed/); // AAD
});

test('期限: 30 分以内は可、超えると拒否。未来すぎる作成時刻も拒否', async () => {
  const pw = generateTransferPassword();
  const text = await createTransferBundle({ ...base, accounts: [mk(0)], createdAt: NOW }, pw.bytes);
  await importTransferBundle(text, pw.text, 'mainnet', NOW + TRANSFER_MAX_AGE_MS);
  await rejects(importTransferBundle(text, pw.text, 'mainnet', NOW + TRANSFER_MAX_AGE_MS + 1), /expired/);
  await rejects(importTransferBundle(text, pw.text, 'mainnet', NOW - 6 * 60 * 1000), /expired/);
});

test('アドレスの照合: 作成時にも取り込み時にも、WIF とアドレスが合わなければ拒否', async () => {
  const pw = generateTransferPassword();
  const [a, b] = [mk(0), mk(1)];
  await rejects(createTransferBundle({ ...base, accounts: [{ ...a, address: b.address }] }, pw.bytes), /address mismatch/);
  await rejects(createTransferBundle({ ...base, accounts: [{ ...a, wif: 'invalid' }] }, pw.bytes), /invalid format/);
  await assert.rejects(createTransferBundle({ ...base, accounts: [a] }, randomBytes(19)), /invalid password length/);
});

test('Vault のパスワードでは、バンドルを復号できない（別の鍵）', async () => {
  // 転送パスワードの表示用文字列を Vault のパスワードにしても、Vault の復号とは無関係であることの確認として、
  // バンドルを Vault の暗号化の入力にできない（形式が違う）ことと、calibrate が独立して動くことを確かめる。
  const pw = generateTransferPassword();
  const text = await createTransferBundle({ ...base, accounts: [mk(0)] }, pw.bytes);
  await rejects(importTransferBundle(text, 'Passw0rdPassw0rd', 'mainnet'), /invalid password format/);
  const rec = await encryptVault({ hdkey: null, privatekeys: [], vaultId: 'x', meta: { accounts: [] } }, 'Passw0rd1', 'mainnet', await calibrateIterations(10));
  await assert.rejects(decryptVault(rec, pw.text, 'mainnet'), /decryption failed/);
});

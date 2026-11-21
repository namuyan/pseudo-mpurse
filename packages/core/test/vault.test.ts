import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base64 } from '@scure/base';
import {
  calibrateIterations, decryptVault, encryptVault, generateVaultId, VAULT_MIN_ITERATIONS,
  type VaultPlain, type VaultRecord,
} from '../src/index.ts';

const PASSWORD = 'Correct1horse';
const plain: VaultPlain = {
  hdkey: { seedVersion: 'Bip39', basePath: "m/44'/22'/0'/0/", mnemonic: 'abandon '.repeat(11) + 'about', numberOfAccounts: 2 },
  privatekeys: ['T9xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'],
  vaultId: generateVaultId(),
  meta: {
    accounts: [{ name: 'メイン', source: 'hd', index: 0 }, { name: 'WIF', source: 'wif', index: 0 }],
    differsFromBip32: false,
  },
};
const tamper = (s: string, i: number): string => {
  const b = base64.decode(s);
  b[i % b.length] = b[i % b.length]! ^ 1;
  return base64.encode(b);
};
const rejects = (p: Promise<unknown>): Promise<void> =>
  assert.rejects(p, /vault: decryption failed/);

test('往復: 暗号化 → JSON 化 → 復号で同じ内容（HD あり・転送で取り込んだ hdkey: null）', async () => {
  const rec = await encryptVault(plain, PASSWORD, 'mainnet');
  assert.equal(rec.kdf.iterations, VAULT_MIN_ITERATIONS);
  assert.deepEqual(await decryptVault(JSON.parse(JSON.stringify(rec)) as VaultRecord, PASSWORD, 'mainnet'), plain);
  const imported: VaultPlain = { ...plain, hdkey: null, meta: { accounts: plain.meta.accounts } };
  assert.deepEqual(await decryptVault(await encryptVault(imported, PASSWORD, 'testnet'), PASSWORD, 'testnet'), imported);
});

test('保存のたびに salt・IV・暗号文が変わる。平文（ニーモニック）は暗号文に現れない', async () => {
  const a = await encryptVault(plain, PASSWORD, 'mainnet');
  const b = await encryptVault(plain, PASSWORD, 'mainnet');
  assert.notEqual(a.kdf.salt, b.kdf.salt);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ciphertext, b.ciphertext);
  assert.ok(!JSON.stringify(a).includes('abandon'));
});

test('失敗: パスワード違い、各フィールドの改ざん、network 違い、回数の変更', async () => {
  const rec = await encryptVault(plain, PASSWORD, 'mainnet');
  await rejects(decryptVault(rec, 'Wrong1password', 'mainnet'));
  await rejects(decryptVault(rec, PASSWORD, 'testnet')); // record.network と不一致
  await rejects(decryptVault({ ...rec, network: 'testnet' }, PASSWORD, 'testnet')); // AAD が違う
  await rejects(decryptVault({ ...rec, ciphertext: tamper(rec.ciphertext, 5) }, PASSWORD, 'mainnet'));
  await rejects(decryptVault({ ...rec, ciphertext: tamper(rec.ciphertext, 1000) }, PASSWORD, 'mainnet')); // 認証タグ
  await rejects(decryptVault({ ...rec, iv: tamper(rec.iv, 0) }, PASSWORD, 'mainnet'));
  await rejects(decryptVault({ ...rec, kdf: { ...rec.kdf, salt: tamper(rec.kdf.salt, 0) } }, PASSWORD, 'mainnet'));
  await rejects(decryptVault({ ...rec, kdf: { ...rec.kdf, iterations: rec.kdf.iterations + 1 } }, PASSWORD, 'mainnet'));
  await rejects(decryptVault({ ...rec, ciphertext: 'not base64!' }, PASSWORD, 'mainnet'));
  await rejects(decryptVault({ ...rec, ciphertext: rec.ciphertext.slice(0, 20) }, PASSWORD, 'mainnet')); // 欠け
});

test('反復回数: 下限未満・上限超は、暗号化も復号も拒否（取り込んだファイルで固まらない）', async () => {
  await assert.rejects(encryptVault(plain, PASSWORD, 'mainnet', VAULT_MIN_ITERATIONS - 1), /invalid iterations/);
  await assert.rejects(encryptVault(plain, PASSWORD, 'mainnet', 1e9), /invalid iterations/);
  const rec = await encryptVault(plain, PASSWORD, 'mainnet');
  await rejects(decryptVault({ ...rec, kdf: { ...rec.kdf, iterations: 1000 } }, PASSWORD, 'mainnet'));
  await rejects(decryptVault({ ...rec, kdf: { ...rec.kdf, iterations: 1e9 } }, PASSWORD, 'mainnet'));
  await rejects(decryptVault({ ...rec, version: 2 as 1 }, PASSWORD, 'mainnet'));
});

test('パスワードの最低条件（06 章 6.0）: 満たさないパスワードでは暗号化できない', async () => {
  for (const bad of ['Short1a', 'nouppercase1', 'NOLOWERCASE1', 'NoDigitsHere', 'パスワードですよ', '']) {
    await assert.rejects(encryptVault(plain, bad, 'mainnet'), /does not meet the requirements/, bad);
  }
  // 日本語を含んでも、3 種類の条件を満たせば通る
  await encryptVault(plain, 'Passw0rd日本語', 'mainnet');
});

test('パスワードは NFKC に正規化される（合成済みと分解済みの文字で同じ）', async () => {
  const rec = await encryptVault(plain, 'Passw0rdé', 'mainnet'); // é（合成済み）
  assert.deepEqual(await decryptVault(rec, 'Passw0rdé', 'mainnet'), plain); // e + 結合アクセント
});

test('calibrateIterations: 下限以上、上限以下の整数', async () => {
  const n = await calibrateIterations(50);
  assert.ok(Number.isInteger(n) && n >= VAULT_MIN_ITERATIONS && n <= 20_000_000);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decryptVault, encryptVault, VAULT_MIN_ITERATIONS, type VaultPlain } from '@pseudo-mpurse/core';
import { isVaultRecord, MAX_VAULT_FILE_LENGTH, MemoryVaultStore, parseVaultFile, serializeVaultFile } from '../src/vault-store.ts';

const plain: VaultPlain = {
  hdkey: null,
  privatekeys: [],
  vaultId: '00112233445566778899aabbccddeeff',
  meta: { accounts: [] },
};

test('保存した Vault を読み戻せて、復号できる（Base64 の文字列だけで保存）', async () => {
  const record = await encryptVault(plain, 'Passw0rdPassw0rd', 'mainnet', VAULT_MIN_ITERATIONS);
  const store = new MemoryVaultStore();
  assert.equal(await store.load(), null);
  await store.save(record);
  const loaded = await store.load();
  assert.deepEqual(loaded, record);
  assert.deepEqual(await decryptVault(loaded!, 'Passw0rdPassw0rd', 'mainnet'), plain);
  await store.clear();
  assert.equal(await store.load(), null);
});

test('バックアップファイル: 往復でき、形が違うものは拒否する', async () => {
  const record = await encryptVault(plain, 'Passw0rdPassw0rd', 'testnet', VAULT_MIN_ITERATIONS);
  assert.deepEqual(parseVaultFile(serializeVaultFile(record)), record);
  const bad = [
    '', 'null', '[]', '{}', 'not json',
    JSON.stringify({ ...record, version: 2 }),
    JSON.stringify({ ...record, network: 'regtest' }),
    JSON.stringify({ ...record, kdf: { ...record.kdf, name: 'MD5' } }),
    JSON.stringify({ ...record, kdf: { ...record.kdf, iterations: 1.5 } }),
    JSON.stringify({ ...record, kdf: { ...record.kdf, salt: '***' } }),
    JSON.stringify({ ...record, iv: 1 }),
    JSON.stringify({ ...record, ciphertext: 'a b' }),
    'x'.repeat(MAX_VAULT_FILE_LENGTH + 1),
  ];
  for (const text of bad) assert.throws(() => parseVaultFile(text), /vault: invalid file/, text.slice(0, 40));
  assert.equal(isVaultRecord(null), false);
});

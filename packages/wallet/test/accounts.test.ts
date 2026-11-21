import { test } from 'node:test';
import assert from 'node:assert/strict';
import { address, deriveAccountKey, wif, type SeedSpec, type VaultPlain } from '@pseudo-mpurse/core';
import { vectors } from '../../core/test/_vectors.ts';
import { accountInfos, addDerived, addWif, cleanName, newHdVault, removeAccount, renameAccount, transferAccounts, vaultFromBundle, wifOfAccount } from '../src/accounts.ts';

const ID = '00112233445566778899aabbccddeeff';
const plainVector = vectors.wallets.find((w) => w.name.startsWith('Electrum1 "'))!;
const spec: SeedSpec = { seedVersion: plainVector.seedVersion, mnemonic: plainVector.mnemonic, basePath: plainVector.basePath };
const other = vectors.imported;

test('HD の Vault: 参照実装のベクタと同じアドレス。非準拠の影響の有無を保存する', () => {
  const plain = newHdVault(spec, ID, 2);
  const infos = accountInfos(plain, 'mainnet');
  assert.deepEqual(infos.map((a) => a.address), plainVector.accounts.slice(0, 2).map((a) => a[0]));
  assert.equal(plain.meta.differsFromBip32, false);
  const affected = vectors.wallets.find((w) => w.name.includes('non-compliant') && w.seedVersion === 'Bip39')!;
  const p2 = newHdVault({ seedVersion: 'Bip39', mnemonic: affected.mnemonic, basePath: affected.basePath }, ID, 1);
  assert.equal(p2.meta.differsFromBip32, true);
  assert.equal(accountInfos(p2, 'mainnet')[0]!.address, affected.accounts[0]![0]);
});

test('追加: 導出アカウントは WIF の前に入り、位置の対応が保たれる', () => {
  let p: VaultPlain = newHdVault(spec, ID, 1);
  p = addWif(p, other.wif, 'imp', 'mainnet');
  p = addDerived(p);
  const infos = accountInfos(p, 'mainnet');
  assert.deepEqual(infos.map((a) => [a.name, a.source, a.derived]), [['Account 1', 'hd', true], ['Account 2', 'hd', true], ['imp', 'wif', false]]);
  assert.equal(infos[1]!.address, address(deriveAccountKey(spec, 1), 'mainnet'));
  assert.equal(infos[2]!.address, other.address);
  assert.throws(() => addWif(p, other.wif, undefined, 'mainnet'), /already exists/);
  assert.throws(() => addWif(p, 'not a wif', undefined, 'mainnet'));
});

test('名前の変更・削除: 導出アカウントは削除できない', () => {
  let p = addWif(newHdVault(spec, ID, 1), other.wif, undefined, 'mainnet');
  p = renameAccount(p, other.address, '  メイン  ', 'mainnet');
  assert.equal(accountInfos(p, 'mainnet')[1]!.name, 'メイン');
  assert.throws(() => renameAccount(p, other.address, '   ', 'mainnet'), /invalid name/);
  const first = accountInfos(p, 'mainnet')[0]!.address;
  assert.throws(() => removeAccount(p, first, 'mainnet'), /cannot remove/);
  p = removeAccount(p, other.address, 'mainnet');
  assert.equal(accountInfos(p, 'mainnet').length, 1);
  assert.equal(p.privatekeys.length, 0);
  assert.throws(() => cleanName('x'.repeat(41)), /invalid name/);
});

test('シードを持たない Vault（転送）: アカウントの追加（導出）は不可。WIF とアドレスは一致する', () => {
  const p = vaultFromBundle({ vaultId: ID, network: 'mainnet', createdAt: Date.now(), accounts: [{ address: other.address, wif: other.wif, name: 'A', source: 'hd', index: 3 }] });
  assert.throws(() => addDerived(p), /no seed/);
  assert.equal(accountInfos(p, 'mainnet')[0]!.address, other.address);
  assert.equal(wifOfAccount(p, 'mainnet', other.address), other.wif);
  const [t] = transferAccounts(p, 'mainnet', [other.address]);
  assert.deepEqual(t, { address: other.address, wif: other.wif, name: 'A', source: 'hd', index: 3 });
});

test('転送用データ: 順序は指定どおり。存在しないアドレスは例外', () => {
  const p = addDerived(newHdVault(spec, ID, 1));
  const [a, b] = accountInfos(p, 'mainnet').map((x) => x.address) as [string, string];
  assert.deepEqual(transferAccounts(p, 'mainnet', [b, a]).map((x) => x.address), [b, a]);
  assert.equal(transferAccounts(p, 'mainnet', [a])[0]!.wif, wif(deriveAccountKey(spec, 0), 'mainnet'));
  assert.throws(() => transferAccounts(p, 'mainnet', ['MNOPE']), /account not found/);
});

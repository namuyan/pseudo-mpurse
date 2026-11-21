// @pseudo-mpurse/core
//
// このパッケージは DOM にも Node にも依存しない（tsconfig.json で lib を es2022 に限定し、
// types を空にしている）。ブラウザ（ウォレット・シム）と Node（テスト）の両方から使う。
//
// 鍵まわりは、参照実装（Mpurse）のテストベクタに全件一致することをリリースの条件にする。

export {
  MAINNET,
  TESTNET,
  getNetwork,
  ELECTRUM1_PATH,
  BIP39_PATH_MAINNET,
  BIP39_PATH_TESTNET,
  defaultBip39Path,
} from './networks.ts';
export type { Network, NetworkName } from './networks.ts';
export { electrum1Seed, electrum1WordsFromSeed, isValidElectrum1, splitElectrum1 } from './electrum1.ts';
export { bip39Seed, masterKey, childKey, parsePath, derive, accountKey } from './hd.ts';
export type { HDKey, DeriveOptions } from './hd.ts';
export { publicKey, hash160, address, wif, privateKeyFromWif } from './address.ts';
export { differsFromBip32, generateBip39Mnemonic, generateElectrum1Mnemonic } from './compat.ts';
export { messageHash, signMessage, verifyMessage } from './message.ts';
export {
  VAULT_MIN_ITERATIONS,
  VAULT_MAX_ITERATIONS,
  calibrateIterations,
  decryptVault,
  encryptVault,
  generateVaultId,
} from './vault.ts';
export type { VaultAccountMeta, VaultPlain, VaultRecord } from './vault.ts';
export {
  TRANSFER_MAX_AGE_MS,
  TRANSFER_PREFIX,
  createTransferBundle,
  importTransferBundle,
} from './transfer.ts';
export type { TransferAccount, TransferBundle } from './transfer.ts';
export { checkPassword, PASSWORD_MIN_LENGTH } from './password.ts';
export type { PasswordCheck, PasswordProblem } from './password.ts';
export {
  TRANSFER_PASSWORD_BYTES,
  formatTransferPassword,
  generateTransferPassword,
  parseTransferPassword,
} from './transfer-password.ts';

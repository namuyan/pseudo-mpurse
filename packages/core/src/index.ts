// @pseudo-mpurse/core
//
// このパッケージは DOM にも Node にも依存しない（tsconfig.json で lib を es2022 に限定し、
// types を空にしている）。ブラウザ（ウォレット・シム）と Node（テスト）の両方から使う。
//
// 鍵まわりは、参照実装（Mpurse）のテストベクタに全件一致することをリリースの条件にする。

export { bytesToHex, hexToBytes, concatBytes, equalBytes } from './bytes.ts';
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
export { checkPassword, PASSWORD_MIN_LENGTH } from './password.ts';
export type { PasswordCheck, PasswordProblem } from './password.ts';
export {
  base64urlEncode,
  base64urlDecode,
  crc32,
  crc32Hex,
  crockfordEncode,
  crockfordDecode,
  randomBytes,
} from './encoding.ts';
export {
  TRANSFER_PASSWORD_BYTES,
  formatTransferPassword,
  generateTransferPassword,
  normalizeTransferPassword,
  parseTransferPassword,
} from './transfer-password.ts';

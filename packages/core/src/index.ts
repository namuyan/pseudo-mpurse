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

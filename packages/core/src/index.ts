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
  BIP84_PATH_MAINNET,
  BIP84_PATH_TESTNET,
  defaultBip84Path,
  taprootActive,
} from './networks.ts';
export type { Network, NetworkName } from './networks.ts';
export { electrum1Seed, electrum1WordsFromSeed, isValidElectrum1, splitElectrum1 } from './electrum1.ts';
export { ELECTRUM1_WORDS } from './electrum1-words.ts';
export { bip39Seed, masterKey, childKey, parsePath, derive, accountKey } from './hd.ts';
export type { HDKey, DeriveOptions } from './hd.ts';
export { publicKey, hash160, address, addressColor, addressScript, encodeAddress, wif, privateKeyFromWif, decodeAddress } from './address.ts';
export type { AccountType, AddressType, DecodedAddress } from './address.ts';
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
  TRANSFER_CODE_CHOICES,
  TRANSFER_MAX_AGE_MS,
  createTransferBundle,
  createTransferRequest,
  importTransferBundle,
  parseTransferRequest,
  transferCode,
  transferCodeChoices,
} from './transfer.ts';
export type { TransferAccount, TransferBundle, TransferKey, TransferRequest } from './transfer.ts';
export { checkPassword, PASSWORD_MIN_LENGTH } from './password.ts';
export type { PasswordCheck, PasswordProblem } from './password.ts';
export { addDecimal, compareDecimal, parseDecimal, shiftDecimal, toBigInt, toFixed } from './decimal.ts';
export type { Decimal } from './decimal.ts';
export { isAmountWithin, isFeeCovered, SATOSHI, toDecimal, toFeePerKb, toQuantity } from './amount.ts';
export { findMaxSendAmount } from './max-send.ts';
export { Counterblock } from './counterblock.ts';
export { isLedgerStopped } from './ledger-stop.ts';
export type { ApiVersion, AssetInfoCache, CachedAssetInfo, ComposeParams, Composed, CounterblockError, FetchLike, MpchainParams, RawBalance } from './counterblock.ts';
export { MAX_TX_BYTES, parseTx, serializeTx, serializeTxHex, txid, vsize } from './tx.ts';
export type { Tx, TxInput, TxOutput } from './tx.ts';
export { classifyScript, MAX_NULLDATA_BYTES, p2pkhScript, p2shScript, p2trScript, p2wpkhScript } from './script.ts';
export type { ScriptInfo } from './script.ts';
export { SIGHASH_ALL, sighashAll, sighashWitnessV0, signInputs, signP2pkhInputs } from './tx-sign.ts';
export type { SignResult } from './tx-sign.ts';
export { buildSend, checkSendIntent, checkSendOutputs, estimateSendFee, MAX_DATA_OUTPUT_SAT, MAX_SEND_DATA_TOTAL_SAT, MAX_SEND_INPUTS, sendAsset } from './send.ts';
export type { BuiltSend, MemoType, SendIntent, SendOptions, SendParams } from './send.ts';
export { isCid, monacardCid, monacardName } from './monacard.ts';
export { Esplora, EsploraError, ESPLORA_PAGE } from './esplora.ts';
export type { EsploraFetch } from './esplora.ts';
export { RateLimiter, rateLimited } from './rate-limit.ts';
export type { RateLimiterOptions } from './rate-limit.ts';
export { formatUnits, HistoryLedgerStopped, loadHistory } from './history.ts';
export type { HistoryItem, HistoryLeg } from './history.ts';
export { countUsedAccounts, GAP_LIMIT, MAX_SCAN } from './discover.ts';
export {
  BIP39_WORDLISTS,
  deriveAccountKey,
  detectBip39Language,
  isValidBasePath,
  mnemonicWords,
  normalizeMnemonic,
  seedBytes,
  seedProblem,
} from './seed.ts';
export type { Bip39Language, SeedProblem, SeedSpec, SeedVersion } from './seed.ts';
export { arc4 } from './arc4.ts';
export { assetName, decodeMp, mpAddress, MP_PREFIX } from './mp.ts';
export type { MpDecode, MpMemo, MpMessage, MpmaSend } from './mp.ts';
export { DAM_MAINNET_MAGIC, DAM_PROTO_VERSION, isDamMagic, parseDam } from './dam.ts';
export type { DamMessage, DamOptions, DamParse } from './dam.ts';
export { estimateSignedVsize, MAX_FEE_PER_BYTE, MAX_FEE_SAT, verifyTx } from './verdict.ts';
export type { AssetRecipient, PrevOut, Problem, Recipient, Verdict, VerifyOptions } from './verdict.ts';
export { inspectRaw, loadPrevOuts, MAX_RAW_INPUTS, PREV_TX_BATCH, sendInspected, signInspected } from './raw.ts';
export type { PrevOutCache } from './raw.ts';
export {
  blockHeight,
  broadcastSweepStep,
  buildSweepStep,
  checkSweepIntent,
  issuanceFlags,
  loadSweepState,
  planSweep,
  sameStep,
  signSweepStep,
  SWEEP_FLAGS,
  SWEEP_XMP_FEE,
  txConfirmations,
} from './sweep.ts';
export type { BuiltStep, OwnedAsset, SweepContext, SweepPlan, SweepState, SweepStep } from './sweep.ts';
export type { Inspected } from './raw.ts';
export { formatDelta, loadPendingAssets, summarizeMempool } from './pending.ts';
export type { PendingAssets, PendingSend } from './pending.ts';

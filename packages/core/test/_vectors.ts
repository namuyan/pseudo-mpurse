// test-vectors/ は CommonJS（参照実装の移植元がそうなので）。ESM の TypeScript からは createRequire で読む。
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const dir = (name: string): string =>
  fileURLToPath(new URL(`../../../test-vectors/${name}`, import.meta.url));

export interface WalletVector {
  name: string;
  seedVersion: 'Bip39' | 'Electrum1';
  basePath: string;
  mnemonic: string;
  accounts: [string, string][];
}

export interface Vectors {
  BIP39_PATH: string;
  ELECTRUM1_PATH: string;
  wallets: WalletVector[];
  imported: { hex: string; address: string; wif: string };
}

export interface Reference {
  electrum1Seed(words: string, wordList: string[]): Uint8Array;
  bip39Seed(mnemonic: string): Uint8Array;
  derive(seed: Uint8Array, path: string, nonCompliant?: boolean): { key: Uint8Array; chainCode: Uint8Array };
  address(priv: Uint8Array, network?: string): string;
  wif(priv: Uint8Array, network?: string): string;
  mpurseKey(seed: Uint8Array, basePath: string, index: number): Uint8Array;
  [k: string]: unknown;
}

export const vectors = require(dir('vectors.js')) as Vectors;
export const reference = require(dir('reference.js')) as Reference;
// mnemonic.js は UMD で、CommonJS では exports.Mnemonic に載る。
export const referenceWordList = (
  require(dir('external/mnemonic.js')) as { Mnemonic: { words: string[]; wc: number } }
).Mnemonic;

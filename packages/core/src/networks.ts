// ネットワーク定数（06 章 2.4）。util.bitcore.ts（参照実装）と同じ値。
//
// 参照実装の旧い値（scripthash 5・196、WIF 178）は、mainnet の WIF だけ V4 の確認が残っている。
// それまで、WIF の取り込みで受け付けるのは現行の値（176）だけにする。

export type NetworkName = 'mainnet' | 'testnet';

export interface Network {
  readonly name: NetworkName;
  /** P2PKH アドレスのバージョンバイト（mainnet: `M…`）。 */
  readonly pubkeyhash: number;
  /** P2SH アドレスのバージョンバイト。 */
  readonly scripthash: number;
  /** WIF のバージョンバイト（圧縮フラグ付きで出力する。mainnet は `T…`）。 */
  readonly wif: number;
  /** BIP32 の拡張秘密鍵・拡張公開鍵のバージョン。 */
  readonly xprv: number;
  readonly xpub: number;
}

export const MAINNET: Network = Object.freeze({
  name: 'mainnet',
  pubkeyhash: 50,
  scripthash: 55,
  wif: 176,
  xprv: 76066276,
  xpub: 76067358,
});

export const TESTNET: Network = Object.freeze({
  name: 'testnet',
  pubkeyhash: 111,
  scripthash: 117,
  wif: 239,
  xprv: 70615956,
  xpub: 70617039,
});

export function getNetwork(name: NetworkName): Network {
  if (name === 'mainnet') return MAINNET;
  if (name === 'testnet') return TESTNET;
  throw new Error(`unknown network: ${String(name)}`);
}

/** 既定の導出パス（06 章 1）。末尾の `/` の後ろに index を付ける。 */
export const ELECTRUM1_PATH = "m/0'/0/";
export const BIP39_PATH_MAINNET = "m/44'/22'/0'/0/";
export const BIP39_PATH_TESTNET = "m/44'/1'/0'/0/";

export function defaultBip39Path(network: NetworkName): string {
  return network === 'mainnet' ? BIP39_PATH_MAINNET : BIP39_PATH_TESTNET;
}

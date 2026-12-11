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
  /** segwit（bech32）アドレスの人間可読部（mainnet: `mona1…`）。Monacoin の chainparams と同じ。 */
  readonly bech32: string;
  /**
   * Taproot（witness v1）が有効になるブロック高。**この高さより前のブロックに入る取引では、P2TR へ送らない**
   * （有効化の前の witness v1 の出力は、署名なしで誰でも使える）。15 章 6。
   * mainnet は未定（BIP9 の bit 2。ロックインすると高さが決まる）なので、届かない大きな値にしてある。決まったら書き換える。
   * testnet は Monacoin Core の chainparams で ALWAYS_ACTIVE。
   */
  readonly taprootHeight: number;
}

export const MAINNET: Network = Object.freeze({
  name: 'mainnet',
  pubkeyhash: 50,
  scripthash: 55,
  wif: 176,
  xprv: 76066276,
  xpub: 76067358,
  bech32: 'mona',
  taprootHeight: 999_999_999, // 未定（無効）
});

export const TESTNET: Network = Object.freeze({
  name: 'testnet',
  pubkeyhash: 111,
  scripthash: 117,
  wif: 239,
  xprv: 70615956,
  xpub: 70617039,
  bech32: 'tmona',
  taprootHeight: 0, // ALWAYS_ACTIVE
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

/**
 * segwit（P2WPKH）アカウントの既定の導出パス（BIP84）。**BIP32 どおりの導出（準拠）で使う**: segwit は Mpurse に無く、
 * 互換を守るべき既存のアドレスが無いので、bitcore の非準拠導出（2.3）を持ち込まない（他の標準的なウォレットで復元できる）。
 */
export const BIP84_PATH_MAINNET = "m/84'/22'/0'/0/";
export const BIP84_PATH_TESTNET = "m/84'/1'/0'/0/";

export function defaultBip84Path(network: NetworkName): string {
  return network === 'mainnet' ? BIP84_PATH_MAINNET : BIP84_PATH_TESTNET;
}

/**
 * 次のブロック（`height + 1`。今の取引が入る最も早いブロック）で Taproot が有効か。高さが分からなければ false（送らない側）。
 */
export function taprootActive(network: NetworkName, height: number | null | undefined): boolean {
  if (typeof height !== 'number' || !Number.isSafeInteger(height) || height < 0) return false;
  return height + 1 >= getNetwork(network).taprootHeight;
}

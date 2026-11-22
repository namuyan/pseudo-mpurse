// 実行時の設定。ネットワークと API の URL は、設定画面で選んだ値（localStorage）を優先し、無ければビルド時の既定を使う。
// 変えたあとはページの再読み込みが要る（ネットワークごとに Vault の保存先が別。vault-store-idb.ts）。
//   VITE_NETWORK  ビルドの既定のネットワーク 'mainnet'（既定）| 'testnet'
//   VITE_API_URL  ビルドの既定のネットワークでの counterblock のエンドポイント
//   VITE_VERSION  表示するバージョン
import type { NetworkName } from '@pseudo-mpurse/core';
import { localKeyValue, Settings } from './settings.ts';

const env = import.meta.env;

export const BUILD_NETWORK: NetworkName = env['VITE_NETWORK'] === 'testnet' ? 'testnet' : 'mainnet';

/** ネットワークごとの既定の API（公開サーバー）。ビルドで指定したものは、そのネットワークにだけ使う。 */
export function defaultApiUrl(network: NetworkName): string {
  const built = env['VITE_API_URL'] as string | undefined;
  if (built && network === BUILD_NETWORK) return built;
  return network === 'testnet' ? 'https://testnet-monapa.electrum-mona.org/_t_api' : 'https://monapa.electrum-mona.org/_api';
}

const settings = new Settings(localKeyValue());

export const NETWORK: NetworkName = settings.network ?? BUILD_NETWORK;

export const API_URL: string = settings.apiUrl(NETWORK) ?? defaultApiUrl(NETWORK);

/** エクスプローラー（外部リンクの許可リスト。testnet は無し）。 */
export const EXPLORER: string | null = NETWORK === 'mainnet' ? 'https://mpchain.info' : null;

/** MONA だけの取引のエクスプローラー（mpchain.info は遅いので、MONA だけの取引はこちら）。 */
export const MONA_EXPLORER: string | null = NETWORK === 'mainnet' ? 'https://www.blockexplorer.com/monacoin' : null;

export const VERSION: string = (env['VITE_VERSION'] as string | undefined) ?? '0.0.0-dev';

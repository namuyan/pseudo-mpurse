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

/** MP（アセット）を表示できるエクスプローラー。Mainnet と Testnet で別（外部リンクの許可リスト）。 */
export const EXPLORER: string = NETWORK === 'mainnet' ? 'https://mpchain.info' : 'https://testnet.mpchain.info';

/** MONA の取引のエクスプローラー（Blockbook。以前の blockexplorer.com は「存在しない取引」と答えるようになったので使わない）。`{txid}` を置き換える。 */
export const MONA_TX_URL: string =
  NETWORK === 'mainnet'
    ? 'https://blockbook.electrum-mona.org/tx/{txid}'
    : 'https://testnet-blockbook.electrum-mona.org/tx/{txid}';

export const VERSION: string = (env['VITE_VERSION'] as string | undefined) ?? '0.0.0-dev';

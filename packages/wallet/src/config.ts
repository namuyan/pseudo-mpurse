// ビルド時の設定（Vite の環境変数。10 章: mainnet と testnet は別のオリジンに別のビルドで配る）。
//   VITE_NETWORK  'mainnet'（既定）| 'testnet'
//   VITE_API_URL  counterblock のエンドポイント（既定は network ごとの公開サーバー）
//   VITE_VERSION  表示するバージョン
import type { NetworkName } from '@pseudo-mpurse/core';

const env = import.meta.env;

export const NETWORK: NetworkName = env['VITE_NETWORK'] === 'testnet' ? 'testnet' : 'mainnet';

export const API_URL: string =
  (env['VITE_API_URL'] as string | undefined) ??
  (NETWORK === 'testnet' ? 'https://testnet-monapa.electrum-mona.org/_t_api' : 'https://monapa.electrum-mona.org/_api');

/** エクスプローラー（外部リンクの許可リスト。testnet は無し）。 */
export const EXPLORER: string | null = NETWORK === 'mainnet' ? 'https://mpchain.info' : null;

export const VERSION: string = (env['VITE_VERSION'] as string | undefined) ?? '0.0.0-dev';

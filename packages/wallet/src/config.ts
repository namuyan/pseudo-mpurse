// 実行時の設定。ネットワークは設定画面で選んだ値（localStorage）で、無ければ Mainnet。ビルド時にネットワークは指定しない
// （ウォレットは Mainnet・Testnet の両方を持つ。Q39）。API の URL も、設定画面の値が無ければネットワークごとの公開サーバー。
// 変えたあとはページの再読み込みが要る（ネットワークごとに Vault の保存先が別。vault-store-idb.ts）。
//   VITE_VERSION  表示するバージョン
import type { NetworkName } from '@pseudo-mpurse/core';
import { localKeyValue, Settings } from './settings.ts';

const env = import.meta.env;

/** ネットワークごとの既定の API（公開サーバー）。 */
export function defaultApiUrl(network: NetworkName): string {
  return network === 'testnet' ? 'https://testnet-monapa.electrum-mona.org/_t_api' : 'https://monapa.electrum-mona.org/_api';
}

const settings = new Settings(localKeyValue());

export const NETWORK: NetworkName = settings.network ?? 'mainnet';

export const API_URL: string = settings.apiUrl(NETWORK) ?? defaultApiUrl(NETWORK);

/** MP（アセット）を表示できるエクスプローラー。Mainnet と Testnet で別（外部リンクの許可リスト）。 */
export const EXPLORER: string = NETWORK === 'mainnet' ? 'https://mpchain.info' : 'https://testnet.mpchain.info';

/** MONA の取引のエクスプローラー（Blockbook。以前の blockexplorer.com は「存在しない取引」と答えるようになったので使わない）。`{txid}` を置き換える。 */
export const MONA_TX_URL: string =
  NETWORK === 'mainnet'
    ? 'https://blockbook.electrum-mona.org/tx/{txid}'
    : 'https://testnet-blockbook.electrum-mona.org/tx/{txid}';

/**
 * MONA の履歴の情報源（Blockbook の API）。ネットワークごとに別。CSP の connect-src（vercel.json）にも同じホストを書く。
 * 使えないときは、利用者に確かめてから Counterblock の経路（重い）に切り替える（history.tsx）。
 */
export const BLOCKBOOK_API: string =
  NETWORK === 'mainnet'
    ? 'https://blockbook.electrum-mona.org/api/v2'
    : 'https://testnet-blockbook.electrum-mona.org/api/v2';

export const VERSION: string = (env['VITE_VERSION'] as string | undefined) ?? '0.0.0-dev';

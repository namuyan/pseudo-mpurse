// 実行時の設定。ネットワークは設定画面で選んだ値（localStorage）で、無ければ Mainnet。ビルド時にネットワークは指定しない
// （ウォレットは Mainnet・Testnet の両方を持つ。Q39）。API の URL も、設定画面の値が無ければネットワークごとの公開サーバー。
// 変えたあとはページの再読み込みが要る（ネットワークごとに Vault の保存先が別。vault-store-idb.ts）。
//   VITE_VERSION  表示するバージョン（vite.config.ts が、無ければ package.json の版とコミットから作る）
import type { NetworkName } from '@pseudo-mpurse/core';
import { localKeyValue, Settings } from './settings.ts';

const env = import.meta.env;

/**
 * ネットワークごとの既定の API（counterblock の JSON-RPC の URL）。monapablock（Monaparty v11）で、同じオリジンの `/v2` の API v2 を使う。
 * 設定画面で旧来の counterblock（`https://monapa.electrum-mona.org/_api`。API v1）も指定できる（どちらかは `Counterblock.apiVersion` が判定する）。
 */
export function defaultApiUrl(network: NetworkName): string {
  return network === 'testnet' ? 'https://mb-t.monachaya.party/api' : 'https://mb.monachaya.party/api';
}

/** ネットワークごとの既定の esplora（monapablock の `/esplora`）。設定画面で `https://esplora.electrum-mona.org/api` なども指定できる。 */
export function defaultEsploraUrl(network: NetworkName): string {
  return network === 'testnet' ? 'https://mb-t.monachaya.party/esplora' : 'https://mb.monachaya.party/esplora';
}

/** 既定の IPFS 画像サーバー（モナカードのサムネイル。`<URL>/<CID>` で画像が返る）。ネットワークによらず同じ。 */
export function defaultIpfsUrl(_network: NetworkName): string {
  return 'https://monachaya.party/ipfs';
}

const settings = new Settings(localKeyValue());

export const NETWORK: NetworkName = settings.network ?? 'mainnet';

export const API_URL: string = settings.apiUrl(NETWORK) ?? defaultApiUrl(NETWORK);

/** MP（アセット）を表示できるエクスプローラー。Mainnet と Testnet で別（外部リンクの許可リスト）。 */
export const EXPLORER: string = NETWORK === 'mainnet' ? 'https://mpchain.info' : 'https://testnet.mpchain.info';

/** MONA の取引のエクスプローラー（esplora。以前の blockexplorer.com は「存在しない取引」と答えるようになったので使わない）。`{txid}` を置き換える。 */
export const MONA_TX_URL: string =
  NETWORK === 'mainnet'
    ? 'https://esplora.electrum-mona.org/tx/{txid}'
    : 'https://esplora.electrum-mona.org/testnet/tx/{txid}';

/**
 * MONA の履歴の情報源（esplora の API）。ネットワークごとに別で、設定画面で変えられる（API の URL と同じ。公開版は CSP の connect-src（vercel.json）が許す公式のホストだけ）。
 * 使えないときは、利用者に確かめてから Counterblock の経路（重い）に切り替える（history.tsx）。
 */
export const ESPLORA_API: string = settings.esploraUrl(NETWORK) ?? defaultEsploraUrl(NETWORK);

/** モナカードのサムネイルの取得先（アプリの文脈だけで使う）。設定画面で変えられる（公開版は CSP の connect-src が許すホストだけ）。 */
export const IPFS_IMAGE_URL: string = settings.ipfsUrl(NETWORK) ?? defaultIpfsUrl(NETWORK);

export const VERSION: string = (env['VITE_VERSION'] as string | undefined) ?? '0.0.0-dev';

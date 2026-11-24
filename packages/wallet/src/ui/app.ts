// 画面全体で共有するもの（サービス・設定・状態・遷移）。`App.tsx` が作って、`AppCtx` で配る。

import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import type { Counterblock, NetworkName } from '@pseudo-mpurse/core';
import type { AccountInfo } from '../accounts.ts';
import type { ApprovedOrigins } from '../approved-origins.ts';
import type { RequestBroker } from '../request-broker.ts';
import type { Environment } from '../context.ts';
import type { GateState } from '../gate.ts';
import type { Lang, Translate } from '../i18n.ts';
import type { Route, VaultState } from '../routes.ts';
import type { Settings } from '../settings.ts';
import type { UnlockSession } from '../unlock.ts';
import type { AssetInfoDb } from '../asset-info.ts';
import type { ThumbnailService, ThumbnailStore } from '../thumbnails.ts';
import type { WalletService } from '../wallet-service.ts';

export interface App {
  readonly service: WalletService;
  readonly session: UnlockSession;
  readonly settings: Settings;
  readonly cb: Counterblock;
  /** モナカードのサムネイル（アプリの文脈だけ。ブラウザの文脈・要求の処理では null）。 */
  readonly thumbs: { readonly service: ThumbnailService; readonly store: ThumbnailStore } | null;
  /** アセットの情報（サブアセットの表示名・説明・分割可否）の保存。ブラウザ・アプリの両方で使う（API の呼び出しを減らす）。 */
  readonly assetInfo: AssetInfoDb;
  /** サイトからの要求の受け口（シムが開いたポップアップでだけ、opener がある）。 */
  readonly broker: RequestBroker;
  /** 承認済みのサイト。 */
  readonly approved: ApprovedOrigins;
  readonly network: NetworkName;
  /** MP を表示できるエクスプローラーの基点。 */
  readonly explorer: string;
  /** MONA だけの取引のエクスプローラー（`{txid}` のテンプレート）。 */
  readonly monaTxUrl: string;
  readonly version: string;
  readonly env: Environment;
  readonly gate: GateState;
  readonly lang: Lang;
  readonly t: Translate;
  readonly vault: VaultState;
  readonly accounts: readonly AccountInfo[];
  /** 選択中のアカウント（解錠中のみ）。 */
  readonly selected: AccountInfo | null;
  readonly go: (route: Route) => void;
  /** Vault の状態とアカウントを読み直して、画面を更新する。 */
  readonly refresh: () => Promise<void>;
  /** Counterblock の API が応答しない（残高の読み込みが長く終わらない）と分かっているか。設定画面のネットワークの欄に赤字で知らせる。 */
  readonly apiOffline: boolean;
  readonly setApiOffline: (offline: boolean) => void;
  readonly setLang: (lang: Lang) => void;
  readonly select: (address: string) => void;
  readonly acceptTerms: () => void;
  readonly skipInstall: () => void;
}

export const AppCtx = createContext<App>(null as unknown as App);
export const useApp = (): App => useContext(AppCtx);

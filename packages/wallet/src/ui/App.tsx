// 画面の入口: サービスの組み立て、Vault の状態、hash ルーター、ロックの監視、共通のバー・ナビゲーション。
import { Sweep } from './screens/sweep.tsx';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { Counterblock, rateLimited } from '@pseudo-mpurse/core';
import { ApprovedOrigins } from '../approved-origins.ts';
import { RequestBroker } from '../request-broker.ts';
import type { AccountInfo } from '../accounts.ts';
import { API_URL, EXPLORER, IPFS_IMAGE_URL, MONA_TX_URL, NETWORK, VERSION } from '../config.ts';
import { readEnvironment } from '../context.ts';
import { gateStateOf } from '../gate.ts';
import { counterblockLimiter, ipfsLimiter } from '../limiters.ts';
import { translator, type Lang } from '../i18n.ts';
import { hashOf, parseHash, resolveRoute, type Boot, type Route, type VaultState } from '../routes.ts';
import { localKeyValue, Settings } from '../settings.ts';
import { shrinkImage } from '../thumbnail-shrink.ts';
import { AssetInfoDb } from '../asset-info.ts';
import { IdbAssetInfoStore } from '../asset-info-store-idb.ts';
import { IdbThumbnailStore } from '../thumbnail-store-idb.ts';
import { ThumbnailService } from '../thumbnails.ts';
import { UnlockSession } from '../unlock.ts';
import { IdbVaultStore } from '../vault-store-idb.ts';
import { WalletService } from '../wallet-service.ts';
import { AppCtx, type App as AppValue } from './app.ts';
import { ErrorHelp } from './components.tsx';
import { uncaughtSummary } from '../error-report.ts';
import { Accounts, Export } from './screens/manage.tsx';
import { Connect, Gate, Install, Terms } from './screens/intro.tsx';
import { Info, Settings as SettingsScreen } from './screens/settings.tsx';
import { Create, Restore, Unlock } from './screens/setup.tsx';
import { Transfer } from './screens/transfer.tsx';
import { Request, ShimOutdated, Wait } from './screens/request.tsx';
import { History } from './screens/history.tsx';
import { Home, Receive, Send, Sign } from './screens/wallet.tsx';

const NAV: { route: Route; label: 'nav.balance' | 'nav.send' | 'nav.history' | 'nav.list' | 'nav.settings' }[] = [
  { route: 'home', label: 'nav.balance' },
  { route: 'send', label: 'nav.send' },
  { route: 'history', label: 'nav.history' },
  { route: 'accounts', label: 'nav.list' },
  { route: 'settings', label: 'nav.settings' },
];

/** 別のタブに、Vault ができたことを知らせる（秘密は含めない。待機中のポップアップが検知する。04 章）。 */
function announceVault(): void {
  const channel = new BroadcastChannel('pseudo-mpurse');
  channel.postMessage({ type: 'vault-ready' });
  channel.close();
}

function createServices() {
  const kv = localKeyValue();
  const settings = new Settings(kv, navigator.languages);
  const approved = new ApprovedOrigins(kv);
  // サイトが開いたポップアップ（/connect/）だけが、要求を受け付ける。
  const broker = new RequestBroker(readEnvironment().entry === 'connect' ? window.opener : null);
  const session = new UnlockSession(settings.autoLockMs);
  // API v1 / v2 は、最初に使うときに判定する（ネットワークは API v2 の応答と照合する）
  const cb = new Counterblock(API_URL, rateLimited(counterblockLimiter, (url, init) => fetch(url, { ...init, credentials: 'omit', referrerPolicy: 'no-referrer' })), { network: NETWORK });
  // アセットの情報（公開情報）は、両方の文脈で保存する。API の呼び出しを減らすため。送金の検証では、分割の可否の照合にも使う
  const assetInfo = new AssetInfoDb(new IdbAssetInfoStore(NETWORK));
  const service = new WalletService({
    store: new IdbVaultStore(NETWORK),
    other: { network: NETWORK === 'mainnet' ? ('testnet' as const) : ('mainnet' as const), store: new IdbVaultStore(NETWORK === 'mainnet' ? 'testnet' : 'mainnet') },
    session,
    network: NETWORK,
    gate: () => gateStateOf(readEnvironment()),
    cb,
    persist: async () => navigator.storage?.persist?.(), // 保存した時点で、永続化を要求する（Firefox は許可を求める）
    announce: announceVault,
    knownDivisible: (asset) => assetInfo.divisible(asset),
  });
  // モナカードのサムネイルは、アプリの文脈だけ（ブラウザ（複製）側の記憶容量は増やさない）
  const store = new IdbThumbnailStore(NETWORK);
  const thumbs =
    gateStateOf(readEnvironment()).context === 'app'
      ? { store, service: new ThumbnailService({ store, baseUrl: () => IPFS_IMAGE_URL, fetchImage: rateLimited(ipfsLimiter, (url, init) => fetch(url, init)), shrink: shrinkImage }) }
      : null;
  return { settings, session, cb, thumbs, assetInfo, service, broker, approved };
}

export function App() {
  const services = useMemo(createServices, []);
  const { settings, session, service, broker } = services;
  const [lang, setLangState] = useState<Lang>(settings.lang);
  const [vault, setVault] = useState<VaultState | null>(null);
  const [accounts, setAccounts] = useState<readonly AccountInfo[]>([]);
  const [selectedAddress, setSelectedAddress] = useState<string | null>(settings.selected);
  const [hash, setHash] = useState(location.hash);
  const [termsAccepted, setTermsAccepted] = useState(settings.termsAccepted);
  const [installSkipped, setInstallSkipped] = useState(false);
  const [apiOffline, setApiOffline] = useState(false);
  const [, setRequestTick] = useState(0);
  // 捕まえなかった例外（最初の 1 件）。閉じるまで、相談の案内を出す（09 章 5.1。どこにも送らない）
  const [uncaught, setUncaught] = useState<string | null>(null);

  const refresh = async (): Promise<void> => {
    setVault(await service.status());
    setAccounts(service.accounts());
  };

  // 文脈ごとに色を変える（アプリは青、ブラウザは褐色。styles.css）。
  useEffect(() => {
    document.body.dataset['ctx'] = gateStateOf(readEnvironment()).context;
  });

  useEffect(() => {
    void refresh();
    const onHash = () => setHash(location.hash);
    // 画面に戻ったとき、時刻の比較でロックを反映する（バックグラウンドではタイマーが止まる。06 章 6.1）。
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    window.addEventListener('hashchange', onHash);
    document.addEventListener('visibilitychange', onVisible);
    const stop = session.watch(() => void refresh());
    // サイトからの要求: メッセージを受けて、`ready` を送る。要求が増減したら画面を更新する。
    const onMessage = (e: MessageEvent) => broker.handle(e);
    window.addEventListener('message', onMessage);
    const unsubscribe = broker.subscribe(() => setRequestTick((n) => n + 1));
    broker.sendReady();
    const onError = (e: ErrorEvent) => setUncaught((u) => u ?? uncaughtSummary(e.error ?? e.message));
    const onRejection = (e: PromiseRejectionEvent) => setUncaught((u) => u ?? uncaughtSummary(e.reason));
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
      window.removeEventListener('message', onMessage);
      unsubscribe();
      window.removeEventListener('hashchange', onHash);
      document.removeEventListener('visibilitychange', onVisible);
      stop();
    };
  }, []);

  // 要求をすべて返したら、少し待って（続けて要求が来るかもしれないので）ウィンドウを閉じる。
  const answered = broker.answered;
  const pendingCount = broker.size;
  useEffect(() => {
    if (!broker.attached || answered === 0 || pendingCount > 0 || broker.outdated) return; // 古いシムの案内は、自動では閉じない
    const timer = setTimeout(() => window.close(), 600);
    return () => clearTimeout(timer);
  }, [answered, pendingCount]);

  if (vault === null) return null; // 起動時の読み込み中

  const env = readEnvironment();
  const gate = gateStateOf(env);
  const boot: Boot = { entry: env.entry, gate, standalone: env.standalone, vault, termsAccepted, installSkipped, opener: broker.attached };
  const route = resolveRoute(parseHash(hash), boot);
  const t = translator(lang);
  const selected = accounts.find((a) => a.address === selectedAddress) ?? accounts[0] ?? null;

  const value: AppValue = {
    ...services,
    network: NETWORK,
    explorer: EXPLORER,
    monaTxUrl: MONA_TX_URL,
    version: VERSION,
    env,
    gate,
    lang,
    t,
    vault,
    accounts,
    selected,
    go: (r) => {
      location.hash = hashOf(r);
    },
    refresh,
    apiOffline,
    setApiOffline,
    setLang: (l) => {
      settings.lang = l;
      setLangState(l);
    },
    select: (address) => {
      settings.selected = address;
      setSelectedAddress(address);
    },
    acceptTerms: () => {
      settings.termsAccepted = true;
      setTermsAccepted(true);
    },
    skipInstall: () => setInstallSkipped(true),
  };

  // 利用者の操作で、自動ロックの時間を延ばす。
  const touch = () => session.touch();

  return (
    <AppCtx.Provider value={value}>
      <div id="shell" onClick={touch} onKeyDown={touch} style="display:contents">
        <div class="bar">
          <span class={`badge ${gate.context}`}>{gate.context === 'app' ? t('ctx.app') : t('ctx.browser')}</span>
          {NETWORK === 'testnet' && <span class="badge net">{t('common.network.testnet')}</span>}
          {vault === 'unlocked' ? (
            <button class="link" onClick={() => { service.lock(); void refresh(); }}>{t('bar.lock')}</button>
          ) : (
            <span class="muted">{vault === 'locked' ? t('bar.locked') : ''}</span>
          )}
        </div>
        {broker.attached && broker.origin !== null && route !== 'terms' && (
          // 要求元のオリジンを、常に見える位置に出す（スクロールしても消えない。08 章 1）。
          <div class="origin-bar mono">{t('request.origin', { origin: broker.origin })}</div>
        )}
        {uncaught !== null && (
          <div class="notice caution-box uncaught" role="alert">
            <p class="warn">{t('help.uncaught')}</p>
            <ErrorHelp summary={uncaught} />
            <button class="secondary" onClick={() => setUncaught(null)}>{t('common.close')}</button>
          </div>
        )}
        {broker.outdated ? <ShimOutdated /> : renderRoute(route)}
        {vault === 'unlocked' && !gate.request && (
          <nav class="nav">
            {NAV.map((n) => <a key={n.route} class={route === n.route ? 'on' : ''} href={hashOf(n.route)}>{t(n.label)}</a>)}
          </nav>
        )}
      </div>
    </AppCtx.Provider>
  );
}

function renderRoute(route: Route) {
  switch (route) {
    case 'connect': return <Connect />;
    case 'request': return <Request />;
    case 'wait': return <Wait />;
    case 'install': return <Install />;
    case 'terms': return <Terms />;
    case 'gate': return <Gate />;
    case 'create': return <Create />;
    case 'restore': return <Restore />;
    case 'unlock': return <Unlock />;
    case 'home': return <Home />;
    case 'send': return <Send />;
    case 'receive': return <Receive />;
    case 'history': return <History />;
    case 'sign': return <Sign />;
    case 'accounts': return <Accounts />;
    case 'export': return <Export />;
    case 'transfer': return <Transfer />;
    case 'settings': return <SettingsScreen />;
    case 'sweep': return <Sweep />;
    case 'info': return <Info />;
  }
}

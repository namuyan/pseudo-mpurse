// 画面の入口: サービスの組み立て、Vault の状態、hash ルーター、ロックの監視、共通のバー・ナビゲーション。
import { useEffect, useMemo, useState } from 'preact/hooks';
import { Counterblock } from '@pseudo-mpurse/core';
import type { AccountInfo } from '../accounts.ts';
import { API_URL, EXPLORER, NETWORK, VERSION } from '../config.ts';
import { readEnvironment } from '../context.ts';
import { gateStateOf } from '../gate.ts';
import { translator, type Lang } from '../i18n.ts';
import { hashOf, parseHash, resolveRoute, type Boot, type Route, type VaultState } from '../routes.ts';
import { localKeyValue, Settings } from '../settings.ts';
import { UnlockSession } from '../unlock.ts';
import { IdbVaultStore } from '../vault-store-idb.ts';
import { WalletService } from '../wallet-service.ts';
import { AppCtx, type App as AppValue } from './app.ts';
import { Accounts, Export } from './screens/manage.tsx';
import { Connect, Gate, Install, Terms } from './screens/intro.tsx';
import { Info, Settings as SettingsScreen } from './screens/settings.tsx';
import { Create, Restore, Unlock } from './screens/setup.tsx';
import { Transfer } from './screens/transfer.tsx';
import { Home, Receive, Send, Sign } from './screens/wallet.tsx';

const NAV: { route: Route; label: 'nav.balance' | 'nav.send' | 'nav.list' | 'nav.settings' }[] = [
  { route: 'home', label: 'nav.balance' },
  { route: 'send', label: 'nav.send' },
  { route: 'accounts', label: 'nav.list' },
  { route: 'settings', label: 'nav.settings' },
];

function createServices() {
  const settings = new Settings(localKeyValue(), navigator.languages);
  const session = new UnlockSession(settings.autoLockMs);
  const cb = new Counterblock(API_URL, (url, init) => fetch(url, { ...init, credentials: 'omit', referrerPolicy: 'no-referrer' }));
  const service = new WalletService({
    store: new IdbVaultStore(NETWORK),
    other: { network: NETWORK === 'mainnet' ? ('testnet' as const) : ('mainnet' as const), store: new IdbVaultStore(NETWORK === 'mainnet' ? 'testnet' : 'mainnet') },
    session,
    network: NETWORK,
    gate: () => gateStateOf(readEnvironment()),
    cb,
    persist: async () => navigator.storage?.persist?.(), // 保存した時点で、永続化を要求する（Firefox は許可を求める）
  });
  return { settings, session, cb, service };
}

export function App() {
  const services = useMemo(createServices, []);
  const { settings, session, service } = services;
  const [lang, setLangState] = useState<Lang>(settings.lang);
  const [vault, setVault] = useState<VaultState | null>(null);
  const [accounts, setAccounts] = useState<readonly AccountInfo[]>([]);
  const [selectedAddress, setSelectedAddress] = useState<string | null>(settings.selected);
  const [hash, setHash] = useState(location.hash);
  const [termsAccepted, setTermsAccepted] = useState(settings.termsAccepted);
  const [installSkipped, setInstallSkipped] = useState(false);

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
    return () => {
      window.removeEventListener('hashchange', onHash);
      document.removeEventListener('visibilitychange', onVisible);
      stop();
    };
  }, []);

  if (vault === null) return null; // 起動時の読み込み中

  const env = readEnvironment();
  const gate = gateStateOf(env);
  const boot: Boot = { entry: env.entry, gate, standalone: env.standalone, vault, termsAccepted, installSkipped };
  const route = resolveRoute(parseHash(hash), boot);
  const t = translator(lang);
  const selected = accounts.find((a) => a.address === selectedAddress) ?? accounts[0] ?? null;

  const value: AppValue = {
    ...services,
    network: NETWORK,
    explorer: EXPLORER,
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
        {renderRoute(route)}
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
    case 'install': return <Install />;
    case 'terms': return <Terms />;
    case 'gate': return <Gate />;
    case 'create': return <Create />;
    case 'restore': return <Restore />;
    case 'unlock': return <Unlock />;
    case 'home': return <Home />;
    case 'send': return <Send />;
    case 'receive': return <Receive />;
    case 'sign': return <Sign />;
    case 'accounts': return <Accounts />;
    case 'export': return <Export />;
    case 'transfer': return <Transfer />;
    case 'settings': return <SettingsScreen />;
    case 'info': return <Info />;
  }
}

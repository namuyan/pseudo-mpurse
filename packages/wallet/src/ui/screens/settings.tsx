// 設定と情報（診断表示）。
import { useEffect, useState } from 'preact/hooks';
import type { NetworkName } from '@pseudo-mpurse/core';
import { defaultApiUrl, defaultEsploraUrl, defaultIpfsUrl } from '../../config.ts';
import { AUTO_LOCK_CHOICES, isApiUrl } from '../../settings.ts';
import { EXTERNAL_LINKS } from '../../routes.ts';
import { errorMessage, type MessageKey } from '../../i18n.ts';
import { describeError } from '../../errors.ts';
import { readEnvironment } from '../../context.ts';
import { useApp } from '../app.ts';
import { ErrorLine, ExternalLink, PersistLine, Screen, useAction, useStorage } from '../components.tsx';
import { formatBytes, remainingMinutes } from '../../ui-logic.ts';
import type { CardAsset } from '../../thumbnails.ts';

const AUTO_LOCK_KEYS: Record<(typeof AUTO_LOCK_CHOICES)[number], MessageKey> = {
  1: 'settings.after1m',
  5: 'settings.after5m',
  10: 'settings.after10m',
  30: 'settings.after30m',
};

/** 接続済みのサイト（承認したオリジンと公開したアドレス）。取り消すと、次の接続でまた承認を求める。 */
function ConnectedSites() {
  const { t, approved, accounts } = useApp();
  const [, bump] = useState(0);
  const sites = approved.list();
  return (
    <>
      <h2>{t('settings.sites')}</h2>
      <p class="muted">{t('settings.sitesNote')}</p>
      {sites.length === 0 && <p class="muted">{t('settings.sitesNone')}</p>}
      {sites.map((s) => (
        <div class="balance" key={s.origin}>
          <span class="mono">{s.origin}<br /><span class="muted">{accounts.find((a) => a.address === s.address)?.name ?? s.address}</span></span>
          <button class="secondary" onClick={() => { approved.revoke(s.origin); bump((n) => n + 1); }}>{t('settings.sitesRevoke')}</button>
        </div>
      ))}
    </>
  );
}

/** ネットワークと API の URL。ネットワークごとに別のウォレット（Vault）を持つので、切り替えると読み込み直す。 */
function NetworkSettings() {
  const { t, settings, network, apiOffline, gate, cb } = useApp();
  const [selected, setSelected] = useState<NetworkName>(network);
  // 今の接続（保存済みの URL）が API v2 か v1 か（判定は URL ごとに 1 回。Counterblock が覚えている）
  const [version, setVersion] = useState<string>(t('settings.apiVersion.checking'));
  useEffect(() => {
    cb.apiVersion().then(
      (v) => setVersion(t(v === 'v2' ? 'settings.apiVersion.v2' : 'settings.apiVersion.v1')),
      (e: unknown) => setVersion(t('settings.apiVersion.failed', { message: errorMessage(t, describeError(e)) })),
    );
  }, [cb]);
  const [url, setUrl] = useState(settings.apiUrl(network) ?? '');
  const [bb, setBb] = useState(settings.esploraUrl(network) ?? '');
  const [ipfs, setIpfs] = useState(settings.ipfsUrl(network) ?? '');
  const showIpfs = gate.context === 'app'; // サムネイルはアプリだけ
  const [invalid, setInvalid] = useState(false);
  const [confirmTestnet, setConfirmTestnet] = useState(false);
  const choose = (n: NetworkName) => {
    setConfirmTestnet(false);
    setSelected(n);
    setUrl(settings.apiUrl(n) ?? '');
    setBb(settings.esploraUrl(n) ?? '');
    setIpfs(settings.ipfsUrl(n) ?? '');
    setInvalid(false);
  };
  const changed = selected !== network || url.trim() !== (settings.apiUrl(network) ?? '') || bb.trim() !== (settings.esploraUrl(network) ?? '') || ipfs.trim() !== (settings.ipfsUrl(network) ?? '');
  const apply = (value: string, esplora: string, ipfsUrl: string) => {
    if ([value, esplora, ipfsUrl].some((u) => u !== '' && !isApiUrl(u))) {
      setInvalid(true);
      return;
    }
    // Testnet へは、注意を読んでもらってから切り替える（誤って切り替えないように。Q39）
    if (selected === 'testnet' && network !== 'testnet' && !confirmTestnet) {
      setConfirmTestnet(true);
      return;
    }
    settings.setApiUrl(selected, value === '' ? null : value);
    settings.setEsploraUrl(selected, esplora === '' ? null : esplora);
    settings.setIpfsUrl(selected, ipfsUrl === '' ? null : ipfsUrl);
    settings.network = selected;
    location.reload();
  };
  return (
    <>
      <h2>{t('settings.network')}</h2>
      {apiOffline && <p class="warn" role="alert">{t('settings.apiOffline')}</p>}
      <p class="muted">{t('settings.networkNote')}</p>
      <select value={selected} onChange={(e) => choose(e.currentTarget.value as NetworkName)}>
        <option value="mainnet">Mainnet</option>
        <option value="testnet">Testnet</option>
      </select>
      <label>{t('settings.api')}</label>
      <input class="mono" autocomplete="off" spellcheck={false} placeholder={defaultApiUrl(selected)} value={url} onInput={(e) => { setUrl(e.currentTarget.value); setInvalid(false); }} />
      {selected === network && <p class="muted" data-testid="api-version">{version}</p>}
      <label>{t('settings.esplora')}</label>
      <input class="mono" autocomplete="off" spellcheck={false} placeholder={defaultEsploraUrl(selected)} value={bb} onInput={(e) => { setBb(e.currentTarget.value); setInvalid(false); }} />
      {showIpfs && (
        <>
          <label>{t('settings.ipfs')}</label>
          <input class="mono" autocomplete="off" spellcheck={false} placeholder={defaultIpfsUrl(selected)} value={ipfs} onInput={(e) => { setIpfs(e.currentTarget.value); setInvalid(false); }} />
        </>
      )}
      <p class="muted">{t('settings.apiNote')}</p>
      {invalid && <p class="warn" role="alert">{t('settings.apiInvalid')}</p>}
      {selected === 'testnet' && network !== 'testnet' && <p class="warn" role="alert">{t('network.testnetWarn')}</p>}
      {/* 変更が無いときは押せない（押しても何も変わらず、読み込み直すだけなので） */}
      <button disabled={!changed} onClick={() => apply(url.trim(), bb.trim(), ipfs.trim())}>{!changed ? t('settings.noChange') : confirmTestnet ? t('network.testnetConfirm') : t('settings.apply')}</button>
      <button class="secondary" disabled={url === '' && bb === '' && ipfs === '' && settings.apiUrl(selected) === null && settings.esploraUrl(selected) === null && settings.ipfsUrl(selected) === null} onClick={() => { setUrl(''); setBb(''); setIpfs(''); apply('', '', ''); }}>{t('settings.apiReset')}</button>
    </>
  );
}

/** モナカードのサムネイル（アプリだけ）。所有するすべてのアカウントのモナカードについて、画像の CID を確かめ、変わったもの・取り逃したものを取り込む。 */
function ThumbnailSettings() {
  const { t, thumbs, cb, accounts, assetInfo } = useApp();
  const [stats, setStats] = useState<{ count: number; bytes: number } | null>(null);
  // 'collect': 持っているアセットを集めている。[done, total, startedAt]: 画像を取っている（startedAt は取る画像が決まった時刻）
  const [progress, setProgress] = useState<'collect' | [number, number, number] | null>(null);
  const [result, setResult] = useState<{ fetched: number; current: number; failed: number } | null>(null);
  const action = useAction();
  const refreshStats = () => void thumbs?.store.stats().then(setStats, () => setStats(null));
  useEffect(refreshStats, []);
  if (thumbs === null) return null;
  /** 「（あと X 分）」。1 枚目が終わるまでは出さない（ui-logic.ts）。 */
  const remaining = ([done, total, startedAt]: [number, number, number]) => {
    const minutes = remainingMinutes(Date.now() - startedAt, done, total);
    return minutes === null ? '' : t('settings.thumbsRemaining', { minutes: String(minutes) });
  };
  const check = () =>
    void action.run(async () => {
      setResult(null);
      setProgress('collect');
      try {
        // 持っているアセットを、アカウントごとに、すべてのページから集める（1 ページ 50 件）。残高はアカウントごとに 1 回だけ取る。
        // 画像を取るのは、このあと CID を保存済みのものと比べて、新しい・変わったものだけ（thumbnails.ts）。
        const owned: CardAsset[] = [];
        await assetInfo.ready;
        for (const account of accounts) {
          const all = await cb.getAllBalances(account.address);
          for (let page = 1; page <= 20; page++) {
            const r = await cb.getBalances(account.address, page, 50, assetInfo, { all });
            for (const a of r.data as { asset: unknown; description?: unknown }[]) owned.push({ asset: String(a.asset), description: a.description });
            if (page * 50 >= Number(r.total)) break;
          }
        }
        const startedAt = Date.now();
        setResult(await thumbs.service.sync(owned, { retryFailed: true, onProgress: (done, total) => setProgress([done, total, startedAt]) }));
      } finally {
        setProgress(null);
        refreshStats();
      }
    });
  return (
    <>
      <h2>{t('settings.thumbs')}</h2>
      <p class="muted">{t('settings.thumbsNote')}</p>
      {stats !== null && <p>{t('settings.thumbsStored', { count: String(stats.count), size: formatBytes(stats.bytes) })}</p>}
      <ErrorLine error={action.error} />
      {progress === 'collect' && <p class="muted" role="status">{t('settings.thumbsCollecting')}</p>}
      {Array.isArray(progress) && (
        <p class="muted" role="status">
          {t('settings.thumbsChecking', { done: String(progress[0]), total: String(progress[1]) })}
          {remaining(progress)}
        </p>
      )}
      {result !== null && <p class="notice" role="status">{t('settings.thumbsResult', { fetched: String(result.fetched), current: String(result.current), failed: String(result.failed) })}</p>}
      <button class="secondary" disabled={action.busy} onClick={check}>{t('settings.thumbsCheck')}</button>
      <button class="secondary" disabled={action.busy || stats === null || stats.count === 0} onClick={() => void thumbs.store.clear().then(() => { setResult(null); refreshStats(); })}>{t('settings.thumbsClear')}</button>
    </>
  );
}

export function Settings() {
  const { t, lang, setLang, settings, session, service, gate, go, refresh } = useApp();
  const storage = useStorage();
  const [minutes, setMinutes] = useState(() => settings.autoLockMs / 60_000);
  const [saved, setSaved] = useState(false);
  const [langSaved, setLangSaved] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [segwit, setSegwit] = useState(() => settings.segwit);
  const action = useAction();
  return (
    <Screen title={t('settings.title')}>
      <label>{t('settings.language')}</label>
      <select
        value={lang}
        onChange={(e) => {
          setLang(e.currentTarget.value as 'ja' | 'en');
          setLangSaved(true);
        }}
      >
        <option value="ja">日本語</option>
        <option value="en">English</option>
      </select>
      {langSaved && <p class="notice" role="status">{t('settings.languageSaved')}</p>}
      <label>{t('settings.autoLock')}</label>
      <select
        value={minutes}
        onChange={(e) => {
          const m = Number(e.currentTarget.value) as (typeof AUTO_LOCK_CHOICES)[number];
          settings.autoLockMinutes = m;
          setMinutes(m);
          session.setTimeoutMs(m * 60_000);
          setSaved(true);
        }}
      >
        {AUTO_LOCK_CHOICES.map((m) => <option key={m} value={m}>{t(AUTO_LOCK_KEYS[m])}</option>)}
      </select>
      {saved && <p class="notice" role="status">{t('settings.autoLockSaved')}</p>}
      <h2>{t('settings.storage')}</h2>
      <PersistLine />
      <p>{t('settings.usage', { value: storage.usage })}</p>
      <ConnectedSites />
      <NetworkSettings />
      {gate.context === 'app' && !gate.request && <ThumbnailSettings />}
      {gate.context === 'app' && !gate.request && <button class="secondary" onClick={() => go('export')}>{t('export.title')}</button>}
      <button class="secondary" onClick={() => go('accounts')}>{t('accounts.title')}</button>
      <h2>{t('settings.advanced')}</h2>
      <label class="check">
        <input type="checkbox" checked={segwit} onChange={(e) => { settings.segwit = e.currentTarget.checked; setSegwit(e.currentTarget.checked); }} /> {t('settings.segwit')}
      </label>
      <p class="muted">{t('settings.segwitNote')}</p>
      {gate.context === 'app' && !gate.request && <button class="secondary" onClick={() => go('sweep')}>{t('sweep.title')}</button>}
      <button class="secondary" onClick={() => go('info')}>{t('info.title')}</button>
      {!gate.request && (
        <>
          <h2>{t('settings.initialize')}</h2>
          <p class="muted">{t('settings.initializeMessage')}</p>
          <ErrorLine error={action.error} />
          {confirmReset ? (
            <button class="danger" onClick={() => void action.run(async () => { await service.deleteVault(); settings.reset(); await refresh(); })}>{t('settings.initialize')}</button>
          ) : (
            <button class="secondary" onClick={() => setConfirmReset(true)}>{t('settings.initialize')}</button>
          )}
        </>
      )}
    </Screen>
  );
}

/** 情報。診断表示は、実機の確認（PROCEDURE 0-3b・0-3e の未記録項目。V10・V13）に使う、環境の生の値。 */
export function Info() {
  const { t, version, network, go, vault, gate } = useApp();
  const storage = useStorage();
  const env = readEnvironment();
  const rows: [string, string][] = [
    ['standalone mode', String(window.matchMedia('(display-mode: standalone)').matches)],
    ['navigator.standalone', String((navigator as Navigator & { standalone?: boolean }).standalone)],
    ['standalone（判定）', String(env.standalone)],
    ['entry', env.entry],
    ['context', gate.context],
    ['request', String(gate.request)],
    ['persisted', storage.persisted],
    ['window.opener', window.opener ? 'yes' : 'no'],
    ['location.pathname', location.pathname],
    ['vault', vault],
    ['userAgent', navigator.userAgent],
  ];
  return (
    <Screen title={t('info.title')} back={() => go(vault === 'unlocked' ? 'settings' : vault === 'none' ? (gate.context === 'app' ? 'create' : 'gate') : 'unlock')}>
      <dl>
        <dt>{t('info.version')}</dt><dd>{version}</dd>
        <dt>{t('info.network')}</dt><dd>{network}</dd>
      </dl>
      <p><ExternalLink href={EXTERNAL_LINKS.source}>{t('info.source')}</ExternalLink></p>
      <NetworkSettings />
      <h2>{t('info.diagnostics')}</h2>
      <p class="muted">{t('info.diagnosticsNote')}</p>
      <dl>{rows.flatMap(([k, v]) => [<dt key={`k${k}`}>{k}</dt>, <dd key={`v${k}`}>{v}</dd>])}</dl>
      <p class="muted">{t('info.credits')}</p>
    </Screen>
  );
}

// 設定と情報（診断表示）。
import { useEffect, useState } from 'preact/hooks';
import { AUTO_LOCK_CHOICES } from '../../settings.ts';
import { EXTERNAL_LINKS } from '../../routes.ts';
import type { MessageKey } from '../../i18n.ts';
import { readEnvironment } from '../../context.ts';
import { useApp } from '../app.ts';
import { ErrorLine, ExternalLink, Screen, useAction } from '../components.tsx';

const AUTO_LOCK_KEYS: Record<(typeof AUTO_LOCK_CHOICES)[number], MessageKey> = {
  1: 'settings.after1m',
  5: 'settings.after5m',
  10: 'settings.after10m',
  30: 'settings.after30m',
};

function useStorage() {
  const [persisted, setPersisted] = useState<string>('n/a');
  const [usage, setUsage] = useState<string>('n/a');
  const reload = async () => {
    setPersisted(navigator.storage?.persisted ? String(await navigator.storage.persisted()) : 'n/a');
    const e = await navigator.storage?.estimate?.();
    setUsage(e?.usage !== undefined ? `${e.usage} / ${e.quota ?? '?'} bytes` : 'n/a');
  };
  useEffect(() => { void reload(); }, []);
  return { persisted, usage, reload, persist: async () => { await navigator.storage?.persist?.(); await reload(); } };
}

export function Settings() {
  const { t, lang, setLang, settings, session, service, gate, go, refresh } = useApp();
  const storage = useStorage();
  const [minutes, setMinutes] = useState(() => settings.autoLockMs / 60_000);
  const [confirmReset, setConfirmReset] = useState(false);
  const action = useAction();
  return (
    <Screen title={t('settings.title')}>
      <label>{t('settings.language')}</label>
      <select value={lang} onChange={(e) => setLang(e.currentTarget.value as 'ja' | 'en')}>
        <option value="ja">日本語</option>
        <option value="en">English</option>
      </select>
      <label>{t('settings.autoLock')}</label>
      <select
        value={minutes}
        onChange={(e) => {
          const m = Number(e.currentTarget.value) as (typeof AUTO_LOCK_CHOICES)[number];
          settings.autoLockMinutes = m;
          setMinutes(m);
          session.setTimeoutMs(m * 60_000);
        }}
      >
        {AUTO_LOCK_CHOICES.map((m) => <option key={m} value={m}>{t(AUTO_LOCK_KEYS[m])}</option>)}
      </select>
      <h2>{t('settings.storage')}</h2>
      <p>{t('settings.persisted', { value: storage.persisted })}</p>
      <p>{t('settings.usage', { value: storage.usage })}</p>
      {storage.persisted === 'false' && <p class="warn">{t('settings.persistWarn')}</p>}
      <button class="secondary" onClick={() => void storage.persist()}>{t('settings.persist')}</button>
      <h2>{t('transfer.title')}</h2>
      <button class="secondary" onClick={() => go('transfer')} disabled={gate.request}>
        {gate.context === 'app' ? t('transfer.appTitle') : t('transfer.title')}
      </button>
      {gate.context === 'app' && !gate.request && <button class="secondary" onClick={() => go('export')}>{t('export.title')}</button>}
      <button class="secondary" onClick={() => go('accounts')}>{t('accounts.title')}</button>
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
    ["matchMedia('(display-mode: standalone)')", String(window.matchMedia('(display-mode: standalone)').matches)],
    ['navigator.standalone', String((navigator as Navigator & { standalone?: boolean }).standalone)],
    ['standalone（判定に使う値）', String(env.standalone)],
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
      <h2>{t('info.diagnostics')}</h2>
      <p class="muted">{t('info.diagnosticsNote')}</p>
      <dl>{rows.flatMap(([k, v]) => [<dt key={`k${k}`}>{k}</dt>, <dd key={`v${k}`}>{v}</dd>])}</dl>
      <p class="muted">{t('info.credits')}</p>
    </Screen>
  );
}

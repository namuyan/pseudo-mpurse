// 導入の画面: 利用規約・サイトから開く入口の案内・インストール案内・ブラウザ文脈の入口（Vault が無いとき）。
import { useEffect, useState } from 'preact/hooks';
import { Screen } from '../components.tsx';
import { useApp } from '../app.ts';
import { canInstall, isIos, promptInstall } from '../install.ts';

const appUrl = `${import.meta.env.BASE_URL}app/`;
const walletUrl = import.meta.env.BASE_URL;
const mascotUrl = `${import.meta.env.BASE_URL}app/icon-192.png`;

/** 詳細の項目。文言のキーは `terms.<名前>Title` と `terms.<名前>`。 */
const TERMS_SECTIONS = ['about', 'keys', 'theft', 'signing', 'network', 'liability', 'changes'] as const;

export function Terms() {
  const { t, acceptTerms } = useApp();
  const [details, setDetails] = useState(false);

  if (details) {
    return (
      <Screen title={t('terms.detailsTitle')} back={() => setDetails(false)}>
        {TERMS_SECTIONS.map((name) => (
          <section key={name}>
            <h2>{t(`terms.${name}Title`)}</h2>
            <p>{t(`terms.${name}`)}</p>
          </section>
        ))}
        <button class="secondary" onClick={() => setDetails(false)}>{t('common.back')}</button>
      </Screen>
    );
  }

  return (
    <Screen title={t('terms.title')}>
      <img class="mascot" src={mascotUrl} alt="Monakeys" width="192" height="192" />
      <p class="motto" lang="en">“Don’t trust, verify.”</p>
      <p>{t('terms.ownRisk')}</p>
      <p class="warn">{t('terms.noRecovery')}</p>
      <button class="secondary" onClick={() => setDetails(true)}>{t('terms.details')}</button>
      <button onClick={acceptTerms}>{t('terms.agree')}</button>
    </Screen>
  );
}

/** `/connect/`（シムが開く入口）。要求の処理（Phase 4）はまだ無いので、案内だけを出す。 */
export function Connect() {
  const { t } = useApp();
  return (
    <Screen title={t('gate.title')}>
      <p class="notice">{t('gate.connectOnly')}</p>
      {/* 同じタブで `/` へ移る（opener は使わない）。 */}
      <a class="btn" href={walletUrl}>{t('gate.connectOpen')}</a>
    </Screen>
  );
}

export function Install() {
  const { t, skipInstall } = useApp();
  const [ready, setReady] = useState(canInstall());
  useEffect(() => {
    const on = () => setReady(canInstall());
    window.addEventListener('beforeinstallprompt', on);
    return () => window.removeEventListener('beforeinstallprompt', on);
  }, []);
  return (
    <Screen title={t('install.title')}>
      <p>{t('install.why')}</p>
      <p class="notice">{isIos() ? t('install.ios') : t('install.android')}</p>
      {ready && <button onClick={() => void promptInstall()}>{t('install.button')}</button>}
      <button class="secondary" onClick={skipInstall}>{t('install.continue')}</button>
    </Screen>
  );
}

/**
 * ブラウザ文脈で Vault が無いとき。シードはここでは作らない（08 章 2.1）。
 * 「新しく作る」を押すと、ブラウザで作れない理由と、アプリで作ってから取り込む手順を出す（2026-12-03、利用者の要望）。
 */
export function Gate() {
  const { t, go } = useApp();
  const [explain, setExplain] = useState(false);

  if (explain) {
    return (
      <Screen title={t('gate.createTitle')} back={() => setExplain(false)}>
        <p>{t('gate.createWhy')}</p>
        <p class="muted">{t('gate.createWhyDetail')}</p>
        <ol class="steps">
          <li>{t('gate.createStep1')}<br /><span class="muted">{isIos() ? t('install.ios') : t('install.android')}</span></li>
          <li>{t('gate.createStep2')}</li>
          <li>{t('gate.createStep3')}</li>
        </ol>
        <a class="btn" href={appUrl}>{t('gate.openApp')}</a>
        <p class="muted">{t('gate.afterCreate')}</p>
        <button class="secondary" onClick={() => go('transfer')}>{t('gate.importFromApp')}</button>
      </Screen>
    );
  }

  return (
    <Screen title={t('gate.title')}>
      <p class="muted">{t('ctx.noVault')}</p>
      <button onClick={() => setExplain(true)}>{t('gate.create')}</button>
      <p class="muted">{t('gate.createNote')}</p>
      <button onClick={() => go('transfer')}>{t('gate.importFromApp')}</button>
      <p class="muted">{t('gate.importNote')}</p>
      <button class="secondary" onClick={() => go('restore')}>{t('gate.restore')}</button>
    </Screen>
  );
}

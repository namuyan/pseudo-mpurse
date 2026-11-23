// 転送の画面（08 章 2.1「転送の画面」、06 章 6.2）。アプリ → ブラウザ。コピーは 3 回、往復は 2 回。
//   ブラウザ: 要求を作る → 確認コードを覚える →（アプリで 4 択を選ぶ）→ 応答を貼り付け → 取り込む
//   アプリ:   アカウントとパスワード → 要求を貼り付け → 確認コードの 4 択 → 応答をコピー
// ブラウザの鍵対は**メモリだけ**（モジュールの変数。ページが破棄されれば消える。Q31）。
import { useEffect, useState } from 'preact/hooks';
import type { TransferBundle } from '@pseudo-mpurse/core';
import { describeError } from '../../errors.ts';
import { AppTransfer, BrowserTransfer, type PendingRequest } from '../../transfer-session.ts';
import { useApp } from '../app.ts';
import { PatchExclamationIcon } from '../icons.tsx';
import { Addr, CopyButton, ErrorLine, Field, NewPassword, Screen, SlideInput, passwordOk, readClipboard, useAction } from '../components.tsx';
import { cleanPasted } from '../../ui-logic.ts';
import { localKeyValue } from '../../settings.ts';

const browserTransfer = new BrowserTransfer(Date.now, localKeyValue());

function BrowserSide() {
  const { t, service, network, go, refresh } = useApp();
  const [pending, setPending] = useState<PendingRequest | null>(() => browserTransfer.pending());
  const [response, setResponse] = useState('');
  const [bundle, setBundle] = useState<TransferBundle | null>(null);
  const [hasVault, setHasVault] = useState(false);
  const [pw, setPw] = useState<[string, string]>(['', '']);
  const [existingPw, setExistingPw] = useState('');
  // 期限切れの案内は、要求を作ってから 1 時間以内だけ。長く空けて戻ったときは、最初の手順を示す。
  const [expired, setExpired] = useState(() => browserTransfer.pending() === null && browserTransfer.recentRequest());
  const [notice, setNotice] = useState<'clipboardEmpty' | 'notYetResponse' | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const action = useAction();

  useEffect(() => {
    void service.status().then((s) => setHasVault(s !== 'none'));
  }, [service]);
  // 期限切れを検知する（15 分。メモリの鍵を破棄する）。
  useEffect(() => {
    const id = setInterval(() => {
      const p = browserTransfer.pending();
      setPending(p);
      if (p === null) setExpired(browserTransfer.recentRequest());
    }, 5000);
    return () => clearInterval(id);
  }, []);

  const begin = () =>
    void action.run(async () => {
      try {
        setPending(await browserTransfer.begin());
        setExpired(false);
        setNotice(null);
        setUnsupported(false);
      } catch {
        setUnsupported(true); // X25519 に対応しない端末
      }
    });

  // 「要求をコピー」の直後に押されることが多い。クリップボードが空か、要求のままなら、アプリでの操作へ誘導する。
  const pasteResponse = async () => {
    const text = await readClipboard();
    if (!text) return setNotice('clipboardEmpty');
    if (pending !== null && text === cleanPasted(pending.text)) return setNotice('notYetResponse');
    setNotice(null);
    readResponse(text);
  };

  const readResponse = (text: string) =>
    void action.run(async () => {
      setBundle(await browserTransfer.import(text, network));
      setPending(null);
    });

  if (bundle) {
    return (
      <Screen title={t('transfer.title')}>
        <p>{t('transfer.confirmAccounts')}</p>
        {bundle.accounts.map((a) => (
          <div class="card" key={a.address}>
            <strong>{a.name}</strong>
            <div><Addr address={a.address} /></div>
          </div>
        ))}
        {hasVault ? (
          <Field label={t('common.password')}>
            <input type="password" autocomplete="current-password" value={existingPw} onInput={(e) => setExistingPw(e.currentTarget.value)} />
          </Field>
        ) : (
          <>
            <p class="muted">{t('password.messageBrowser')}</p>
            <NewPassword value={pw} onChange={setPw} />
          </>
        )}
        <ErrorLine error={action.error} />
        <button
          disabled={action.busy || (hasVault ? existingPw === '' : !passwordOk(pw))}
          onClick={() => void action.run(async () => { await service.importTransfer(bundle, hasVault ? existingPw : pw[0]); await refresh(); go('home'); })}
        >
          {t('transfer.import')}
        </button>
      </Screen>
    );
  }

  return (
    <Screen title={t('transfer.title')} back={() => go(hasVault ? 'settings' : 'gate')}>
      <p>{t('transfer.heading')}</p>
      {unsupported && <p class="warn">{t('transfer.unsupported')}</p>}
      {/* 手順は、操作を始めたあとも残す（消えると迷う人がいる）。期限切れの案内のときだけ、最初の手順は出さない */}
      {!(pending === null && expired) && (
        <div class="transfer-steps">
          <p>{t('transfer.step1')}</p>
          <p>{t('transfer.step2')}</p>
          <p>{t('transfer.step3')}</p>
          <p>{t('transfer.step4')}</p>
          <p class="step-warn"><PatchExclamationIcon />{t('transfer.step4warn')}</p>
          <p>{t('transfer.step5')}</p>
        </div>
      )}
      {pending === null ? (
        <>
          {expired && <p class="warn">{t('transfer.expired')}</p>}
          <ErrorLine error={action.error} />
          <button disabled={action.busy} onClick={begin}>{expired ? t('transfer.again') : t('transfer.create')}</button>
        </>
      ) : (
        <>
          <h2>{t('transfer.codeLabel')}</h2>
          <div class="code">{pending.code}</div>
          <p class="warn">{t('transfer.codeWarn')}</p>
          {/* コードを覚えてから要求をコピーする順。以降（応答の貼り付け）とは別の操作なので、区切り線で分ける */}
          <p>{t('transfer.browserStep1')}</p>
          <CopyButton text={pending.text} label="transfer.copyRequest" />
          <hr class="divider" />
          <p>{t('transfer.browserStep3')}</p>
          <ErrorLine error={action.error} />
          {notice !== null && <p class="warn" role="alert">{t(`transfer.${notice}` as const)}</p>}
          <button disabled={action.busy} onClick={() => void pasteResponse()}>{t('transfer.pasteResponse')}</button>
          <SlideInput value={response} onChange={(v) => { setResponse(v); if (v.length > 100) readResponse(v); }} />
          <button class="secondary" onClick={begin}>{t('transfer.again')}</button>
        </>
      )}
    </Screen>
  );
}

function AppSide() {
  const { t, service, accounts, go } = useApp();
  const [chosen, setChosen] = useState<string[]>(() => accounts.map((a) => a.address));
  const [pw, setPw] = useState('');
  const [request, setRequest] = useState('');
  const [session, setSession] = useState<AppTransfer | null>(null);
  const [bundleText, setBundleText] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const [empty, setEmpty] = useState(false);
  const action = useAction();

  const open = (text: string) =>
    void action.run(async () => {
      setSession(AppTransfer.open(text));
      setFailed(false);
    });

  const choose = (index: number) =>
    void action.run(async () => {
      try {
        const text = await session!.choose(index, () => service.bundleInput(pw, chosen));
        setBundleText(text);
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
        } catch {
          setCopied(false); // コピーに失敗したときだけ、ボタンを出す
        }
      } catch (e) {
        if (describeError(e).key === 'error.transferMismatch') {
          setFailed(true);
          setSession(null);
          setRequest('');
        } else throw e;
      }
    });

  if (bundleText !== null) {
    return (
      <Screen title={t('transfer.appTitle')}>
        {copied ? <p class="notice">{t('transfer.copied')}</p> : <CopyButton text={bundleText} label="transfer.copyBundle" />}
        <button onClick={() => go('settings')}>{t('common.ok')}</button>
      </Screen>
    );
  }

  if (session) {
    return (
      <Screen title={t('transfer.appTitle')}>
        <p class="warn">{t('transfer.choose')}</p>
        <ErrorLine error={action.error} />
        <div class="choices">
          {session.choices.map((c, i) => <button key={c} disabled={action.busy} onClick={() => choose(i)}>{c}</button>)}
        </div>
      </Screen>
    );
  }

  return (
    <Screen title={t('transfer.appTitle')} back={() => go('settings')}>
      {failed && <p class="warn">{t('transfer.failedRetry')}</p>}
      <p>{t('transfer.appStep1')}</p>
      {accounts.map((a) => (
        <label key={a.address} class="card">
          <input
            type="checkbox"
            style="width:auto;margin-right:.5rem"
            checked={chosen.includes(a.address)}
            onChange={(e) => setChosen(e.currentTarget.checked ? [...chosen, a.address] : chosen.filter((x) => x !== a.address))}
          />
          <strong>{a.name}</strong>
          <div><Addr address={a.address} /></div>
        </label>
      ))}
      <Field label={t('export.password')}>
        <input type="password" autocomplete="current-password" value={pw} onInput={(e) => setPw(e.currentTarget.value)} />
      </Field>
      <p>{t('transfer.appStep2')}</p>
      <ErrorLine error={action.error} />
      {empty && <p class="warn" role="alert">{t('transfer.clipboardEmpty')}</p>}
      <button
        disabled={action.busy || chosen.length === 0 || pw === ''}
        onClick={async () => {
          const text = await readClipboard();
          setEmpty(!text); // 空のとき（または貼り付けを許可されなかったとき）は、何も起きないように見えるので知らせる
          if (text) open(text);
        }}
      >
        {t('transfer.pasteRequest')}
      </button>
      <SlideInput value={request} onChange={(v) => { setRequest(v); if (v.length > 40 && chosen.length > 0 && pw !== '') open(v); }} />
    </Screen>
  );
}

export function Transfer() {
  const { gate } = useApp();
  return gate.context === 'app' ? <AppSide /> : <BrowserSide />;
}

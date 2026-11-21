// ホーム・受け取り・送金・メッセージ署名の画面。残高は API から取得するので、どちらの文脈でも見られる。
import { useEffect, useState } from 'preact/hooks';
import { describeError, type ErrorText } from '../../errors.ts';
import type { MessageKey } from '../../i18n.ts';
import { explorerUrl } from '../../routes.ts';
import {
  assetList, DEFAULT_FEE_RATE, monaToSat, remainingMona, satToMona, sendFormProblem, type AssetBalance, type MemoType, type SendForm,
} from '../../ui-logic.ts';
import { useApp } from '../app.ts';
import { Addr, CopyButton, ErrorLine, ExternalLink, Field, PersistLine, Screen, Spinner, useAction } from '../components.tsx';

interface Balances {
  mona: string;
  unconfirmed: string;
  xmp: string;
  assets: AssetBalance[];
}

/** アドレスの残高。アドレスが変わったら前の残高は捨てる（`data` は null に戻り、読み込み中になる）。 */
function useBalances(address: string | undefined) {
  const { cb } = useApp();
  const [state, setState] = useState<{ address: string; balances: Balances } | null>(null);
  const [error, setError] = useState<ErrorText | null>(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!address) return;
    let live = true;
    setError(null);
    setLoading(true);
    (async () => {
      try {
        const [info, list] = await Promise.all([cb.getAddressInfo(address), cb.getBalances(address, 1, 50)]);
        if (live) {
          setState({
            address,
            balances: {
              mona: String(info.mona_balance),
              unconfirmed: String(info.unconfirmed_mona_balance),
              xmp: String(info.xmp_balance),
              assets: (list.data as AssetBalance[]).map((a) => ({ asset: String(a.asset), quantity: String(a.quantity) })),
            },
          });
        }
      } catch (e) {
        if (live) setError(describeError(e));
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [address, tick, cb]);
  const data = state !== null && state.address === address ? state.balances : null;
  return { data, error, loading, reload: () => setTick((n) => n + 1) };
}

export function Home() {
  const { t, selected, accounts, select, go, explorer, gate } = useApp();
  const { data, error, loading, reload } = useBalances(selected?.address);
  if (!selected) return null;
  const link = explorer ? explorerUrl(explorer, 'address', selected.address) : null;
  const assets = data ? assetList(data.xmp, data.assets) : [];
  return (
    <Screen title={t('nav.balance')}>
      {!data && !error && <Spinner />}
      {gate.context === 'browser' && <p class="notice">{t('storage.browserNotice')}</p>}
      <PersistLine />
      {accounts.length > 1 && (
        <select value={selected.address} onChange={(e) => select(e.currentTarget.value)}>
          {accounts.map((a) => <option key={a.address} value={a.address}>{a.name}</option>)}
        </select>
      )}
      <div class="addr-block">
        <Addr address={selected.address} />
        {link && <div><ExternalLink href={link}>{t('home.explorer')}</ExternalLink></div>}
      </div>
      <div class="row">
        <button onClick={() => go('send')}>{t('home.send')}</button>
        <button class="secondary" onClick={() => go('receive')}>{t('home.receive')}</button>
      </div>
      <ErrorLine error={error} />
      {data && (
        <>
          <p class="mona-balance mono">{data.mona} Mona</p>
          <h2>{t('home.assets')}</h2>
          {assets.length === 0 && <p class="muted">{t('home.noAssets')}</p>}
          {assets.map((a) => <div class="balance" key={a.asset}><span>{a.asset}</span><span class="mono">{a.quantity}</span></div>)}
        </>
      )}
      <button class="secondary" disabled={loading} onClick={reload}>{loading && data ? t('home.refreshing') : t('home.refresh')}</button>
      <button class="secondary" onClick={() => go('sign')}>{t('home.sign')}</button>
    </Screen>
  );
}

export function Receive() {
  const { t, selected, go } = useApp();
  if (!selected) return null;
  return (
    <Screen title={t('receive.title')} back={() => go('home')}>
      <p class="muted">{selected.name}</p>
      <p class="mono addr"><Addr address={selected.address} /></p>
      <CopyButton text={selected.address} />
    </Screen>
  );
}

/** ロック中に、パスワードを入力して解錠する（Q31 ④）。解錠できたら `onUnlocked`。 */
function UnlockPrompt(props: { onUnlocked: () => void }) {
  const { t, service, refresh } = useApp();
  const [pw, setPw] = useState('');
  const action = useAction();
  return (
    <div class="card">
      <p>{t('error.locked')}</p>
      <input type="password" autocomplete="current-password" value={pw} onInput={(e) => setPw(e.currentTarget.value)} />
      <ErrorLine error={action.error} />
      <button
        disabled={pw === '' || action.busy}
        onClick={() => void action.run(async () => { await service.unlock(pw); setPw(''); await refresh(); props.onUnlocked(); })}
      >
        {t('unlock.button')}
      </button>
    </div>
  );
}

export function Send() {
  const { t, service, selected, network, explorer, go } = useApp();
  const [form, setForm] = useState<SendForm>({ to: '', asset: 'MONA', amount: '', memoType: 'no', memoValue: '', feeRate: DEFAULT_FEE_RATE });
  const [fee, setFee] = useState<number | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [kind, setKind] = useState<'mona' | 'asset'>('mona');
  const [formError, setFormError] = useState<MessageKey | null>(null);
  const { data } = useBalances(selected?.address);
  const action = useAction();
  if (!selected) return null;

  const set = <K extends keyof SendForm>(k: K, v: SendForm[K]) => {
    setForm({ ...form, [k]: v });
    setFee(null); // 内容を変えたら、見積もりをやり直す
  };
  const assets = data ? assetList(data.xmp, data.assets) : [];
  const asset = kind === 'mona' ? 'MONA' : form.asset || assets[0]?.asset || '';
  const chooseKind = (k: 'mona' | 'asset') => {
    setKind(k);
    setForm({ ...form, asset: k === 'mona' ? 'MONA' : assets[0]?.asset ?? '', amount: '', memoType: 'no', memoValue: '' }); // Mona 送金のメモは使わない（誰でも見られるため）
    setFee(null);
  };
  const params = {
    source: selected.address,
    destination: form.to.trim(),
    asset,
    amount: form.amount.trim(),
    memoType: kind === 'mona' ? ('no' as const) : form.memoType,
    memoValue: kind === 'mona' || form.memoType === 'no' ? '' : form.memoValue,
    feeRate: form.feeRate.trim(),
  };

  if (txHash) {
    const link = explorer ? explorerUrl(explorer, 'tx', txHash) : null;
    return (
      <Screen title={t('send.title')}>
        <p class="notice">{t('send.sent')}</p>
        <p class="muted">{t('send.txid')}</p>
        <p class="mono">{txHash}</p>
        {link && <ExternalLink href={link}>{t('home.explorer')}</ExternalLink>}
        <button onClick={() => go('home')}>{t('common.ok')}</button>
      </Screen>
    );
  }

  const review = () =>
    void action.run(async () => {
      const problem = sendFormProblem({ ...form, asset, memoType: params.memoType, memoValue: params.memoValue }, network);
      setFormError(problem);
      if (problem) return;
      setFee((await service.estimate(params)).fee);
    });
  const send = () =>
    void action.run(async () => {
      try {
        setTxHash((await service.send(params)).txHash);
      } catch (e) {
        if (describeError(e).key === 'error.locked') setLocked(true);
        else throw e;
      }
    });
  const error: ErrorText | null = formError ? { key: formError } : action.error;
  const remaining = fee !== null && kind === 'mona' ? remainingMona(data?.mona, fee, form.amount.trim()) : fee !== null ? remainingMona(data?.mona, fee, 0) : null;

  return (
    <Screen title={t('send.title')} back={() => go('home')}>
      <p class="muted">{selected.name} · <Addr address={selected.address} /></p>
      <div class="tabs">
        <button class={kind === 'mona' ? 'on' : ''} onClick={() => chooseKind('mona')}>{t('send.tab.mona')}</button>
        <button class={kind === 'asset' ? 'on' : ''} onClick={() => chooseKind('asset')}>{t('send.tab.asset')}</button>
      </div>
      <Field label={t('send.destination')}>
        <input class="mono" autocomplete="off" spellcheck={false} value={form.to} onInput={(e) => set('to', e.currentTarget.value)} />
      </Field>
      {kind === 'asset' && (
        <Field label={t('send.asset')}>
          {assets.length === 0 ? (
            <p class="muted">{data ? t('send.noAssets') : t('common.loading')}</p>
          ) : (
            <select value={asset} onChange={(e) => set('asset', e.currentTarget.value)}>
              {assets.map((a) => <option key={a.asset} value={a.asset}>{a.asset}</option>)}
            </select>
          )}
        </Field>
      )}
      <Field label={t('send.amount')}>
        <input class="mono" inputMode="decimal" value={form.amount} onInput={(e) => set('amount', e.currentTarget.value)} />
      </Field>
      {kind === 'asset' && asset !== '' && (
        <p class="muted">{t('send.available')}: <span class="mono">{assets.find((a) => a.asset === asset)?.quantity ?? ''}</span></p>
      )}
      {kind === 'mona' && data && (
        <>
          <p class="muted">{t('send.available')}: <span class="mono">{data.mona} Mona</span></p>
          <button
            class="secondary"
            onClick={() =>
              void action.run(async () => {
                const sat = monaToSat(data.mona);
                if (sat === null) return;
                const max = await service.maxMona({ source: params.source, destination: params.destination, feeRate: params.feeRate }, Number(sat));
                set('amount', satToMona(BigInt(max)));
              })
            }
          >
            {t('send.max')}
          </button>
        </>
      )}
      {kind === 'asset' && (
        <>
        <Field label={t('send.memoType')}>
          <select value={form.memoType} onChange={(e) => set('memoType', e.currentTarget.value as MemoType)}>
            <option value="no">{t('send.memo.no')}</option>
            <option value="hex">{t('send.memo.hex')}</option>
            <option value="plain">{t('send.memo.plain')}</option>
          </select>
        </Field>
        {form.memoType !== 'no' && (
          <Field label={t('send.memo')}>
            <input class="mono" value={form.memoValue} onInput={(e) => set('memoValue', e.currentTarget.value)} />
          </Field>
        )}
        </>
      )}
      <Field label={t('send.fee')}>
        <input class="mono" inputMode="decimal" value={form.feeRate} onInput={(e) => set('feeRate', e.currentTarget.value)} />
      </Field>
      <ErrorLine error={error} />
      {fee === null ? (
        <button disabled={action.busy} onClick={review}>{action.busy ? t('common.loading') : t('send.review')}</button>
      ) : (
        <>
          <div class="notice">
            <strong>{t('send.confirm')}</strong>
            <p>{t('send.estimate', { value: satToMona(BigInt(fee)) })}</p>
            {remaining !== null && <p>{t('send.remaining', { value: remaining })}</p>}
          </div>
          {locked && <UnlockPrompt onUnlocked={() => { setLocked(false); send(); }} />}
          {!locked && <button disabled={action.busy} onClick={send}>{t('send.send')}</button>}
        </>
      )}
    </Screen>
  );
}

export function Sign() {
  const { t, service, selected, go } = useApp();
  const [message, setMessage] = useState('');
  const [signature, setSignature] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const action = useAction();
  if (!selected) return null;
  const sign = () =>
    void action.run(async () => {
      try {
        setSignature(await service.sign(selected.address, message));
      } catch (e) {
        if (describeError(e).key === 'error.locked') setLocked(true);
        else throw e;
      }
    });
  return (
    <Screen title={t('sign.title')} back={() => go('home')}>
      <p class="muted">{selected.name} · <Addr address={selected.address} /></p>
      <Field label={t('sign.message')}>
        <textarea value={message} onInput={(e) => { setMessage(e.currentTarget.value); setSignature(null); }} />
      </Field>
      <ErrorLine error={action.error} />
      {locked ? <UnlockPrompt onUnlocked={() => { setLocked(false); sign(); }} /> : <button disabled={message === '' || action.busy} onClick={sign}>{t('sign.sign')}</button>}
      {signature && (
        <>
          <h2>{t('sign.signature')}</h2>
          <p class="mono">{signature}</p>
          <CopyButton text={signature} />
        </>
      )}
    </Screen>
  );
}

// ホーム・受け取り・送金・メッセージ署名の画面。残高は API から取得するので、どちらの文脈でも見られる。
import { hasSweepJob } from './sweep.tsx';
import { useEffect, useRef, useState } from 'preact/hooks';
import { formatDelta, isLedgerStopped, loadPendingAssets, monacardCid, type RawBalance } from '@pseudo-mpurse/core';
import type { SendAssetParams } from '@pseudo-mpurse/protocol';
import type { AccountInfo } from '../../accounts.ts';
import { describeError, type ErrorText } from '../../errors.ts';
import type { MessageKey } from '../../i18n.ts';
import { HistoryStore } from '../../history-store.ts';
import { invoiceProblem, InvoiceStore, invoiceUri, normalizeInvoice, type Invoice } from '../../invoice.ts';
import { explorerUrl, txLinks } from '../../routes.ts';
import { localKeyValue } from '../../settings.ts';
import { toDataUrl } from '../../thumbnail-shrink.ts';
import type { CardAsset } from '../../thumbnails.ts';
import {
  accountLabel,
  amountText, pendingMonaText, pendingOnlyAssets, ASSET_SEARCH_MIN, ASSET_SELECT_MAX, assetLabel, assetList, assetNote, searchAssets, DEFAULT_FEE_RATE, escapeInvisible, monaToSat, parsePayment, paymentAsset, remainingMona, satToMona, sendFormProblem, type AssetBalance, type MemoType, type SendForm,
  API_OFFLINE_AFTER_MS,
} from '../../ui-logic.ts';
import { counterblockLimiter } from '../../limiters.ts';
import { useApp } from '../app.ts';
import { Progress, type ProgressInfo } from '../progress.tsx';
import { Addr, AddrRow, CopyButton, ErrorLine, ExternalLink, Field, PersistLine, Screen, Spinner, useAction } from '../components.tsx';
import { QrCodeIcon } from '../icons.tsx';
import { QrCode, QrScanner } from '../qr.tsx';

interface Balances {
  mona: string;
  unconfirmed: string;
  xmp: string;
  assets: AssetBalance[];
  /** モナカードのアセット（サムネイルの取得に使う。説明に画像の CID があるものだけ）。 */
  cards: CardAsset[];
  /** XMP・MONA を除く、持っているアセットの全件数（`assets` は、そのうち取得済みの分）。 */
  total: number;
  /** 未承認（mempool）の Monaparty の増減（アセット名 → `+1.5` など。表示だけ。API v2 のときだけ）。 */
  pending: ReadonlyMap<string, string>;
  /** 未承認の増減だけがあって、まだ残高に無いアセット（数量 0 として並べる）。 */
  pendingOnly: AssetBalance[];
  /**
   * サーバー（monapablock）が v9 との照合で、台帳を使う API を止めている。MONA の残高・送金だけを使う
   * （アセット・XMP は分からないので出さない）。
   */
  ledgerStopped: boolean;
}

/** 残高画面で、1 回に取るアセットの数（`get_assets_info` の 1 回分）。 */
const BALANCE_PAGE = 50;

type BalanceRow = { asset: unknown; asset_longname?: unknown; description?: unknown; quantity: unknown };

const rowsOf = (data: readonly BalanceRow[]): AssetBalance[] =>
  data.map((a) => ({
    asset: String(a.asset),
    quantity: String(a.quantity),
    longname: typeof a.asset_longname === 'string' ? a.asset_longname : '',
    note: assetNote(a.description),
  }));

const cardsOf = (data: readonly BalanceRow[]): CardAsset[] =>
  data.flatMap((a) => (monacardCid(a.description) === null ? [] : [{ asset: String(a.asset), description: a.description }]));

/**
 * アドレスの残高。アドレスが変わったら前の残高は捨てる（`data` は null に戻り、読み込み中になる）。
 * アセットは `BALANCE_PAGE` 件ずつ取る（`more`）。`all: true` は、残りを続けて全部取る（送金の画面。`complete` が true になるまで、一覧は途中）。
 */
function useBalances(address: string | undefined, options: { all?: boolean } = {}) {
  const { cb, go, setApiOffline, assetInfo } = useApp();
  const [state, setState] = useState<{ address: string; balances: Balances; complete: boolean } | null>(null);
  const [error, setError] = useState<ErrorText | null>(null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<ProgressInfo | null>(null);
  const [tick, setTick] = useState(0);
  const shown = useRef(false); // このアドレスの残高をすでに表示している（読み直しの待ちでは、設定画面へ移さない）
  const held = useRef<{ address: string; list: RawBalance[]; pages: number } | null>(null); // 取得済みの残高（ページを進めるとき、取り直さない）
  const run = useRef(0); // 古い取得の結果を捨てる

  /** 次のページ（1 回に `BALANCE_PAGE` 件）を取る。 */
  const fetchPage = async (addr: string, list: RawBalance[], page: number, label: MessageKey): Promise<{ total: number; data: BalanceRow[] }> => {
    const result = await cb.getBalances(addr, page, BALANCE_PAGE, assetInfo, {
      all: list,
      onProgress: (done, total) => setProgress({ label, done, total }),
    });
    return { total: Number(result.total), data: result.data as BalanceRow[] };
  };

  useEffect(() => {
    if (!address) return;
    if (state?.address !== address) shown.current = false;
    const id = ++run.current;
    const live = () => id === run.current;
    setError(null);
    setLoading(true);
    setProgress({ label: 'progress.balances', done: 0, total: 0 });
    // 渦巻きが長く終わらないときは、API がオフラインと見なして、設定画面のネットワークの欄で知らせる
    const giveUp = setTimeout(() => {
      if (!live() || shown.current) return;
      setApiOffline(true);
      go('settings');
    }, API_OFFLINE_AFTER_MS);
    (async () => {
      try {
        await assetInfo.ready; // 保存済みのアセットの情報を読んでから（読めていれば、アセットの情報の API は呼ばない）
        // 未承認の増減（表示だけ。取れなければ null）。残高の表示は待たせず、届いたら足す
        const pendingP = loadPendingAssets(cb, address);
        // 台帳の API が止まっていても（v9 との照合）、MONA の残高と送金は使えるようにする。
        // 残高の一覧のあと、最初のページ（アセットの情報）の取得中に止まったときも同じ（アセットは出さない）
        let ledgerStopped = false;
        let list: RawBalance[] = [];
        let page: { total: number; data: BalanceRow[] } = { total: 0, data: [] };
        try {
          list = await cb.getAllBalances(address);
          page = await fetchPage(address, list, 1, 'progress.assets');
        } catch (e) {
          if (!isLedgerStopped(e)) throw e;
          ledgerStopped = true;
          list = [];
          page = { total: 0, data: [] };
        }
        const info = await cb.getAddressInfo(address, list);
        let pending: ReadonlyMap<string, string> = new Map();
        let pendingOnly: AssetBalance[] = [];
        held.current = { address, list, pages: 0 };
        let assets = rowsOf(page.data);
        let cards = cardsOf(page.data);
        held.current.pages = 1;
        const publish = (complete: boolean) => {
          if (!live()) return;
          setApiOffline(false);
          shown.current = true;
          setState({
            address,
            complete,
            balances: { mona: String(info.mona_balance), unconfirmed: String(info.unconfirmed_mona_balance), xmp: String(info.xmp_balance), assets, cards, total: page.total, pending, pendingOnly, ledgerStopped },
          });
        };
        publish(assets.length >= page.total);
        void pendingP.then((p) => {
          if (!live() || p === null || p.deltas.size === 0) return;
          const m = new Map<string, string>();
          for (const [asset, q] of p.deltas) m.set(asset, formatDelta(q, p.divisible.get(asset) ?? true));
          pending = m;
          pendingOnly = pendingOnlyAssets(list, m);
          publish(assets.length >= page.total);
        });
        while (options.all === true && live() && assets.length < page.total) {
          page = await fetchPage(address, list, held.current.pages + 1, 'progress.moreAssets');
          held.current.pages++;
          assets = [...assets, ...rowsOf(page.data)];
          cards = [...cards, ...cardsOf(page.data)];
          publish(assets.length >= page.total);
        }
      } catch (e) {
        if (live()) setError(describeError(e));
      } finally {
        clearTimeout(giveUp); // 応答があれば（エラーでも）、オフラインとは見なさない
        if (live()) {
          setLoading(false);
          setProgress(null);
        }
      }
    })();
    return () => {
      run.current++;
      clearTimeout(giveUp);
    };
  }, [address, tick, cb]);

  /** 「さらに表示」: 次の 50 件を足す。 */
  const more = () => {
    const h = held.current;
    if (!address || !state || state.address !== address || !h || h.address !== address || loading) return;
    const id = ++run.current;
    setError(null);
    setLoading(true);
    setProgress({ label: 'progress.moreAssets', done: 0, total: 0 });
    void (async () => {
      try {
        const page = await fetchPage(address, h.list, h.pages + 1, 'progress.moreAssets');
        if (id !== run.current) return;
        h.pages++;
        setState((cur) => {
          if (cur === null || cur.address !== address) return cur;
          const assets = [...cur.balances.assets, ...rowsOf(page.data)];
          return { ...cur, complete: assets.length >= page.total, balances: { ...cur.balances, assets, cards: [...cur.balances.cards, ...cardsOf(page.data)], total: page.total } };
        });
      } catch (e) {
        if (id === run.current) setError(describeError(e));
      } finally {
        if (id === run.current) {
          setLoading(false);
          setProgress(null);
        }
      }
    })();
  };

  const current = state !== null && state.address === address ? state : null;
  return { data: current?.balances ?? null, complete: current?.complete ?? false, error, loading, progress, reload: () => setTick((n) => n + 1), more };
}

/**
 * モナカードのサムネイル（アセット名 → 表示用の data URL）。保存済みのものをすぐ出し、アセットを受け取っていて
 * まだ保存していないものは、画像サーバーから取って保存する（受け取り時の取得）。アプリの文脈だけで、失敗しても画面は変えない。
 */
function useThumbnails(cards: readonly CardAsset[] | undefined): ReadonlyMap<string, string> {
  const { thumbs } = useApp();
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (thumbs === null || cards === undefined || cards.length === 0) return;
    let live = true;
    const load = async (): Promise<void> => {
      const next = new Map<string, string>();
      for (const c of cards) {
        const record = await thumbs.store.get(c.asset);
        if (record !== null) next.set(c.asset, await toDataUrl(record));
      }
      if (live) setUrls(next);
    };
    void (async () => {
      await load();
      const result = await thumbs.service.sync(cards, { onlyMissing: true });
      if (result.fetched > 0) await load();
    })().catch(() => undefined); // サムネイルは飾り。取れなくても残高の表示は変えない
    return () => {
      live = false;
    };
  }, [cards]);
  return urls;
}

export function Home() {
  const { t, selected, accounts, select, go, explorer, gate, network } = useApp();
  const { data, error, loading, progress, reload, more } = useBalances(selected?.address);
  const thumbUrls = useThumbnails(data?.cards);
  if (!selected) return null;
  const link = explorerUrl(explorer, 'address', selected.address);
  const assets = data && !data.ledgerStopped ? [...assetList(data.xmp, data.assets), ...data.pendingOnly] : [];
  const incoming = data ? [...data.pending.values()].some((v) => v.startsWith('+')) : false;
  return (
    <Screen title={t('nav.balance')}>
      {!data && !error && <Spinner progress={progress ?? { label: 'progress.balances', done: 0, total: 0 }} />}
      {gate.context === 'browser' && <p class="notice">{t('storage.browserNotice')}</p>}
      {gate.context === 'app' && hasSweepJob(network) && (
        <p class="notice">{t('sweep.homeNotice')} <button class="secondary" onClick={() => go('sweep')}>{t('sweep.open')}</button></p>
      )}
      <PersistLine />
      {accounts.length > 1 && (
        <select value={selected.address} onChange={(e) => select(e.currentTarget.value)}>
          {accounts.map((a) => <option key={a.address} value={a.address}>{accountLabel(a)}</option>)}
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
          {pendingMonaText(data.unconfirmed) !== null && (
            <p class="pending-line mono">{t('home.pendingMona', { amount: pendingMonaText(data.unconfirmed)! })}</p>
          )}
          <h2>{t('home.assets')}</h2>
          {data.total > BALANCE_PAGE && <p class="muted">{t('home.assetCount', { total: String(data.total) })}</p>}
          {data.ledgerStopped && <p class="notice">{t('home.ledgerStopped')}</p>}
          {!data.ledgerStopped && assets.length === 0 && <p class="muted">{t('home.noAssets')}</p>}
          {assets.map((a) => (
            <div class="balance" key={a.asset}>
              <span class="asset-name">
                {thumbUrls.has(a.asset) && <img class="thumb" src={thumbUrls.get(a.asset)} alt="" width="42" height="60" />}
                <span class="asset-text">
                  <span>{assetLabel(a.asset, a.longname)}</span>
                  {gate.context === 'app' && a.note !== undefined && a.note !== '' && <span class="asset-note">{a.note}</span>}
                </span>
              </span>
              <span class="quantity">
                <span class="mono">{a.quantity}</span>
                {data.pending.has(a.asset) && <span class="pending-line mono">{t('home.pendingAsset', { amount: data.pending.get(a.asset)! })}</span>}
              </span>
            </div>
          ))}
          {incoming && <p class="muted">{t('home.pendingNote')}</p>}
          {data.assets.length < data.total && (
            <button class="secondary" disabled={loading} onClick={more}>{loading ? t('common.loading') : t('home.moreAssets', { loaded: String(data.assets.length), total: String(data.total) })}</button>
          )}
        </>
      )}
      {loading && data && progress && <Progress info={progress} limiters={[counterblockLimiter]} />}
      <button class="secondary" disabled={loading} onClick={reload}>{loading && data ? t('home.refreshing') : t('home.refresh')}</button>
      <button class="secondary" onClick={() => go('sign')}>{t('home.sign')}</button>
      {/* ブラウザへの転送・アプリからの取り込みは、特殊で重要な操作なので、ここに置く（アプリ → ブラウザの順で使う） */}
      <button class="secondary" onClick={() => go('transfer')}>{gate.context === 'app' ? t('transfer.appTitle') : t('transfer.title')}</button>
    </Screen>
  );
}

const invoiceStore = new InvoiceStore(localKeyValue());

/**
 * 受け取り。既定はアドレスだけの QR。「請求書」を開いてアセット・数量を指定すると、
 * `monacoin:<アドレス>?amount=…&asset=…` の QR にする（`invoice.ts`）。作った請求書は 1 件だけ保存し、復元できる。
 */
export function Receive() {
  const { t, selected, network, go } = useApp();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<Invoice>({ asset: '', amount: '' });
  const [made, setMade] = useState<Invoice | null>(null);
  const [saved, setSaved] = useState(() => invoiceStore.load(network));
  if (!selected) return null;
  const problem = invoiceProblem(form);
  const edit = (k: keyof Invoice, v: string) => {
    setForm({ ...form, [k]: v });
    setMade(null); // 変えたら作り直すまでアドレスだけの QR
  };
  const make = (inv: Invoice) => {
    const n = normalizeInvoice(inv);
    invoiceStore.save(network, n);
    setSaved(n);
    setForm(n);
    setMade(n);
  };
  const text = open && made ? invoiceUri(selected.address, made) : selected.address;
  return (
    <Screen title={t('receive.title')} back={() => go('home')}>
      <p class="muted">{selected.name}</p>
      <p><Addr address={selected.address} /></p>
      <p class="muted mono">{selected.path !== null ? `${t('receive.path')}: ${selected.path}` : t('receive.noPath')}</p>
      {selected.type === 'p2wpkh' && <p class="notice">{t('receive.segwitNote')}</p>}
      <label class="check"><input type="checkbox" checked={open} onChange={(e) => setOpen(e.currentTarget.checked)} /> {t('receive.invoice')}</label>
      {open && (
        <div class="card">
          <Field label={t('receive.invoiceAsset')}>
            <input class="mono" autocomplete="off" spellcheck={false} placeholder="MONA" value={form.asset} onInput={(e) => edit('asset', e.currentTarget.value)} />
          </Field>
          <Field label={t('receive.invoiceAmount')}>
            <input class="mono" inputMode="decimal" value={form.amount} onInput={(e) => edit('amount', e.currentTarget.value)} />
          </Field>
          {problem && <p class="warn" role="alert">{t(problem === 'asset' ? 'receive.invoiceBadAsset' : 'receive.invoiceBadAmount')}</p>}
          <button disabled={problem !== null} onClick={() => make(form)}>{t('receive.invoiceMake')}</button>
          {saved && <button class="secondary" onClick={() => make(saved)}>{t('receive.invoiceRestore')}</button>}
        </div>
      )}
      <QrCode text={text} label={t(text === selected.address ? 'receive.qrLabel' : 'receive.invoiceQrLabel')} />
      {text !== selected.address && <p class="mono muted">{text}</p>}
      <CopyButton text={text} />
    </Screen>
  );
}

/** ロック中に、パスワードを入力して解錠する（Q31 ④）。解錠できたら `onUnlocked`。 */
export function UnlockPrompt(props: { onUnlocked: () => void }) {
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

/** サイトからの要求として開いたとき（`Request` 画面から渡す）。 */
export interface SendRequest {
  readonly account: AccountInfo;
  readonly preset: SendAssetParams;
  readonly done: (txHash: string) => void;
  readonly cancel: () => void;
}

const historyStore = new HistoryStore(localKeyValue());

export function Send(props: { request?: SendRequest } = {}) {
  const { t, service, selected: appSelected, network, explorer, monaTxUrl, go, gate } = useApp();
  const request = props.request;
  const selected = request?.account ?? appSelected;
  const preset = request?.preset;
  // サイトが指定した欄は変更できない（Q7）。memoType が 'no' のものは、指定なしとして入力できる。
  const lockTo = preset !== undefined && preset.to !== '';
  const lockAsset = preset !== undefined && preset.asset !== '';
  const lockAmount = preset !== undefined && preset.amount > 0;
  const lockMemo = preset !== undefined && preset.memoType !== 'no';
  const [form, setForm] = useState<SendForm>({
    to: preset?.to ?? '',
    asset: preset && preset.asset !== '' ? preset.asset : 'MONA',
    amount: preset ? amountText(preset.amount) : '',
    memoType: preset?.memoType ?? 'no',
    memoValue: preset?.memoValue ?? '',
    feeRate: DEFAULT_FEE_RATE,
  });
  const [fee, setFee] = useState<number | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState(false);
  const [scanAsset, setScanAsset] = useState<string | null>(null); // 請求書のアセットを持っていない
  const [kind, setKind] = useState<'mona' | 'asset'>(preset && preset.asset !== '' && preset.asset !== 'MONA' ? 'asset' : 'mona');
  const [formError, setFormError] = useState<MessageKey | null>(null);
  const [query, setQuery] = useState(''); // アセットが多いときの検索の入力
  const { data, complete, progress: balanceProgress } = useBalances(selected?.address, { all: true }); // アセットは全件（50 件ずつ続けて取る）
  const action = useAction();
  if (!selected) return null;

  const set = <K extends keyof SendForm>(k: K, v: SendForm[K]) => {
    setForm({ ...form, [k]: v });
    setFee(null); // 内容を変えたら、見積もりをやり直す
  };
  const assets = data && !data.ledgerStopped ? assetList(data.xmp, data.assets) : [];
  // アセットが多いとき（50 件より多い）は、一覧から選ばせず、検索で絞り込ませる。サイトがアセットを指定したときは、どちらも使わない
  const searchMode = !lockAsset && assets.length > ASSET_SELECT_MAX;
  const matches = searchMode ? searchAssets(assets, query) : [];
  const canPick = matches.length > 0 && matches.length <= ASSET_SELECT_MAX;
  const asset = kind === 'mona' ? 'MONA' : searchMode ? form.asset : form.asset || assets[0]?.asset || '';
  const chooseKind = (k: 'mona' | 'asset') => {
    setKind(k);
    setForm({ ...form, asset: k === 'mona' ? 'MONA' : searchMode ? '' : assets[0]?.asset ?? '', amount: lockAmount ? form.amount : '', memoType: 'no', memoValue: '' }); // Mona 送金のメモは使わない（誰でも見られるため）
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

  if (txHash && !request) {
    const links = txLinks(monaTxUrl, explorer, txHash);
    return (
      <Screen title={t('send.title')}>
        <p class="notice">{t('send.sent')}</p>
        <p class="muted">{t('send.txid')}</p>
        <p class="mono">{txHash}</p>
        {links.length > 0 && (
          <p class="history-link">
            {t('home.explorer')}:{' '}
            {links.map((l, i) => <span key={l.url}>{i > 0 && ' / '}<ExternalLink href={l.url}>{l.label}</ExternalLink></span>)}
          </p>
        )}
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
        const hash = (await service.send(params)).txHash;
        // 履歴は、アプリの文脈でだけ保存する（history.tsx と同じ）。送金の直後に「未承認」の 1 件を足す（確認されたら、更新で外れる）
        if (gate.context === 'app') {
          historyStore.addPending(network, selected.address, {
            txid: hash,
            time: Math.floor(Date.now() / 1000),
            pending: true,
            direction: params.destination === selected.address ? 'self' : 'out',
            kind: asset === 'MONA' ? 'mona' : 'asset',
            legs: [{ counterparty: params.destination, asset, amount: params.amount }],
          });
        }
        if (request) request.done(hash);
        else setTxHash(hash);
      } catch (e) {
        if (describeError(e).key === 'error.locked') setLocked(true);
        else throw e;
      }
    });
  const error: ErrorText | null = formError ? { key: formError } : action.error;
  const remaining = fee !== null && kind === 'mona' ? remainingMona(data?.mona, fee, form.amount.trim()) : fee !== null ? remainingMona(data?.mona, fee, 0) : null;

  // 宛先を QR で読み取る。アドレス欄が短くならないよう、送信量（アセット送信はアセット）の欄の横に置く。サイトが宛先を指定したときは出さない。
  const scanButton = lockTo ? null : (
    <button class="secondary icon-button" type="button" aria-label={t('qr.scan')} title={t('qr.scan')} onClick={() => { setScanError(false); setScanAsset(null); setScanning(true); }}>
      <QrCodeIcon />
    </button>
  );

  return (
    <Screen title={t('send.title')} {...(request ? {} : { back: () => go('home') })}>
      {scanning && (
        <QrScanner
          onClose={() => setScanning(false)}
          onResult={(text) => {
            setScanning(false);
            const payment = parsePayment(text, network);
            if (payment === null) return setScanError(true);
            setFee(null);
            const amount = !lockAmount && payment.amount !== undefined ? { amount: payment.amount } : {};
            if (payment.asset === undefined) {
              // 数量（BIP21 の amount）は MONA の数量なので、MONA 送金だけに使う。サイトが数量を指定しているときは変えない
              return setForm({ ...form, to: payment.address, ...(kind === 'mona' ? amount : {}) });
            }
            // 請求書（asset=）: 送金の種類とアセットを合わせる。サイトがアセットを指定しているときは、同じアセットのときだけ数量を使う
            const target = paymentAsset(payment.asset, assets);
            if (target === null) {
              setScanAsset(payment.asset);
              return setForm({ ...form, to: payment.address });
            }
            if (lockAsset) return setForm({ ...form, to: payment.address, ...(target === asset ? amount : {}) });
            setKind(target === 'MONA' ? 'mona' : 'asset');
            if (target !== 'MONA' && searchMode) setQuery(assetLabel(target, assets.find((a) => a.asset === target)?.longname));
            setForm({ ...form, to: payment.address, asset: target, amount: '', memoType: 'no', memoValue: '', ...amount });
          }}
        />
      )}
      <AddrRow address={selected.address} attr={accountLabel(selected)} />
      {request && (lockTo || lockAsset || lockAmount || lockMemo) && <p class="muted">{t('request.locked')}</p>}
      {!lockAsset && (
        <div class="tabs">
          <button class={kind === 'mona' ? 'on' : ''} onClick={() => chooseKind('mona')}>{t('send.tab.mona')}</button>
          <button class={kind === 'asset' ? 'on' : ''} onClick={() => chooseKind('asset')}>{t('send.tab.asset')}</button>
        </div>
      )}
      <Field label={t('send.destination')}>
        <input class="mono" autocomplete="off" spellcheck={false} readOnly={lockTo} value={form.to} onInput={(e) => set('to', e.currentTarget.value)} />
        {scanError && <p class="warn" role="alert">{t('qr.invalid')}</p>}
        {scanAsset !== null && <p class="warn" role="alert">{t('qr.assetMissing', { asset: scanAsset })}</p>}
      </Field>
      {kind === 'asset' && (
        <Field label={t('send.asset')}>
          <div class="with-button">
            {lockAsset ? (
              <input class="mono" readOnly value={assetLabel(asset, assets.find((a) => a.asset === asset)?.longname)} />
            ) : data?.ledgerStopped ? null : assets.length === 0 ? (
              <p class="muted">{data ? t('send.noAssets') : t('common.loading')}</p>
            ) : searchMode ? (
              <input type="search" class="mono" disabled={!complete} autocomplete="off" spellcheck={false} placeholder={t('send.assetSearch')} value={query} onInput={(e) => setQuery(e.currentTarget.value)} />
            ) : (
              <select disabled={!complete} value={asset} onChange={(e) => set('asset', e.currentTarget.value)}>
                {assets.map((a) => <option key={a.asset} value={a.asset}>{assetLabel(a.asset, a.longname)}</option>)}
              </select>
            )}
            {scanButton}
          </div>
        </Field>
      )}
      {kind === 'asset' && data?.ledgerStopped && <p class="notice">{t('send.ledgerStopped')}</p>}
      {kind === 'asset' && searchMode && !lockAsset && assets.length > 0 && (
        <>
          {/* 下の段: 候補（入力が 2 文字以上で、候補が 50 件以下になるまでは、空で選べない） */}
          <select disabled={!canPick} value={canPick && matches.some((a) => a.asset === form.asset) ? form.asset : ''} onChange={(e) => set('asset', e.currentTarget.value)}>
            <option value="">{canPick ? t('send.searchPick', { count: String(matches.length) }) : ''}</option>
            {canPick && matches.map((a) => <option key={a.asset} value={a.asset}>{assetLabel(a.asset, a.longname)}</option>)}
          </select>
          <p class="muted">
            {[...query.trim()].length < ASSET_SEARCH_MIN
              ? t('send.searchShort', { min: String(ASSET_SEARCH_MIN) })
              : matches.length === 0
                ? t('send.searchNone')
                : matches.length > ASSET_SELECT_MAX
                  ? t('send.searchMany', { count: String(matches.length), max: String(ASSET_SELECT_MAX) })
                  : ''}
          </p>
          {form.asset !== '' && <p class="muted">{t('send.selectedAsset')}: <strong>{assetLabel(form.asset, assets.find((a) => a.asset === form.asset)?.longname)}</strong></p>}
        </>
      )}
      <Field label={t('send.amount')}>
        <div class="with-button">
          <input class="mono" inputMode="decimal" readOnly={lockAmount} value={form.amount} onInput={(e) => set('amount', e.currentTarget.value)} />
          {kind === 'mona' && scanButton}
        </div>
      </Field>
      {kind === 'asset' && !complete && balanceProgress && <Progress info={balanceProgress} limiters={[counterblockLimiter]} />}
      {kind === 'asset' && asset !== '' && (
        <p class="muted">{t('send.available')}: <span class="mono">{assets.find((a) => a.asset === asset)?.quantity ?? ''}</span></p>
      )}
      {kind === 'mona' && data && (
        <>
          <p class="muted">{t('send.available')}: <span class="mono">{data.mona} Mona</span></p>
          {!lockAmount && <button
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
          </button>}
        </>
      )}
      {kind === 'asset' && (
        <>
        <Field label={t('send.memoType')}>
          <select disabled={lockMemo} value={form.memoType} onChange={(e) => set('memoType', e.currentTarget.value as MemoType)}>
            <option value="no">{t('send.memo.no')}</option>
            <option value="hex">{t('send.memo.hex')}</option>
            <option value="plain">{t('send.memo.plain')}</option>
          </select>
        </Field>
        {form.memoType !== 'no' && (
          <Field label={t('send.memo')}>
            <input class="mono" readOnly={lockMemo} value={form.memoValue} onInput={(e) => set('memoValue', e.currentTarget.value)} />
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
        <div class="notice">
          <strong>{t('send.confirm')}</strong>
          <p>{t('send.estimate', { value: satToMona(BigInt(fee)) })}</p>
          {remaining !== null && <p>{t('send.remaining', { value: remaining })}</p>}
        </div>
      )}
      {locked && fee !== null && <UnlockPrompt onUnlocked={() => { setLocked(false); send(); }} />}
      {/* 「送信内容の確認」（見積もり）が出るまでは押せない。内容を変えると見積もりが消えるので、また押せなくなる。 */}
      {!locked && <button disabled={fee === null || action.busy} onClick={send}>{t('send.send')}</button>}
      {request && <button class="secondary" disabled={action.busy} onClick={request.cancel}>{t('common.cancel')}</button>}
    </Screen>
  );
}

export interface SignRequest {
  readonly account: AccountInfo;
  readonly message: string;
  readonly done: (signature: string) => void;
  readonly cancel: () => void;
}

export function Sign(props: { request?: SignRequest } = {}) {
  const { t, service, selected: appSelected, go } = useApp();
  const request = props.request;
  const selected = request?.account ?? appSelected;
  const [message, setMessage] = useState(request?.message ?? '');
  const [signature, setSignature] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const action = useAction();
  if (!selected) return null;
  const sign = () =>
    void action.run(async () => {
      try {
        const sig = await service.sign(selected.address, message);
        if (request) request.done(sig);
        else setSignature(sig);
      } catch (e) {
        if (describeError(e).key === 'error.locked') setLocked(true);
        else throw e;
      }
    });
  return (
    <Screen title={t('sign.title')} {...(request ? {} : { back: () => go('home') })}>
      <AddrRow address={selected.address} attr={accountLabel(selected)} />
      {request ? (
        <>
          <p class="notice">{t('request.signNote')}</p>
          <pre class="message">{escapeInvisible(message)}</pre>
          {escapeInvisible(message) !== message && <p class="warn">{t('request.signEscaped')}</p>}
        </>
      ) : (
        <Field label={t('sign.message')}>
          <textarea value={message} onInput={(e) => { setMessage(e.currentTarget.value); setSignature(null); }} />
        </Field>
      )}
      <ErrorLine error={action.error} />
      {locked ? <UnlockPrompt onUnlocked={() => { setLocked(false); sign(); }} /> : <button disabled={(!request && message === '') || action.busy} onClick={sign}>{t('sign.sign')}</button>}
      {request && <button class="secondary" disabled={action.busy} onClick={request.cancel}>{t('common.cancel')}</button>}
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

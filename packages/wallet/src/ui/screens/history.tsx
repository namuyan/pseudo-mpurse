// 送受金の履歴（読み取りだけ。鍵は使わない）。取得は core の `loadHistory`（counterblock・counterparty の呼び出しの組み合わせ）。
// 履歴はアプリの文脈でだけ取得・保存する（API の負荷と、ブラウザの記憶容量を増やさないため）。ブラウザではアプリへ案内する。
// 取得は、保存が無いときの 1 回と、利用者が押す「更新する」「さらに表示」だけ。
// MONA の情報源は esplora（軽い）。使えないときは、サーバーが落ちていることと、遅くなることを知らせ、利用者が選んだときだけ、
// 従来の経路（Counterblock の全取引。取引の多いアドレスでは大幅に遅い）で取得する。
import { useEffect, useRef, useState } from 'preact/hooks';
import { Esplora, EsploraError, HistoryLedgerStopped, loadHistory, rateLimited, type HistoryItem } from '@pseudo-mpurse/core';
import { ESPLORA_API } from '../../config.ts';
import { describeError, type ErrorText } from '../../errors.ts';
import { counterblockLimiter, historyLimiter } from '../../limiters.ts';
import { HistoryStore, mergeHistory, HISTORY_MAX } from '../../history-store.ts';
import { txLinks } from '../../routes.ts';
import { localKeyValue } from '../../settings.ts';
import { assetLabel, historyTime, trimAmount } from '../../ui-logic.ts';
import { isNumericAsset } from '../../asset-info.ts';
import { useApp } from '../app.ts';
import { Addr, ErrorLine, ExternalLink, Screen, Spinner } from '../components.tsx';
import { Progress, type ProgressInfo } from '../progress.tsx';

const PAGE = 20;
/** 履歴は、通信の回数が前もって分からないので、段階は出さず、経過・通信の完了数・待機中を出す（progress.tsx）。 */
const HISTORY_PROGRESS: ProgressInfo = { label: 'progress.history', done: 0, total: 0 };
const LIMITERS = [counterblockLimiter, historyLimiter];
const appUrl = `${import.meta.env.BASE_URL}app/`;
const store = new HistoryStore(localKeyValue());
const ESPLORA_TIMEOUT_MS = 20_000;
const esplora = new Esplora(ESPLORA_API, rateLimited(historyLimiter, (url: string) => fetch(url, { signal: AbortSignal.timeout(ESPLORA_TIMEOUT_MS) })));

/** 履歴のサブアセット（`A` + 数字）の表示名。保存済みならすぐ、無いものは API から取って保存する。取れなければ、アセット ID のまま。 */
function useAssetNames(items: readonly HistoryItem[] | null): (asset: string) => string {
  const { cb, assetInfo } = useApp();
  const [, setTick] = useState(0);
  useEffect(() => {
    if (items === null) return;
    let live = true;
    const assets = [...new Set(items.flatMap((i) => i.legs.map((l) => l.asset)))].filter(isNumericAsset);
    void (async () => {
      await assetInfo.ready;
      const missing = assets.filter((a) => assetInfo.longname(a) === undefined);
      if (missing.length > 0) await cb.getAssetInfos(missing, assetInfo);
      if (live) setTick((n) => n + 1);
    })().catch(() => undefined); // 表示名は飾り。取れなくても、アセット ID のまま出す
    return () => {
      live = false;
    };
  }, [items]);
  return (asset) => assetLabel(asset, assetInfo.longname(asset));
}

function useHistory(address: string | undefined) {
  const { cb, network } = useApp();
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [error, setError] = useState<ErrorText | null>(null);
  const [loading, setLoading] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [askFallback, setAskFallback] = useState<number | null>(null); // esplora が使えない。従来の経路で取得するか、利用者に確かめている件数
  const [ledgerStopped, setLedgerStopped] = useState(false); // 台帳の API が止まっていて、MONA の取引だけを出している（保存しない）
  const current = useRef(0); // 古い取得の結果を捨てる（アドレスを変えたとき）

  /** `viaEsplora`: false は従来の経路（利用者が確かめたあとだけ）。保存済みの承認済みは、その経路でだけ取り直さない。 */
  const fetchLatest = (count: number, viaEsplora = true) => {
    if (!address) return;
    const run = ++current.current;
    setError(null);
    setAskFallback(null);
    setLedgerStopped(false);
    setLoading(true);
    const stored = store.load(network, address) ?? [];
    loadHistory(cb, address, count, stored, viaEsplora ? esplora : undefined)
      .then((fresh) => {
        if (run !== current.current) return;
        const merged = mergeHistory(fresh, stored);
        store.save(network, address, merged);
        setItems(merged);
        setLimit(count);
      })
      .catch((e: unknown) => {
        if (run !== current.current) return;
        // 台帳の API が止まっている（v9 との照合）: MONA の取引だけを出す。MP の取引は「その他」になるので、保存済みの行があればそちらを出す。
        // 途中の結果は保存しない（台帳が戻ってから「更新する」で正しい行を取り直す）
        if (e instanceof HistoryLedgerStopped) {
          const saved = new Map(stored.filter((i) => !i.pending).map((i) => [i.txid, i]));
          setItems(mergeHistory(e.items.map((i) => saved.get(i.txid) ?? i), stored));
          setLimit(count);
          setLedgerStopped(true);
          return;
        }
        // 従来の経路は API v1 だけ。API v2 のサーバーでは、停止の可能性を知らせるだけ
        if (e instanceof EsploraError) {
          cb.apiVersion().then(
            (v) => run === current.current && (v === 'v1' ? setAskFallback(count) : setError({ key: 'history.esploraDownV2' })),
            (err: unknown) => run === current.current && setError(describeError(err)),
          );
        } else setError(describeError(e));
      })
      .finally(() => run === current.current && setLoading(false));
  };

  // 保存済みの履歴を出す。無いときだけ、最初に 1 回取得する。
  useEffect(() => {
    if (!address) return;
    current.current++;
    const saved = store.load(network, address);
    setItems(saved);
    setError(null);
    setAskFallback(null);
    setLedgerStopped(false);
    setLoading(false);
    setLimit(Math.max(PAGE, saved?.length ?? 0));
    if (saved === null) fetchLatest(PAGE);
  }, [address, network]);

  return {
    items, error, loading, limit, askFallback, ledgerStopped,
    refresh: () => fetchLatest(PAGE),
    more: () => fetchLatest(Math.min(limit + PAGE, HISTORY_MAX)),
    useFallback: () => askFallback !== null && fetchLatest(askFallback, false),
    cancelFallback: () => setAskFallback(null),
  };
}

function HistoryApp() {
  const { t, selected, lang } = useApp();
  const { monaTxUrl, explorer } = useApp();
  const { items, error, loading, limit, askFallback, ledgerStopped, refresh, more, useFallback, cancelFallback } = useHistory(selected?.address);
  const nameOf = useAssetNames(items);
  if (!selected) return null;
  const label = { in: t('history.in'), out: t('history.out'), self: t('history.self') } as const;
  // 未承認でも、送金の時刻（端末で足した分）が分かれば並べる。承認済みで時刻が無いものは「時刻不明」
  const stamp = (item: HistoryItem) => {
    const when = item.time === null ? (item.pending ? null : t('history.timeUnknown')) : historyTime(item.time, lang);
    if (!item.pending) return when;
    return when === null ? t('history.unconfirmed') : `${t('history.unconfirmed')} · ${when}`;
  };
  return (
    <Screen title={t('history.title')}>
      {loading && items === null && <Spinner progress={HISTORY_PROGRESS} limiters={LIMITERS} />}
      <p class="muted">{selected.name}</p>
      <ErrorLine error={error} />
      {ledgerStopped && <p class="notice" role="alert">{t('history.ledgerStopped')}</p>}
      {askFallback !== null && (
        <div class="notice" role="alert">
          <p>{t('history.esploraDown')}</p>
          <button disabled={loading} onClick={useFallback}>{t('history.esploraFallback')}</button>{' '}
          <button class="secondary" onClick={cancelFallback}>{t('history.esploraCancel')}</button>
        </div>
      )}
      {items !== null && items.length === 0 && <p class="muted">{t('history.empty')}</p>}
      {items?.map((item) => (
        <div class="card history" key={item.txid}>
          <div class="history-head">
            <span class={`dir ${item.direction}`}>{label[item.direction]}</span>
            <span class="muted">{stamp(item)}</span>
          </div>
          {item.kind === 'other' && <p class="muted">{t('history.other')}</p>}
          {item.legs.map((leg, i) => (
            <div class="history-leg" key={i}>
              {leg.counterparty === '' ? <span class="muted">{t('history.unknownAddress')}</span> : <Addr address={leg.counterparty} />}
              <span class={`amount mono ${item.direction}`}>
                {item.direction === 'in' ? '+' : item.direction === 'out' ? '−' : ''}{trimAmount(leg.amount)} {leg.asset === 'MONA' ? 'Mona' : nameOf(leg.asset)}
              </span>
            </div>
          ))}
          <div class="history-link">
            {t('home.explorer')}:{' '}
            {txLinks(monaTxUrl, explorer, item.txid).map((l, i) => (
              <span key={l.url}>{i > 0 && ' / '}<ExternalLink href={l.url}>{l.label}</ExternalLink></span>
            ))}
          </div>
        </div>
      ))}
      {items !== null && items.length >= limit && limit < HISTORY_MAX && (
        <button class="secondary" disabled={loading} onClick={more}>{loading ? t('common.loading') : t('history.more')}</button>
      )}
      {loading && items !== null && <Progress info={HISTORY_PROGRESS} limiters={LIMITERS} />}
      <p class="muted">{t('history.note')}</p>
      <button class="secondary" disabled={loading} onClick={refresh}>{loading && items !== null ? t('history.refreshing') : t('history.refresh')}</button>
    </Screen>
  );
}

/** ブラウザ（複製）では取得しない。アプリで開くよう案内する。 */
function HistoryBrowser() {
  const { t } = useApp();
  return (
    <Screen title={t('history.title')}>
      <p class="notice">{t('history.appOnly')}</p>
      <a class="btn" href={appUrl}>{t('history.openApp')}</a>
    </Screen>
  );
}

export function History() {
  const { gate } = useApp();
  return gate.context === 'app' ? <HistoryApp /> : <HistoryBrowser />;
}

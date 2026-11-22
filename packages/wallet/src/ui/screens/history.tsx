// 送受金の履歴（読み取りだけ。鍵は使わない）。取得は core の `loadHistory`（counterblock・counterparty の呼び出しの組み合わせ）。
import { useEffect, useState } from 'preact/hooks';
import { loadHistory, type HistoryItem } from '@pseudo-mpurse/core';
import { describeError, type ErrorText } from '../../errors.ts';
import { txExplorerUrl } from '../../routes.ts';
import { historyTime, trimAmount } from '../../ui-logic.ts';
import { useApp } from '../app.ts';
import { Addr, ErrorLine, ExternalLink, Screen, Spinner } from '../components.tsx';

const PAGE = 20;
const MAX = 100; // counterblock への負荷を抑える（取得は毎回、先頭から limit 件）

function useHistory(address: string | undefined, limit: number) {
  const { cb } = useApp();
  const [state, setState] = useState<{ address: string; limit: number; items: HistoryItem[] } | null>(null);
  const [error, setError] = useState<ErrorText | null>(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!address) return;
    let live = true;
    setError(null);
    setLoading(true);
    loadHistory(cb, address, limit)
      .then((items) => live && setState({ address, limit, items }))
      .catch((e: unknown) => live && setError(describeError(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [address, limit, tick, cb]);
  // アドレスが変わったら、前の履歴は出さない。件数を増やしている間は、前の履歴を残す。
  const items = state !== null && state.address === address ? state.items : null;
  return { items, error, loading, reload: () => setTick((n) => n + 1) };
}

export function History() {
  const { t, selected, lang, monaTxUrl, explorer } = useApp();
  const [limit, setLimit] = useState(PAGE);
  const { items, error, loading, reload } = useHistory(selected?.address, limit);
  if (!selected) return null;
  const label = { in: t('history.in'), out: t('history.out'), self: t('history.self') } as const;
  return (
    <Screen title={t('history.title')}>
      {loading && items === null && <Spinner />}
      <p class="muted">{selected.name}</p>
      <ErrorLine error={error} />
      {items !== null && items.length === 0 && <p class="muted">{t('history.empty')}</p>}
      {items?.map((item) => {
        const link = txExplorerUrl(monaTxUrl, explorer, item.kind === 'mona', item.txid);
        return (
          <div class="card history" key={item.txid}>
            <div class="history-head">
              <span class={`dir ${item.direction}`}>{label[item.direction]}</span>
              <span class="muted">{item.time === null ? t('history.unconfirmed') : historyTime(item.time, lang)}</span>
            </div>
            {item.kind === 'other' && <p class="muted">{t('history.other')}</p>}
            {item.legs.map((leg, i) => (
              <div class="history-leg" key={i}>
                {leg.counterparty === '' ? <span class="muted">{t('history.unknownAddress')}</span> : <Addr address={leg.counterparty} />}
                <span class={`amount mono ${item.direction}`}>
                  {item.direction === 'in' ? '+' : item.direction === 'out' ? '−' : ''}{trimAmount(leg.amount)} {leg.asset === 'MONA' ? 'Mona' : leg.asset}
                </span>
              </div>
            ))}
            {link && <div class="history-link"><ExternalLink href={link}>{t('home.explorer')}</ExternalLink></div>}
          </div>
        );
      })}
      {items !== null && items.length >= limit && limit < MAX && (
        <button class="secondary" disabled={loading} onClick={() => setLimit(limit + PAGE)}>{loading ? t('common.loading') : t('history.more')}</button>
      )}
      <p class="muted">{t('history.note')}</p>
      <button class="secondary" disabled={loading} onClick={reload}>{loading && items !== null ? t('home.refreshing') : t('history.refresh')}</button>
    </Screen>
  );
}

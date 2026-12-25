// 生の取引（`signRawTransaction` / `sendRawTransaction`）の承認画面（07 章 4）。
// 取引を読んだ結果（宛先・手数料・MP/DAM の解釈・拒否の理由）を見せ、署名してよい取引だけ署名できる。
// 判定はサービス側で署名の直前にもう一度行う（この画面の表示を信用しない）。
import { useEffect, useState } from 'preact/hooks';
import type { AssetRecipient, Inspected, MpMessage, DamMessage } from '@pseudo-mpurse/core';
import type { AccountInfo } from '../../accounts.ts';
import { describeError, type ErrorText } from '../../errors.ts';
import { accountLabel, escapeInvisible } from '../../ui-logic.ts';
import type { MessageKey } from '../../i18n.ts';
import { useApp } from '../app.ts';
import { AddrRow, ErrorLine, Screen, Spinner, useAction } from '../components.tsx';
import { UnlockPrompt } from './wallet.tsx';

export interface RawRequest {
  readonly account: AccountInfo;
  readonly tx: string;
  readonly send: boolean;
  readonly cancel: () => void;
  /** 署名してよくない取引（読めない取引を含む）。サイトへは `Rejected: unverifiable transaction` を返す。 */
  readonly reject: () => void;
  readonly done: (result: string | { tx_hash: string }) => void;
}

/** satoshi → MONA の文字列（末尾の 0 は落とす）。 */
export function formatSat(sat: bigint): string {
  const abs = sat < 0n ? -sat : sat;
  const whole = abs / 100_000_000n;
  const frac = String(abs % 100_000_000n).padStart(8, '0').replace(/0+$/u, '');
  return `${sat < 0n ? '-' : ''}${whole}${frac === '' ? '' : `.${frac}`}`;
}


type Translate = (k: MessageKey, p?: Record<string, string>) => string;

/** メモのバイト列を、読める形にする（UTF-8 として読めれば文字、読めなければ 16 進）。サイトが決めた文字列なので、見えない文字は見える形にする。 */
function memoText(bytes: Uint8Array, isHex = false): string {
  const hex = `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
  if (isHex) return hex;
  try {
    return escapeInvisible(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return hex;
  }
}

const short = (hash: string): string => `${hash.slice(0, 8)}…${hash.slice(-8)}`;

function mpText(t: Translate, m: MpMessage): string {
  const q = (n: bigint): string => n.toString();
  switch (m.type) {
    case 'send':
      return t('raw.mp.send', { asset: m.asset, quantity: q(m.quantity) });
    case 'enhanced_send':
      return t('raw.mp.enhancedSend', { asset: m.asset, quantity: q(m.quantity) }) + (m.memo.length > 0 ? ` ${t('raw.mp.memo', { memo: memoText(m.memo) })}` : '');
    case 'mpma':
      return t('raw.mp.mpma', { count: String(m.sends.length) });
    case 'issuance':
      return t('raw.mp.issuance', { asset: m.asset, quantity: q(m.quantity), description: escapeInvisible(m.description) });
    case 'subasset_issuance':
      return t('raw.mp.subasset', { subasset: m.subasset, asset: m.asset, quantity: q(m.quantity), description: escapeInvisible(m.description) });
    case 'sweep':
      return t('raw.mp.sweep');
    case 'order':
      return t('raw.mp.order', { giveAsset: m.giveAsset, giveQuantity: q(m.giveQuantity), getAsset: m.getAsset, getQuantity: q(m.getQuantity), expiration: String(m.expiration), fee: q(m.feeRequired) });
    case 'btcpay':
      return t('raw.mp.btcpay', { tx0: short(m.tx0Hash), tx1: short(m.tx1Hash) });
    case 'cancel':
      return t('raw.mp.cancel', { hash: short(m.offerHash) });
    case 'dividend':
      return t('raw.mp.dividend', { asset: m.asset, perUnit: q(m.quantityPerUnit), dividendAsset: m.dividendAsset });
    case 'destroy':
      return t('raw.mp.destroy', { asset: m.asset, quantity: q(m.quantity), tag: m.tag });
    case 'broadcast':
      return t('raw.mp.broadcast', { text: escapeInvisible(m.text), timestamp: String(m.timestamp), value: String(m.value), fee: String(m.feeFraction / 1e6) });
    case 'dispenser':
      return m.status === 'open'
        ? t('raw.mp.dispenserOpen', { asset: m.asset, give: q(m.giveQuantity), escrow: q(m.escrowQuantity), rate: formatSat(m.mainchainRate) })
        : t('raw.mp.dispenserClose', { asset: m.asset });
    default:
      return t('raw.mp.unsupported', { id: String(m.id) });
  }
}

function damText(t: Translate, m: DamMessage): string {
  switch (m.type) {
    case 'thread_create':
      return t('raw.dam.threadCreate', { title: escapeInvisible(m.title) });
    case 'thread_meta':
      return t('raw.dam.threadMeta', { id: String(m.threadId) });
    case 'thread_post':
      return t('raw.dam.threadPost', { id: String(m.threadId), text: escapeInvisible(m.text) });
    case 'thread_tipping':
      return t('raw.dam.threadTipping', { id: String(m.threadId), comment: escapeInvisible(m.comment) });
    default:
      return t('raw.dam.profileMeta');
  }
}

/** アセットの送り先の 1 行。 */
function recipientText(t: Translate, r: AssetRecipient): string {
  if (r.asset === '*') return t('raw.recipient.all');
  return r.quantity === null ? t('raw.recipient.right', { asset: r.asset }) : t('raw.recipient.amount', { asset: r.asset, quantity: r.quantity.toString() });
}

export function RawTx(props: { request: RawRequest }) {
  const { t, service } = useApp();
  const { request } = props;
  const [inspected, setInspected] = useState<Inspected | null>(null);
  const [failure, setFailure] = useState<ErrorText | null>(null);
  const [locked, setLocked] = useState(false);
  const action = useAction();

  useEffect(() => {
    let live = true;
    service.inspectRaw(request.account.address, request.tx).then(
      (r) => live && setInspected(r),
      (e) => live && setFailure(describeError(e)),
    );
    return () => {
      live = false;
    };
  }, [request.tx, request.account.address]);

  const run = () =>
    void action.run(async () => {
      try {
        request.done(request.send ? await service.sendRaw(request.account.address, request.tx) : await service.signRaw(request.account.address, request.tx));
      } catch (e) {
        if (describeError(e).key === 'error.locked') setLocked(true);
        else throw e;
      }
    });

  const title = t(request.send ? 'raw.titleSend' : 'raw.titleSign');
  if (failure !== null) {
    return (
      <Screen title={title}>
        <p class="warn">{t('raw.unreadable')}</p>
        <ErrorLine error={failure} />
        <button onClick={request.reject}>{t('raw.rejectClose')}</button>
      </Screen>
    );
  }
  if (inspected === null) return <Screen title={title}><Spinner /></Screen>;

  const { verdict } = inspected;
  const { flow } = verdict;
  return (
    <Screen title={title}>
      <AddrRow address={request.account.address} attr={accountLabel(request.account)} />
      <p class="notice">{t(request.send ? 'raw.noteSend' : 'raw.noteSign')}</p>
      {verdict.mp && <p><strong>{t('raw.kindMp')}</strong> {mpText(t, verdict.mp)}</p>}
      {verdict.dam && <p><strong>{t('raw.kindDam')}</strong> {damText(t, verdict.dam)}</p>}
      {verdict.dam?.type === 'thread_create' && verdict.dam.description !== '' && (
        <pre class="message">{escapeInvisible(verdict.dam.description)}</pre>
      )}
      {verdict.kind === 'plain' && <p>{t('raw.kindPlain')}</p>}
      {verdict.recipients.length > 0 && (
        <>
          <h2>{t('raw.assetTo')}</h2>
          <ul>
            {verdict.recipients.map((r, i) => (
              <li key={i}><AddrRow address={r.address} attr={recipientText(t, r)} /></li>
            ))}
          </ul>
        </>
      )}
      {flow.toOthers.length > 0 && (
        <>
          <h2>{t('raw.toOthers')}</h2>
          <ul>
            {flow.toOthers.map((r, i) => (
              <li key={i}><AddrRow address={r.address} attr={`${formatSat(r.value)} MONA`} /></li>
            ))}
          </ul>
        </>
      )}
      <p class="muted">
        {t('raw.flow', { change: formatSat(flow.toSelf), data: formatSat(flow.dataTotal), fee: formatSat(flow.fee), size: String(flow.size) })}
      </p>
      {!verdict.allowed && (
        <>
          <p class="warn">{t('raw.rejected')}</p>
          <ul>
            {verdict.problems.map((p) => (
              <li key={p}>{t(`raw.problem.${p}` as MessageKey)}</li>
            ))}
          </ul>
        </>
      )}
      <ErrorLine error={action.error} />
      {verdict.allowed ? (
        locked ? (
          <UnlockPrompt onUnlocked={() => { setLocked(false); run(); }} />
        ) : (
          <button disabled={action.busy} onClick={run}>{t(request.send ? 'raw.send' : 'raw.sign')}</button>
        )
      ) : (
        <button onClick={request.reject}>{t('raw.rejectClose')}</button>
      )}
      {verdict.allowed && <button class="secondary" disabled={action.busy} onClick={request.cancel}>{t('common.cancel')}</button>}
    </Screen>
  );
}


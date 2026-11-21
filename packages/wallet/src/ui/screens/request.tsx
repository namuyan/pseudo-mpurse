// サイトからの要求（シムが開いたポップアップ）の処理: 接続の承認 → 内容の確認 → 応答。待機の画面もここに置く。
// 要求は 1 度に 1 件だけ表示する。要求元はブローカーが固定したオリジンだけを使う（本文の値は信用しない。04 章）。
import { useEffect, useState } from 'preact/hooks';
import { ERRORS } from '@pseudo-mpurse/protocol';
import { useApp } from '../app.ts';
import { Addr, Screen, Spinner } from '../components.tsx';
import { RawTx } from './raw-tx.tsx';
import { Send, Sign } from './wallet.tsx';

const walletUrl = import.meta.env.BASE_URL;

/** 接続の承認（オリジンごと）。公開するアカウントを選ぶ。 */
function Approve(props: { origin: string; onApprove: (address: string) => void; onCancel: () => void }) {
  const { t, accounts, selected } = useApp();
  const [address, setAddress] = useState(selected?.address ?? accounts[0]?.address ?? '');
  return (
    <Screen title={t('approve.title')}>
      <p>{t('approve.message', { origin: props.origin })}</p>
      <label>
        {t('approve.account')}
        <select value={address} onChange={(e) => setAddress(e.currentTarget.value)}>
          {accounts.map((a) => <option key={a.address} value={a.address}>{a.name}</option>)}
        </select>
      </label>
      <p class="mono"><Addr address={address} /></p>
      <p class="muted">{t('approve.note')}</p>
      <button disabled={address === ''} onClick={() => props.onApprove(address)}>{t('approve.approve')}</button>
      <button class="secondary" onClick={props.onCancel}>{t('common.cancel')}</button>
    </Screen>
  );
}

/** 要求を 1 件処理する（解錠済みのときだけ表示される）。 */
export function Request() {
  const { t, broker, approved, accounts, select } = useApp();
  const [, bump] = useState(0);
  const cur = broker.current;
  const address = cur ? approved.get(cur.origin) : null;
  const account = accounts.find((a) => a.address === address) ?? null;
  const id = cur?.id;

  // 承認済みのサイトの getAddress は、画面を出さずに答える。
  useEffect(() => {
    if (cur && cur.method === 'getAddress' && account) broker.respond(cur.id, { result: account.address, address: account.address });
  }, [id, account?.address]);

  if (!cur) {
    return broker.answered > 0 ? (
      <Screen title={t('request.done')}><p class="muted">{t('request.closeManually')}</p></Screen>
    ) : (
      <Screen title={t('request.waiting')}><Spinner /></Screen>
    );
  }
  const cancel = () => broker.respond(cur.id, { error: ERRORS.cancelled });

  if (account === null) {
    return (
      <Approve
        origin={cur.origin}
        onCancel={cancel}
        onApprove={(a) => {
          approved.approve(cur.origin, a);
          select(a);
          bump((n) => n + 1);
        }}
      />
    );
  }
  switch (cur.method) {
    case 'sendAsset':
      return (
        <Send
          key={cur.id}
          request={{ account, preset: cur.params as never, cancel, done: (hash) => broker.respond(cur.id, { result: hash, address: account.address }) }}
        />
      );
    case 'signMessage':
      return (
        <Sign
          key={cur.id}
          request={{ account, message: (cur.params as { message: string }).message, cancel, done: (sig) => broker.respond(cur.id, { result: sig, address: account.address }) }}
        />
      );
    case 'signRawTransaction':
    case 'sendRawTransaction':
      return (
        <RawTx
          key={cur.id}
          request={{
            account,
            tx: (cur.params as { tx: string }).tx,
            send: cur.method === 'sendRawTransaction',
            cancel,
            reject: () => broker.respond(cur.id, { error: ERRORS.unverifiable }),
            done: (result) => broker.respond(cur.id, { result, address: account.address }),
          }}
        />
      );
    default:
      return <Screen title={t('request.waiting')}><Spinner /></Screen>; // getAddress は上の effect が答える
  }
}

/** Vault が無いポップアップ: 要求は保持したまま、別のタブでウォレットが用意されるのを待つ（Q22）。取り込み・復元の入力欄は置かない。 */
export function Wait() {
  const { t, service, refresh } = useApp();
  useEffect(() => {
    const check = () => void refresh();
    // 別のタブで Vault ができたら知らせてもらう。使えない環境のため、定期的にも確かめる。
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel('pseudo-mpurse');
      channel.onmessage = (e: MessageEvent) => {
        if ((e.data as { type?: unknown } | null)?.type === 'vault-ready') check();
      };
    } catch {
      channel = null;
    }
    const timer = setInterval(() => void service.status().then((s) => { if (s !== 'none') check(); }), 1500);
    return () => {
      clearInterval(timer);
      channel?.close();
    };
  }, []);
  return (
    <Screen title={t('wait.title')}>
      <p>{t('wait.message')}</p>
      {/* 別のタブで開く。ポップアップとは別の文脈なので opener は渡さない。アプリのスコープの外の URL（04 章）。 */}
      <a class="btn" href={walletUrl} target="_blank" rel="noopener noreferrer">{t('wait.open')}</a>
      <Spinner />
    </Screen>
  );
}

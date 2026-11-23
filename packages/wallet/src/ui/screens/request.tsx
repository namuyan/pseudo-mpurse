// サイトからの要求（シムが開いたポップアップ）の処理: 接続の承認 → 内容の確認 → 応答。待機の画面もここに置く。
// 要求は 1 度に 1 件だけ表示する。要求元はブローカーが固定したオリジンだけを使う（本文の値は信用しない。04 章）。
import { useEffect, useState } from 'preact/hooks';
import { ERRORS } from '@pseudo-mpurse/protocol';
import { useApp } from '../app.ts';
import type { NetworkName } from '@pseudo-mpurse/core';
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

/** シムのネットワークとウォレットの選択中のネットワークが違う（Q39）。要求は処理せず、切り替えるか拒否するかを選ばせる。
 * 切り替えると読み込み直すが、サイト側のシムが要求を持っているので、ウォレットの `ready` で送り直される（解錠は要る）。 */
function NetworkMismatch(props: { site: NetworkName; onCancel: () => void }) {
  const { t, settings, network } = useApp();
  const name = (n: NetworkName) => (n === 'mainnet' ? 'Mainnet' : 'Testnet');
  // サイトが Testnet を明示していない（Mainnet 用の）要求は、Testnet のウォレットでは使えない（Q39）。サイトが Testnet を明示したときだけ、Testnet に切り替えられる。
  const testnetWallet = network === 'testnet' && props.site === 'mainnet';
  return (
    <Screen title={t('mismatch.title')}>
      <p>{t(testnetWallet ? 'mismatch.testnetUnsupported' : 'mismatch.message', { site: name(props.site), wallet: name(network) })}</p>
      {props.site === 'testnet' && <p class="warn">{t('network.testnetWarn')}</p>}
      <p class="muted">{t('mismatch.note')}</p>
      <button onClick={() => { settings.network = props.site; location.reload(); }}>{t('mismatch.switch', { site: name(props.site) })}</button>
      <button class="secondary" onClick={props.onCancel}>{t('mismatch.reject')}</button>
    </Screen>
  );
}

/** サイトのシム（SRI で固定された古い版）が古すぎて、要求を処理できない。ウォレットは更新されているので、サイトの設定が更新されるのを待つ（10 章 3）。 */
export function ShimOutdated() {
  const { t } = useApp();
  return (
    <Screen title={t('shim.outdated.title')}>
      <p class="warn">{t('shim.outdated.message')}</p>
      <button onClick={() => window.close()}>{t('common.close')}</button>
    </Screen>
  );
}

/** 要求を 1 件処理する（解錠済みのときだけ表示される）。
 * 処理するアカウントは「承認の記録」ではなく、いま選択中のアカウント（`selected`）。承認はサイト（オリジン）を許すだけで、
 * アカウントは固定しない（拡張機能版と同じ。ウォレットで選び直せば、次の要求から変わる）。要求の画面でも切り替えられる。 */
export function Request() {
  const { t, broker, approved, accounts, selected, select, network } = useApp();
  const [, bump] = useState(0);
  const cur = broker.current;
  const connected = cur ? cur.network === network && approved.get(cur.origin) !== null : false; // ネットワークが違う要求は、承認済みでも処理しない（Q39）
  const account = connected ? selected : null;
  const id = cur?.id;

  // 応答する。成功したときは、サイトへ公開したアドレスを承認の記録に残す（設定画面の表示用。処理するアカウントは決めない）。
  const reply = (requestId: string, origin: string, result: unknown, address: string): void => {
    approved.approve(origin, address);
    broker.respond(requestId, { result, address });
  };

  // 承認済みのサイトの getAddress は、画面を出さずに、選択中のアカウントで答える。
  useEffect(() => {
    if (cur && cur.method === 'getAddress' && account) reply(cur.id, cur.origin, account.address, account.address);
  }, [id, account?.address]);

  if (!cur) {
    return broker.answered > 0 ? (
      <Screen title={t('request.done')}><p class="muted">{t('request.closeManually')}</p></Screen>
    ) : (
      <Screen title={t('request.waiting')}><Spinner /></Screen>
    );
  }
  const cancel = () => broker.respond(cur.id, { error: ERRORS.cancelled });
  if (cur.network !== network) return <NetworkMismatch site={cur.network} onCancel={() => broker.respond(cur.id, { error: ERRORS.networkMismatch })} />;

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
  // 画面ごとに、アカウントが変わったら作り直す（送金の入力・生の取引の判定は、アカウントが前提）
  const key = `${cur.id}:${account.address}`;
  const body = (() => {
    switch (cur.method) {
      case 'sendAsset':
        return (
          <Send
            key={key}
            request={{ account, preset: cur.params as never, cancel, done: (hash) => reply(cur.id, cur.origin, hash, account.address) }}
          />
        );
      case 'signMessage':
        return (
          <Sign
            key={key}
            request={{ account, message: (cur.params as { message: string }).message, cancel, done: (sig) => reply(cur.id, cur.origin, sig, account.address) }}
          />
        );
      case 'signRawTransaction':
      case 'sendRawTransaction':
        return (
          <RawTx
            key={key}
            request={{
              account,
              tx: (cur.params as { tx: string }).tx,
              send: cur.method === 'sendRawTransaction',
              cancel,
              reject: () => broker.respond(cur.id, { error: ERRORS.unverifiable }),
              done: (result) => reply(cur.id, cur.origin, result, account.address),
            }}
          />
        );
      default:
        return <Screen title={t('request.waiting')}><Spinner /></Screen>; // getAddress は上の effect が答える
    }
  })();
  return (
    <>
      {accounts.length > 1 && cur.method !== 'getAddress' && (
        <label class="request-account">
          {t('request.switchAccount')}
          <select value={account.address} onChange={(e) => select(e.currentTarget.value)}>
            {accounts.map((a) => <option key={a.address} value={a.address}>{a.name}</option>)}
          </select>
        </label>
      )}
      {body}
    </>
  );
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

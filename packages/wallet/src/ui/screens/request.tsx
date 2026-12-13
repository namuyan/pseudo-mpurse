// サイトからの要求（シムが開いたポップアップ）の処理: 接続の承認 → 内容の確認 → 応答。待機の画面もここに置く。
// 要求は 1 度に 1 件だけ表示する。要求元はブローカーが固定したオリジンだけを使う（本文の値は信用しない。04 章）。
import { useEffect, useState } from 'preact/hooks';
import { ERRORS } from '@pseudo-mpurse/protocol';
import { useApp } from '../app.ts';
import type { NetworkName } from '@pseudo-mpurse/core';
import { Addr, Screen, Spinner } from '../components.tsx';
import { accountLabel } from '../../ui-logic.ts';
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
          {accounts.map((a) => <option key={a.address} value={a.address}>{accountLabel(a)}</option>)}
        </select>
      </label>
      <p class="mono"><Addr address={address} /></p>
      {accounts.find((a) => a.address === address)?.type === 'p2wpkh' && <p class="warn">{t('approve.segwitNote')}</p>}
      <p class="muted">{t('approve.note')}</p>
      <button disabled={address === ''} onClick={() => props.onApprove(address)}>{t('approve.approve')}</button>
      <button class="secondary" onClick={props.onCancel}>{t('common.cancel')}</button>
    </Screen>
  );
}

/** 前回このサイトへ公開したアカウントと、選択中のアカウントが違う。どちらで処理するかを選ばせる。
 * 前回のアカウントがウォレットに無い（削除した・ネットワークを切り替えた）ときは、選択中のものを使うかだけを聞く。 */
function AccountChanged(props: { origin: string; previous: string; current: string; onChoose: (address: string) => void; onCancel: () => void }) {
  const { t, accounts } = useApp();
  const name = (address: string) => accounts.find((a) => a.address === address)?.name;
  const previousName = name(props.previous);
  return (
    <Screen title={t('changed.title')}>
      <p class="warn">{t('changed.message', { origin: props.origin })}</p>
      <p>{previousName === undefined ? t('changed.previousMissing') : t('changed.previous', { name: previousName })}</p>
      <p class="mono"><Addr address={props.previous} /></p>
      <p>{t('changed.current', { name: name(props.current) ?? '' })}</p>
      <p class="mono"><Addr address={props.current} /></p>
      <p class="muted">{t('changed.note')}</p>
      <button onClick={() => props.onChoose(props.current)}>{t('changed.useCurrent')}</button>
      {previousName !== undefined && <button class="secondary" onClick={() => props.onChoose(props.previous)}>{t('changed.usePrevious')}</button>}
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
 * アカウントは固定しない（ウォレットで選び直せば、次の要求から変わる）。ただし、前回このサイトへ公開したアカウントと違うときは、
 * 処理する前に、どちらを使うかを聞く。要求の画面でも切り替えられる。 */
export function Request() {
  const { t, broker, approved, accounts, selected, select, network } = useApp();
  const [, bump] = useState(0);
  const cur = broker.current;
  const connected = cur ? cur.network === network && approved.get(cur.origin) !== null : false; // ネットワークが違う要求は、承認済みでも処理しない（Q39）
  const account = connected ? selected : null;
  const id = cur?.id;
  // アカウントの違いを確認した（または要求の画面で選び直した）要求の id。同じ要求では、もう聞かない。
  const [decided, setDecided] = useState<string | null>(null);
  const previous = cur && account ? approved.get(cur.origin) : null;
  const changed = cur !== null && account !== null && previous !== account.address && decided !== cur.id;

  // 応答する。成功したときは、サイトへ公開したアドレスを承認の記録に残す（設定画面の表示と、次の要求でアカウントの違いを調べるため）。
  const reply = (requestId: string, origin: string, result: unknown, address: string): void => {
    approved.approve(origin, address);
    broker.respond(requestId, { result, address });
  };

  // 承認済みのサイトの getAddress は、アカウントが前回と同じ（か、確認した）なら、画面を出さずに、選択中のアカウントで答える。
  useEffect(() => {
    if (cur && cur.method === 'getAddress' && account && !changed) reply(cur.id, cur.origin, account.address, account.address);
  }, [id, account?.address, changed]);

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
  if (changed && previous !== null) {
    return (
      <AccountChanged
        origin={cur.origin}
        previous={previous}
        current={account.address}
        onCancel={cancel}
        onChoose={(a) => {
          setDecided(cur.id); // 記録は、応答できたときに更新する（取り消したら、次の要求でもう一度聞く）
          select(a);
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
          <select value={account.address} onChange={(e) => { setDecided(cur.id); select(e.currentTarget.value); }}>
            {accounts.map((a) => <option key={a.address} value={a.address}>{accountLabel(a)}</option>)}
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
      {/* 画面を覆う渦巻きにすると、上のリンクが押せなくなる（待ったまま先へ進めない） */}
      <Spinner inline />
    </Screen>
  );
}

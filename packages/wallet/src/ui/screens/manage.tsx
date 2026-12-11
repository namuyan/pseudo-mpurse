// アカウント管理とエクスポート。変更・秘密の表示は、パスワードを毎回確認する（06 章 6.1）。
import { useState } from 'preact/hooks';
import { differsFromBip32, mnemonicWords, seedBytes, type AccountType, type SeedSpec } from '@pseudo-mpurse/core';
import { Addr, CopyButton, DiffersNotice, ErrorLine, Field, Screen, useAction } from '../components.tsx';
import { useApp } from '../app.ts';
import { QrCode, QrScanButton } from '../qr.tsx';
import { parseWifQr } from '../../ui-logic.ts';

type Dialog =
  | { kind: 'add' }
  | { kind: 'import' }
  | { kind: 'rename'; address: string; name: string }
  | { kind: 'remove'; address: string };

/** アドレスの種類の選択（設定で SegWit を有効にしたときだけ出す）。 */
function TypeChoice(props: { value: AccountType; onChange: (v: AccountType) => void }) {
  const { t } = useApp();
  return (
    <fieldset class="type-choice">
      <legend>{t('accounts.type')}</legend>
      <label class="check"><input type="radio" name="account-type" checked={props.value === 'p2pkh'} onChange={() => props.onChange('p2pkh')} /> {t('accounts.typeLegacy')}</label>
      <label class="check"><input type="radio" name="account-type" checked={props.value === 'p2wpkh'} onChange={() => props.onChange('p2wpkh')} /> {t('accounts.typeSegwit')}</label>
      {props.value === 'p2wpkh' && <p class="warn">{t('accounts.segwitNote')}</p>}
    </fieldset>
  );
}

export function Accounts() {
  const { t, service, accounts, selected, select, refresh, gate, go, settings } = useApp();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [pw, setPw] = useState('');
  const [name, setName] = useState('');
  const [wif, setWif] = useState('');
  const [type, setType] = useState<AccountType>('p2pkh');
  const action = useAction();
  const segwit = settings.segwit;

  const close = () => {
    setDialog(null);
    setPw('');
    setName('');
    setWif('');
    setType('p2pkh');
    action.clear();
  };
  const submit = () =>
    void action.run(async () => {
      if (!dialog) return;
      const chosen = segwit ? type : 'p2pkh';
      if (dialog.kind === 'add') await service.addAccount(pw, name.trim() === '' ? undefined : name, chosen);
      else if (dialog.kind === 'import') await service.importWif(pw, wif, name.trim() === '' ? undefined : name, chosen);
      else if (dialog.kind === 'rename') await service.rename(pw, dialog.address, name);
      else await service.remove(pw, dialog.address);
      await refresh();
      close();
    });

  if (dialog) {
    return (
      <Screen title={t('accounts.title')} back={close}>
        {dialog.kind === 'remove' && <p class="warn">{t('accounts.removeMessage')}</p>}
        {dialog.kind === 'import' && <p class="notice">{t('accounts.importNote')}</p>}
        {segwit && (dialog.kind === 'add' || dialog.kind === 'import') && <TypeChoice value={type} onChange={setType} />}
        {(dialog.kind === 'add' || dialog.kind === 'import' || dialog.kind === 'rename') && (
          <Field label={t('accounts.name')}>
            <input value={name} onInput={(e) => setName(e.currentTarget.value)} />
          </Field>
        )}
        {dialog.kind === 'import' && (
          <Field label={t('accounts.wif')}>
            <div class="with-button">
              <input class="mono" type="password" autocomplete="off" value={wif} onInput={(e) => setWif(e.currentTarget.value)} />
              <QrScanButton onResult={(text) => setWif(parseWifQr(text) ?? text.trim())} />
            </div>
          </Field>
        )}
        <p class="muted">{t('accounts.passwordPrompt')}</p>
        <input type="password" autocomplete="current-password" value={pw} onInput={(e) => setPw(e.currentTarget.value)} />
        <ErrorLine error={action.error} />
        <button class={dialog.kind === 'remove' ? 'danger' : ''} disabled={pw === '' || action.busy} onClick={submit}>
          {dialog.kind === 'remove' ? t('common.remove') : t('common.save')}
        </button>
      </Screen>
    );
  }

  const canDerive = accounts.some((a) => a.derived); // シードを持つ Vault だけ、導出して追加できる
  return (
    <Screen title={t('accounts.title')} back={() => go('home')}>
      {accounts.map((a) => (
        <div class="card" key={a.address}>
          <strong>{a.name}</strong> {a.type === 'p2wpkh' && <span class="badge">SegWit</span>} {!a.derived && a.path === null && <span class="muted">({t('accounts.imported')})</span>}
          <div><Addr address={a.address} /></div>
          <div class="row">
            <button class="secondary" disabled={selected?.address === a.address} onClick={() => select(a.address)}>{t('accounts.select')}</button>
            <button class="secondary" onClick={() => { setName(a.name); setDialog({ kind: 'rename', address: a.address, name: a.name }); }}>{t('accounts.rename')}</button>
            {!a.derived && !gate.request && <button class="danger" onClick={() => setDialog({ kind: 'remove', address: a.address })}>{t('common.remove')}</button>}
          </div>
        </div>
      ))}
      {canDerive && <button onClick={() => setDialog({ kind: 'add' })}>{t('accounts.add')}</button>}
      <button class="secondary" onClick={() => setDialog({ kind: 'import' })}>{t('accounts.import')}</button>
    </Screen>
  );
}

/** このシードが、BIP32 に従う他のウォレットと別のアドレスになるか（06 章 2.5）。 */
function seedDiffers(spec: SeedSpec): boolean {
  const seed = seedBytes(spec);
  try {
    return differsFromBip32(seed, `${spec.basePath}0`);
  } finally {
    seed.fill(0);
  }
}

type Reveal = { kind: 'seed'; spec: SeedSpec } | { kind: 'wif'; value: string } | { kind: 'file'; text: string };

/** シードフレーズ・WIF・バックアップファイルの書き出し（アプリだけ）。表示のたびにパスワードを再入力する。 */
export function Export() {
  const { t, service, selected, go } = useApp();
  const [pw, setPw] = useState('');
  const [shown, setShown] = useState<Reveal | null>(null);
  const action = useAction();
  if (!selected) return null;

  const reveal = (kind: Reveal['kind']) =>
    void action.run(async () => {
      if (kind === 'seed') setShown({ kind, spec: await service.revealSeed(pw) });
      else if (kind === 'wif') setShown({ kind, value: await service.revealWif(pw, selected.address) });
      else setShown({ kind, text: await service.exportVaultFile(pw) });
      setPw('');
    });

  return (
    <Screen title={t('export.title')} back={() => { setShown(null); go('settings'); }}>
      {shown === null ? (
        <>
          <p class="warn">{t('export.warning')}</p>
          <Field label={t('export.password')}>
            <input type="password" autocomplete="current-password" value={pw} onInput={(e) => setPw(e.currentTarget.value)} />
          </Field>
          <ErrorLine error={action.error} />
          <button disabled={pw === '' || action.busy} onClick={() => reveal('seed')}>{t('export.seed')}</button>
          <button disabled={pw === '' || action.busy} onClick={() => reveal('wif')}>{t('export.wif')}</button>
          <button class="secondary" disabled={pw === '' || action.busy} onClick={() => reveal('file')}>{t('export.file')}</button>
        </>
      ) : (
        <>
          <p class="warn">{t('export.warning')}</p>
          {shown.kind === 'seed' && (
            <>
              {seedDiffers(shown.spec) && <DiffersNotice />}
              <ol class="words">{mnemonicWords(shown.spec).map((w, i) => <li key={i}>{w}</li>)}</ol>
              <p class="muted">{t('seed.path')}: <span class="mono">{shown.spec.basePath}</span></p>
              <QrCode text={mnemonicWords(shown.spec).join(' ')} label={t('export.qrLabel')} />
            </>
          )}
          {shown.kind === 'wif' && (
            <>
              <p class="mono">{shown.value}</p>
              <p class="muted">{t('seed.path')}: <span class="mono">{selected.path ?? t('receive.noPath')}</span></p>
              <QrCode text={shown.value} label={t('export.qrLabel')} />
            </>
          )}
          {shown.kind === 'file' && (
            <>
              <p class="muted">{t('export.fileNote')}</p>
              <textarea readOnly value={shown.text} />
              <CopyButton text={shown.text} />
            </>
          )}
          <button onClick={() => setShown(null)}>{t('common.hide')}</button>
        </>
      )}
    </Screen>
  );
}

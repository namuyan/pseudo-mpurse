// 作成・復元・ロック解除の画面。
import { useEffect, useState } from 'preact/hooks';
import {
  BIP39_WORDLISTS,
  ELECTRUM1_PATH,
  ELECTRUM1_WORDS,
  defaultBip39Path,
  mnemonicWords,
  seedProblem,
  type Bip39Language,
  type SeedSpec,
  type SeedVersion,
} from '@pseudo-mpurse/core';
import { DiffersNotice, ErrorLine, Field, NewPassword, PhraseInput, Screen, WordPicker, passwordOk, useAction } from '../components.tsx';
import { useApp } from '../app.ts';
import { maxPhraseWords, parseSeedQr, parseWifQr, phraseState, pickPositions, readPhrase, takeWords, wordMatches } from '../../ui-logic.ts';
import { QrScanButton } from '../qr.tsx';
import type { MessageKey } from '../../i18n.ts';

const random = (max: number): number => crypto.getRandomValues(new Uint32Array(1))[0]! % max;

/** シードの種類・言語に対応する単語表。 */
const wordList = (version: SeedVersion, language: Bip39Language): readonly string[] =>
  version === 'Electrum1' ? ELECTRUM1_WORDS : BIP39_WORDLISTS[language];

type CreateStep = 'choose' | 'derive' | 'differs' | 'show' | 'check' | 'password';

/** 新しいシードの作成（アプリだけ）。生成 → 表示 → 控えの確認 → パスワード → Vault の作成。 */
export function Create() {
  const { t, service, network, go, refresh } = useApp();
  const [step, setStep] = useState<CreateStep>('choose');
  const [version, setVersion] = useState<SeedVersion>('Bip39');
  const [language, setLanguage] = useState<Bip39Language>('english');
  const [basePath, setBasePath] = useState('');
  const [spec, setSpec] = useState<SeedSpec | null>(null);
  const [positions, setPositions] = useState<number[]>([]);
  const [answers, setAnswers] = useState<string[]>(['', '', '']);
  const [checkWrong, setCheckWrong] = useState(false);
  const [pw, setPw] = useState<[string, string]>(['', '']);
  const [hasOther, setHasOther] = useState(false);
  const [otherPw, setOtherPw] = useState('');
  const action = useAction();
  const otherNetwork = t(network === 'mainnet' ? 'common.network.testnet' : 'common.network.mainnet');

  // もう一方のネットワークに Vault があれば、そのシードから導出する入口を出す。
  useEffect(() => {
    void service.hasOtherNetworkVault().then(setHasOther, () => {});
  }, []);

  const defaultPath = version === 'Electrum1' ? ELECTRUM1_PATH : defaultBip39Path(network);

  function generate() {
    void action.run(async () => {
      const s = service.generateSeed({ seedVersion: version, language, ...(basePath.trim() !== '' ? { basePath: basePath.trim() } : {}) });
      setSpec(s);
      setStep('show');
    });
  }

  if (step === 'choose') {
    return (
      <Screen title={t('seed.title')}>
        <Field label={t('seed.type')}>
          <select value={version} onChange={(e) => setVersion(e.currentTarget.value as SeedVersion)}>
            <option value="Bip39">BIP39</option>
            <option value="Electrum1">Electrum1</option>
          </select>
        </Field>
        {version === 'Bip39' && (
          <Field label={t('seed.language')}>
            <select value={language} onChange={(e) => setLanguage(e.currentTarget.value as Bip39Language)}>
              {Object.keys(BIP39_WORDLISTS).map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
          </Field>
        )}
        <details>
          <summary>{t('seed.advanced')}</summary>
          <p class="warn">{t('seed.warning')}: {t('seed.warningMessage')}</p>
          <Field label={t('seed.path')}>
            <input class="mono" value={basePath} placeholder={defaultPath} onInput={(e) => setBasePath(e.currentTarget.value)} />
          </Field>
        </details>
        <ErrorLine error={action.error} />
        <button disabled={action.busy} onClick={generate}>{t('seed.generate')}</button>
        <button class="secondary" onClick={() => go('restore')}>{t('restore.title')}</button>
        {hasOther && <button class="secondary" onClick={() => setStep('derive')}>{t('seed.deriveOther', { network: otherNetwork })}</button>}
      </Screen>
    );
  }

  if (step === 'derive') {
    return (
      <Screen title={t('seed.title')} back={() => { action.clear(); setStep('choose'); }}>
        <p class="notice">{t('seed.deriveOtherNote', { network: otherNetwork })}</p>
        <Field label={t('common.password')}>
          <input type="password" autocomplete="current-password" value={otherPw} onInput={(e) => setOtherPw(e.currentTarget.value)} />
        </Field>
        <ErrorLine error={action.error} />
        <button
          disabled={otherPw === '' || action.busy}
          onClick={() =>
            void action.run(async () => {
              const r = await service.deriveFromOtherNetwork(otherPw);
              setOtherPw('');
              await refresh();
              if (r.differsFromBip32) setStep('differs');
              else go('home');
            })
          }
        >
          {action.busy ? t('common.loading') : t('seed.deriveOtherButton')}
        </button>
      </Screen>
    );
  }

  if (step === 'differs') {
    return (
      <Screen title={t('restore.differsTitle')}>
        <DiffersNotice />
        <button onClick={() => go('home')}>{t('common.ok')}</button>
      </Screen>
    );
  }

  const words = spec ? mnemonicWords(spec) : [];

  if (step === 'show' && spec) {
    return (
      <Screen title={t('seed.title')}>
        <p class="warn">{t('seed.message')}</p>
        <ol class="words">{words.map((w, i) => <li key={i}>{w}</li>)}</ol>
        <p class="muted">{t('seed.path')}: <span class="mono">{spec.basePath}</span></p>
        <button
          onClick={() => {
            setPositions(pickPositions(words.length, 3, random));
            setAnswers(['', '', '']);
            setCheckWrong(false);
            setStep('check');
          }}
        >
          {t('seed.writtenDown')}
        </button>
        <button class="secondary" onClick={generate}>{t('seed.regenerate')}</button>
      </Screen>
    );
  }

  if (step === 'check' && spec) {
    const list = wordList(version, language);
    const next = answers.findIndex((a) => a === ''); // 次に選ぶ位置
    return (
      <Screen title={t('seed.checkTitle')} back={() => setStep('show')}>
        <p>{t('seed.checkMessage')}</p>
        {positions.map((p, i) => (
          <div class="pick-row" key={p}>
            <span class="label">{t('seed.checkWord', { value: String(p + 1) })}</span>
            {answers[i] !== '' ? (
              // 選んだ語を押すと、そこからやり直せる
              <div class="chips">
                <button class="secondary" onClick={() => { setAnswers(answers.map((a, k) => (k >= i ? '' : a))); setCheckWrong(false); }}>{answers[i]}</button>
              </div>
            ) : i === next ? (
              <WordPicker list={list} onPick={(w) => setAnswers(answers.map((a, k) => (k === i ? w : a)))} />
            ) : (
              <span class="muted">—</span>
            )}
          </div>
        ))}
        {checkWrong && <p class="warn">{t('seed.checkWrong')}</p>}
        <button
          disabled={next !== -1}
          onClick={() => {
            if (positions.every((p, i) => wordMatches(words[p]!, answers[i]!))) setStep('password');
            else {
              setAnswers(['', '', '']);
              setCheckWrong(true);
            }
          }}
        >
          {t('common.next')}
        </button>
      </Screen>
    );
  }

  return (
    <Screen title={t('password.title')}>
      <p class="muted">{t('password.messageVault')}</p>
      <NewPassword value={pw} onChange={setPw} />
      <ErrorLine error={action.error} />
      <button
        disabled={!passwordOk(pw) || action.busy || spec === null}
        onClick={() =>
          void action.run(async () => {
            await service.createVault(spec!, pw[0]);
            await refresh();
            go('home');
          })
        }
      >
        {action.busy ? t('common.loading') : t('terms.agree')}
      </button>
    </Screen>
  );
}

type RestoreTab = 'seed' | 'wif' | 'file';

/** 復元（どちらの文脈でも可）: シードフレーズ・WIF・バックアップファイル。シードフレーズは、候補から 1 語ずつ登録するか、まとめて入力する。 */
export function Restore() {
  const { t, service, gate, network, go, refresh } = useApp();
  const [tab, setTab] = useState<RestoreTab>('seed');
  const [version, setVersion] = useState<SeedVersion>('Bip39');
  const [language, setLanguage] = useState<Bip39Language>('english');
  const [phrase, setPhrase] = useState<string[]>([]); // 1 語ずつ登録した語
  const [spaced, setSpaced] = useState(false); // まとめて入力する
  const [bulk, setBulk] = useState(''); // まとめて入力した文字列
  const [basePath, setBasePath] = useState('');
  const [wif, setWif] = useState('');
  const [file, setFile] = useState('');
  const [pw, setPw] = useState<[string, string]>(['', '']);
  const [filePw, setFilePw] = useState('');
  const [problem, setProblem] = useState<MessageKey | null>(null);
  const [differs, setDiffers] = useState(false);
  const action = useAction();

  const path = basePath.trim() !== '' ? basePath.trim() : version === 'Electrum1' ? ELECTRUM1_PATH : defaultBip39Path(network);
  const read = readPhrase(wordList(version, language), bulk);
  const words = spaced ? read.words : phrase;
  const mnemonic = words.join(' ');
  // 必要な語数に達したとき、シードフレーズとして正しいか（導出パスの誤りは別に扱う）。まとめて入力では、決まらない入力があれば未完成
  const state = spaced && read.unknown.length > 0 ? 'incomplete' : phraseState(words.length, version, () => seedProblem({ seedVersion: version, mnemonic, basePath: path }) !== 'mnemonic');
  const seedReady = state === 'valid';

  async function done() {
    await refresh();
    go('home');
  }

  if (differs) {
    return (
      <Screen title={t('restore.differsTitle')}>
        <DiffersNotice />
        <button onClick={() => void done()}>{t('common.ok')}</button>
      </Screen>
    );
  }

  const tabs: [RestoreTab, MessageKey][] = [['seed', 'restore.seed'], ['wif', 'restore.wif'], ['file', 'restore.file']];
  // 新しいパスワードが要るのは、シード（登録が済んだとき）と WIF。ファイルは、元のパスワードで開く
  const showPassword = tab === 'wif' || (tab === 'seed' && seedReady);
  const showRestore = tab !== 'seed' || seedReady;
  const changeType = (v: SeedVersion, l: Bip39Language) => {
    setVersion(v);
    setLanguage(l);
    setPhrase([]); // 単語表が変わるので、登録はやり直し
    setProblem(null);
  };

  const changeSpaced = (on: boolean) => {
    const list = wordList(version, language);
    // 切り替えても入力を引き継ぐ。1 語ずつへ戻すときは、先頭から決まる語まで
    if (!on) setPhrase(takeWords(list, `${bulk} `, maxPhraseWords(version)).words);
    else if (takeWords(list, `${bulk} `, maxPhraseWords(version)).words.join(' ') !== phrase.join(' ')) setBulk(phrase.join(' '));
    setSpaced(on);
    setProblem(null);
  };

  return (
    <Screen title={t('restore.title')} back={() => go(gate.context === 'app' ? 'create' : 'gate')}>
      <div class="tabs">{tabs.map(([id, key]) => <button key={id} class={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{t(key)}</button>)}</div>
      {tab === 'seed' && (
        <>
          <Field label={t('seed.type')}>
            <select value={version} onChange={(e) => changeType(e.currentTarget.value as SeedVersion, language)}>
              <option value="Bip39">BIP39</option>
              <option value="Electrum1">Electrum1</option>
            </select>
          </Field>
          {version === 'Bip39' && (
            <Field label={t('seed.language')}>
              <select value={language} onChange={(e) => changeType(version, e.currentTarget.value as Bip39Language)}>
                {Object.keys(BIP39_WORDLISTS).map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
            </Field>
          )}
          <QrScanButton labeled onResult={(text) => {
            const words = parseSeedQr(wordList(version, language), text, maxPhraseWords(version));
            if (words === null) return setProblem('restore.qrInvalid');
            setProblem(null);
            setPhrase(words); // 読み取った語で、登録をやり直す
            setBulk(words.join(' '));
          }} />
          <label class="check">
            <input type="checkbox" checked={spaced} onChange={(e) => changeSpaced(e.currentTarget.checked)} /> {t('seed.spaced')}
          </label>
          {spaced ? (
            <PhraseInput list={wordList(version, language)} value={bulk} valid={seedReady} onChange={(v) => { setBulk(v); setProblem(null); }} />
          ) : (
            <>
              <p class="muted">{t('seed.pickHint')}</p>
              <p class="muted">{t('seed.registered', { value: String(phrase.length) })}</p>
              <div class="chips">
                {phrase.length === 0 && <span class="muted">{t('seed.noneRegistered')}</span>}
                {phrase.map((w, i) => <span class="chip" key={i}><i>{i + 1}</i>{w}</span>)}
              </div>
              {state === 'invalid' && <p class="warn">{t('seed.invalidPhrase')}</p>}
              {!seedReady && phrase.length < maxPhraseWords(version) && <WordPicker list={wordList(version, language)} onPick={(w) => setPhrase([...phrase, w])} />}
              {phrase.length > 0 && (
                <div class="row">
                  <button class="secondary" onClick={() => setPhrase(phrase.slice(0, -1))}>{t('seed.undo')}</button>
                  {(state === 'invalid' || phrase.length >= maxPhraseWords(version)) && !seedReady && (
                    <button class="danger" onClick={() => setPhrase([])}>{t('seed.clearAll')}</button>
                  )}
                </div>
              )}
            </>
          )}
          <details>
            <summary>{t('seed.advanced')}</summary>
            <Field label={t('restore.path')}>
              <input class="mono" value={basePath} placeholder={path} onInput={(e) => setBasePath(e.currentTarget.value)} />
            </Field>
          </details>
          {problem && <p class="warn">{t(problem)}</p>}
        </>
      )}
      {tab === 'wif' && (
        <Field label={t('restore.wif')}>
          <div class="with-button">
            <input class="mono" type="password" autocomplete="off" value={wif} onInput={(e) => setWif(e.currentTarget.value)} />
            <QrScanButton onResult={(text) => {
              const v = parseWifQr(text);
              setProblem(v === null ? 'restore.qrInvalid' : null);
              if (v !== null) setWif(v);
            }} />
          </div>
          {problem && <p class="warn">{t(problem)}</p>}
        </Field>
      )}
      {tab === 'file' && (
        <>
          <Field label={t('restore.openFile')}>
            <input type="file" accept=".json,application/json,text/plain" onChange={async (e) => setFile((await e.currentTarget.files?.[0]?.text()) ?? '')} />
          </Field>
          <Field label={t('restore.fileText')}>
            <textarea value={file} spellcheck={false} onInput={(e) => setFile(e.currentTarget.value)} />
          </Field>
          <Field label={t('common.password')}>
            <input type="password" autocomplete="current-password" value={filePw} onInput={(e) => setFilePw(e.currentTarget.value)} />
          </Field>
        </>
      )}
      {showPassword && (
        <>
          <p class="muted">{gate.context === 'app' ? t('password.messageVault') : t('password.messageBrowser')}</p>
          <NewPassword value={pw} onChange={setPw} />
        </>
      )}
      {action.busy && <p class="muted">{t('restore.scanning')}</p>}
      <ErrorLine error={action.error} />
      {showRestore && (
        <button
          disabled={action.busy || (showPassword ? !passwordOk(pw) : filePw === '' || file.trim() === '')}
          onClick={() =>
            void action.run(async () => {
              setProblem(null);
              if (tab === 'seed') {
                const spec: SeedSpec = { seedVersion: version, mnemonic, basePath: path };
                const p = seedProblem(spec);
                if (p !== null) {
                  setProblem(p === 'path' ? 'restore.invalidPath' : 'restore.invalidMnemonic');
                  return;
                }
                const r = await service.restoreFromSeed(spec, pw[0]);
                if (r.differsFromBip32) setDiffers(true);
                else await done();
              } else if (tab === 'wif') {
                await service.restoreFromWif(wif.trim(), pw[0]);
                await done();
              } else {
                await service.importVaultFile(file, filePw);
                await done();
              }
            })
          }
        >
          {t('restore.restore')}
        </button>
      )}
    </Screen>
  );
}

/** ロック解除。忘れたときは、初期化してシードで復元し直す。 */
export function Unlock() {
  const { t, service, refresh, gate } = useApp();
  const [pw, setPw] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);
  const action = useAction();
  return (
    <Screen title={t('unlock.title')}>
      <Field label={t('common.password')}>
        <input type="password" autocomplete="current-password" value={pw} onInput={(e) => setPw(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter' && pw !== '') document.getElementById('unlock-btn')?.click(); }} />
      </Field>
      <ErrorLine error={action.error} />
      <button id="unlock-btn" disabled={pw === '' || action.busy} onClick={() => void action.run(async () => { await service.unlock(pw); setPw(''); await refresh(); })}>
        {t('unlock.button')}
      </button>
      {gate.context === 'browser' && <p class="muted">{t('ctx.browserNote')}</p>}
      {!gate.request && (
        <details>
          <summary>{t('unlock.forgot')}</summary>
          <p class="muted">{t('unlock.forgotMessage')}</p>
          {confirmReset ? (
            <>
              <p class="warn">{t('unlock.initializeConfirm')}</p>
              <button class="danger" onClick={() => void action.run(async () => { await service.deleteVault(); await refresh(); })}>{t('unlock.initialize')}</button>
            </>
          ) : (
            <button class="secondary" onClick={() => setConfirmReset(true)}>{t('unlock.initialize')}</button>
          )}
        </details>
      )}
    </Screen>
  );
}


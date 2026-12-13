import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { describeError, type ErrorText } from '../errors.ts';
import { errorMessage } from '../i18n.ts';
import { buildReport, errorSummary, needsHelp } from '../error-report.ts';
import { EXTERNAL_LINKS } from '../routes.ts';
import { addressColor } from '@pseudo-mpurse/core';
import { cleanPasted, formatBytes, MAX_PASTE_LENGTH, passwordState, splitAddress, wordCandidates, MIN_PHRASE_WORDS, readPhrase } from '../ui-logic.ts';
import { useApp } from './app.ts';
import { counterblockLimiter } from '../limiters.ts';
import { Progress, type ProgressInfo } from './progress.tsx';
import type { MessageKey } from '../i18n.ts';
import type { RateLimiter } from '@pseudo-mpurse/core';

export function Screen(props: { title: string; children: ComponentChildren; back?: () => void }) {
  const { t } = useApp();
  return (
    <main>
      {props.back && <button class="link" onClick={props.back}>‹ {t('common.back')}</button>}
      <h1>{props.title}</h1>
      {props.children}
    </main>
  );
}

/** 非同期の操作を実行し、実行中・エラーを持つ。 */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorText | null>(null);
  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(describeError(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run, clear: () => setError(null) };
}

export function ErrorLine(props: { error: ErrorText | null }) {
  const { t } = useApp();
  if (!props.error) return null;
  return (
    <>
      <p class="warn" role="alert">{errorMessage(t, props.error)}</p>
      {needsHelp(props.error) && <ErrorHelp summary={errorSummary(props.error)} />}
    </>
  );
}

/**
 * 想定外のエラーの相談の案内（09 章 5.1）。どこにも送らない。相談に貼る文字列を画面に出し、利用者がコピーして、
 * 運営者（GitHub の Issues）に相談する。シード・秘密鍵・パスワードを送らないよう、毎回注意を出す。
 */
export function ErrorHelp(props: { summary: string }) {
  const { t, version, gate, network } = useApp();
  // 文字列は、案内を開いた時点のもの（日時・画面）で固定する
  const [report] = useState(() =>
    buildReport(props.summary, { version, context: gate.context, network, hash: location.hash, time: new Date(), userAgent: navigator.userAgent }),
  );
  return (
    <details class="help">
      <summary>{t('help.title')}</summary>
      <p class="muted">{t('help.retry')}</p>
      <p>{t('help.ask')}</p>
      <pre class="message mono">{report}</pre>
      <CopyButton text={report} label="help.copy" secondary />
      <p class="warn">{t('help.never')}</p>
      <p>
        <ExternalLink href={EXTERNAL_LINKS.issues}>{t('help.issues')}</ExternalLink>
      </p>
      <p class="muted">{t('help.issuesNote')}</p>
    </details>
  );
}

export function Field(props: { label: string; children: ComponentChildren }) {
  return (
    <label>
      {props.label}
      {props.children}
    </label>
  );
}

/** アドレス（先頭 6 文字と末尾 6 文字を強調）。先頭に、アドレスから決まる色の丸（DAM と同じ目印。本人確認には使えない）。 */
export function Addr(props: { address: string }) {
  const { prefix, head, middle, tail } = splitAddress(props.address);
  const color = addressColor(props.address);
  return (
    <span class="addr mono">
      {color !== null && <span class="dot" style={{ background: color }} aria-hidden="true" />}
      {prefix}
      <strong>{head}</strong>
      {middle}
      <strong>{tail}</strong>
    </span>
  );
}

/** アドレスと、その属性（名前・数量など）。属性はアドレスとは別の行に出す（同じ行だとアドレスが途中で折り返して読みにくい）。 */
export function AddrRow(props: { address: string; attr?: ComponentChildren }) {
  return (
    <div class="addr-row">
      <Addr address={props.address} />
      {props.attr !== undefined && props.attr !== '' && <span class="attr">{props.attr}</span>}
    </div>
  );
}

/** クリップボードへコピーする。コピーできたら「コピーしました」を出す。 */
export function CopyButton(props: { text: string; label?: MessageKey; secondary?: boolean }) {
  const { t } = useApp();
  const [done, setDone] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <>
      <button
        class={props.secondary ? 'secondary' : ''}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(props.text);
            setDone(true);
            setFailed(false);
          } catch {
            setFailed(true);
          }
        }}
      >
        {done ? t('common.copied') : t(props.label ?? 'common.copy')}
      </button>
      {failed && <p class="warn">{t('error.unknown', { message: 'clipboard' })}</p>}
    </>
  );
}

/** パスワード入力（新規）。最低条件の不足を入力欄の下に具体的に示す（06 章 6.0）。 */
export function NewPassword(props: { value: [string, string]; onChange: (v: [string, string]) => void }) {
  const { t } = useApp();
  const [pw, confirm] = props.value;
  const state = passwordState(pw, confirm);
  return (
    <>
      <Field label={t('password.new')}>
        <input type="password" autocomplete="new-password" value={pw} onInput={(e) => props.onChange([e.currentTarget.value, confirm])} />
      </Field>
      {pw !== '' && state.problems.map((p) => <p class="warn" key={p}>{t(`password.problem.${p}` as MessageKey)}</p>)}
      <Field label={t('password.confirm')}>
        <input type="password" autocomplete="new-password" value={confirm} onInput={(e) => props.onChange([pw, e.currentTarget.value])} />
      </Field>
      {state.mismatch && <p class="warn">{t('password.mismatch')}</p>}
    </>
  );
}

export const passwordOk = (v: [string, string]): boolean => passwordState(v[0], v[1]).ok;

/** 貼り付け用の入力欄。ふだんは `readonly`、スライドを右端まで動かしたときだけ入力できる（08 章 2.1「入力欄」）。 */
export function SlideInput(props: { value: string; onChange: (v: string) => void }) {
  const { t } = useApp();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  return (
    <div>
      <textarea
        ref={area}
        readOnly={!open}
        value={props.value}
        spellcheck={false}
        autocomplete="off"
        onInput={(e) => props.onChange(cleanPasted(e.currentTarget.value).slice(0, MAX_PASTE_LENGTH))}
        onBlur={() => {
          setOpen(false);
          setPos(0);
        }}
      />
      {!open && (
        <div class="slide">
          <span class="muted">{t('transfer.slide')}</span>
          <input
            type="range"
            min={0}
            max={100}
            value={pos}
            onInput={(e) => {
              const v = Number(e.currentTarget.value);
              setPos(v);
              if (v >= 100) {
                setOpen(true);
                setTimeout(() => area.current?.focus(), 0);
              }
            }}
            onChange={(e) => {
              if (Number(e.currentTarget.value) < 100) setPos(0);
            }}
          />
        </div>
      )}
    </div>
  );
}

/** クリップボードから貼り付ける（ボタン）。読めなかったときは false。 */
export async function readClipboard(): Promise<string | null> {
  try {
    return cleanPasted(await navigator.clipboard.readText()).slice(0, MAX_PASTE_LENGTH);
  } catch {
    return null;
  }
}

/** 外部リンク（固定の許可リストだけ。`noopener noreferrer`）。 */
export function ExternalLink(props: { href: string; children: ComponentChildren }) {
  return (
    <a href={props.href} target="_blank" rel="noopener noreferrer">
      {props.children}
    </a>
  );
}

/** 渦巻きを画面全体に出して、操作をロックする（アカウントの切り替えなど、待つ間）。`progress` があれば、進み具合も出す（progress.tsx）。
 * `inline` は、画面を覆わず、その場に渦巻きだけを出す（待つ間も、同じ画面のボタン・リンクを操作できるとき。待機の画面など）。 */
export function Spinner(props: { progress?: ProgressInfo | null; limiters?: readonly RateLimiter[]; inline?: boolean } = {}) {
  if (props.inline) return <div class="spinner-inline" role="status" aria-busy="true"><div class="spinner" /></div>;
  return (
    <div class="overlay" role="status" aria-busy="true">
      <div class="overlay-box">
        <div class="spinner" />
        {props.progress && <Progress info={props.progress} limiters={props.limiters ?? [counterblockLimiter]} />}
      </div>
    </div>
  );
}

/** ストレージの永続化の状態と使用量（`navigator.storage`）。 */
export function useStorage() {
  const [persisted, setPersisted] = useState<'true' | 'false' | 'n/a'>('n/a');
  const [usage, setUsage] = useState<string>('n/a');
  useEffect(() => {
    void (async () => {
      const p = navigator.storage?.persisted ? await navigator.storage.persisted() : null;
      setPersisted(p === null ? 'n/a' : p ? 'true' : 'false');
      const e = await navigator.storage?.estimate?.();
      setUsage(e?.usage !== undefined ? `${formatBytes(e.usage)}${e.quota !== undefined ? ` / ${formatBytes(e.quota)}` : ''}` : 'n/a');
    })();
  }, []);
  return { persisted, usage };
}

/** 永続化しているかどうかを、はっきり示す一行。していなければ警告の色にする。 */
export function PersistLine() {
  const { t } = useApp();
  const { persisted } = useStorage();
  const key = persisted === 'true' ? 'storage.yes' : persisted === 'false' ? 'storage.no' : 'storage.unknown';
  return <p class={persisted === 'false' ? 'warn' : 'muted'}>{t(key)}</p>;
}

/**
 * 単語の入力: 2 文字以上を入力すると候補（6 つまで）が出る。候補を押すか、候補が 1 つのとき Enter で登録する（打ち間違いを減らす）。
 * `onPick` には、登録する語が渡る。まとめて入力する欄は `PhraseInput`。
 */
export function WordPicker(props: { list: readonly string[]; onPick: (word: string) => void }) {
  const { t } = useApp();
  const [input, setInput] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const candidates = wordCandidates(props.list, input);
  const pick = (word: string) => {
    props.onPick(word);
    setInput('');
    field.current?.focus();
  };
  return (
    <div>
      <input
        ref={field}
        class="mono word-input"
        autocomplete="off"
        autocapitalize="none"
        enterkeyhint="done"
        spellcheck={false}
        placeholder={t('seed.inputPlaceholder')}
        value={input}
        onInput={(e) => setInput(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && candidates.length === 1) {
            e.preventDefault();
            pick(candidates[0]!);
          }
        }}
      />
      <div class="chips cands">
        {candidates.map((w) => (
          <button key={w} class="cand" onClick={() => pick(w)}>
            {w}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * シードフレーズをまとめて入力する欄（空白・改行区切り）。入力の途中では警告を出さず、語数だけを示す。
 * 12 語以上あって欄を離れたら、単語表にない入力（打ち間違いの可能性）を指摘する。
 */
export function PhraseInput(props: { list: readonly string[]; value: string; valid: boolean; onChange: (v: string) => void }) {
  const { t } = useApp();
  const [focused, setFocused] = useState(false);
  const { count, unknown } = readPhrase(props.list, props.value);
  return (
    <div>
      <textarea
        class="phrase-input"
        rows={3}
        aria-label={t('seed.phrase')}
        autocomplete="off"
        autocapitalize="none"
        autocorrect="off"
        spellcheck={false}
        placeholder={t('seed.inputPlaceholderSpaced')}
        value={props.value}
        onInput={(e) => props.onChange(e.currentTarget.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      />
      <p class="muted">
        {t('seed.wordCount', { value: String(count) })}
        {props.valid && <span role="status"> ✓ {t('seed.phraseOk')}</span>}
      </p>
      {!focused && count >= MIN_PHRASE_WORDS && unknown.length > 0 && (
        <div class="muted">
          <p>{t('seed.typo')}</p>
          <ul>{unknown.map((u) => <li key={u.position}>{t('seed.typoItem', { position: String(u.position), word: u.token })}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

/** 非準拠導出の影響を受けるシードの注意（復元後・シードフレーズの表示で出す。06 章 2.5）。橙色で目立たせる。 */
export function DiffersNotice() {
  const { t } = useApp();
  return (
    <div class="notice caution-box">
      <p class="caution">{t('restore.differs.head')}</p>
      <p>{t('restore.differs')}</p>
      <p class="caution">{t('restore.differs.sweep')}</p>
    </div>
  );
}

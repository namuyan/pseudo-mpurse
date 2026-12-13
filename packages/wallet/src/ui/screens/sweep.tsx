// 引っ越し（sweep。13 章）: 送り元の MONA・アセット・発行権を、送り先へ 1 件ずつ移す。アプリだけ。
// 進み具合は `SweepJobStore` に保存し、画面を開いている間（ロック解除中）だけ `advance` を 30 秒ごとに呼ぶ。
// 残りの作業は毎回チェーンから計算し直すので、途中で閉じても、もう一度開けば続きから動く。
import { useEffect, useRef, useState } from 'preact/hooks';
import { BIP39_WORDLISTS, decodeAddress, mnemonicWords, type SeedSpec, type SweepPlan, type SweepState } from '@pseudo-mpurse/core';
import { describeError, type ErrorText } from '../../errors.ts';
import { txLinks } from '../../routes.ts';
import { localKeyValue } from '../../settings.ts';
import { advance, discardPending, newJob, skipSettle, SweepJobStore, type StepRef, type SweepJob, type SweepStatus } from '../../sweep-job.ts';
import { accountLabel, assetLabel, DEFAULT_FEE_RATE, pickPositions, satToMona, sweepFeeEstimateSat, wordMatches } from '../../ui-logic.ts';
import { useApp } from '../app.ts';
import { Addr, ErrorLine, ExternalLink, Field, Screen, Spinner, useAction, WordPicker } from '../components.tsx';
import { QrScanButton } from '../qr.tsx';

const store = new SweepJobStore(localKeyValue());
const POLL_MS = 30_000;

/** 進行中の引っ越しがあるか（ホームの案内に使う）。 */
export const hasSweepJob = (network: Parameters<SweepJobStore['load']>[0]): boolean => store.load(network) !== null;

export function Sweep() {
  const { network } = useApp();
  const [job, setJob] = useState<SweepJob | null>(() => store.load(network));
  const save = (j: SweepJob | null) => {
    if (j) store.save(network, j);
    else store.clear(network);
    setJob(j);
  };
  return job ? <Run job={job} save={save} /> : <Setup start={save} />;
}

// ---- 準備: 送り元・送り先・計画・パスワード

function Setup(props: { start: (job: SweepJob) => void }) {
  const { t, service, accounts, selected, network, go } = useApp();
  const [pairs, setPairs] = useState(() => store.loadPairs(network));
  const firstPair = pairs.find((p) => accounts.some((a) => a.address === p.from));
  const [source, setSource] = useState(firstPair?.from ?? selected?.address ?? '');
  const [target, setTarget] = useState(firstPair?.to ?? accounts.find((a) => a.address !== source)?.address ?? '');
  const [external, setExternal] = useState('');
  const [owns, setOwns] = useState(false);
  const [feeRate, setFeeRate] = useState(DEFAULT_FEE_RATE);
  const [planned, setPlanned] = useState<{ state: SweepState; plan: SweepPlan } | null>(null);
  const [pw, setPw] = useState('');
  const [reseed, setReseed] = useState(false);
  const action = useAction();

  const destination = target === '' ? external.trim() : target;
  const decoded = decodeAddress(destination);
  const destOk = decoded !== null && decoded.network === network && destination !== source && (target !== '' || owns);
  const rate = Number(feeRate);
  const rateOk = Number.isFinite(rate) && rate > 0;
  const reset = () => setPlanned(null);

  if (reseed) return <Reseed back={() => setReseed(false)} done={(p) => { store.savePairs(network, p); setPairs(p); setSource(p[0]?.from ?? ''); setTarget(p[0]?.to ?? ''); setReseed(false); }} />;

  const steps = planned?.plan.steps ?? [];
  const estimate = sweepFeeEstimateSat(steps, rateOk ? rate : 0);
  const mpSteps = steps.filter((s) => s.kind !== 'mona').length;
  const enough = planned !== null && (mpSteps === 0 || planned.state.monaSat >= estimate);

  return (
    <Screen title={t('sweep.title')} back={() => go('settings')}>
      <p class="notice">{t('sweep.intro')}</p>
      {accounts.some((a) => a.derived) && <button class="secondary" onClick={() => setReseed(true)}>{t('sweep.reseed')}</button>}
      {pairs.length > 0 && (
        <div class="card">
          <p>{t('sweep.pairs')}</p>
          {pairs.map((p) => (
            <div class="row" key={p.from}>
              <span class="mono">{p.from.slice(0, 8)}… → {p.to.slice(0, 8)}…</span>
              <button class="secondary" onClick={() => { setSource(p.from); setTarget(p.to); reset(); }}>{t('accounts.select')}</button>
            </div>
          ))}
          <button class="secondary" onClick={() => { store.savePairs(network, []); setPairs([]); }}>{t('sweep.pairsClear')}</button>
        </div>
      )}
      <Field label={t('sweep.source')}>
        <select value={source} onChange={(e) => { setSource(e.currentTarget.value); reset(); }}>
          {accounts.map((a) => <option key={a.address} value={a.address}>{accountLabel(a)}（{a.address.slice(0, 8)}…）</option>)}
        </select>
      </Field>
      <Field label={t('sweep.destination')}>
        <select value={target} onChange={(e) => { setTarget(e.currentTarget.value); reset(); }}>
          {accounts.filter((a) => a.address !== source).map((a) => <option key={a.address} value={a.address}>{accountLabel(a)}（{a.address.slice(0, 8)}…）</option>)}
          <option value="">{t('sweep.external')}</option>
        </select>
      </Field>
      {target === '' && (
        <>
          <div class="with-button">
            <input class="mono" value={external} onInput={(e) => { setExternal(e.currentTarget.value); reset(); }} />
            <QrScanButton onResult={(text) => { setExternal(text.replace(/^monacoin:/iu, '').split('?')[0]!.trim()); reset(); }} />
          </div>
          {decoded && <Addr address={destination} />}
          <label class="check"><input type="checkbox" checked={owns} onChange={(e) => setOwns(e.currentTarget.checked)} /> {t('sweep.externalOwn')}</label>
        </>
      )}
      <Field label={t('send.fee')}>
        <input class="mono" inputMode="decimal" value={feeRate} onInput={(e) => { setFeeRate(e.currentTarget.value); reset(); }} />
      </Field>
      <button disabled={!destOk || !rateOk || action.busy} onClick={() => void action.run(async () => setPlanned(await service.sweepPlan(source)))}>
        {t('sweep.check')}
      </button>
      {action.busy && !planned && <Spinner />}
      {planned && (
        <div class="card">
          <p>{t(planned.plan.mode === 'sweep' ? 'sweep.modeSweep' : 'sweep.modeIndividual')}</p>
          {steps.length === 0 && <p class="muted">{t('sweep.nothing')}</p>}
          <ol>
            {steps.map((s, i) => <li key={i}>{stepText(t, { kind: s.kind, asset: s.kind === 'send' ? s.asset : s.kind === 'transfer' ? assetLabel(s.owned.asset, s.owned.longname) : '' })}</li>)}
          </ol>
          {planned.plan.unmovable.length > 0 && <p class="caution">{t('sweep.unmovable', { assets: planned.plan.unmovable.join(', ') })}</p>}
          {(planned.state.openOrders || planned.state.openDispensers) && <p class="caution">{t('sweep.escrow')}</p>}
          {steps.length > 0 && <p class="muted">{t('sweep.estimate', { count: String(steps.length), fee: satToMona(BigInt(estimate)), mona: satToMona(BigInt(planned.state.monaSat)) })}</p>}
          {!enough && steps.length > 0 && <p class="warn">{t('sweep.notEnough')}</p>}
          <p class="caution">{t('sweep.cautions')}</p>
          {steps.length > 0 && enough && (
            <>
              <p class="muted">{t('accounts.passwordPrompt')}</p>
              <input type="password" autocomplete="current-password" value={pw} onInput={(e) => setPw(e.currentTarget.value)} />
              <button
                disabled={pw === '' || action.busy}
                onClick={() => void action.run(async () => {
                  await service.checkPassword(pw);
                  setPw('');
                  props.start(newJob(source, destination, rate, Date.now()));
                })}
              >
                {t('sweep.start')}
              </button>
            </>
          )}
        </div>
      )}
      <ErrorLine error={action.error} />
    </Screen>
  );
}

function stepText(t: ReturnType<typeof useApp>['t'], s: StepRef): string {
  switch (s.kind) {
    case 'mp-sweep': return t('sweep.step.sweep');
    case 'send': return t('sweep.step.send', { asset: s.asset });
    case 'transfer': return t('sweep.step.transfer', { asset: s.asset });
    default: return t('sweep.step.mona');
  }
}

// ---- 実行: 30 秒ごとに 1 回分進める

function Run(props: { job: SweepJob; save: (job: SweepJob | null) => void }) {
  const { t, service, session, go, monaTxUrl, explorer } = useApp();
  const { job, save } = props;
  const [status, setStatus] = useState<SweepStatus | null>(null);
  const [height, setHeight] = useState<number | null>(null);
  const [error, setError] = useState<ErrorText | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const jobRef = useRef(job);
  jobRef.current = job;
  const [kick, setKick] = useState(0);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const step = async () => {
      if (stopped) return;
      if (!session.check()) return; // ロック中は止まる（解除すると、この画面に戻ったときに続く）
      setBusy(true);
      try {
        const r = await advance(jobRef.current, service.sweepDeps(jobRef.current, (j) => { jobRef.current = j; save(j); }));
        if (stopped) return;
        setError(null);
        setStatus(r.status);
        if (r.height !== null) setHeight(r.height);
        if (r.status.kind === 'done' || r.status.kind === 'stuck') return;
      } catch (e) {
        if (!stopped) setError(describeError(e));
      } finally {
        if (!stopped) setBusy(false);
      }
      if (!stopped) timer = setTimeout(() => void step(), POLL_MS);
    };
    void step();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [kick]);

  const retry = (next?: SweepJob) => {
    if (next) {
      jobRef.current = next;
      save(next);
    }
    setStatus(null);
    setKick((n) => n + 1);
  };
  const txid = job.pending?.txid;

  return (
    <Screen title={t('sweep.title')} back={() => go('settings')}>
      <p>{t('sweep.from')}</p>
      <Addr address={job.source} />
      <p>{t('sweep.to')}</p>
      <Addr address={job.destination} />
      {busy && <Spinner />}
      <p class="notice">{statusText(t, status, job)}</p>
      {job.startBlock !== null && height !== null && (
        <p class="muted">{t('sweep.blocks', { start: String(job.startBlock), now: String(height), elapsed: String(Math.max(0, height - job.startBlock)) })}</p>
      )}
      {txid && txLinks(monaTxUrl, explorer, txid).map((l) => <div key={l.url}><ExternalLink href={l.url}>{l.label}</ExternalLink></div>)}
      <ErrorLine error={error} />
      {status?.kind === 'stuck' && status.reason !== 'not-reflected' && (
        <>
          {status.detail && <p class="muted mono">{status.detail}</p>}
          <button onClick={() => retry()}>{t('sweep.retry')}</button>
          <p class="caution">{t('sweep.discardNote')}</p>
          <button class="secondary" onClick={() => retry(discardPending(job))}>{t('sweep.discard')}</button>
        </>
      )}
      {status?.kind === 'stuck' && status.reason === 'not-reflected' && (
        <>
          <button onClick={() => retry()}>{t('sweep.wait')}</button>
          <button class="secondary" onClick={() => retry(skipSettle(job))}>{t('sweep.skipSettle')}</button>
        </>
      )}
      {job.done.length > 0 && (
        <div class="card">
          <p>{t('sweep.doneList')}</p>
          <ol>{job.done.map((d) => <li key={d.txid}>{stepText(t, d.step)} <span class="mono muted">{d.txid.slice(0, 10)}…</span></li>)}</ol>
        </div>
      )}
      {status?.kind === 'done' ? (
        <button onClick={() => { save(null); go('home'); }}>{t('sweep.finish')}</button>
      ) : confirmCancel ? (
        <>
          <p class="warn">{t('sweep.cancelMessage')}</p>
          <button class="danger" onClick={() => save(null)}>{t('sweep.cancel')}</button>
          <button class="secondary" onClick={() => setConfirmCancel(false)}>{t('common.back')}</button>
        </>
      ) : (
        <button class="secondary" onClick={() => setConfirmCancel(true)}>{t('sweep.cancel')}</button>
      )}
    </Screen>
  );
}

function statusText(t: ReturnType<typeof useApp>['t'], s: SweepStatus | null, job: SweepJob): string {
  if (s === null) return t('sweep.status.checking');
  switch (s.kind) {
    case 'sent': return t('sweep.status.sent', { step: stepText(t, job.pending!.step) });
    case 'waiting': return t('sweep.status.waiting', { step: job.pending ? stepText(t, job.pending.step) : '' });
    case 'settling': return t('sweep.status.settling');
    case 'done': return t('sweep.status.done');
    default:
      return t(s.reason === 'missing' ? 'sweep.status.missing' : s.reason === 'broadcast-failed' ? 'sweep.status.broadcastFailed' : 'sweep.status.notReflected');
  }
}

// ---- 新しいシードへの作り替え（13 章 5）

function Reseed(props: { back: () => void; done: (pairs: { from: string; to: string }[]) => void }) {
  const { t, service, refresh } = useApp();
  const [spec, setSpec] = useState<SeedSpec | null>(null);
  const [positions, setPositions] = useState<number[] | null>(null);
  const [answers, setAnswers] = useState<string[]>([]);
  const [pw, setPw] = useState('');
  const action = useAction();
  const words = spec ? mnemonicWords(spec) : [];
  const next = answers.findIndex((a) => a === '');
  const checked = positions !== null && next === -1 && positions.every((p, i) => wordMatches(words[p]!, answers[i]!));
  const random = (max: number): number => crypto.getRandomValues(new Uint32Array(1))[0]! % max;
  return (
    <Screen title={t('sweep.reseed')} back={props.back}>
      <p class="notice">{t('sweep.reseedIntro')}</p>
      {!spec && <button onClick={() => setSpec(service.generateSeed({ seedVersion: 'Bip39' }))}>{t('sweep.reseedGenerate')}</button>}
      {spec && positions === null && (
        <>
          <p class="warn">{t('seed.message')}</p>
          <ol class="words">{words.map((w, i) => <li key={i}>{w}</li>)}</ol>
          <p class="muted">{t('seed.path')}: <span class="mono">{spec.basePath}</span></p>
          <button onClick={() => { setPositions(pickPositions(words.length, 3, random)); setAnswers(['', '', '']); }}>{t('seed.writtenDown')}</button>
        </>
      )}
      {spec && positions !== null && !checked && (
        <>
          <p>{t('seed.checkMessage')}</p>
          {positions.map((p, i) => (
            <div class="pick-row" key={p}>
              <span class="label">{t('seed.checkWord', { value: String(p + 1) })}</span>
              {answers[i] !== '' ? (
                <div class="chips"><button class="secondary" onClick={() => setAnswers(answers.map((a, k) => (k >= i ? '' : a)))}>{answers[i]}</button></div>
              ) : i === next ? (
                <WordPicker list={BIP39_WORDLISTS.english} onPick={(w) => setAnswers(answers.map((a, k) => (k === i ? w : a)))} />
              ) : (
                <span class="muted">—</span>
              )}
            </div>
          ))}
          {next === -1 && <p class="warn">{t('seed.checkWrong')}</p>}
          <button class="secondary" onClick={() => setPositions(null)}>{t('common.back')}</button>
        </>
      )}
      {spec && checked && (
        <>
          <p class="muted">{t('accounts.passwordPrompt')}</p>
          <input type="password" autocomplete="current-password" value={pw} onInput={(e) => setPw(e.currentTarget.value)} />
          <button
            disabled={pw === '' || action.busy}
            onClick={() => void action.run(async () => {
              const r = await service.reseed(pw, spec, t('sweep.oldSuffix'));
              await refresh();
              props.done(r.pairs);
            })}
          >
            {t('sweep.reseedApply')}
          </button>
        </>
      )}
      <ErrorLine error={action.error} />
    </Screen>
  );
}

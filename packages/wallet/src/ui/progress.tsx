// 取得の進み具合の表示。渦巻きだけでは、止まっているのか待っているのか分からないので、次を出す:
//   - 段階の進み（分かるときだけ。例: アセットの情報 2/6）
//   - 経過した秒数（画面が止まっていないことの目安）
//   - 通信が終わった回数（この表示を始めてから。増えていれば、サーバーから応答が来ている）
//   - 自主的なレート制限（limiters.ts）で順番を待っているとき、その旨
import { useEffect, useRef, useState } from 'preact/hooks';
import type { RateLimiter } from '@pseudo-mpurse/core';
import type { MessageKey } from '../i18n.ts';
import { useApp } from './app.ts';

export interface ProgressInfo {
  readonly label: MessageKey;
  /** 段階の進み。`total` が 0 なら、段階は分からない（通信の回数だけ出す）。 */
  readonly done: number;
  readonly total: number;
}

const sum = (limiters: readonly RateLimiter[], pick: (l: RateLimiter) => number): number => limiters.reduce((n, l) => n + pick(l), 0);

export function Progress(props: { info: ProgressInfo; limiters: readonly RateLimiter[] }) {
  const { t } = useApp();
  const base = useRef({ at: Date.now(), completed: sum(props.limiters, (l) => l.stats.completed) });
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(timer);
  }, []);
  const { info, limiters } = props;
  const seconds = Math.floor((Date.now() - base.current.at) / 1000);
  const completed = sum(limiters, (l) => l.stats.completed) - base.current.completed;
  const waiting = sum(limiters, (l) => l.waiting) > 0;
  return (
    <div class="progress">
      <p>{t(info.label)}{info.total > 0 ? ` ${info.done}/${info.total}` : ''}</p>
      {info.total > 0 ? <progress value={info.done} max={info.total} /> : <progress />}
      <p class="muted">
        {t('progress.detail', { seconds: String(seconds), count: String(completed) })}
        {waiting ? ` · ${t('progress.waiting')}` : ''}
      </p>
    </div>
  );
}

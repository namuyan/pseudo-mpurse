// テスト用の部品: 偽のポップアップ・時計・表示。
import { envelope, type Envelope } from '@pseudo-mpurse/protocol';
import { WalletClient, type ClientDeps, type MessageLike, type Overlay, type PopupLike, type Timers } from '../src/client.ts';

export const WALLET = 'https://wallet.example';

export class FakePopup implements PopupLike {
  closed = false;
  readonly sent: { message: any; targetOrigin: string }[] = [];
  postMessage(message: unknown, targetOrigin: string): void {
    this.sent.push({ message, targetOrigin });
  }
}

/** 手動で進める時計。 */
export class FakeTimers implements Timers {
  now = 0;
  private next = 1;
  private readonly items = new Map<number, { at: number; every: number | null; fn: () => void }>();
  setInterval(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.items.set(id, { at: this.now + ms, every: ms, fn });
    return id;
  }
  clearInterval(h: unknown): void {
    this.items.delete(h as number);
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.items.set(id, { at: this.now + ms, every: null, fn });
    return id;
  }
  clearTimeout(h: unknown): void {
    this.items.delete(h as number);
  }
  get active(): number {
    return this.items.size;
  }
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      const due = [...this.items.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      const [id, t] = due;
      this.now = t.at;
      if (t.every === null) this.items.delete(id);
      else t.at += t.every;
      t.fn();
    }
    this.now = end;
  }
}

export class FakeOverlay implements Overlay {
  shown = false;
  retry: (() => void) | null = null;
  cancel: (() => void) | null = null;
  blocked(retry: () => void, cancel: () => void): void {
    this.shown = true;
    this.retry = retry;
    this.cancel = cancel;
  }
  hide(): void {
    this.shown = false;
  }
}

export function harness(opts: { block?: boolean; log?: (event: string, detail?: unknown) => void } = {}) {
  const popups: FakePopup[] = [];
  const state = { block: opts.block ?? false, opens: 0, handler: null as ((e: MessageLike) => void) | null, listeners: 0 };
  const timers = new FakeTimers();
  const overlay = new FakeOverlay();
  let n = 0;
  const deps: ClientDeps = {
    walletOrigin: WALLET,
    network: 'mainnet',
    version: '1.2.3',
    open: () => {
      state.opens++;
      if (state.block) return null;
      const p = new FakePopup();
      popups.push(p);
      return p;
    },
    listen: (h) => {
      state.handler = h;
      state.listeners++;
      return () => {
        state.listeners--;
        state.handler = null;
      };
    },
    overlay,
    timers,
    newId: () => `id${++n}`,
    ...(opts.log ? { log: opts.log, now: () => timers.now } : {}),
  };
  const client = new WalletClient(deps);
  /** ウォレットからのメッセージを、`source` と `origin` を指定して届ける。 */
  const deliver = (data: unknown, from: { source?: unknown; origin?: string } = {}) =>
    state.handler?.({ origin: from.origin ?? WALLET, source: 'source' in from ? from.source : popups.at(-1), data });
  const reply = (env: Envelope, from: { source?: unknown; origin?: string } = {}) => deliver(env, from);
  return { client, popups, state, timers, overlay, deliver, reply };
}

export const ready = () => envelope('ready');
export const ok = (id: string, result: unknown, address?: string) => envelope('response', { id, result, ...(address ? { address } : {}) });
export const fail = (id: string, error: unknown) => envelope('response', { id, error });

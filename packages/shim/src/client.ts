// ウォレットのポップアップとの通信（03 章 2・04 章）。DOM に依存しない: ポップアップ・メッセージの受信・時計・表示は `ClientDeps` で受け取る。
//
// - `request()` の呼び出しの**同期部分**で `window.open` を呼ぶ（`await` の後ではブロックされる。特に iOS Safari）。
// - ポップアップの `message` は、`event.origin === ウォレットのオリジン` かつ `event.source === 開いたポップアップ` のものだけ受け取る。
// - 要求はウォレットが `ready` を送ってから送る（`targetOrigin` はウォレットのオリジン）。要求の内容は URL に載せない。
// - 終わりの条件: ポップアップが閉じられたら、未応答の要求すべてを `'User Cancelled'`。`ready` が 30 秒来なければ `'Wallet not responding'`。応答待ちの上限は設けない。

import { envelope, ERRORS, parseEnvelope, type Method, type Network } from '@pseudo-mpurse/protocol';

export interface PopupLike {
  readonly closed: boolean;
  postMessage(message: unknown, targetOrigin: string): void;
}

export interface MessageLike {
  readonly origin: string;
  readonly source: unknown;
  readonly data: unknown;
}

export interface Overlay {
  /** ポップアップがブロックされたとき。`retry` は利用者のクリックの中で呼ぶ（`window.open` をやり直す）。 */
  blocked(retry: () => void, cancel: () => void): void;
  hide(): void;
}

export interface Timers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface ClientDeps {
  readonly walletOrigin: string;
  /** このシムのネットワーク。要求に載せる（ウォレットが選択中のネットワークと違えば、ウォレットは処理しない。Q39）。 */
  readonly network: Network;
  /** このシムの版。要求に載せる（ウォレットが、古すぎるシムかを判断する。10 章 3）。 */
  readonly version: string;
  /** `window.open(<ウォレットの入口>, 'pseudo-mpurse', 'width=375,height=636')`。ブロックされたら null。 */
  readonly open: () => PopupLike | null;
  /** `message` イベントの購読。解除する関数を返す。 */
  readonly listen: (handler: (event: MessageLike) => void) => () => void;
  readonly overlay: Overlay;
  readonly timers: Timers;
  readonly newId: () => string;
  /** デバッグのログ（`debug` 属性。無ければ出さない）。 */
  readonly log?: (event: string, detail?: unknown) => void;
  /** 経過時間のための時刻（ミリ秒）。無ければ時間を出さない。 */
  readonly now?: () => number;
}

export interface Reply {
  readonly result: unknown;
  readonly address?: string;
}

interface Pending {
  readonly id: string;
  readonly method: Method;
  readonly params: unknown;
  readonly at: number;
  readonly resolve: (reply: Reply) => void;
  readonly reject: (error: unknown) => void;
}

/** `ready` を待つ時間（04 章）。 */
export const READY_TIMEOUT_MS = 30_000;
/** ポップアップが閉じられたかの確認の間隔（04 章）。 */
export const CLOSED_CHECK_MS = 500;

export class WalletClient {
  private readonly deps: ClientDeps;
  private readonly pending = new Map<string, Pending>();
  private popup: PopupLike | null = null;
  private ready = false;
  private stopListening: (() => void) | null = null;
  private closedTimer: unknown = null;
  private readyTimer: unknown = null;

  constructor(deps: ClientDeps) {
    this.deps = deps;
  }

  /**
   * 要求を送る。**呼び出しの同期部分でポップアップを開く**ので、利用者の操作（クリックなど）の中から呼ぶこと。
   * 成功は `Reply`、失敗は reject（値は文字列とは限らない。05 章）。
   */
  request(method: Method, params: unknown): Promise<Reply> {
    return new Promise<Reply>((resolve, reject) => {
      const id = this.deps.newId();
      this.pending.set(id, { id, method, params, at: this.deps.now?.() ?? 0, resolve, reject });
      this.log('要求', { id, method, params, network: this.deps.network, shim: this.deps.version });
      this.connect();
    });
  }

  private connect(): void {
    if (this.popup !== null && !this.popup.closed) {
      this.watch(); // 前の応答で監視をやめていたら、再開する
      if (this.ready) this.flush();
      return; // 開いているが `ready` はまだ。来たら送る
    }
    this.openPopup();
  }

  private openPopup(): void {
    const popup = this.deps.open();
    if (popup === null) {
      this.log('ポップアップがブロックされた（オーバーレイのボタンで開き直す）');
      // ブロックされた: ボタンで利用者の操作を作って、開き直す。キャンセルなら、待っている要求を取り消す
      this.deps.overlay.blocked(() => this.openPopup(), () => this.failAll(ERRORS.cancelled));
      return;
    }
    this.deps.overlay.hide();
    this.stopWatching();
    this.popup = popup;
    this.ready = false;
    this.log('ポップアップを開いた', this.deps.walletOrigin);
    this.watch();
  }

  private log(event: string, detail?: unknown): void {
    this.deps.log?.(event, detail);
  }

  private elapsed(p: Pending): string {
    return this.deps.now === undefined ? '' : `${Math.round(this.deps.now() - p.at)} ms`;
  }

  /** メッセージの購読・閉じられたかの確認・`ready` の待ち時間を始める（すでに始まっていれば何もしない）。 */
  private watch(): void {
    if (this.stopListening !== null) return;
    this.stopListening = this.deps.listen((e) => this.onMessage(e));
    this.closedTimer = this.deps.timers.setInterval(() => {
      if (this.popup !== null && this.popup.closed) {
        this.log('ポップアップが閉じられた');
        this.failAll(ERRORS.cancelled);
      }
    }, CLOSED_CHECK_MS);
    if (!this.ready) {
      this.readyTimer = this.deps.timers.setTimeout(() => {
        if (!this.ready) {
          this.log(`ready が ${READY_TIMEOUT_MS / 1000} 秒来ない`);
          this.failAll(ERRORS.notResponding);
        }
      }, READY_TIMEOUT_MS);
    }
  }

  private onMessage(event: MessageLike): void {
    if (event.origin !== this.deps.walletOrigin || this.popup === null || event.source !== this.popup) return;
    const env = parseEnvelope(event.data);
    if (env === null) return;
    if (env.kind === 'ready') {
      this.ready = true;
      this.log('ready');
      if (this.readyTimer !== null) this.deps.timers.clearTimeout(this.readyTimer);
      this.readyTimer = null;
      this.flush(); // ウォレットが読み込み直された場合も、残っている要求を送り直す
      return;
    }
    if (env.kind !== 'response' || env.id === undefined) return;
    const p = this.pending.get(env.id);
    if (p === undefined) return;
    this.pending.delete(env.id);
    if ('error' in env) this.log(`失敗 ${p.method} ${this.elapsed(p)}`.trim(), { id: p.id, error: env.error });
    else this.log(`成功 ${p.method} ${this.elapsed(p)}`.trim(), { id: p.id, result: env.result, address: env.address });
    if ('error' in env) p.reject(env.error || ERRORS.unknown); // 参照実装: 失敗だが error が無いとき 'Unknown Error'
    else p.resolve(env.address === undefined ? { result: env.result } : { result: env.result, address: env.address });
    if (this.pending.size === 0) this.stopWatching(); // 続きの要求が無ければ、監視をやめる（ポップアップはウォレットが閉じる）
  }

  private flush(): void {
    const popup = this.popup;
    if (popup === null) return;
    for (const p of this.pending.values()) {
      popup.postMessage(envelope('request', { id: p.id, method: p.method, params: p.params, network: this.deps.network, shim: this.deps.version }), this.deps.walletOrigin);
    }
  }

  /** 待っている要求をすべて失敗にして、状態を初期に戻す。 */
  private failAll(error: unknown): void {
    const all = [...this.pending.values()];
    this.pending.clear();
    this.stopWatching();
    this.popup = null;
    this.ready = false;
    this.deps.overlay.hide();
    for (const p of all) p.reject(error);
  }

  /** 購読・時計を止める（ポップアップの参照は、閉じられたかの判定のため、要求がある間は残す）。 */
  private stopWatching(): void {
    this.stopListening?.();
    this.stopListening = null;
    if (this.closedTimer !== null) this.deps.timers.clearInterval(this.closedTimer);
    if (this.readyTimer !== null) this.deps.timers.clearTimeout(this.readyTimer);
    this.closedTimer = null;
    this.readyTimer = null;
  }
}

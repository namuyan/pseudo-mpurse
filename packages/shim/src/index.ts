// pseudo-mpurse.js
//
// 本物の window.mpurse（拡張機能）があればそれに委譲し、無ければ PseudoMpurse として振る舞う。
// 鍵・シード・パスワードは扱わない。承認・署名はウォレットのポップアップへ取り次ぐ。
// ウォレットのオリジン・API はビルド時に埋め込む（scripts/build.mjs。データ属性などでは差し替えられない）。
// ネットワークは、読み込んだ <script> タグの `is_testnet` 属性で決める（Q39）。無ければ Mainnet。コンテンツの設置者が意図して付けない限り、
// Testnet のウォレットでは使えない（ウォレットがエラーを返す）。

import { Counterblock } from '@pseudo-mpurse/core';
import { CONNECT_PATH, PROTOCOL_VERSION, type Network } from '@pseudo-mpurse/protocol';
import { flagOf, networkOf } from './network.ts';
import { AddressCache } from './address-cache.ts';
import { ForceFlag, makeLog } from './debug.ts';
import { WalletClient } from './client.ts';
import { install, type ReadyKind, type WindowLike } from './install.ts';
import { PseudoMpurse } from './mpurse.ts';
import { createOverlay } from './overlay.ts';
import { CounterpartyV2 } from './v2.ts';

const script = typeof document === 'undefined' ? null : document.currentScript;
const network: Network = networkOf(script);
/** `debug` 属性: 要求・応答・エラーをコンソールに出す（運営者向け。debug.ts）。 */
const debug = flagOf(script, 'debug');

export const shimInfo = {
  walletOrigin: __WALLET_ORIGIN__,
  network,
  apiUrl: __API_URLS__[network],
  version: __SHIM_VERSION__,
  protocol: PROTOCOL_VERSION,
  debug,
} as const;

/** `crypto.randomUUID()`（`Math.random()` は使わない。04 章）。 */
function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function start(): void {
  if (typeof window === 'undefined') return;
  const win = window as unknown as WindowLike;
  const storage = (() => {
    try {
      return window.localStorage;
    } catch {
      return null; // ストレージを禁止された環境
    }
  })();
  const log = makeLog(shimInfo.debug);
  const client = new WalletClient({
    walletOrigin: shimInfo.walletOrigin,
    network: shimInfo.network,
    version: shimInfo.version,
    open: () => window.open(`${shimInfo.walletOrigin}${CONNECT_PATH}`, 'pseudo-mpurse', 'width=375,height=636'),
    listen: (handler) => {
      const fn = (e: MessageEvent): void => handler(e);
      window.addEventListener('message', fn);
      return () => window.removeEventListener('message', fn);
    },
    overlay: createOverlay(document, navigator.language),
    timers: {
      setInterval: (fn, ms) => window.setInterval(fn, ms),
      clearInterval: (h) => window.clearInterval(h as number),
      setTimeout: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeout: (h) => window.clearTimeout(h as number),
    },
    newId,
    log,
    now: () => performance.now(),
  });
  const cache = new AddressCache(shimInfo.walletOrigin, storage);
  const force = new ForceFlag(shimInfo.walletOrigin, storage);
  // API v1 / v2 は、最初に使うときに判定する（monapablock は v2。`counterParty()` の API v1 の中継は、サーバーが拒否する）
  const cb = new Counterblock(shimInfo.apiUrl, (url, init) => fetch(url, { ...init, credentials: 'omit', referrerPolicy: 'no-referrer' }), { network: shimInfo.network });
  // `counterPartyV2()`: 同じオリジンの API v2。429 は待ってやり直す
  const v2 = new CounterpartyV2(shimInfo.apiUrl, {
    fetch: (url) => fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' }),
    sleep: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
    log,
  });
  const emit = (kind: ReadyKind): void => {
    log(`mpurse#ready: ${kind}`, kind === 'pseudo' && force.get() ? '（pseudoForce が有効）' : undefined);
    win.dispatchEvent(new CustomEvent('mpurse#ready', { detail: { kind, version: shimInfo.version, network: shimInfo.network } }));
  };
  const info = { protocol: shimInfo.protocol, network: shimInfo.network, walletOrigin: shimInfo.walletOrigin, debug: shimInfo.debug };
  // 対応していないブラウザ（`navigator.userActivation` が無い）は false（保存したアドレスで即答する）
  const userActive = (): boolean => navigator.userActivation?.isActive === true;
  install(
    win,
    (real, detected) => new PseudoMpurse({ client, cache, cb, v2, version: shimInfo.version, real, userActive, info, detected, force, log }),
    emit,
    () => force.get(),
  );
}

start();

// 画面の遷移の判断（08 章 1・2.1）。画面は `/app/` の中の hash ルート（`#/send` など）で切り替える。
// 判断はすべて純関数にして、Node の `node --test` で試験する（画面の描画は別）。**秘密は URL に載せない。**

import { isAllowed, type Action, type GateState } from './gate.ts';
import type { Entry } from './context.ts';

export type Route =
  | 'connect' // サイトから開く入口（/connect/）の案内（開いたサイトが無いとき）
  | 'request' // サイトからの要求の処理（/connect/ を、シムが開いたとき）
  | 'wait' // 要求を保持して、別のタブでウォレットが用意されるのを待つ（Vault が無いとき。Q22）
  | 'install' // /app/ を standalone でなく開いたときのインストール案内
  | 'terms'
  | 'gate' // ブラウザ文脈で Vault が無いとき（3 つの選択肢）
  | 'create' // 新規作成（アプリだけ）
  | 'restore'
  | 'unlock'
  | 'home'
  | 'send'
  | 'receive'
  | 'history'
  | 'sign'
  | 'accounts'
  | 'export'
  | 'transfer'
  | 'settings'
  | 'sweep' // 引っ越し（13 章。アプリだけ）
  | 'info';

export const ROUTES: readonly Route[] = [
  'connect', 'request', 'wait', 'install', 'terms', 'gate', 'create', 'restore', 'unlock', 'home',
  'send', 'receive', 'history', 'sign', 'accounts', 'export', 'transfer', 'settings', 'sweep', 'info',
];

/** `#/send` → `send`。知らない値は null。 */
export function parseHash(hash: string): Route | null {
  const name = hash.replace(/^#\/?/u, '').split(/[/?]/u)[0] ?? '';
  return (ROUTES as readonly string[]).includes(name) ? (name as Route) : null;
}

export const hashOf = (route: Route): string => `#/${route}`;

/** その画面に入るために、ゲートが許す必要のある操作（無ければ制限なし）。 */
const ROUTE_ACTION: Partial<Record<Route, Action>> = {
  create: 'generate-seed',
  restore: 'restore',
  export: 'show-seed',
  send: 'spend',
  sign: 'spend',
  sweep: 'sweep',
};

export type VaultState = 'none' | 'locked' | 'unlocked';

export interface Boot {
  readonly entry: Entry;
  readonly gate: GateState;
  readonly standalone: boolean;
  readonly vault: VaultState;
  readonly termsAccepted: boolean;
  /** インストール案内で「ブラウザのまま続ける」を選んだか（このセッションのみ）。 */
  readonly installSkipped: boolean;
  /** サイトが開いたポップアップか（`window.opener` がある）。`/connect/` で、サイトからの要求を処理できる。 */
  readonly opener: boolean;
}

/** Vault が無いとき、見てよい画面（転送の取り込みはブラウザだけ。アプリには出さない）。 */
const BEFORE_VAULT: readonly Route[] = ['gate', 'create', 'restore', 'transfer', 'info'];
const WHILE_LOCKED: readonly Route[] = ['unlock', 'info'];

/** Vault の状態に関係なく、まず通る画面（案内・同意）。無ければ null。 */
function preface(b: Boot): Route | null {
  if (b.entry === 'connect' && !b.opener) return 'connect';
  if (b.entry === 'app' && !b.standalone && !b.installSkipped) return 'install';
  if (!b.termsAccepted) return 'terms';
  return null;
}

/** 起動時（希望の画面が無いとき）の画面。 */
export function startRoute(b: Boot): Route {
  const first = preface(b);
  if (first) return first;
  const asked = b.entry === 'connect' && b.opener;
  if (b.vault === 'locked') return 'unlock';
  if (b.vault === 'unlocked') return asked ? 'request' : 'home';
  if (asked) return 'wait';
  return b.gate.context === 'app' ? 'create' : 'gate';
}

/** 画面の可否（ゲートと Vault の状態）。`transfer` は、要求処理のポップアップ以外ならどちらの文脈でも入れる（役割が違う）。 */
export function canEnter(route: Route, b: Boot): boolean {
  const action = ROUTE_ACTION[route];
  if (action && !isAllowed(action, b.gate)) return false;
  if (route === 'request') return b.opener && b.gate.request && b.vault === 'unlocked';
  if (route === 'wait') return b.opener && b.gate.request && b.vault === 'none';
  if (route === 'transfer') return !b.gate.request;
  if (route === 'create') return b.vault === 'none';
  if (route === 'restore') return b.vault === 'none';
  if (route === 'unlock') return b.vault === 'locked';
  if (route === 'gate') return b.vault === 'none' && b.gate.context === 'browser';
  return true;
}

/**
 * 希望の画面（hash）を、実際に表示する画面にする。案内・同意が先、Vault が無い・ロック中は見られる画面が限られる。
 * 許されない画面は、起動時の画面に戻す。
 */
export function resolveRoute(wanted: Route | null, b: Boot): Route {
  const first = preface(b);
  if (first) return first;
  if (wanted === null) return startRoute(b);
  // 要求の処理（ポップアップ）では、状態に合う画面だけ（解錠・待機・要求）。他の画面へ移さない。
  if (b.opener && b.gate.request) return wanted === 'info' ? wanted : startRoute(b);
  if (b.vault === 'none' && !BEFORE_VAULT.includes(wanted)) return startRoute(b);
  if (b.vault === 'locked' && !WHILE_LOCKED.includes(wanted)) return startRoute(b);
  if (b.vault === 'unlocked' && ['gate', 'wait', 'request', 'create', 'restore', 'unlock', 'terms', 'install', 'connect'].includes(wanted)) return startRoute(b);
  return canEnter(wanted, b) ? wanted : startRoute(b);
}

/** 要求処理中（ポップアップ）に、遷移させない画面（08 章 1「要求処理中の画面ルール」）。 */
export const BLOCKED_DURING_REQUEST: readonly Route[] = ['export', 'transfer', 'create', 'restore', 'sweep'];

/** 外へ出てよいリンクの許可リスト（08 章 2.1）。エクスプローラーの URL は、検証済みの txid・アドレスから作る。 */
export const EXTERNAL_LINKS = {
  source: 'https://github.com/namuyan/pseudo-mpurse',
  /** 想定外のエラーの相談先（09 章 5.1）。 */
  issues: 'https://github.com/namuyan/pseudo-mpurse/issues',
} as const;

const TXID = /^[0-9a-f]{64}$/u;
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{25,40}$/u;

/** エクスプローラーのリンク。txid・アドレスの形でなければ null（呼び出し側はリンクを出さない）。 */
export function explorerUrl(base: string, kind: 'tx' | 'address', value: string): string | null {
  if (kind === 'tx' ? !TXID.test(value) : !ADDRESS.test(value)) return null;
  return `${base.replace(/\/+$/u, '')}/${kind}/${value}`;
}

/** 取引のエクスプローラーのリンク（MP を表示できるもの・MONA のもの。取引の種類によらず両方出す）。txid の形でなければ空。 */
export function txLinks(monaTemplate: string, assetBase: string, txid: string): { label: string; url: string }[] {
  const urls = [explorerUrl(assetBase, 'tx', txid), TXID.test(txid) ? monaTemplate.replace('{txid}', txid) : null];
  return urls.flatMap((url) => (url === null ? [] : [{ label: new URL(url).hostname, url }]));
}

/** MONA だけの取引は、軽いエクスプローラー（`{txid}` のテンプレート）へ。アセットを含む取引（MP）は、MP を表示できるエクスプローラーへ。 */
export function txExplorerUrl(monaTemplate: string, assetBase: string, monaOnly: boolean, txid: string): string | null {
  if (!TXID.test(txid)) return null;
  return monaOnly ? monaTemplate.replace('{txid}', txid) : explorerUrl(assetBase, 'tx', txid);
}

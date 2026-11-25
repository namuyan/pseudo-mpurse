// 文脈ゲート（08 章 2.1 の表、「要求処理中の画面ルール」、Q22）。
//
// 画面の出し分けだけでなく、サービス層でも同じ判定で拒否する（`assertAllowed`）。
// Android・PC の Chrome ではアプリとブラウザのストレージが共有されるので、この制限は構造的な分離ではなく、
// コードによる制限である（オリジン分離は見送り。Q24）。

import { contextOf, type Environment, type RunContext } from './context.ts';

export type Action =
  /** 新しいシードの生成。アプリだけ。 */
  | 'generate-seed'
  /** シードフレーズの表示（Vault のパスワードを再入力）。アプリだけ。 */
  | 'show-seed'
  /** WIF（メタデータ付き）の表示。アプリだけ（ブラウザは暫定で不可。Q21 の (a)）。 */
  | 'show-wif'
  /** Vault のバックアップファイルの書き出し。アプリだけ。 */
  | 'export-vault'
  /** 転送バンドルの作成。アプリだけ。 */
  | 'create-transfer-bundle'
  /** シード・WIF からの復元。どちらの文脈でも可（要求処理のポップアップでは出さない。Q22）。 */
  | 'restore'
  /** 転送バンドルの取り込み（要求の作成を含む）。主にブラウザ。要求処理のポップアップでは出さない。 */
  | 'import-transfer'
  /** アカウントの削除。どちらの文脈でも可（要求処理中は不可）。 */
  | 'delete-account'
  /** 引っ越し（sweep。13 章）。アプリだけ（要求処理中は不可）。 */
  | 'sweep'
  /** 残高・送金・署名・サイトからの要求への応答。どちらの文脈でも可。 */
  | 'spend';

export interface GateState {
  readonly context: RunContext;
  /** サイトからの要求を処理している画面（シムが開いたポップアップ）か。 */
  readonly request: boolean;
}

/** 環境から文脈ゲートの状態を作る。`/connect/`（シムが開く入口）は、最初から要求処理中として扱う（Q23）。 */
export const gateStateOf = (env: Environment): GateState => ({
  context: contextOf(env),
  request: env.entry === 'connect',
});

interface Rule {
  readonly app: boolean;
  readonly browser: boolean;
  readonly duringRequest: boolean;
}

const RULES: Record<Action, Rule> = {
  'generate-seed': { app: true, browser: false, duringRequest: false },
  'show-seed': { app: true, browser: false, duringRequest: false },
  'show-wif': { app: true, browser: false, duringRequest: false },
  'export-vault': { app: true, browser: false, duringRequest: false },
  'create-transfer-bundle': { app: true, browser: false, duringRequest: false },
  restore: { app: true, browser: true, duringRequest: false },
  'import-transfer': { app: true, browser: true, duringRequest: false },
  'delete-account': { app: true, browser: true, duringRequest: false },
  sweep: { app: true, browser: false, duringRequest: false },
  spend: { app: true, browser: true, duringRequest: true },
};

/** 許されない理由（許されるなら null）。`context` は文脈が違う、`request` は要求処理中。 */
export function denyReason(action: Action, state: GateState): 'context' | 'request' | null {
  const rule = RULES[action];
  if (!rule[state.context]) return 'context';
  if (state.request && !rule.duringRequest) return 'request';
  return null;
}

export const isAllowed = (action: Action, state: GateState): boolean => denyReason(action, state) === null;

/** サービス層の入口で呼ぶ。許されなければ `gate: <action> is not allowed (<理由>)` の例外。 */
export function assertAllowed(action: Action, state: GateState): void {
  const reason = denyReason(action, state);
  if (reason !== null) throw new Error(`gate: ${action} is not allowed (${reason})`);
}

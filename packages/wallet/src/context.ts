// 実行文脈の判定（08 章 2.1「URL の構成と文脈の判定」、12 章 Q23）。
//   app     … ホーム画面・インストール済みのアプリ（standalone）。鍵の親
//   browser … ブラウザのタブ・ポップアップ。鍵の複製（使い捨て）
//
// 「アプリ」と判定するのは、standalone かつ入口が `app`（/app/）のときだけ。それ以外はすべて「ブラウザ」
// （シードの生成などを拒否し、復元は可能な側に倒す）。判定は UI のポリシーで、セキュリティ境界ではない。
// 純関数（`contextOf`）と、ブラウザから値を読む薄い関数（`readEnvironment`）に分け、前者だけを Node でテストする。

export type RunContext = 'app' | 'browser';

/** どの入口の HTML から開かれたか。各 HTML の `<body data-entry>` に書く（ビルド時に決まる）。 */
export type Entry = 'app' | 'browser' | 'connect';

export interface Environment {
  /** `display-mode: standalone`、または iOS の `navigator.standalone`。 */
  readonly standalone: boolean;
  readonly entry: Entry;
}

/** `data-entry` の値を入口にする。未指定・不明な値は 'browser'（迷ったらブラウザ側に倒す）。 */
export function parseEntry(value: string | undefined): Entry {
  return value === 'app' || value === 'connect' ? value : 'browser';
}

export function contextOf(env: Environment): RunContext {
  return env.standalone && env.entry === 'app' ? 'app' : 'browser';
}

/** ブラウザから生の値を読む。判定のたびに呼ぶ（キャッシュしない）。 */
export function readEnvironment(): Environment {
  const standalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return { standalone, entry: parseEntry(document.body.dataset['entry']) };
}

export const detectContext = (): RunContext => contextOf(readEnvironment());

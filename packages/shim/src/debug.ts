// 開発者向けのデバッグの部品（サイトの運営者が使う）。
//
// - ログ: <script> に `debug` 属性があるときだけ、要求・応答・エラーをコンソールに出す。鍵・シード・パスワードはシムを通らないので、
//   ログに出るのはサイト自身が渡したデータ（メソッド・引数・結果）だけ。
// - 強制: コンソールの `pseudoMpurse.pseudoForce(true)` で、拡張機能があっても PseudoMpurse を使う（運営者が PC で試すため）。
//   設定はサイトのオリジンの localStorage に残り、`pseudoForce(false)` で戻す。影響はその利用者のそのブラウザだけ。

import type { StorageLike } from './address-cache.ts';

export type Log = (event: string, detail?: unknown) => void;

/** `enabled` のときだけ `console.info('[pseudo-mpurse]', …)` に出す。 */
export function makeLog(enabled: boolean, sink: (...args: unknown[]) => void = (...a) => console.info(...a)): Log {
  if (!enabled) return () => {};
  return (event, detail) => {
    if (detail === undefined) sink('[pseudo-mpurse]', event);
    else sink('[pseudo-mpurse]', event, detail);
  };
}

/** 強制の設定（サイトのオリジンの localStorage。ウォレットごとに別のキー）。保存できない環境では常に偽。 */
export class ForceFlag {
  private readonly key: string;
  private readonly storage: StorageLike | null;

  constructor(walletOrigin: string, storage: StorageLike | null) {
    this.key = `pseudo-mpurse:v1:${walletOrigin}:force`;
    this.storage = storage;
  }

  get(): boolean {
    try {
      return this.storage?.getItem(this.key) === '1';
    } catch {
      return false;
    }
  }

  set(on: boolean): void {
    try {
      if (on) this.storage?.setItem(this.key, '1');
      else this.storage?.removeItem(this.key);
    } catch {
      // 保存できなくても例外にしない
    }
  }
}

// 実行文脈の判定。
//   app     … ホーム画面・インストール済みのアプリ（standalone）。鍵の親
//   browser … ブラウザのタブ・ポップアップ。鍵の複製（使い捨て）
//
// シードの生成・シードフレーズの表示・転送バンドルの作成は、app でしか行わない。
// この判定は UI の出し分けに使うだけでなく、サービス層でも同じ判定で拒否する。

export type RunContext = 'app' | 'browser';

export function detectContext(): RunContext {
  const standalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return standalone ? 'app' : 'browser';
}

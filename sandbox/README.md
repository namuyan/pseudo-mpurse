# sandbox

API 互換テスト用のダミーのサイトです。`window.mpurse` の全メソッドを呼ぶボタンを置き、結果（または reject の値）をそのまま表示します。

同じページを次の 3 つの環境で開き、結果を比較します。

1. 拡張機能版 Mpurse（testnet でビルドしたもの）
2. PseudoMpurse（拡張機能なし）
3. 拡張機能あり + シムあり（本物が優先されることの確認）

ウォレットとは**別のオリジン**で公開します。

## 使い方

```sh
PSEUDO_MPURSE_WALLET_ORIGIN=http://localhost:5173 npm run build -w @pseudo-mpurse/shim   # シム
npm run dev -w @pseudo-mpurse/wallet                                                    # ウォレット（5173）
node sandbox/serve.mjs                                                                  # このページ（4174）
```

`http://localhost:4174/` を開き、ボタンを押します。`localhost` のオリジンは、開発用に、サイトとして受け付けます（本番は https のみ）。

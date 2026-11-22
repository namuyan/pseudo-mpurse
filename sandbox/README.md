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

## 診断ページ（/diagnose）: 拡張機能よりシムが先に開くとき

`http://localhost:4174/diagnose` は、`window.mpurse` の取り付けを時刻つきで記録して、原因を絞るページです（Firefox で、拡張機能版 Mpurse があるのに monakeys のポップアップが先に開く現象の調査用）。

拡張機能を有効にした**同じブラウザ**で、次の順に開きます。それぞれ「レポートをコピー」で結果を取ります。

1. `?shim=off`（シムなし）: 拡張機能だけで、`window.mpurse` がいつ現れるか。現れなければ、拡張機能がこのサイト（localhost）に注入されていない。
2. `?shim=head`（既定。同期）・`?shim=body`・`?shim=defer`・`?shim=async`: シムの読み込み位置ごとの、本物の出現の時刻と、最終状態（`extension-like` か `pseudo` か）。
3. `?shim=head&early=1`: ページの読み込み中（`DOMContentLoaded` の前）に `getAddress()` を呼ぶ。本物がまだ無いと、シムが答える（クリックの操作が無いので、ポップアップはブロックされる）。
4. 「getAddress() を呼ぶ（クリック）」: クリックの中で呼んだとき、どちらが開くか（`window.open` の記録）。

見るところ（ページの上の「判定」に要約が出ます。断定ではないので、レポートと合わせて読みます）:

- 本物の出現の時刻より、呼び出しの時刻が早い → 注入の前に呼ばれている。シムは、その時点で本物が無いので答える（原因が「順序」）。
- 本物が現れたのに最終状態が `pseudo` → 本物の値がシムのセッターに受け付けられていない（`isReal` の判定、または定義の方法）。`define` と `state` の `prop` を見る。
- シムの後に `Object.defineProperty` が来て、アクセサが置き換わった → 拡張機能がプロパティを定義し直している。
- `?shim=off` でも本物が現れない → 拡張機能の側の問題（サイトへの許可、読み込みのタイミング）。

別のシム（公開したもの）を試すときは `?src=https://…/pseudo-mpurse.js`（https または localhost だけ）。`?simulate=late|early|define` は、ツール自身の確認用に拡張機能の注入を真似るもので、実際の診断では使いません。

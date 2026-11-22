# PseudoMpurse

![monakey image icon](packages/wallet/public/app/icon-192.png)

Mpurse の代わりに使える Web ウォレットです。Mpurse は Monacoin・Monaparty 用のウォレットで、モバイル版は配信が終了しました。

- **ウォレット本体**: ブラウザで動く PWA です。ホーム画面に追加して使います。鍵はウォレットのオリジンの外に出ません。
- **シム `pseudo-mpurse.js`**: サイトが読み込む 1 つの JavaScript ファイルです。拡張機能版 Mpurse があれば、そちらを使います。無い場合は、同じ `window.mpurse` の API を PseudoMpurse が提供します。サイト側のコードを変更する必要はありません。

Monaparty（MP）の取引と、分散型掲示板 DeAskMona（DAM）の取引への署名に対応する予定です。

> [!WARNING]
> **開発中です。まだ使えません。** 第三者による監査も受けていません。公開テストが始まるまでは、実際の資産に使わないでください。

## 実装の状況

| 部分 | 状況 |
|---|---|
| `core`（鍵・導出・署名・Vault・転送の暗号・counterblock クライアント・取引の組み立て、署名、送信） | 実装済み。参照実装のテストベクタと一致を確認し、mainnet の少額で実送金も確認済み |
| `wallet`（文脈の判定・ゲート・自動ロック・転送の操作の状態・Vault の保存） | 画面に依存しない部分だけ実装済み。**画面は未着手** |
| `shim`（`window.mpurse` の提供） | 未実装（ビルドの雛形のみ） |
| 取引の検証（Monaparty・DeAskMona）と `signRawTransaction` | 未実装 |

## ドキュメント

- [HOWTOUSE.md](HOWTOUSE.md): 使い方（利用者向け・サイト運営者向け）
- [SECURITY.md](SECURITY.md): 脆弱性の報告方法と、安全についての考え方

## 構成

```
packages/
  core/       鍵・導出・署名・取引のパーサ・MP/DAM のデコーダ（DOM にも Node にも依存しない）
  protocol/   シムとウォレットの間のメッセージの型
  shim/       pseudo-mpurse.js（単一ファイル）
  wallet/     ウォレット本体（PWA）
test-vectors/ 参照実装から移植したテストベクタ
sandbox/      API 互換テスト用のダミーのサイト
tools/        補助スクリプト
```

ウォレットは、同じコードを次の 3 つの入口で配信します。

| パス | 用途 |
|---|---|
| `/app/` | アプリ（ホーム画面に追加して使う。鍵の親）。Service Worker と manifest はここだけ。ブラウザで開くと、インストールの案内を出す |
| `/connect/` | サイトからポップアップで開く入口（常にブラウザ扱い。要求の処理だけを行う） |
| `/` | ブラウザで開く画面（アプリから取り込んだ鍵の複製）。常にブラウザ扱い |

「アプリ」と判定するのは、ホーム画面から起動し（standalone）、かつ入口が `/app/` のときだけです。シードの生成などはアプリでしかできません。

## 開発

必要なもの: Node.js（バージョンは [`.node-version`](.node-version) を参照）と npm

```bash
npm ci             # package-lock.json のとおりにインストールする（lock を書き換えない）
npm run typecheck  # 型チェック
npm test           # テスト（node --test で TypeScript を直接実行）+ 参照実装のテストベクタ
npm run build      # シムとウォレットのビルド
npm run dev -w @pseudo-mpurse/wallet   # ウォレットの開発サーバー
```

### 変更したときの確認

`npm test` と `npm run typecheck` が通るだけでは足りません。次も確認してください。

- `npm ci` からやり直して、4 つのコマンド（`typecheck`・`test`・`build` と、`npm ci` 自体）がすべて終了コード 0 で終わること（出力の末尾ではなく、終了コードで判断する）。
- 画面・PWA・IndexedDB・クリップボードなど、ブラウザの挙動に依存する部分は、Node のテストでは確かめられません。実機（iPhone の Safari・ホーム画面アプリ、Android の Chrome）で確認します。
- 鍵・導出・署名を変えたときは、`test-vectors/` の参照実装との一致を必ず確認します。
- 画面のテストは、実装が揃ったあとに、実ブラウザの通し試験（Playwright）と CI を足す予定です。

### 方針

- できるだけシンプルに書き、標準機能と標準的なライブラリを優先します。**非標準のライブラリは極力使いません**（ウォレットでは、依存の問題を見落としやすいため）。
- コミットは、変更ごとに整理して分け、各コミットで `typecheck` と `test` が通る状態にします。

シムのビルドでは、ウォレットのオリジンを固定で埋め込みます。

```bash
PSEUDO_MPURSE_WALLET_ORIGIN=https://wallet.example npm run build -w @pseudo-mpurse/shim
```

`.npmrc` で、依存パッケージのインストールスクリプトを無効にしています（`ignore-scripts=true`）。新しい依存を追加するときは、本当に必要かどうか、推移的な依存の数、保守の状況を確認してください。

## ライセンスとクレジット

[MIT License](LICENSE)

PseudoMpurse は [Mpurse](https://github.com/tadajam/mpurse)（作者 tadajam、MIT License）の API と挙動を再現します。画面の構成・文言・テストベクタの一部は、Mpurse とそのモバイル版から移植しています（移植予定のものを含みます）。移植した部分には、元の著作権表示を残します。

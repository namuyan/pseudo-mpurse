# Monakeys（PseudoMpurse）

![monakey image icon](packages/wallet/public/app/icon-192.png)

Mpurse の代わりに使える Web ウォレットです。Mpurse は Monacoin・Monaparty 用のウォレットで、モバイル版は配信が終了しました。名前は Monakeys（ドメインは `monakeys.org`。リポジトリ名と、API の `isPseudo`・`pseudoVersion` には PseudoMpurse の名前が残ります）。

- **ウォレット本体**: ブラウザで動く PWA です。ホーム画面に追加して使います。鍵はウォレットのオリジンの外に出ません。
- **シム `pseudo-mpurse.js`**: サイトが読み込む 1 つの JavaScript ファイルです。拡張機能版 Mpurse があれば、そちらを使います。無い場合は、同じ `window.mpurse` の API を提供します。サイト側のコードを変更する必要はありません。

Monacoin の送受金に加えて、Monaparty（MP）のアセットの送受金と、MP・分散型掲示板 DeAskMona（DAM）の取引への署名に対応します。

> [!WARNING]
> **開発中です。まだ公開していません。** 第三者による監査も受けていません。公開テストが始まるまでは、実際の資産に使わないでください。

## 実装の状況

| 部分 | 状況 |
|---|---|
| `core`（鍵・導出・署名・Vault・転送の暗号・counterblock クライアント・取引の組み立て、署名、送信・履歴の取得） | 実装済み。参照実装のテストベクタと一致を確認し、mainnet の少額で実送金も確認済み |
| `wallet`（画面・PWA） | 実装済み（日本語・英語）。残高・送金（Mona・アセット）・履歴・受け取り（QR）・メッセージの署名・アカウント管理・エクスポート・ブラウザへの転送・設定。Mainnet と Testnet は設定で切り替える |
| `shim`（`window.mpurse` の提供） | 実装済み。拡張機能がある環境での挙動（特に Firefox）は調査中 |
| 取引の検証（Monaparty・DeAskMona）と `signRawTransaction` | 実装済み。新しい MP の種別などの実機の確認が残っている |
| 公開（ドメイン・ヘッダの確認・実機の通し試験） | **未了** |

## ドキュメント

- [HOWTOUSE.md](HOWTOUSE.md): 使い方（利用者向け・サイト運営者向け）
- [SECURITY.md](SECURITY.md): 脆弱性の報告方法と、安全についての考え方

## 構成

```
packages/
  core/       鍵・導出・署名・取引のパーサ・MP/DAM のデコーダ・履歴（DOM にも Node にも依存しない）
  protocol/   シムとウォレットの間のメッセージの型
  shim/       pseudo-mpurse.js（単一ファイル）
  wallet/     ウォレット本体（PWA）
test-vectors/ 参照実装から移植したテストベクタ
sandbox/      API 互換テスト用のダミーのサイトと、window.mpurse の取り付けの診断ページ
tools/        補助スクリプト
vercel.json   配信のヘッダ（CSP など）の設定
```

ウォレットは、同じコードを次の 3 つの入口で配信します。

| パス | 用途 |
|---|---|
| `/app/` | アプリ（ホーム画面に追加して使う。鍵の親）。Service Worker と manifest はここだけ。ブラウザで開くと、インストールの案内を出す |
| `/connect/` | サイトからポップアップで開く入口（常にブラウザ扱い。要求の処理だけを行う） |
| `/` | ブラウザで開く画面（アプリから取り込んだ鍵の複製）。常にブラウザ扱い |

「アプリ」と判定するのは、ホーム画面から起動し（standalone）、かつ入口が `/app/` のときだけです。シードの生成などはアプリでしかできません。

ウォレットのオリジンは 1 つで、Mainnet と Testnet は設定画面で切り替えます（同時には使いません。ウォレット（Vault）はネットワークごとに別です）。シムはネットワークごとにビルドし、要求にネットワークを載せます。ウォレットは、選択中のネットワークと違う要求を処理せず、切り替えるか拒否するかを選ばせます（エラー値 `Network mismatch`）。

## 開発

必要なもの: Node.js（バージョンは [`.node-version`](.node-version) を参照）と npm

```bash
npm ci             # package-lock.json のとおりにインストールする（lock を書き換えない）
npm run typecheck  # 型チェック
npm test           # テスト（node --test で TypeScript を直接実行）+ 参照実装のテストベクタ
npm run build      # シムとウォレットのビルド
npm run dev -w @pseudo-mpurse/wallet   # ウォレットの開発サーバー
npx playwright test -c packages/wallet # 実ブラウザの通し試験（Chrome が要る。root では PW_NO_SANDBOX=1）
```

### 変更したときの確認

`npm test` と `npm run typecheck` が通るだけでは足りません。次も確認してください。

- `npm ci` からやり直して、`typecheck`・`test`・`build` がすべて終了コード 0 で終わること（出力の末尾ではなく、終了コードで判断する）。
- 通し試験（Playwright）は、本番と同じヘッダ（`vercel.json`）で動きます。画面を変えたら実行してください。CI（GitHub Actions）でも実行します。
- クリップボード・カメラ・PWA のインストール・ストレージの永続化など、実機でしか確かめられない部分は、実機（iPhone の Safari・ホーム画面アプリ、Android の Chrome）で確認します。
- 鍵・導出・署名を変えたときは、`test-vectors/` の参照実装との一致を必ず確認します。

### 方針

- できるだけシンプルに書き、標準機能と標準的なライブラリを優先します。**非標準のライブラリは極力使いません**（ウォレットでは、依存の問題を見落としやすいため）。実行時の依存は、暗号（`@noble`・`@scure`）、UI（`preact`）、QR（表示の `qrcode-generator`、標準の `BarcodeDetector` が無い環境のための `jsqr`）だけです。
- コミットは、変更ごとに整理して分け、各コミットで `typecheck` と `test` が通る状態にします。

### 公開用のビルド

シムのビルドでは、ウォレットのオリジンを固定で埋め込みます。ネットワークはビルドで指定しません（シムは Mainnet・Testnet の両方の API を持ち、読み込んだ `<script>` の `is_testnet` 属性で選びます。[HOWTOUSE.md](HOWTOUSE.md) の「Testnet」）。

```bash
# シム
PSEUDO_MPURSE_WALLET_ORIGIN=https://monakeys.org npm run build -w @pseudo-mpurse/shim
# 公開用のサイト一式（ウォレット + dist/shim/<version>/）。オリジンの指定が無ければ止まります
PSEUDO_MPURSE_WALLET_ORIGIN=https://monakeys.org npm run build:site
```

検索・SNS 向けのメタ情報（OGP・Twitter Card・canonical・JSON-LD）と `robots.txt`・`sitemap.xml` は、ウォレットのビルドで同じ環境変数から作ります（`packages/wallet/seo.ts`）。**検索に載せるのは、オリジンが `https://monakeys.org` のときだけ**で、それ以外（未設定の開発、`*.vercel.app` での試験）は `noindex` と、検索エンジン向けの `Disallow: /` になります（SNS のカード用クローラー `Twitterbot`・`facebookexternalhit` などだけは `robots.txt` で許可。`Disallow: /` だと OGP が出ないため）。OGP 画像は `packages/wallet/public/app/ogp-1200.png`（1200×630）です。

配信の設定は [`vercel.json`](vercel.json) です（CSP・HSTS など。`/shim/*` だけ、他のサイトから読み込めるよう CORS・CORP を開けます）。公開したウォレットのオリジンには、認証（Basic 認証、Vercel の Deployment Protection）をかけないでください（`manifest.json` が 401 になり、インストールできなくなります）。

`.npmrc` で、依存パッケージのインストールスクリプトを無効にしています（`ignore-scripts=true`）。新しい依存を追加するときは、本当に必要かどうか、推移的な依存の数、保守の状況を確認してください。

## ライセンスとクレジット

[MIT License](LICENSE)

Monakeys は [Mpurse](https://github.com/tadajam/mpurse)（作者 tadajam、MIT License）の API と挙動を再現します。画面の構成・文言・テストベクタの一部は、Mpurse とそのモバイル版から移植しています（移植予定のものを含みます）。移植した部分には、元の著作権表示を残します。

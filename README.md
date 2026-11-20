# PseudoMpurse

Mpurse の代わりに使える Web ウォレットです。Mpurse は Monacoin・Monaparty 用のウォレットで、モバイル版は配信が終了しました。

- **ウォレット本体**: ブラウザで動く PWA です。ホーム画面に追加して使います。鍵はウォレットのオリジンの外に出ません。
- **シム `pseudo-mpurse.js`**: サイトが読み込む 1 つの JavaScript ファイルです。拡張機能版 Mpurse があれば、そちらを使います。無い場合は、同じ `window.mpurse` の API を PseudoMpurse が提供します。サイト側のコードを変更する必要はありません。

Monaparty（MP）の取引と、分散型掲示板 DeAskMona（DAM）の取引への署名に対応する予定です。

> [!WARNING]
> **開発中です。まだ使えません。** 第三者による監査も受けていません。公開テストが始まるまでは、実際の資産に使わないでください。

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
test-vectors/ 参照実装から移植するテストベクタ
sandbox/      API 互換テスト用のダミーのサイト
tools/        補助スクリプト
```

ウォレットは、同じコードを次の 3 つの入口で配信します。

| パス | 用途 |
|---|---|
| `/app/` | アプリ（ホーム画面に追加して使う。鍵の親） |
| `/connect/` | サイトからポップアップで開く入口 |
| `/` | ブラウザで開く画面（アプリから取り込んだ鍵の複製） |

## 開発

必要なもの: Node.js（バージョンは [`.node-version`](.node-version) を参照）と npm

```bash
npm install        # 初回のみ（package-lock.json はコミットする）
npm test           # テスト（core は node --test で TypeScript を直接実行）
npm run typecheck  # 型チェック
npm run build      # シムとウォレットのビルド
npm run dev -w @pseudo-mpurse/wallet   # ウォレットの開発サーバー
```

シムのビルドでは、ウォレットのオリジンを固定で埋め込みます。

```bash
PSEUDO_MPURSE_WALLET_ORIGIN=https://wallet.example npm run build -w @pseudo-mpurse/shim
```

`.npmrc` で、依存パッケージのインストールスクリプトを無効にしています（`ignore-scripts=true`）。新しい依存を追加するときは、本当に必要かどうか、推移的な依存の数、保守の状況を確認してください。

## ライセンスとクレジット

[MIT License](LICENSE)

PseudoMpurse は [Mpurse](https://github.com/tadajam/mpurse)（作者 tadajam、MIT License）の API と挙動を再現します。画面の構成・文言・テストベクタの一部は、Mpurse とそのモバイル版から移植します。移植した部分には、元の著作権表示を残します。

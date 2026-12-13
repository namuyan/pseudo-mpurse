# tools

開発・運用の補助スクリプトを置きます。参照実装（bitcore・Mpurse）と、依存に入れない `decimal.js` は、作業用のディレクトリ（`/tmp/ref` など）に入れて使います。手順は各スクリプトの先頭に書いてあります。

- `gen-message-vectors.cjs` / `check-message-with-reference.cjs`: メッセージ署名のテストベクタの生成と、参照実装との相互検証。
- `gen-tx-vectors.cjs`: tx のテストベクタ（未署名 tx・txid・署名済み hex）を bitcore-lib から生成する（`packages/core/test/_tx-vectors.ts`）。
- `compare-mpchain-with-reference.mjs`: counterblock クライアントを、参照実装 `util.mpchain.ts` と同じ偽のサーバーで比べる。
- `check-counterblock.mjs`: Counterblock（monapablock・旧来）のエンドポイントの応答と、使う API（v2 / v1）と CORS を確かめる（参照実装の `tools/check-counterblock.js` の移植）。`node tools/check-counterblock.mjs <アドレス> [エンドポイント] [txid]`。呼び出しは 3 秒おく。
- `experiment-send.mjs`: 実験用アカウントで `buildSend`・`sendAsset` を実際の Counterblock（既定は monapablock）に通す（実送金の確認）。`balances`・`build`（UTXO をロックしない）・`send --yes`。アカウントのファイル（`experiment-accounts.tsv`: 名前・アドレス・WIF）はリポジトリに入れない（`.gitignore` で除外）。使い方はスクリプトの先頭。
- `copy-shim.mjs`: `npm run build:site` の最後の手順。現在のシムと、`packages/shim/released/` に保管した公開済みの版を `/shim/<版>/` に置く。`MIN_SERVED_SHIM_VERSION` より古い版は配らない。
  - 版を上げたら（公開前にシムを直したときも）、本番向けのビルドを保管してコミットする。公開した版のファイルは変えない。
    `PSEUDO_MPURSE_WALLET_ORIGIN=https://monakeys.org npm run build -w @pseudo-mpurse/shim` のあと、`packages/shim/dist/pseudo-mpurse.js` を `packages/shim/released/<版>/` へコピーする。
  - 保管が無いとき、本番向けのビルドが保管と違うときは、ビルドが止まる。

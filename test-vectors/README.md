# test-vectors

参照実装（Mpurse）から移植したテストベクタです。`packages/core` の出力が、ここにあるベクタに**全件一致**することをリリースの条件にします。

## 実行

```sh
npm run test:vectors      # = node test-vectors/run.js（パッケージのインストール不要）
```

`reference.js`（Node の `crypto` と BigInt だけで書かれた独立実装）が、公開されている BIP32 / BIP39 のベクタと `vectors.js` に一致することを確認します。`packages/core` との比較は 1-3 で追加します。

## 出典

| ファイル | 出典（[namuyan/mpurse](https://github.com/namuyan/mpurse)） | 改変 |
|---|---|---|
| `vectors.js` | `test/extension/vectors.js` | なし |
| `reference.js` | `test/extension/reference.js` | なし |
| `reference.test.js` | `test/extension/reference.test.js` | なし |
| `external/mnemonic.js` | `extension_scripts/external/mnemonic.js`（Electrum1 の単語表。MIT、Copyright (c) 2012 Yiorgis Gozadinos、Crypho AS。ファイル先頭に表示あり） | なし |
| `harness.js` | `test/extension/harness.js` を最小化 | **あり**（Mpurse の TypeScript と bitcore-lib の読み込みを除き、`test` / `run` / `electrum1Words` だけ残した） |
| `run.js` | `test/extension/run.js` を最小化 | **あり** |
| `package.json` | — | 移植元が CommonJS のため、この階層だけ `commonjs` にしている |

## 移植元のコミット

ブランチの先頭（移植日 2026-11-20）。

| ブランチ | コミット |
|---|---|
| `maint/mainnet-fixes` | `0409dc2fe765a7d64b7ed987d5aa1f85c46fa887` |
| `maint/testnet` | `c81e894b67a105bc9eb650fa66354f5bda009489` |

- `vectors.js`・`reference.js`・`reference.test.js` は、**2 つのブランチで内容が同一**（2026-11-20 に比較して確認）。
- testnet 用の追加分は、これらのファイルではなく `maint/testnet` の `test/extension/bitcore.test.js` にある。内容は、testnet のネットワーク定数（pubkeyhash 111、WIF 239）と、`vectors.js` の `imported.hex` から作ったアドレス・WIF が `reference.js` の `address(priv, 'testnet')` / `wif(priv, 'testnet')` と一致する、という検査。**ベクタは `vectors.js` にすでにあり、`packages/core` のテストで同じ検査を書く**（1-3）。`bitcore.test.js` 自体は bitcore に依存するため移植しない。

## ライセンス

移植元は MIT License（Copyright (c) 2019 tadajam）。全文は `LICENSE-mpurse`。

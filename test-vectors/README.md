# test-vectors

参照実装（Mpurse）から移植するテストベクタを置きます。`packages/core` の出力が、ここにあるベクタに**全件一致**することをリリースの条件にします。

| ファイル | 出典 | ブランチ | コミット |
|---|---|---|---|
| `vectors.js` | [namuyan/mpurse](https://github.com/namuyan/mpurse) `test/extension/vectors.js` | `maint/mainnet-fixes` | （移植時に記録） |
| `reference.js` | 同 `test/extension/reference.js` | `maint/mainnet-fixes` | （移植時に記録） |
| testnet 用の追加分 | 同 | `maint/testnet` | （移植時に記録） |

出典は MIT License（Copyright (c) 2019 tadajam）です。移植したファイルには出典の表示を残してください。

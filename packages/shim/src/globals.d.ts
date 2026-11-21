// ビルド時に esbuild の define で埋め込む値（scripts/build.mjs）。
// ウォレットのオリジンは固定で埋め込み、data-* 属性などで差し替えられるようにはしない。

/** ウォレットのオリジン（例: https://wallet.example）。 */
declare const __WALLET_ORIGIN__: string;
/** シムのバージョン（package.json の version）。 */
declare const __SHIM_VERSION__: string;
/** 読み取り系（counterBlock など）がつなぐ API（ネットワークごとに別のビルド。10 章）。 */
declare const __API_URL__: string;

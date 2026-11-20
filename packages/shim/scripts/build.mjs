// pseudo-mpurse.js を単一の IIFE としてビルドする。
//
// 使い方:
//   PSEUDO_MPURSE_WALLET_ORIGIN=https://wallet.example npm run build -w @pseudo-mpurse/shim
//
// 環境変数が無い場合は、開発用に http://localhost:5173 を埋め込む（警告を出す）。

import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// new URL(...).pathname は Windows で "/D:/..." になり esbuild が解決できないので、
// 必ず fileURLToPath でファイルシステムのパスに変換する。
const fromHere = (rel) => fileURLToPath(new URL(rel, import.meta.url));

const DEV_ORIGIN = 'http://localhost:5173';
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

let origin = process.env.PSEUDO_MPURSE_WALLET_ORIGIN;
if (!origin) {
  console.warn(`[shim] PSEUDO_MPURSE_WALLET_ORIGIN が未設定のため、開発用の ${DEV_ORIGIN} を埋め込みます。`);
  origin = DEV_ORIGIN;
}
// オリジンだけを受け付ける（パスや末尾のスラッシュを含めない）
if (new URL(origin).origin !== origin) {
  throw new Error(`PSEUDO_MPURSE_WALLET_ORIGIN はオリジンだけを指定してください: ${origin}`);
}

await build({
  entryPoints: [fromHere('../src/index.ts')],
  outfile: fromHere('../dist/pseudo-mpurse.js'),
  bundle: true,
  format: 'iife',
  target: 'es2020',
  platform: 'browser',
  minify: true,
  sourcemap: false,
  legalComments: 'eof',
  define: {
    __WALLET_ORIGIN__: JSON.stringify(origin),
    __SHIM_VERSION__: JSON.stringify(pkg.version),
  },
  banner: { js: `/*! pseudo-mpurse.js v${pkg.version} | MIT License */` },
});

console.log(`[shim] dist/pseudo-mpurse.js（wallet: ${origin}）`);

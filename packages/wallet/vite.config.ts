import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { seoPlugin } from './seo.ts';

// 同じコードを 2 つの URL 階層で配信する。
//   /app/      … アプリ（PWA）。manifest の scope はこの階層に絞る（インストールして使う、鍵の親）
//   /connect/  … サイトから window.open で開く入口。scope の外に置く（Android で opener を保つため）
//   /          … ブラウザで開く画面（鍵の複製）。scope の外
const page = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// `vite preview` に、本番と同じヘッダ（リポジトリ直下の vercel.json の、全ページ向けの設定）を付ける。
// CSP で壊れる箇所を、E2E で見つけるため（Phase 6。09 章 3）。ヘッダの正本は vercel.json の 1 か所。
const vercel = JSON.parse(readFileSync(page('../../vercel.json'), 'utf8')) as { headers: { source: string; headers: { key: string; value: string }[] }[] };
const siteHeaders = Object.fromEntries(vercel.headers[0]!.headers.map((h) => [h.key, h.value]));

// 情報画面に出すバージョン: 環境変数 VITE_VERSION があればそれ、無ければ package.json の版 + コミット（Vercel のビルドが渡す
// VERCEL_GIT_COMMIT_SHA の先頭 7 文字）。コミットが分からない手元のビルドは `-dev` を付ける。
const pkg = JSON.parse(readFileSync(page('./package.json'), 'utf8')) as { version: string };
const commit = process.env['VERCEL_GIT_COMMIT_SHA']?.slice(0, 7);
const version = process.env['VITE_VERSION'] ?? (commit ? `${pkg.version} (${commit})` : `${pkg.version}-dev`);

export default defineConfig({
  // OGP・robots・sitemap は、公開用のビルド（環境変数 PSEUDO_MPURSE_WALLET_ORIGIN。シムと同じ値）で絶対 URL と一緒に入る。seo.ts
  plugins: [preact(), seoPlugin(process.env['PSEUDO_MPURSE_WALLET_ORIGIN'])],
  preview: { headers: siteHeaders },
  define: { 'import.meta.env.VITE_VERSION': JSON.stringify(version) },
  build: {
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      input: {
        browser: page('./index.html'),
        app: page('./app/index.html'),
        connect: page('./connect/index.html'),
      },
    },
  },
});

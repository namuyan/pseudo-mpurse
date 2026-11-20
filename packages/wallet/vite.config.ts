import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { fileURLToPath } from 'node:url';

// 同じコードを 2 つの URL 階層で配信する。
//   /app/      … アプリ（PWA）。manifest の scope はこの階層に絞る（インストールして使う、鍵の親）
//   /connect/  … サイトから window.open で開く入口。scope の外に置く（Android で opener を保つため）
//   /          … ブラウザで開く画面（鍵の複製）。scope の外
const page = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  plugins: [preact()],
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

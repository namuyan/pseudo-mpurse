// UI の E2E（実ブラウザ。11 章 5）。数本だけ。擬似ブラウザ（jsdom など）は使わない（Q28）。
//   - ビルドして `vite preview` で配信する（本番と同じ成果物）。counterblock の API は、テストの中でモックする。
//   - ブラウザは配らず、インストール済みの Chrome を使う（`channel: 'chrome'`）。別の場所の Chrome は `CHROME_PATH`、
//     root で動かすなど sandbox が使えない環境は `PW_NO_SANDBOX=1`。
import { defineConfig } from '@playwright/test';

const executablePath = process.env['CHROME_PATH'];
const args = process.env['PW_NO_SANDBOX'] ? ['--no-sandbox'] : [];

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://localhost:4173',
    viewport: { width: 390, height: 800 },
    locale: 'ja-JP',
    trace: 'retain-on-failure',
    ...(executablePath ? {} : { channel: 'chrome' }),
    launchOptions: { ...(executablePath ? { executablePath } : {}), args },
  },
  webServer: {
    // シムも、ウォレットのオリジン（このサーバー）を埋め込んでビルドする（要求の E2E 用。`e2e/request.spec.ts`）。
    command: 'PSEUDO_MPURSE_WALLET_ORIGIN=http://localhost:4173 npm --prefix ../.. run build -w @pseudo-mpurse/shim && npm run build && npm run preview -- --port 4173 --strictPort',
    url: 'http://localhost:4173/app/',
    reuseExistingServer: false,
    timeout: 120_000,
  },
});

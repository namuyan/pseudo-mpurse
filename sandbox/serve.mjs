// 互換テストページの配信（ウォレットとは別のオリジンにするため、別のポートで動かす）。
//   1. シムをビルド:  PSEUDO_MPURSE_WALLET_ORIGIN=http://localhost:5173 npm run build -w @pseudo-mpurse/shim
//   2. ウォレット:    npm run dev -w @pseudo-mpurse/wallet            （http://localhost:5173）
//   3. このページ:    node sandbox/serve.mjs [ポート。既定 4174]     （http://localhost:4174/）
// 標準ライブラリだけで動く。localhost にだけ待ち受ける。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const FILES = {
  '/': ['./index.html', 'text/html; charset=utf-8'],
  '/pseudo-mpurse.js': ['../packages/shim/dist/pseudo-mpurse.js', 'text/javascript; charset=utf-8'],
};
const port = Number(process.argv[2] ?? 4174);

createServer(async (req, res) => {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  const entry = FILES[path === '/index.html' ? '/' : path];
  if (!entry) return void res.writeHead(404).end('not found');
  try {
    const body = await readFile(fileURLToPath(new URL(entry[0], import.meta.url)));
    res.writeHead(200, { 'content-type': entry[1], 'cache-control': 'no-store' }).end(body);
  } catch {
    res.writeHead(500).end('先に、シムをビルドしてください（このファイルの冒頭を参照）');
  }
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}/`));

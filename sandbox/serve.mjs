// 互換テストページの配信（ウォレットとは別のオリジンにするため、別のポートで動かす）。
//   1. シムをビルド:  PSEUDO_MPURSE_WALLET_ORIGIN=http://localhost:5173 npm run build -w @pseudo-mpurse/shim
//   2. ウォレット:    npm run dev -w @pseudo-mpurse/wallet            （http://localhost:5173）
//   3. このページ:    node sandbox/serve.mjs [ポート。既定 4174]     （http://localhost:4174/。診断は /diagnose）
// 標準ライブラリだけで動く。localhost にだけ待ち受ける。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const FILES = {
  '/': ['./index.html', 'text/html; charset=utf-8'],
  '/pseudo-mpurse.js': ['../packages/shim/dist/pseudo-mpurse.js', 'text/javascript; charset=utf-8'],
};
const port = Number(process.argv[2] ?? 4174);

/** 診断ページ（/diagnose）: `?shim=` でシムの読み込み位置を変える（off・head・body・defer・async）。`?src=` で別のシム（公開したもの）も試せる。 */
function diagnosePage(html, query) {
  const mode = query.get('shim') ?? 'head';
  const src = query.get('src') ?? '/pseudo-mpurse.js';
  if (!/^(\/|https:\/\/|http:\/\/localhost[:/])/u.test(src) || /["'<>\s]/u.test(src)) return html.replace('<!--SHIM_HEAD-->', '<!-- src が不正 -->');
  const tag = (attr) => `<script ${attr} src="${src}" onload="__diag.mark('shim-loaded')" onerror="__diag.mark('shim-error')"></script>`;
  const head = { head: tag(''), defer: tag('defer'), async: tag('async') }[mode] ?? '';
  const body = mode === 'body' ? tag('') : '';
  return html.replace('<!--SHIM_HEAD-->', head).replace('<!--SHIM_BODY_END-->', body);
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname;
  if (path === '/diagnose') {
    const html = await readFile(fileURLToPath(new URL('./diagnose.html', import.meta.url)), 'utf8');
    return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(diagnosePage(html, url.searchParams));
  }
  const entry = FILES[path === '/index.html' ? '/' : path];
  if (!entry) return void res.writeHead(404).end('not found');
  try {
    const body = await readFile(fileURLToPath(new URL(entry[0], import.meta.url)));
    res.writeHead(200, { 'content-type': entry[1], 'cache-control': 'no-store' }).end(body);
  } catch {
    res.writeHead(500).end('先に、シムをビルドしてください（このファイルの冒頭を参照）');
  }
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}/`));

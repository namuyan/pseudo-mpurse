// 公開用のサイトを組み立てる最後の手順: ビルドしたシムを、ウォレットの成果物の /shim/<version>/ に置く（10 章 2）。
//   PSEUDO_MPURSE_WALLET_ORIGIN=https://wallet.example npm run build:site
// シムにはウォレットのオリジンが埋め込まれる。未設定のまま公開物を作ると開発用の localhost が入るので、ここで止める。
// 公開した /shim/<version>/ は二度と上書きしない（SRI が壊れる）ので、同じ版を作り直したいときは版を上げる。
import { cp, mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));

if (!process.env.PSEUDO_MPURSE_WALLET_ORIGIN) {
  throw new Error('PSEUDO_MPURSE_WALLET_ORIGIN（ウォレットのオリジン。例: https://wallet.example）を指定してください');
}
const { version } = JSON.parse(await readFile(here('../packages/shim/package.json'), 'utf8'));
const dest = here(`../packages/wallet/dist/shim/${version}/`);
await mkdir(dest, { recursive: true });
await cp(here('../packages/shim/dist/pseudo-mpurse.js'), `${dest}pseudo-mpurse.js`);
console.log(`[site] shim ${version} -> packages/wallet/dist/shim/${version}/pseudo-mpurse.js`);

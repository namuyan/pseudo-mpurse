// 公開用のサイトを組み立てる最後の手順: シムを、ウォレットの成果物の /shim/<version>/ に置く（10 章 2）。
//   PSEUDO_MPURSE_WALLET_ORIGIN=https://monakeys.org npm run build:site
// シムにはウォレットのオリジンが埋め込まれる。未設定のまま公開物を作ると開発用の localhost が入るので、ここで止める。
//
// - 現在の版は、いまビルドしたものを置く。
// - 過去の版は、packages/shim/released/<version>/ に保管した公開済みのファイルを、そのまま置く（サイトが SRI で固定しているため）。
//   MIN_SERVED_SHIM_VERSION より古い版は置かない（配信停止）。
// - 現在の版も released/ に保管する。公開した版は二度と変えないので、本番向けのビルドが保管と違えば止める（版を上げる）。
import { cp, mkdir, readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/**
 * これより古い版のシムは配信しない。シム自体にセキュリティ上の問題があるときだけ上げる（その版を読み込むサイトは、シムが使えなくなる）。
 * 古いシムの要求を拒否して利用者に案内するだけなら、`MIN_SHIM_VERSION`（packages/protocol）を使う。
 */
const MIN_SERVED_SHIM_VERSION = '0.1.0';
/** released/ に保管するファイルを作ったオリジン。 */
const PRODUCTION_ORIGIN = 'https://monakeys.org';

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const older = (a, b) => a.localeCompare(b, 'en', { numeric: true }) < 0;

const origin = process.env.PSEUDO_MPURSE_WALLET_ORIGIN;
if (!origin) {
  throw new Error('PSEUDO_MPURSE_WALLET_ORIGIN（ウォレットのオリジン。例: https://monakeys.org）を指定してください');
}
const { version } = JSON.parse(await readFile(here('../packages/shim/package.json'), 'utf8'));
if (older(version, MIN_SERVED_SHIM_VERSION)) {
  throw new Error(`現在のシム ${version} が、配信する最低版 ${MIN_SERVED_SHIM_VERSION} より古い`);
}

const built = here('../packages/shim/dist/pseudo-mpurse.js');
const released = (v) => here(`../packages/shim/released/${v}/pseudo-mpurse.js`);
const saved = await readFile(released(version)).catch(() => {
  throw new Error(`packages/shim/released/${version}/pseudo-mpurse.js がありません（tools/README.md の copy-shim.mjs）`);
});
if (origin === PRODUCTION_ORIGIN && !saved.equals(await readFile(built))) {
  throw new Error(`ビルドしたシムが released/${version}/ と違います。公開済みの版なら、版を上げてください（tools/README.md の copy-shim.mjs）`);
}

const versions = (await readdir(here('../packages/shim/released/'))).filter((v) => v !== version && !older(v, MIN_SERVED_SHIM_VERSION));
for (const [v, source] of [...versions.map((v) => [v, released(v)]), [version, built]]) {
  const dest = here(`../packages/wallet/dist/shim/${v}/`);
  await mkdir(dest, { recursive: true });
  await cp(source, `${dest}pseudo-mpurse.js`);
  console.log(`[site] shim ${v} -> packages/wallet/dist/shim/${v}/pseudo-mpurse.js`);
}

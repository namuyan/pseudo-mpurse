// 実験用アカウントで、`buildSend`・`sendAsset` を実際の Counterblock（既定は monapablock）に通す（Phase 2 の実送金の確認）。
//
//   node tools/experiment-send.mjs balances
//   node tools/experiment-send.mjs build <送信元> <宛先> <アセット> <数量> [--memo 文字列] [--fee 101]
//   node tools/experiment-send.mjs send  <送信元> <宛先> <アセット> <数量> [--memo 文字列] [--fee 101] --yes
//
// 送信元・宛先は、アカウントの名前（A・B・C）かアドレス。送信元の鍵は、アカウントのファイルから読む。
// アカウントのファイルは、1 行に「名前 TAB アドレス TAB WIF」。**リポジトリに入れない**（`.gitignore` の
// `experiment-accounts*` で除外済み）。場所は `--accounts <パス>`、環境変数 `PSEUDO_ACCOUNTS`、
// 既定の `./experiment-accounts.tsv` の順に決める。ネットワークは `--network testnet`（既定は mainnet）。
//
// `build` は UTXO をロックしない（実際の tx の形・手数料・出力の検査の結果を見るだけ）。`send` は、実際に送る。
// 呼び出しは 3.2 秒おく（サーバーのレート制限の内側。monapablock は /api 60 回/30 秒・/v2 30 回/30 秒）。終了コード: 成功 0、失敗 1。
import { readFileSync } from 'node:fs';
import {
  Counterblock, buildSend, classifyScript, privateKeyFromWif, sendAsset,
} from '../packages/core/src/index.ts';

const ENDPOINTS = {
  mainnet: 'https://mb.monachaya.party/api', // 旧来の Counterblock（API v1）なら https://monapa.electrum-mona.org/_api
  testnet: 'https://mb-t.monachaya.party/api',
};
const PAUSE_MS = 3200;

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const yes = args.includes('--yes') && (args.splice(args.indexOf('--yes'), 1), true);
const network = flag('network', 'mainnet');
const accountsPath = flag('accounts', process.env.PSEUDO_ACCOUNTS ?? './experiment-accounts.tsv');
const memo = flag('memo', undefined);
const feeRate = Number(flag('fee', '101'));
const [command, from, to, asset, amount] = args;
if (!(network in ENDPOINTS)) throw new Error(`unknown network: ${network}`);

const accounts = readFileSync(accountsPath, 'utf8').split('\n').filter((l) => l.trim() !== '').map((line) => {
  const [name, address, wif] = line.split('\t');
  return { name, address, wif };
});
const find = (key) => accounts.find((a) => a.name === key || a.address === key) ?? { name: key, address: key };

// 呼び出しの間隔をあける fetch
let last = 0;
const slowFetch = async (url, init) => {
  const wait = last + PAUSE_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last = Date.now();
  return fetch(url, init);
};
const cb = new Counterblock(ENDPOINTS[network], slowFetch);
const show = (e) => (e instanceof Error ? e.message : JSON.stringify(e));

async function balances() {
  for (const a of accounts) {
    const info = await cb.getAddressInfo(a.address);
    console.log(`${a.name}\t${a.address}\tMONA ${info.mona_balance}（未確認 ${info.unconfirmed_mona_balance}）\tXMP ${info.xmp_balance}`);
  }
}

function params() {
  const source = find(from);
  const destination = find(to);
  if (!source.address || !destination.address || !asset || amount === undefined) throw new Error('usage: <command> <from> <to> <asset> <amount>');
  return { source, destination, p: { network, source: source.address, destination: destination.address, asset, amount, feeRate, ...(memo === undefined ? {} : { memoType: 'plain', memoValue: memo }) } };
}

async function build() {
  const { p } = params();
  const built = await buildSend(cb, p, true);
  console.log(`quantity=${built.quantity} fee=${built.fee} sat（${built.fee / 1e8} MONA）size=${built.txHex.length / 2} bytes`);
  console.log(`inputs: ${built.tx.inputs.length}`);
  for (const o of built.tx.outputs) {
    const c = classifyScript(o.script);
    console.log(`output: ${c.type}\t${o.value} sat`);
  }
  console.log('checkSendOutputs: OK（正当な tx として受け入れた）');
}

async function send() {
  const { source, p } = params();
  if (!yes) throw new Error('実際に送る。--yes を付けてください');
  if (!source.wif) throw new Error('送信元の WIF が、アカウントのファイルにありません');
  const result = await sendAsset(cb, p, privateKeyFromWif(source.wif, network));
  console.log(`sent: txid=${result.txHash} fee=${result.fee} sat`);
}

try {
  if (command === 'balances') await balances();
  else if (command === 'build') await build();
  else if (command === 'send') await send();
  else throw new Error('command: balances | build | send');
} catch (e) {
  console.error('NG:', show(e));
  process.exitCode = 1;
}

// esplora（MONA の取引の索引サーバー）の読み取り。履歴の MONA の情報源（history.ts）。表示用で、署名・検証には使わない。
// 仕様: https://github.com/Blockstream/esplora/blob/master/API.md（Mainnet: https://esplora.electrum-mona.org/api、Testnet: .../testnet/api）
//   GET <base>/address/<アドレス>/txs                      未承認（最大 50 件）+ 承認済みの新しい 25 件
//   GET <base>/address/<アドレス>/txs/chain/<last_txid>    その txid より古い承認済み 25 件（ページ番号は無く、最後に見た txid で続ける）
// 取引ごとに `status.confirmed`・`status.block_height`・`status.block_time`・`vin[].prevout.scriptpubkey_address`・`vout[].scriptpubkey_address`・
// `vout[].value`（satoshi の整数）が付く。未承認は `status.confirmed: false`（高さ・時刻は null）。アドレスを持たない出力（OP_RETURN・マルチシグ）はデータ。
// サーバーの応答は信用しない。形が違えば `EsploraError`（呼び出し側が、別の経路に切り替えるかを利用者に確かめる）。
// 実測（2026-11-24）: Mainnet・Testnet とも CORS `*`。OP_RETURN は `scriptpubkey_type: "op_return"`（アドレス無し）。

/** `fetch` の最小の型（core は DOM の型に依存しない）。テストでは差し替える。 */
export type EsploraFetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export class EsploraError extends Error {
  constructor(message: string) {
    super(`esplora: ${message}`);
    this.name = 'EsploraError';
  }
}

export interface EsploraOutput {
  /** データの出力（OP_RETURN・マルチシグ）は空。 */
  readonly addresses: readonly string[];
  readonly sat: bigint;
}

export interface EsploraTx {
  readonly txid: string;
  /** 承認済みのブロックの時刻（UNIX 秒）。未承認は null。 */
  readonly time: number | null;
  /** 承認済みのブロックの高さ。未承認は null。 */
  readonly height: number | null;
  readonly pending: boolean;
  /** 入力ごとの、元の出力のアドレス（コインベースなどは空）。 */
  readonly inputs: readonly (readonly string[])[];
  readonly outputs: readonly EsploraOutput[];
  /** データの出力（OP_RETURN・マルチシグ）を持つ（MP・DAM など）。 */
  readonly hasData: boolean;
}

/** 承認済みの取引が 1 ページに入る件数（esplora の仕様）。これより少なければ、最後のページ。 */
export const ESPLORA_PAGE = 25;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => Object.prototype.toString.call(v) === '[object Object]';
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const TXID = /^[0-9a-f]{64}$/u;
const isSat = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function parseTx(v: unknown): EsploraTx {
  if (!isObject(v) || typeof v['txid'] !== 'string' || !TXID.test(v['txid']) || !isObject(v['status'])) throw new EsploraError('invalid tx');
  const status = v['status'];
  const height = status['block_height'];
  const blockTime = status['block_time'];
  // 承認済みと言い、ブロックの高さと時刻があるものだけを承認済みとする（広めに未承認と判定する）
  const pending = status['confirmed'] !== true || typeof height !== 'number' || height <= 0 || typeof blockTime !== 'number';
  let hasData = false;
  const outputs: EsploraOutput[] = [];
  for (const o of asArray(v['vout'])) {
    if (!isObject(o) || !isSat(o['value'])) throw new EsploraError('invalid vout');
    const address = o['scriptpubkey_address'];
    if (typeof address === 'string') outputs.push({ addresses: [address], sat: BigInt(o['value']) });
    else if (o['scriptpubkey_type'] === 'op_return' || o['scriptpubkey_type'] === 'multisig' || o['value'] === 0) hasData = true;
    // 額のある、アドレスの無い出力（p2pk など）は、アドレスの履歴には出さない
  }
  const inputs = asArray(v['vin']).map((i) => {
    const prevout = isObject(i) && isObject(i['prevout']) ? i['prevout'] : {};
    return typeof prevout['scriptpubkey_address'] === 'string' ? [prevout['scriptpubkey_address']] : [];
  });
  return { txid: v['txid'], time: pending ? null : (blockTime as number), height: pending ? null : (height as number), pending, inputs, outputs, hasData };
}

export class Esplora {
  readonly base: string;
  private readonly fetchFn: EsploraFetch;

  constructor(base: string, fetchFn?: EsploraFetch) {
    this.base = base.replace(/\/+$/u, '');
    this.fetchFn = fetchFn ?? ((globalThis as { fetch?: EsploraFetch }).fetch as EsploraFetch);
    if (!this.fetchFn) throw new Error('esplora: fetch is not available');
  }

  private async get(path: string): Promise<EsploraTx[]> {
    let json: unknown;
    try {
      const response = await this.fetchFn(`${this.base}${path}`);
      if (!response.ok) throw new EsploraError(`http ${response.status}`);
      json = await response.json();
    } catch (e) {
      throw e instanceof EsploraError ? e : new EsploraError('unreachable');
    }
    if (!Array.isArray(json)) throw new EsploraError('invalid response');
    return json.map(parseTx);
  }

  /**
   * アドレスの取引（新しい順。未承認が先頭）。承認済みは最大 `limit` 件（25 件ずつ、足りなければ続きを取る）。
   * 未承認は、ページの先頭に付く（最大 50 件）ので、その分だけ多くなる。
   */
  async addressTxs(address: string, limit: number): Promise<EsploraTx[]> {
    const path = `/address/${encodeURIComponent(address)}/txs`;
    let page = await this.get(path);
    const out = [...page];
    let confirmed = page.filter((t) => !t.pending);
    let total = confirmed.length;
    while (confirmed.length === ESPLORA_PAGE && total < limit) {
      page = await this.get(`${path}/chain/${confirmed[confirmed.length - 1]!.txid}`);
      confirmed = page.filter((t) => !t.pending);
      if (confirmed.length !== page.length) throw new EsploraError('unexpected pending tx'); // /chain は承認済みだけ
      out.push(...page);
      total += page.length;
    }
    return out;
  }
}

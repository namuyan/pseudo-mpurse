// Blockbook（MONA の取引の索引サーバー）の読み取り。履歴の MONA の情報源（history.ts）。表示用で、署名・検証には使わない。
//   GET <base>/address/<アドレス>?details=txs&pageSize=N&page=P
// 取引ごとに `blockTime`・`blockHeight`・`confirmations`・`vin[].addresses`・`vout[].addresses`・`value`（satoshi の文字列）が付く。
// 未承認は `confirmations` が 0（`blockHeight` は -1 か無い）。出力の `isAddress: false` は OP_RETURN・マルチシグ（データ）。
// サーバーの応答は信用しない。形が違えば `BlockbookError`（呼び出し側が、別の経路に切り替えるかを利用者に確かめる）。
// 実測（2026-11-23）: Mainnet v0.5.0・Testnet v0.4.0 とも、CORS `*`、取引の一覧のキーは `transactions`（`txs` は件数）。

/** `fetch` の最小の型（core は DOM の型に依存しない）。テストでは差し替える。 */
export type BlockbookFetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export class BlockbookError extends Error {
  constructor(message: string) {
    super(`blockbook: ${message}`);
    this.name = 'BlockbookError';
  }
}

export interface BlockbookOutput {
  /** データの出力（OP_RETURN・マルチシグ）は空。 */
  readonly addresses: readonly string[];
  readonly sat: bigint;
}

export interface BlockbookTx {
  readonly txid: string;
  /** 承認済みのブロックの時刻（UNIX 秒）。未承認は null。 */
  readonly time: number | null;
  /** 承認済みのブロックの高さ。未承認は null。 */
  readonly height: number | null;
  readonly pending: boolean;
  /** 入力ごとの、元の出力のアドレス（コインベースなどは空）。 */
  readonly inputs: readonly (readonly string[])[];
  readonly outputs: readonly BlockbookOutput[];
  /** データの出力（OP_RETURN・マルチシグ）を持つ（MP・DAM など）。 */
  readonly hasData: boolean;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => Object.prototype.toString.call(v) === '[object Object]';
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const TXID = /^[0-9a-f]{64}$/u;
const SAT = /^\d{1,18}$/u;
const strings = (v: unknown): string[] => asArray(v).filter((a): a is string => typeof a === 'string');

function parseTx(v: unknown): BlockbookTx {
  if (!isObject(v) || typeof v['txid'] !== 'string' || !TXID.test(v['txid'])) throw new BlockbookError('invalid tx');
  const confirmations = v['confirmations'];
  const height = v['blockHeight'];
  if (typeof confirmations !== 'number') throw new BlockbookError('invalid confirmations');
  // 承認数が 1 以上で、ブロックの高さがあるものだけを承認済みとする（広めに未承認と判定する）
  const pending = confirmations <= 0 || typeof height !== 'number' || height <= 0;
  const blockTime = v['blockTime'];
  if (!pending && typeof blockTime !== 'number') throw new BlockbookError('invalid blockTime');
  let hasData = false;
  const outputs: BlockbookOutput[] = [];
  for (const o of asArray(v['vout'])) {
    if (!isObject(o) || typeof o['value'] !== 'string' || !SAT.test(o['value'])) throw new BlockbookError('invalid vout');
    if (o['isAddress'] === true) outputs.push({ addresses: strings(o['addresses']).slice(0, 1), sat: BigInt(o['value']) });
    else hasData = true;
  }
  const inputs = asArray(v['vin']).map((i) => (isObject(i) && i['isAddress'] === true ? strings(i['addresses']).slice(0, 1) : []));
  return { txid: v['txid'], time: pending ? null : (blockTime as number), height: pending ? null : (height as number), pending, inputs, outputs, hasData };
}

export class Blockbook {
  readonly base: string;
  private readonly fetchFn: BlockbookFetch;

  constructor(base: string, fetchFn?: BlockbookFetch) {
    this.base = base.replace(/\/+$/u, '');
    this.fetchFn = fetchFn ?? ((globalThis as { fetch?: BlockbookFetch }).fetch as BlockbookFetch);
    if (!this.fetchFn) throw new Error('blockbook: fetch is not available');
  }

  /** アドレスの取引（新しい順。未承認が先頭）。最大 `pageSize` 件。`totalPages`: 全ページ数。 */
  async addressTxs(address: string, pageSize: number, page = 1): Promise<{ txs: BlockbookTx[]; totalPages: number }> {
    const url = `${this.base}/address/${encodeURIComponent(address)}?details=txs&pageSize=${pageSize}&page=${page}`;
    let json: unknown;
    try {
      const response = await this.fetchFn(url);
      if (!response.ok) throw new BlockbookError(`http ${response.status}`);
      json = await response.json();
    } catch (e) {
      throw e instanceof BlockbookError ? e : new BlockbookError('unreachable');
    }
    if (!isObject(json)) throw new BlockbookError('invalid response');
    const list = json['transactions']; // 取引が無いアドレスでは、キー自体が無い
    if (list !== undefined && !Array.isArray(list)) throw new BlockbookError('invalid transactions');
    const totalPages = typeof json['totalPages'] === 'number' ? json['totalPages'] : 1;
    return { txs: asArray(list).map(parseTx), totalPages };
  }
}

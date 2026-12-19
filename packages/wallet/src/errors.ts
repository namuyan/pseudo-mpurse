// エラーの整形（05 章「`sendAsset` で実際に返る counterblock のエラー」）。**ウォレット自身の画面の表示だけ**に使う。
// サイトへ reject する値は、参照実装との互換のため、整形せずそのまま返す。
//
// 入力は、`Error`（core・サービス層のもの）、`{ error: '…' }`（API v2 のエラーもこの形）、JSON-RPC の応答（`error.data.message` の中に JSON 文字列）、
// 文字列のいずれか。出力は、翻訳のキーとパラメータ（文言は i18n）。読めなければ `error.unknown` に生の文字列を渡す。

import { isLedgerStopped } from '@pseudo-mpurse/core';

export interface ErrorText {
  readonly key: string;
  readonly params?: Readonly<Record<string, string>>;
}

const unknown = (raw: string): ErrorText => ({ key: 'error.unknown', params: { message: raw } });

/** `Error` の文言（`<領域>: <理由>`）から、キーを引く。 */
const KNOWN: readonly (readonly [RegExp, string])[] = [
  [/^unlock: locked$/u, 'error.locked'],
  [/^vault: decryption failed$/u, 'error.wrongPassword'],
  [/^vault: (invalid file|password does not meet)/u, 'error.invalidVaultFile'],
  [/^gate: /u, 'error.gateDenied'],
  [/^sendAsset: invalid (source|destination) address$/u, 'error.invalidAddress'],
  [/^sendAsset: taproot is not active$/u, 'error.taprootInactive'],
  [/^sendAsset: taproot destination supports MONA only$/u, 'error.taprootMonaOnly'],
  [/^sweep: taproot destination is not supported$/u, 'error.taprootSweep'],
  [/^sendAsset: invalid amount$/u, 'error.invalidAmount'],
  [/^sendAsset: invalid (hex )?memo/u, 'error.invalidMemo'],
  [/^sendAsset: invalid fee rate$/u, 'error.invalidFee'],
  [/^sendAsset: unexpected /u, 'error.suspiciousTx'],
  [/^sendAsset: (could not sign|the key does not match|txid mismatch|rejected|pays others|not a Monaparty transaction)/u, 'error.suspiciousTx'],
  [/^sendAsset: insufficient asset balance$/u, 'error.insufficientFunds'],
  // 前の出力の元の取引が、txid と合わない・読めない（サーバーが中身を偽った）
  [/^raw: (previous transaction mismatch|invalid previous transaction|previous output not found|unexpected previous transactions|previous transaction not found)$/u, 'error.suspiciousTx'],
  [/^transfer: invalid format$/u, 'error.transferFormat'],
  [/^transfer: decryption failed$/u, 'error.transferDecrypt'],
  [/^transfer: expired$/u, 'error.transferExpired'],
  [/^transfer: no request$/u, 'error.transferNoRequest'],
  [/^transfer: code mismatch$/u, 'error.transferMismatch'],
  [/^transfer: closed$/u, 'error.transferClosed'],
  [/^transfer: address mismatch$/u, 'error.transferFormat'],
  [/^wallet: a vault already exists$/u, 'error.vaultExists'],
  [/^wallet: network mismatch$/u, 'error.networkMismatch'],
  [/^wallet: a different vault already exists$/u, 'error.differentVault'],
  [/^accounts: already exists$/u, 'error.accountExists'],
  [/^accounts: segwit accounts need a BIP39 seed$/u, 'error.segwitNeedsBip39'],
  [/^accounts: invalid name$/u, 'error.invalidName'],
  [/^accounts: cannot remove a derived account$/u, 'error.cannotRemove'],
];

/** サーバーのエラー理由の文字列（v1 の `create_send`・v2 の compose・`broadcast_tx`・API の判定）。 */
function fromReason(reason: string): ErrorText | null {
  const mona = /Insufficient MONA[\s\S]*?Need approximately ([0-9.]+) MONA/iu.exec(reason);
  if (mona) return { key: 'error.insufficientMona', params: { value: mona[1] ?? '' } };
  // v2 の compose: アセットの不足は「insufficient funds」、MONA の不足は「Insufficient funds for the target amount」、MONA が無ければ「No UTXOs found」
  if (/insufficient funds|No UTXOs found/iu.test(reason)) return { key: 'error.insufficientFunds' };
  if (/^(Not a Counterblock API|No Counterparty API)$/u.test(reason)) return { key: 'error.apiUnsupported' };
  if (reason === 'API network mismatch') return { key: 'error.apiNetworkMismatch' };
  if (/txn-mempool-conflict/u.test(reason)) return { key: 'error.mempoolConflict' };
  return null;
}

/** `error.data.message` は、JSON 文字列（`{"message": "…", "code": …}`）か、ただの文字列。 */
function reasonOf(dataMessage: string): string {
  try {
    const inner: unknown = JSON.parse(dataMessage);
    if (inner !== null && typeof inner === 'object' && typeof (inner as { message?: unknown }).message === 'string') {
      return (inner as { message: string }).message;
    }
  } catch {
    // JSON でなければ、そのまま使う
  }
  return dataMessage;
}

export function describeError(e: unknown): ErrorText {
  if (isLedgerStopped(e)) return { key: 'error.ledgerStopped' };
  if (e instanceof Error) {
    const hit = KNOWN.find(([re]) => re.test(e.message));
    return hit ? { key: hit[1] } : unknown(e.message);
  }
  if (typeof e === 'string') return e === 'api dead' ? { key: 'error.apiDead' } : unknown(e);
  if (e !== null && typeof e === 'object') {
    const o = e as { error?: unknown };
    if (o.error === 'api dead') return { key: 'error.apiDead' };
    if (o.error === 'Unexpected response') return { key: 'error.badResponse' };
    const err = o.error as { message?: unknown; data?: { message?: unknown } } | null | undefined;
    if (err && typeof err === 'object') {
      const data = err.data?.message;
      if (typeof data === 'string') {
        return fromReason(data) ?? fromReason(reasonOf(data)) ?? unknown(reasonOf(data));
      }
      if (typeof err.message === 'string') return fromReason(err.message) ?? unknown(err.message);
    }
    if (typeof o.error === 'string') return fromReason(o.error) ?? unknown(o.error);
  }
  return unknown(String(e));
}

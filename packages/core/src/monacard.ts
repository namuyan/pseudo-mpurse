// モナカードの判定。モナカードは、アセットの説明（`description`）が JSON で、`monacard.cid` に画像の IPFS CID を持つ。
//   例: {"monacard":{"name":"…","owner":"…","desc":"…","tag":"…","cid":"bafy…","ver":"2"}}
// 実 API（Mainnet）の説明で確かめた形。説明は発行者が自由に書けるので信用せず、CID の形だけを検査して返す
// （URL のパスに入れても、区切りや `..` が混ざらない形に限る）。

/** CID（v0: `Qm` + Base58 の 44 文字、v1: `b` + 小文字 Base32）。 */
const CID = /^(?:Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,120})$/u;

export const isCid = (v: unknown): v is string => typeof v === 'string' && CID.test(v);

/** アセットの説明の `monacard` の部分（モナカードでなければ null）。 */
function monacardOf(description: unknown): Record<string, unknown> | null {
  if (typeof description !== 'string' || !description.startsWith('{')) return null;
  try {
    const parsed: unknown = JSON.parse(description);
    if (parsed === null || typeof parsed !== 'object') return null;
    const card = (parsed as { monacard?: unknown }).monacard;
    return card !== null && typeof card === 'object' ? (card as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** アセットの説明からモナカードの画像の CID を取り出す。モナカードでない・形が違うときは null。 */
export function monacardCid(description: unknown): string | null {
  const cid = monacardOf(description)?.['cid'];
  return isCid(cid) ? cid : null;
}

/** アセットの説明からモナカードの名前（`monacard.name`）を取り出す。無い・文字列でないときは null。発行者が自由に書けるので、表示の前に整えること。 */
export function monacardName(description: unknown): string | null {
  const name = monacardOf(description)?.['name'];
  return typeof name === 'string' && name !== '' ? name : null;
}

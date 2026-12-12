// 画面の判断ロジック（純関数）。描画から切り離して、Node の `node --test` で試験する。

import { checkPassword, decodeAddress, monacardName, SATOSHI, toBigInt, toDecimal, type NetworkName, type PasswordProblem } from '@pseudo-mpurse/core';
import type { MessageKey } from './i18n.ts';
import { isAssetName } from './invoice.ts';

// ---- シードフレーズの控えの確認（08 章 1「バックアップ確認」）

/** 0〜n-1 から、重ならない `count` 個の位置を選ぶ（昇順）。`random(max)` は 0〜max-1 の整数。 */
export function pickPositions(n: number, count: number, random: (max: number) => number): number[] {
  if (!Number.isInteger(n) || n < count || count < 1) throw new Error('ui: invalid positions');
  const pool = Array.from({ length: n }, (_, i) => i);
  const picked: number[] = [];
  for (let i = 0; i < count; i++) picked.push(pool.splice(random(pool.length), 1)[0]!);
  return picked.sort((a, b) => a - b);
}

// ---- シードフレーズの入力（候補から選ぶ）

/** 候補を出す入力の最小の文字数と、候補の最大数。 */
export const MIN_CANDIDATE_CHARS = 2;
export const MAX_CANDIDATES = 6;

const fold = (s: string): string => s.normalize('NFKD').trim().toLowerCase();

/**
 * 入力から、単語表の候補を返す。2 文字以上で、前方一致が 6 つ以下のときだけ（多いときは空。もっと入力させる）。
 * 入力が単語表の語と完全に一致するときは、その語を先頭に置き、多くても候補を出す（短い語が他の語の前半になっていることがある）。
 */
export function wordCandidates(list: readonly string[], input: string): string[] {
  const q = fold(input);
  if ([...q].length < MIN_CANDIDATE_CHARS) return [];
  const hits = list.filter((w) => fold(w).startsWith(q));
  const exact = hits.filter((w) => fold(w) === q);
  if (exact.length > 0) return [...exact, ...hits.filter((w) => !exact.includes(w))].slice(0, MAX_CANDIDATES);
  return hits.length <= MAX_CANDIDATES ? hits : [];
}

/** 入力した 1 語を、単語表の語に決める: 完全一致、または（2 文字以上で）単語表の中で前方一致が 1 つだけのとき。決められなければ null。 */
export function resolveWord(list: readonly string[], token: string): string | null {
  const q = fold(token);
  if ([...q].length < MIN_CANDIDATE_CHARS) return null;
  const exact = list.find((w) => fold(w) === q);
  if (exact !== undefined) return exact;
  const hits = list.filter((w) => fold(w).startsWith(q));
  return hits.length === 1 ? hits[0]! : null;
}

/**
 * 空白（半角・全角・改行）で区切って入力されたテキストから、先頭の語を順に取り出す（空白区切りの入力・貼り付け用）。
 * 区切りで終わっていない最後の語は、まだ入力の途中なので取り出さない。決められない語（打ち間違い）に当たったら、そこで止めて
 * `rest` に残す。取り出すのは `limit` 語まで。
 */
export function takeWords(list: readonly string[], text: string, limit: number): { words: string[]; rest: string } {
  const tokens = text.split(/[\s\u3000]+/);
  const incomplete = tokens.pop() ?? ''; // 区切りで終わっていれば ''
  const words: string[] = [];
  let i = 0;
  for (; i < tokens.length && words.length < limit; i++) {
    const token = tokens[i]!;
    if (token === '') continue; // 先頭の空白
    const w = resolveWord(list, token);
    if (w === null) break;
    words.push(w);
  }
  const rest = [...tokens.slice(i), incomplete].filter((x) => x !== '').join(' ');
  return { words, rest };
}

export type PhraseState = 'empty' | 'incomplete' | 'valid' | 'invalid';

/** シードフレーズの語数。BIP39 は 12〜24 語の 3 語刻み、Electrum1 は 12 語だけ。 */
const PHRASE_SIZES = { Bip39: [12, 15, 18, 21, 24], Electrum1: [12] } as const;

export const maxPhraseWords = (version: 'Bip39' | 'Electrum1'): number => PHRASE_SIZES[version].at(-1)!;

/**
 * 登録した語の状態。必要な語数に達していて、`valid` が真なら valid、偽なら invalid（チェックサムが合わない）。
 * 語数がまだ足りなければ incomplete（BIP39 の 12 語で合わないときは、続きがある可能性があるので invalid とする。全除去を出す）。
 */
export function phraseState(count: number, version: 'Bip39' | 'Electrum1', isValid: () => boolean): PhraseState {
  if (count === 0) return 'empty';
  if (!(PHRASE_SIZES[version] as readonly number[]).includes(count)) return 'incomplete';
  return isValid() ? 'valid' : 'invalid';
}

/**
 * まとめて入力されたシードフレーズ（空白・改行区切り）を読む。語の決め方は `resolveWord`。`count` は入力された語数、
 * `words` は決まった語、`unknown` は単語表の語に決められない入力（打ち間違いの可能性。`position` は 1 から数える）。
 */
export function readPhrase(list: readonly string[], text: string): { count: number; words: string[]; unknown: { position: number; token: string }[] } {
  const tokens = text.split(/[\s\u3000]+/).filter((x) => x !== '');
  const words: string[] = [];
  const unknown: { position: number; token: string }[] = [];
  tokens.forEach((token, i) => {
    const w = resolveWord(list, token);
    if (w === null) unknown.push({ position: i + 1, token });
    else words.push(w);
  });
  return { count: tokens.length, words, unknown };
}

/** 打ち間違いを指摘し始める語数（シードフレーズの最小の語数）。 */
export const MIN_PHRASE_WORDS = 12;

/** 入力した単語が合っているか（大文字小文字・前後の空白・合成の違いを無視する）。 */
export const wordMatches = (expected: string, input: string): boolean =>
  expected.normalize('NFKD').toLowerCase() === input.normalize('NFKD').trim().toLowerCase();

/**
 * シードフレーズの QR（書き出しの QR は、語を半角空白でつないだ文字列）から語を取り出す。選んだ種類・言語の単語表にない語が
 * 1 つでもあれば、または語数が上限を超えるときは null（別の種類・言語の QR、または別の QR コード）。
 */
export function parseSeedQr(list: readonly string[], text: string, max: number): string[] | null {
  const { words, rest } = takeWords(list, `${text} `, max);
  return words.length > 0 && rest === '' ? words : null;
}

/** WIF の QR（書き出しの QR は WIF そのもの）。空白のない 20〜100 文字だけを受け付ける（WIF として正しいかは、復元の処理が確かめる）。 */
export function parseWifQr(text: string): string | null {
  const t = text.trim();
  return /^\S{20,100}$/u.test(t) ? t : null;
}

// ---- パスワード

export interface PasswordState {
  readonly ok: boolean;
  readonly problems: readonly PasswordProblem[];
  /** 確認入力が空でなく、一致しない。 */
  readonly mismatch: boolean;
}

export function passwordState(password: string, confirm: string): PasswordState {
  const c = checkPassword(password);
  const mismatch = confirm !== '' && confirm !== password;
  return { ok: c.ok && confirm === password, problems: c.problems, mismatch };
}

// ---- 金額・アドレスの表示

/**
 * アドレスを、先頭 6 文字・中間・末尾 6 文字に分ける（先頭と末尾を強調表示する。08 章 4）。短いときは中間が空。
 * segwit・Taproot（bech32・bech32m）のアドレスは、どれも同じ `mona1q`・`mona1p`（testnet は `tmona1…`）で始まり、照合の役に立たないので、それを `prefix`
 * （強調しない）に分け、その後ろの 6 文字を先頭とする。
 */
export function splitAddress(address: string): { prefix: string; head: string; middle: string; tail: string } {
  const m = /^(t?mona1[qp])/iu.exec(address);
  const type = decodeAddress(address)?.type;
  const prefix = m && (type === 'p2wpkh' || type === 'p2tr') ? m[1]! : '';
  const rest = address.slice(prefix.length);
  if (rest.length <= 12) return { prefix, head: rest, middle: '', tail: '' };
  return { prefix, head: rest.slice(0, 6), middle: rest.slice(6, -6), tail: rest.slice(-6) };
}

/** MONA の数量（文字列・数値）を satoshi（BigInt）にする。数でない・負・小数 9 桁以上は null。0 は 0n。 */
export function monaToSat(value: unknown): bigint | null {
  const d = toDecimal(value);
  if (d === null) return null;
  const sat = toBigInt({ n: d.n * BigInt(SATOSHI), scale: d.scale });
  return sat !== null && sat >= 0n ? sat : null;
}

/** satoshi を「整数部.8 桁」の文字列にする。 */
export function satToMona(sat: bigint): string {
  const neg = sat < 0n;
  const abs = neg ? -sat : sat;
  const s = BigInt(SATOSHI);
  return `${neg ? '-' : ''}${abs / s}.${String(abs % s).padStart(8, '0')}`;
}

/** 送金後に残る MONA（残高 - 手数料 - 送る MONA）。計算できない・足りないときは null。 */
export function remainingMona(balance: unknown, feeSat: number, sentMona: unknown): string | null {
  const b = monaToSat(balance);
  const sent = sentMona === 0 ? 0n : monaToSat(sentMona);
  if (b === null || sent === null || !Number.isSafeInteger(feeSat) || feeSat < 0) return null;
  const rest = b - BigInt(feeSat) - sent;
  return rest < 0n ? null : satToMona(rest);
}

// ---- 送金フォーム

export type MemoType = 'no' | 'hex' | 'plain';

export interface SendForm {
  readonly to: string;
  readonly asset: string;
  readonly amount: string;
  readonly memoType: MemoType;
  readonly memoValue: string;
  readonly feeRate: string;
}

/** 入力の誤り（無ければ null）。細かい検査（数量の桁・サーバーの残高）は、`sendAsset` とサーバーが行う。 */
export function sendFormProblem(form: SendForm, network: NetworkName): MessageKey | null {
  const to = decodeAddress(form.to.trim());
  if (!to || to.network !== network) return 'error.invalidAddress';
  if (form.asset.trim() === '') return 'error.noAsset';
  if (to.type === 'p2tr' && form.asset.trim() !== 'MONA') return 'error.taprootMonaOnly'; // 有効化の確認は送金の確認のとき（高さが要る）
  const amount = toDecimal(form.amount);
  if (amount === null || amount.n <= 0n) return 'error.invalidAmount';
  if (form.memoType === 'hex' && !/^(?:[0-9a-fA-F]{2})*$/u.test(form.memoValue)) return 'error.invalidMemo';
  const fee = toDecimal(form.feeRate);
  if (fee === null || fee.n <= 0n) return 'error.invalidFee';
  return null;
}

export interface AssetBalance {
  readonly asset: string;
  readonly quantity: string;
  /** サブアセットの表示名（`NAME.SPACE`。通常のアセットは省く）。 */
  readonly longname?: string;
  /** アセットの説明から作った短い 1 行（アプリだけで表示。`assetNote`）。 */
  readonly note?: string;
}

/** 画面に出すアセットの名前。サブアセットは表示名（`NAME.SPACE`）、それ以外はアセット名のまま。 */
export const assetLabel = (asset: string, longname?: string): string => (longname !== undefined && longname !== '' ? longname : asset);

/**
 * アセットの説明から、表示名の下に出す短い 1 行を作る。モナカードは `monacard.name`、ほかの JSON は出さない、普通の文は先頭の 1 行。
 * 説明は発行者が自由に書けるので、制御文字・書式文字を除き、空白を詰め、`max` 文字（コードポイント）で切る。
 */
export function assetNote(description: unknown, max = 15): string {
  const text = monacardName(description) ?? (typeof description === 'string' && !/^\s*[{[]/u.test(description) ? description : '');
  const clean = (text.split(/\r?\n/u)[0] ?? '').replace(/\s+/gu, ' ').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim();
  const chars = [...clean];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : clean;
}

const isZeroQuantity = (q: string): boolean => /^0*\.?0*$/u.test(q.trim());

/** 送れるアセットの一覧。XMP を先頭に置き（残高があるとき）、数量が 0 のものと MONA は除く。同じ名前は 1 つにする。 */
export function assetList(xmp: string, assets: readonly AssetBalance[]): AssetBalance[] {
  const out: AssetBalance[] = [];
  const seen = new Set<string>();
  const add = (a: AssetBalance): void => {
    if (a.asset === 'MONA' || seen.has(a.asset) || isZeroQuantity(a.quantity)) return;
    seen.add(a.asset);
    out.push(a);
  };
  const listed = assets.find((a) => a.asset === 'XMP');
  add(listed ?? { asset: 'XMP', quantity: xmp });
  for (const a of assets) add(a);
  return out;
}

/** 送金のアセットを、一覧（select）から選ばせる上限。これより多いときは、検索で絞り込ませる。 */
export const ASSET_SELECT_MAX = 50;
/** 検索で候補を出し始める文字数。 */
export const ASSET_SEARCH_MIN = 2;

/** 検索のための正規化（全角・半角の違いを揃え、大文字小文字を区別しない）。 */
const searchKey = (text: string): string => text.normalize('NFKC').toLowerCase();

/**
 * アセットの検索。表示名（サブアセットは `NAME.SPACE`）かアセット名の、**どこか一部**に入力が含まれるものを返す（先頭一致ではない。うろ覚えでも探せるように）。
 * 入力が `ASSET_SEARCH_MIN` 文字（前後の空白を除く）に満たなければ、空。
 */
export function searchAssets(assets: readonly AssetBalance[], query: string): AssetBalance[] {
  const q = searchKey(query.trim());
  if ([...q].length < ASSET_SEARCH_MIN) return [];
  return assets.filter((a) => searchKey(assetLabel(a.asset, a.longname)).includes(q) || searchKey(a.asset).includes(q));
}

/** 手数料率の既定（watoshi/byte。05 章）。 */
export const DEFAULT_FEE_RATE = '101';

// ---- 貼り付け・クリップボード

/** 貼り付けた文字列から、空白・改行を取り除く（Base58 の 1 本の文字列。折り返し・前後の空白を許す）。 */
export const cleanPasted = (text: string): string => text.replace(/\s+/gu, '');

/** 秘密鍵・シードを含みうる入力は、ログや URL に出さない（hash には画面名だけ。routes.ts）。ここでは文字列の長さの上限だけ確かめる。 */
export const MAX_PASTE_LENGTH = 1 << 16;

// ---- サイトからの要求の表示

/** 数量（number）を、指数表記を使わない小数の文字列にする（最大 8 桁。使えない値は空）。 */
export function amountText(n: number): string {
  if (!Number.isFinite(n) || n <= 0 || n >= 1e15) return '';
  return n.toFixed(8).replace(/\.?0+$/u, '');
}

/**
 * サイトが指定した文字列を表示するときに、見えない文字・制御文字・向きを変える文字を `\u{XXXX}` の形で見えるようにする
 * （署名するメッセージの偽装を防ぐ。改行だけはそのまま）。
 */
export function escapeInvisible(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => (c === '\n' ? c : `\\u{${c.codePointAt(0)!.toString(16).toUpperCase()}}`));
}

// ---- 送金先の QR（BIP21）

export interface Payment {
  readonly address: string;
  /** 数量（表示単位。`asset` があればその数量、無ければ MONA）。無い・不正なときは省く。 */
  readonly amount?: string;
  /** 請求書のアセット（`asset=`。`MONA` は Mona）。無いときは省く。 */
  readonly asset?: string;
}

const AMOUNT = /^(?:\d+(?:\.\d{1,8})?|\.\d{1,8})$/u;

/**
 * 読み取った QR の文字列を、送金先（と数量）にする。使えなければ null。
 * 受け付ける形: `M…`（アドレスだけ）と、BIP21 の `monacoin:<アドレス>?amount=<MONA>`（`amount` などの属性は任意。大文字小文字は区別しない）。
 * アドレスは選択中のネットワークのものだけ。`req-` で始まる属性は、知らないので拒否する（BIP21）。
 * `amount` が不正なら、アドレスだけを使う（利用者は送信の前に確認する）。
 * 請求書（`invoice.ts`）の `asset=<アセット>` も読む。アセット名の形が不正なら、数量の単位を取り違えないよう全体を拒否する（null）。
 */
export function parsePayment(text: string, network: NetworkName): Payment | null {
  const t = text.trim();
  if (t === '' || t.length > 500) return null;
  const m = /^monacoin:([^?#]*)(?:\?([^#]*))?$/iu.exec(t);
  let address = m ? (m[1] ?? '') : t;
  const decoded = decodeAddress(address);
  if (!decoded || decoded.network !== network) return null;
  if (decoded.type === 'p2wpkh' || decoded.type === 'p2tr') address = address.toLowerCase(); // QR では大文字の bech32 もある。表示と送金は小文字で
  if (!m || m[2] === undefined) return { address };
  const params = new URLSearchParams(m[2]);
  for (const key of params.keys()) if (key.toLowerCase().startsWith('req-')) return null;
  const rawAsset = params.get('asset');
  let asset: string | undefined;
  if (rawAsset !== null) {
    if (rawAsset.toUpperCase() === 'MONA') asset = 'MONA';
    else if (isAssetName(rawAsset)) asset = rawAsset;
    else return null;
  }
  const amount = params.get('amount');
  const d = amount !== null && AMOUNT.test(amount) ? toDecimal(amount) : null;
  return { address, ...(d !== null && d.n > 0n ? { amount: amount! } : {}), ...(asset !== undefined ? { asset } : {}) };
}

/** 請求書のアセット（`Payment.asset`）を、送金に使うアセット名にする（`MONA`、または持っているアセットの名前。サブアセットは長い名前でも探す）。持っていなければ null。 */
export function paymentAsset(asset: string, assets: readonly AssetBalance[]): string | null {
  if (asset === 'MONA') return 'MONA';
  return assets.find((a) => a.asset === asset || a.longname === asset)?.asset ?? null;
}

// ---- 履歴の表示

/** 履歴の時刻（UNIX 秒）の表示。ブラウザの地域の形式。未承認（null）は空。 */
export function historyTime(time: number | null, lang: string): string {
  if (time === null) return '';
  return new Date(time * 1000).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
}

/** バイト数を、小数点第 3 桁までの k（キロ）・M（メガ）・G（ギガ）で表す（1024 進。例: `12.345 k`、`1.500 M`）。 */
export function formatBytes(bytes: number): string {
  const n = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  const [value, unit] = n >= 1024 ** 3 ? [n / 1024 ** 3, 'G'] : n >= 1024 ** 2 ? [n / 1024 ** 2, 'M'] : [n / 1024, 'k'];
  return `${value.toFixed(3)} ${unit}`;
}

/**
 * 残りの時間（分）の目安: ここまでの 1 件あたりの時間 × 残りの件数。1 分未満は 1 分。
 * まだ 1 件も終わっていない・すべて終わったときは null（出さない）。
 */
export function remainingMinutes(elapsedMs: number, done: number, total: number): number | null {
  if (done <= 0 || done >= total || !(elapsedMs >= 0)) return null;
  return Math.max(1, Math.ceil(((elapsedMs / done) * (total - done)) / 60_000));
}

/** 数量の表示から、末尾の 0 を落とす（`0.10000000` → `0.1`、`5.00000000` → `5`、`7` はそのまま）。 */
export function trimAmount(amount: string): string {
  return amount.includes('.') ? amount.replace(/\.?0+$/u, '') : amount;
}

/** 残高の読み込みがこの時間（ミリ秒）たっても終わらなければ、Counterblock の API がオフラインと見なして設定画面で知らせる（1〜3 分の中間）。 */
export const API_OFFLINE_AFTER_MS = 120_000;

/**
 * 引っ越しの手数料の目安（satoshi。多めに見積もる）: MP の取引ごとに 600 バイト分 + データの出力 2,000 sat、
 * 発行権の移転ごとに移転先への出力 5,430 sat、MONA の全額の送金に 400 バイト分。
 */
export function sweepFeeEstimateSat(steps: readonly { readonly kind: string }[], feeRate: number): number {
  const mp = steps.filter((s) => s.kind !== 'mona').length;
  const transfers = steps.filter((s) => s.kind === 'transfer').length;
  const mona = steps.some((s) => s.kind === 'mona') ? 1 : 0;
  return Math.ceil(mp * (feeRate * 600 + 2000) + transfers * 5430 + mona * feeRate * 400);
}

/** アカウントの表示名（segwit のアカウントは、名前の後ろに「SegWit」と付ける。選択肢・確認画面で種類を取り違えないように）。 */
export function accountLabel(a: { readonly name: string; readonly type?: 'p2pkh' | 'p2wpkh' }): string {
  return a.type === 'p2wpkh' ? `${a.name} [SegWit]` : a.name;
}

/**
 * 未承認の MONA の増減の表示（`+0.1`・`-0.1`）。0（`0`・`0.00000000` など）や読めないものは null（表示しない）。
 * 値は `get_chain_address_info` の `unconfirmedBalance`（mempool で受け取った分 − 使った分）。
 */
export function pendingMonaText(unconfirmed: string): string | null {
  const t = unconfirmed.trim();
  if (!/^-?\d+(\.\d+)?$/u.test(t) || /^-?0+(\.0+)?$/u.test(t)) return null;
  return t.startsWith('-') ? t : `+${t}`;
}

/**
 * 未承認の増減だけがあって、まだ残高の一覧に無いアセット（受け取り中の新しいアセットや、残高 0 の XMP）。数量は 0 として並べる。
 * `held` は全件の残高（`getAllBalances`。ページに分けて取る前の一覧）。
 */
export function pendingOnlyAssets(held: readonly { readonly asset?: unknown; readonly quantity?: unknown }[], deltas: ReadonlyMap<string, string>): AssetBalance[] {
  const have = new Set(held.filter((b) => Number(b.quantity) > 0).map((b) => String(b.asset)));
  return [...deltas.keys()].filter((a) => a !== 'MONA' && !have.has(a)).map((asset) => ({ asset, quantity: '0' }));
}

// 転送バンドル（アプリ → ブラウザ。06 章 6.2）。アカウントの WIF とメタデータを、公開鍵暗号（X25519）で渡す。
// シードは含めない。検査値（CRC）は付けない（Q29）。貼り付けの欠け・改ざんは、AES-GCM の認証失敗になる。
//
// 流れ（コピーは 3 回）:
//   1. ブラウザ: createTransferRequest() で鍵対 (a, A) を作る。`text` をコピーし、`code`（確認コード）を画面に出す。
//   2. アプリ:   parseTransferRequest(text) で A を受け取り、4 択（transferCodeChoices）から、ブラウザの確認コードを
//                利用者に選ばせる。**一致を確認してから** createTransferBundle() を呼び、結果をコピーする。
//   3. ブラウザ: importTransferBundle(text, request, network) で復号する。取り込んだら a を破棄する。
//
//   要求の文字列:   base58( 0x01 ‖ A(32) )
//   バンドルの文字列: base58( 0x02 ‖ B(32) ‖ salt(16) ‖ iv(12) ‖ ciphertext )   B はアプリ側の使い捨ての公開鍵
//   鍵導出: X25519 の共有秘密 → HKDF-SHA256（salt、info = "pseudo-mpurse/transfer/v2" ‖ A ‖ B）
//   暗号:   AES-256-GCM、AAD = "pseudo-mpurse/transfer/v2/<network>" ‖ A ‖ B
//
// 鍵の交換には認証がない。途中で A を差し替えられても、暗号の側では気づけない。差し替えは確認コード
// （SHA-256(A) から作る Base58 の 8 文字、約 47 ビット）を利用者が照合して検出する。
// 秘密鍵 a は取り出し不可の CryptoKey で、**メモリだけに置く**（IndexedDB には保存しない。iOS では CryptoKey が null で
// 保存され、Q31 で永続化しない方針にした）。失ったら要求を作り直す。取り込んだら参照を捨てる。b は保存せず、すぐ捨てる。

import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { base58, utf8 } from '@scure/base';
import { address, privateKeyFromWif, type AccountType } from './address.ts';
import type { NetworkName } from './networks.ts';
import { subtle } from './webcrypto.ts';

/** 取り込み側が拒否する、バンドルの作成からの経過時間。 */
export const TRANSFER_MAX_AGE_MS = 30 * 60 * 1000;
/** 作成時刻が未来のバンドルを許す幅（端末の時計のずれ）。 */
const CLOCK_SKEW_MS = 5 * 60 * 1000;
/** 確認コードの選択肢の数。 */
export const TRANSFER_CODE_CHOICES = 4;

const TYPE_REQUEST = 1;
const TYPE_BUNDLE = 2;
const KEY_BYTES = 32;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const LABEL = 'pseudo-mpurse/transfer/v2';
const X25519 = { name: 'X25519' } as const;
/** 1 回の転送に含められるアカウント数の上限（平文の暴走を防ぐ）。 */
const MAX_ACCOUNTS = 200;
const VAULT_ID = /^[0-9a-f]{32}$/u;

export interface TransferAccount {
  readonly address: string;
  readonly wif: string;
  /** 表示用のメタデータ（導出の再現には使わない）。 */
  readonly name: string;
  readonly source: 'hd' | 'wif';
  readonly index: number;
  /**
   * アドレスの種類（無ければ P2PKH）。P2WPKH のアカウントだけ入れる（06 章 2.6）。この項目を知らない古い取り込み側は、
   * P2PKH のアドレスを作って `address mismatch` で拒否する（誤って別のアドレスとして取り込まない）。
   */
  readonly type?: AccountType;
}

export interface TransferBundle {
  readonly vaultId: string;
  readonly network: NetworkName;
  readonly createdAt: number;
  readonly accounts: readonly TransferAccount[];
}

/** ブラウザ側が、要求を出してから取り込むまで持つ鍵。`privateKey` は取り出し不可の CryptoKey。**メモリだけに置き、保存しない**（Q31）。 */
export interface TransferKey {
  readonly privateKey: unknown;
  /** A（32 バイト）。 */
  readonly publicKey: Uint8Array;
}

export interface TransferRequest extends TransferKey {
  /** アプリへ渡す文字列（コピーする）。 */
  readonly text: string;
  /** 確認コード（`XXXX-XXXX`）。画面に出して、利用者に覚えさせる。 */
  readonly code: string;
}

type Reason = 'invalid format' | 'decryption failed' | 'expired' | 'address mismatch';
const fail = (reason: Reason): never => {
  throw new Error(`transfer: ${reason}`);
};

// ---- 確認コード
// 数字 58 種の表記は Base58 の文字（1 バイトの値 0〜57 を base58 で符号化した 1 文字）。表を手で書かない。
const DIGITS = Array.from({ length: 58 }, (_, i) => base58.encode(Uint8Array.of(i)));
const CODE_DIGITS = 8;
const CODE_RANGE = 58n ** BigInt(CODE_DIGITS);

const formatCode = (digits: readonly string[]): string => `${digits.slice(0, 4).join('')}-${digits.slice(4).join('')}`;

/** 公開鍵から確認コードを作る: SHA-256 の先頭 8 バイトを 58^8 で割った余りを、Base58 の 8 文字にする（約 47 ビット）。 */
export function transferCode(publicKey: Uint8Array): string {
  const h = sha256(publicKey);
  let n = 0n;
  for (let i = 0; i < 8; i++) n = (n << 8n) | BigInt(h[i]!);
  n %= CODE_RANGE;
  const digits: string[] = [];
  for (let i = 0; i < CODE_DIGITS; i++) {
    digits.unshift(DIGITS[Number(n % 58n)]!);
    n /= 58n;
  }
  return formatCode(digits);
}

/** 0 以上 n 未満の乱数（偏りなし）。 */
function randomBelow(n: number): number {
  const limit = 256 - (256 % n);
  for (;;) {
    const b = randomBytes(1)[0]!;
    if (b < limit) return b % n;
  }
}

/**
 * アプリの画面に出す選択肢: 本物の確認コード 1 つと、乱数のおとり（`count - 1` 個）を、順序を混ぜて返す。
 * `index` が本物の位置。おとりは本物と、おとり同士で重ならない。
 */
export function transferCodeChoices(code: string, count: number = TRANSFER_CODE_CHOICES): { choices: string[]; index: number } {
  if (!Number.isInteger(count) || count < 2 || count > 16) throw new Error('transfer: invalid choice count');
  const set = new Set<string>([code]);
  while (set.size < count) {
    set.add(formatCode(Array.from({ length: CODE_DIGITS }, () => DIGITS[randomBelow(58)]!)));
  }
  const choices = [...set].filter((c) => c !== code);
  const index = randomBelow(count);
  choices.splice(index, 0, code);
  return { choices, index };
}

// ---- 鍵共有
/** X25519 の共有秘密から、AES-256-GCM の鍵を作る。小位数の公開鍵は Web Crypto が拒否する（例外）。 */
async function aesKey(
  privateKey: unknown,
  peer: Uint8Array,
  a: Uint8Array,
  b: Uint8Array,
  salt: Uint8Array,
  usage: 'encrypt' | 'decrypt',
): Promise<unknown> {
  const peerKey = await subtle().importKey('raw', peer, X25519, true, []);
  const shared = new Uint8Array(await subtle().deriveBits({ name: 'X25519', public: peerKey }, privateKey, 256));
  return subtle().importKey('raw', hkdf(sha256, shared, salt, concatBytes(utf8ToBytes(LABEL), a, b), 32), 'AES-GCM', false, [usage]);
}

const aad = (network: NetworkName, a: Uint8Array, b: Uint8Array): Uint8Array =>
  concatBytes(utf8ToBytes(`${LABEL}/${network}`), a, b);

/** 各 WIF から導出したアドレスが、メタデータの address と一致することを確かめる。 */
function checkAccounts(accounts: readonly TransferAccount[], network: NetworkName): void {
  for (const a of accounts) {
    let derived: string;
    try {
      derived = address(privateKeyFromWif(a.wif, network), network, a.type ?? 'p2pkh');
    } catch {
      return fail('invalid format');
    }
    if (derived !== a.address) fail('address mismatch');
  }
}

/**
 * 復号した平文の形を検査し、アカウントを既知の項目だけで作り直す（余分な項目は捨てる）。
 * 認証済みの暗号文でも、中身はアプリ側（または中間者）が決めたものなので、型・形式・重複を確かめる。
 */
interface RawBundle {
  v?: unknown;
  vaultId?: unknown;
  network?: unknown;
  createdAt?: unknown;
  accounts?: unknown;
}
interface RawAccount {
  address?: unknown;
  wif?: unknown;
  name?: unknown;
  source?: unknown;
  index?: unknown;
  type?: unknown;
}

function readAccounts(parsed: unknown, network: NetworkName): TransferAccount[] {
  const p = parsed as RawBundle | null;
  if (
    typeof p !== 'object' || p === null || p.v !== 2 || p.network !== network ||
    typeof p.vaultId !== 'string' || !VAULT_ID.test(p.vaultId) ||
    typeof p.createdAt !== 'number' || !Number.isFinite(p.createdAt) ||
    !Array.isArray(p.accounts) || p.accounts.length === 0 || p.accounts.length > MAX_ACCOUNTS
  ) {
    return fail('invalid format');
  }
  const accounts: TransferAccount[] = [];
  for (const a of p.accounts as unknown[]) {
    const x = a as RawAccount | null;
    if (
      typeof x !== 'object' || x === null || typeof x.address !== 'string' || typeof x.wif !== 'string' ||
      typeof x.name !== 'string' || (x.source !== 'hd' && x.source !== 'wif') ||
      typeof x.index !== 'number' || !Number.isSafeInteger(x.index) || x.index < 0 ||
      (x.type !== undefined && x.type !== 'p2pkh' && x.type !== 'p2wpkh')
    ) {
      return fail('invalid format');
    }
    const base: TransferAccount = { address: x.address, wif: x.wif, name: x.name, source: x.source, index: x.index };
    accounts.push(x.type === 'p2wpkh' ? { ...base, type: 'p2wpkh' } : base);
  }
  if (new Set(accounts.map((a) => a.address)).size !== accounts.length) return fail('invalid format');
  return accounts;
}

function decodeTyped(text: string, type: number, minLength: number, maxLength: number): Uint8Array {
  let raw: Uint8Array;
  try {
    raw = base58.decode(text.replace(/\s+/gu, ''));
  } catch {
    return fail('invalid format');
  }
  if (raw[0] !== type || raw.length < minLength || raw.length > maxLength) return fail('invalid format');
  return raw.slice(1);
}

// ---- ブラウザ側
/** 要求を作る（ブラウザ）。秘密鍵は取り出せない形で生成する。 */
export async function createTransferRequest(): Promise<TransferRequest> {
  const pair = await subtle().generateKey(X25519, false, ['deriveBits']);
  const publicKey = new Uint8Array(await subtle().exportKey('raw', pair.publicKey));
  return {
    privateKey: pair.privateKey,
    publicKey,
    text: base58.encode(concatBytes(Uint8Array.of(TYPE_REQUEST), publicKey)),
    code: transferCode(publicKey),
  };
}

/**
 * バンドルを検証して取り出す（ブラウザ）。1 つでも失敗したら例外（呼び出し側は何も保存しない）。
 * 形式 → 復号（network・A・B は AAD）→ 期限 → 各 WIF とアドレスの一致、の順に確かめる。
 * 成功したら、呼び出し側は `key` を破棄する。
 */
export async function importTransferBundle(
  text: string,
  key: TransferKey,
  network: NetworkName,
  now: number = Date.now(),
): Promise<TransferBundle> {
  const body = decodeTyped(text, TYPE_BUNDLE, 1 + KEY_BYTES + SALT_BYTES + IV_BYTES + TAG_BYTES, 1 << 20);
  const b = body.slice(0, KEY_BYTES);
  const salt = body.slice(KEY_BYTES, KEY_BYTES + SALT_BYTES);
  const iv = body.slice(KEY_BYTES + SALT_BYTES, KEY_BYTES + SALT_BYTES + IV_BYTES);
  let parsed: unknown;
  try {
    const data = await subtle().decrypt(
      { name: 'AES-GCM', iv, additionalData: aad(network, key.publicKey, b) },
      await aesKey(key.privateKey, b, key.publicKey, b, salt, 'decrypt'),
      body.slice(KEY_BYTES + SALT_BYTES + IV_BYTES),
    );
    parsed = JSON.parse(utf8.encode(new Uint8Array(data)));
  } catch {
    return fail('decryption failed');
  }
  const accounts = readAccounts(parsed, network);
  const p = parsed as { vaultId: string; createdAt: number };
  if (now - p.createdAt > TRANSFER_MAX_AGE_MS || p.createdAt - now > CLOCK_SKEW_MS) return fail('expired');
  checkAccounts(accounts, network);
  return { vaultId: p.vaultId, network, createdAt: p.createdAt, accounts };
}

// ---- アプリ側
/** ブラウザから受け取った要求の文字列を読む（アプリ）。形式が不正なら例外。 */
export function parseTransferRequest(text: string): { publicKey: Uint8Array; code: string } {
  const publicKey = decodeTyped(text, TYPE_REQUEST, 1 + KEY_BYTES, 1 + KEY_BYTES);
  return { publicKey, code: transferCode(publicKey) };
}

/**
 * バンドルの文字列を作る（アプリ）。`requestPublicKey` は `parseTransferRequest` の `publicKey`。
 * **利用者が確認コードの一致を確かめてから呼ぶこと**（呼んだ時点で、WIF が A の持ち主だけが読める形で出る）。
 * 作るたびに使い捨ての鍵対・salt・IV が変わる。WIF とアドレスが合わないアカウントがあれば例外。
 */
export async function createTransferBundle(
  requestPublicKey: Uint8Array,
  bundle: Omit<TransferBundle, 'createdAt'> & { readonly createdAt?: number },
): Promise<string> {
  if (requestPublicKey.length !== KEY_BYTES) return fail('invalid format');
  const plain = { v: 2, vaultId: bundle.vaultId, network: bundle.network, createdAt: bundle.createdAt ?? Date.now(), accounts: bundle.accounts };
  checkAccounts(readAccounts(plain, bundle.network), bundle.network); // 取り込み側と同じ検査を、作る前に行う
  const pair = await subtle().generateKey(X25519, false, ['deriveBits']);
  const b = new Uint8Array(await subtle().exportKey('raw', pair.publicKey));
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  let data: ArrayBuffer;
  try {
    data = await subtle().encrypt(
      { name: 'AES-GCM', iv, additionalData: aad(bundle.network, requestPublicKey, b) },
      await aesKey(pair.privateKey, requestPublicKey, requestPublicKey, b, salt, 'encrypt'),
      utf8ToBytes(JSON.stringify(plain)),
    );
  } catch {
    return fail('invalid format'); // 小位数の点など、鍵共有が成り立たない公開鍵
  }
  return base58.encode(concatBytes(Uint8Array.of(TYPE_BUNDLE), b, salt, iv, new Uint8Array(data)));
}

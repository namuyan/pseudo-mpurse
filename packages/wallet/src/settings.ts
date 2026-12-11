// 設定（秘密ではないもの）。言語・自動ロックの時間・選択中のアカウント・同意済みか。
// 保存先は `KeyValue`（ブラウザでは localStorage、テストではメモリ）。壊れた値・知らない値は既定に戻す。

import { AUTO_LOCK_MS } from './unlock.ts';
import type { NetworkName } from '@pseudo-mpurse/core';
import { detectLang, isLang, type Lang } from './i18n.ts';

export interface KeyValue {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export class MemoryKeyValue implements KeyValue {
  private readonly map = new Map<string, string>();
  get(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  set(key: string, value: string): void {
    this.map.set(key, value);
  }
  remove(key: string): void {
    this.map.delete(key);
  }
}

/** localStorage（使えない・例外のときは、保存せず既定を使う）。 */
export function localKeyValue(): KeyValue {
  return {
    get: (k) => {
      try {
        return localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    set: (k, v) => {
      try {
        localStorage.setItem(k, v);
      } catch {
        // 保存できなくても動かす
      }
    },
    remove: (k) => {
      try {
        localStorage.removeItem(k);
      } catch {
        // 同上
      }
    },
  };
}

/** 自動ロックの選択肢（分）。 */
export const AUTO_LOCK_CHOICES = [1, 5, 10, 30] as const;

const PREFIX = 'pseudo-mpurse/';

/** API の URL として使えるか。https か、手元の開発用（localhost・127.0.0.1・[::1]）の http だけ。認証情報つきは不可。 */
export function isApiUrl(v: string): boolean {
  try {
    const u = new URL(v);
    if (u.username !== '' || u.password !== '') return false;
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

export class Settings {
  private readonly kv: KeyValue;
  private readonly languages: readonly string[];

  constructor(kv: KeyValue, languages: readonly string[] = []) {
    this.kv = kv;
    this.languages = languages;
  }

  get lang(): Lang {
    const v = this.kv.get(`${PREFIX}lang`);
    return isLang(v) ? v : detectLang(this.languages);
  }
  set lang(v: Lang) {
    this.kv.set(`${PREFIX}lang`, v);
  }

  /** 自動ロックまでの時間（ミリ秒）。既定は 10 分。 */
  get autoLockMs(): number {
    const minutes = Number(this.kv.get(`${PREFIX}autolock`));
    return (AUTO_LOCK_CHOICES as readonly number[]).includes(minutes) ? minutes * 60_000 : AUTO_LOCK_MS;
  }
  set autoLockMinutes(minutes: (typeof AUTO_LOCK_CHOICES)[number]) {
    this.kv.set(`${PREFIX}autolock`, String(minutes));
  }

  /** 利用者が選んだネットワーク（無ければ null で、ビルドの既定を使う）。変えたあとは再読み込みが要る。 */
  get network(): NetworkName | null {
    const v = this.kv.get(`${PREFIX}network`);
    return v === 'mainnet' || v === 'testnet' ? v : null;
  }
  set network(v: NetworkName) {
    this.kv.set(`${PREFIX}network`, v);
  }

  /**
   * ネットワークごとに利用者が指定した API のサーバー（monapablock）の URL（無い・不正なときは null）。`<URL>/api/` と `<URL>/v2` を使う。
   * 保存のキーは `server-<network>`（API v1 の時代の `api-<network>`（counterblock の URL）は形が違うので読まない）。
   */
  apiUrl(network: NetworkName): string | null {
    const v = this.kv.get(`${PREFIX}server-${network}`);
    return v !== null && isApiUrl(v) ? v : null;
  }
  /** `null` で既定に戻す。不正な URL は保存しない（呼ぶ側が `isApiUrl` で確かめる）。 */
  setApiUrl(network: NetworkName, url: string | null): void {
    if (url === null) this.kv.remove(`${PREFIX}server-${network}`);
    else if (isApiUrl(url)) this.kv.set(`${PREFIX}server-${network}`, url);
  }

  /** ネットワークごとに利用者が指定した esplora（履歴の MONA の情報源）の URL（無い・不正なときは null）。 */
  esploraUrl(network: NetworkName): string | null {
    const v = this.kv.get(`${PREFIX}esplora-${network}`);
    return v !== null && isApiUrl(v) ? v : null;
  }
  /** `null` で既定に戻す。不正な URL は保存しない。 */
  setEsploraUrl(network: NetworkName, url: string | null): void {
    if (url === null) this.kv.remove(`${PREFIX}esplora-${network}`);
    else if (isApiUrl(url)) this.kv.set(`${PREFIX}esplora-${network}`, url);
  }

  /** ネットワークごとに利用者が指定した IPFS 画像サーバー（モナカードのサムネイル用。末尾に `/<CID>` をつなげて取得する）の URL（無い・不正なときは null）。 */
  ipfsUrl(network: NetworkName): string | null {
    const v = this.kv.get(`${PREFIX}ipfs-${network}`);
    return v !== null && isApiUrl(v) ? v : null;
  }
  /** `null` で既定に戻す。不正な URL は保存しない。 */
  setIpfsUrl(network: NetworkName, url: string | null): void {
    if (url === null) this.kv.remove(`${PREFIX}ipfs-${network}`);
    else if (isApiUrl(url)) this.kv.set(`${PREFIX}ipfs-${network}`, url);
  }

  get selected(): string | null {
    return this.kv.get(`${PREFIX}selected`);
  }
  set selected(address: string | null) {
    if (address === null) this.kv.remove(`${PREFIX}selected`);
    else this.kv.set(`${PREFIX}selected`, address);
  }

  /**
   * segwit（P2WPKH、`mona1q…`）のアカウントを作れるようにする（上級者向け。既定はオフ。06 章 2.6）。
   * オフでも、作った segwit のアカウントはそのまま使える（追加の画面に選択肢を出すかだけを決める）。
   */
  get segwit(): boolean {
    return this.kv.get(`${PREFIX}segwit`) === '1';
  }
  set segwit(v: boolean) {
    if (v) this.kv.set(`${PREFIX}segwit`, '1');
    else this.kv.remove(`${PREFIX}segwit`);
  }

  get termsAccepted(): boolean {
    return this.kv.get(`${PREFIX}terms`) === '1';
  }
  set termsAccepted(v: boolean) {
    if (v) this.kv.set(`${PREFIX}terms`, '1');
    else this.kv.remove(`${PREFIX}terms`);
  }

  /** 初期化: 設定を消す（言語は残す）。 */
  reset(): void {
    this.kv.remove(`${PREFIX}autolock`);
    this.kv.remove(`${PREFIX}selected`);
    this.kv.remove(`${PREFIX}terms`);
    this.kv.remove(`${PREFIX}segwit`);
  }
}

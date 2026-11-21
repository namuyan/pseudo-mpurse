// 設定（秘密ではないもの）。言語・自動ロックの時間・選択中のアカウント・同意済みか。
// 保存先は `KeyValue`（ブラウザでは localStorage、テストではメモリ）。壊れた値・知らない値は既定に戻す。

import { AUTO_LOCK_MS } from './unlock.ts';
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

  get selected(): string | null {
    return this.kv.get(`${PREFIX}selected`);
  }
  set selected(address: string | null) {
    if (address === null) this.kv.remove(`${PREFIX}selected`);
    else this.kv.set(`${PREFIX}selected`, address);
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
  }
}

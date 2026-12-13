// 承認済みのサイト（オリジン → 公開したアドレス）。秘密ではないので `KeyValue`（localStorage）に保存し、
// 設定画面で取り消せる（05 章 getAddress の「承認の保存」）。壊れた値・形の違う値は捨てる。

import { decodeAddress } from '@pseudo-mpurse/core';
import { isSiteOrigin } from '@pseudo-mpurse/protocol';
import type { KeyValue } from './settings.ts';

const KEY = 'pseudo-mpurse/approved-origins';
/** 保存するサイトの数の上限（際限なく増やさない）。超えたら古いものから消す。 */
export const MAX_APPROVED = 100;

export interface Approval {
  readonly origin: string;
  readonly address: string;
}

export class ApprovedOrigins {
  private readonly kv: KeyValue;

  constructor(kv: KeyValue) {
    this.kv = kv;
  }

  list(): readonly Approval[] {
    try {
      const raw: unknown = JSON.parse(this.kv.get(KEY) ?? '[]');
      if (!Array.isArray(raw)) return [];
      return raw.flatMap((v): Approval[] => {
        const o = v as { origin?: unknown; address?: unknown } | null;
        return o && typeof o.origin === 'string' && typeof o.address === 'string' && isSiteOrigin(o.origin) && decodeAddress(o.address) !== null
          ? [{ origin: o.origin, address: o.address }]
          : [];
      });
    } catch {
      return [];
    }
  }

  /** 承認済みならそのアドレス。 */
  get(origin: string): string | null {
    return this.list().find((a) => a.origin === origin)?.address ?? null;
  }

  approve(origin: string, address: string): void {
    if (!isSiteOrigin(origin) || decodeAddress(address) === null) return;
    const rest = this.list().filter((a) => a.origin !== origin);
    this.kv.set(KEY, JSON.stringify([...rest, { origin, address }].slice(-MAX_APPROVED)));
  }

  revoke(origin: string): void {
    this.kv.set(KEY, JSON.stringify(this.list().filter((a) => a.origin !== origin)));
  }
}

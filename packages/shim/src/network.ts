// シムの <script> の属性: ネットワーク（Q39。ビルドではネットワークを指定しない）と、デバッグのログ（`debug`）。

import type { Network } from '@pseudo-mpurse/protocol';

/** このシムを読み込んだ <script> タグから、ネットワークを決める。`is_testnet` 属性があれば Testnet（値が `false`・`0` のときは Mainnet）。 */
export function networkOf(script: ScriptLike | null): Network {
  return flagOf(script, 'is_testnet') ? 'testnet' : 'mainnet';
}

export interface ScriptLike {
  hasAttribute(name: string): boolean;
  getAttribute(name: string): string | null;
}

/** <script> の真偽の属性（`is_testnet`・`debug`）。属性があれば真（値が `false`・`0` のときは偽）。<script> が分からなければ偽。 */
export function flagOf(script: ScriptLike | null, name: string): boolean {
  if (script === null || !script.hasAttribute(name)) return false;
  const v = (script.getAttribute(name) ?? '').trim().toLowerCase();
  return v !== 'false' && v !== '0';
}

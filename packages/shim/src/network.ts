// シムのネットワークの決め方（Q39）。ビルドではネットワークを指定しない。

import type { Network } from '@pseudo-mpurse/protocol';

/** このシムを読み込んだ <script> タグから、ネットワークを決める。`is_testnet` 属性があれば Testnet（値が `false`・`0` のときは Mainnet）。 */
export function networkOf(script: { hasAttribute(name: string): boolean; getAttribute(name: string): string | null } | null): Network {
  if (script === null || !script.hasAttribute('is_testnet')) return 'mainnet';
  const v = (script.getAttribute('is_testnet') ?? '').trim().toLowerCase();
  return v === 'false' || v === '0' ? 'mainnet' : 'testnet';
}

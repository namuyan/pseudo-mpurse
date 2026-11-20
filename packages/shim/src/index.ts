// pseudo-mpurse.js
//
// 本物の window.mpurse（拡張機能）があればそれに委譲し、無ければ PseudoMpurse として振る舞う。
// 鍵・シード・パスワードは扱わない。承認・署名はウォレットのポップアップへ取り次ぐ。
//
// 現時点では雛形のみ。window.mpurse はまだ定義しない。

import { PROTOCOL_VERSION } from '@pseudo-mpurse/protocol';

export const shimInfo = {
  walletOrigin: __WALLET_ORIGIN__,
  version: __SHIM_VERSION__,
  protocol: PROTOCOL_VERSION,
} as const;

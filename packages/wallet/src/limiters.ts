// 自主的なレート制限（core の `RateLimiter`）。API ごとに 1 つ（別のサーバーなので別々に数える）。
// 60 秒に 20 回を超えたら、次の呼び出しは直前の 2 秒後（利用者が無理なく使うため）。
import { RateLimiter } from '@pseudo-mpurse/core';

export const counterblockLimiter = new RateLimiter();
export const historyLimiter = new RateLimiter(); // MONA の履歴の情報源（Blockbook → esplora）
export const ipfsLimiter = new RateLimiter();

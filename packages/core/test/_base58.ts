// テスト用: WIF を手で組み立てる（旧バージョン・圧縮フラグなしなど）ための Base58Check。
import { sha256 } from '@noble/hashes/sha2.js';
import { createBase58check } from '@scure/base';

export const base58check = createBase58check(sha256);

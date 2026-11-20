// 転送バンドル（06 章 6.2）で使う符号化: base64url、Crockford Base32、CRC32、乱数。
// すべて DOM にも Node にも依存しない。

// ---- 乱数（06 章 7）--------------------------------------------------------------
interface CryptoLike {
  getRandomValues<T extends ArrayBufferView>(array: T): T;
}

/** `crypto.getRandomValues` から n バイトを得る。`Math.random` は使わない。 */
export function randomBytes(n: number): Uint8Array {
  const c = (globalThis as { crypto?: CryptoLike }).crypto;
  if (!c || typeof c.getRandomValues !== 'function') {
    throw new Error('crypto.getRandomValues is not available');
  }
  const out = new Uint8Array(n);
  // getRandomValues は 1 回 65536 バイトまで。
  for (let off = 0; off < n; off += 65536) {
    c.getRandomValues(out.subarray(off, Math.min(n, off + 65536)));
  }
  return out;
}

// ---- base64url（パディングなし）-----------------------------------------------------
const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64URL_INDEX: Record<string, number> = {};
for (let i = 0; i < B64URL.length; i++) B64URL_INDEX[B64URL[i]!] = i;

export function base64urlEncode(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += B64URL[n >> 18]! + B64URL[(n >> 12) & 63]! + B64URL[(n >> 6) & 63]! + B64URL[n & 63]!;
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    out += B64URL[n >> 18]! + B64URL[(n >> 12) & 63]!;
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += B64URL[n >> 18]! + B64URL[(n >> 12) & 63]! + B64URL[(n >> 6) & 63]!;
  }
  return out;
}

/** 不正な文字・不正な長さ・末尾の余りビットが 0 でない入力は例外にする（正規形だけを受け付ける）。 */
export function base64urlDecode(text: string): Uint8Array {
  if (text.length % 4 === 1) throw new Error('base64url: invalid length');
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let acc = 0;
  let bits = 0;
  let o = 0;
  for (const ch of text) {
    const v = B64URL_INDEX[ch];
    if (v === undefined) throw new Error('base64url: invalid character');
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 0xff;
      acc &= (1 << bits) - 1;
    }
  }
  if (acc !== 0) throw new Error('base64url: non-canonical trailing bits');
  return out;
}

// ---- CRC32（IEEE 802.3。貼り付けミスの検出用で、秘密ではない）-----------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 小文字の 16 進 8 文字。 */
export function crc32Hex(bytes: Uint8Array): string {
  return crc32(bytes).toString(16).padStart(8, '0');
}

// ---- Crockford Base32 ----------------------------------------------------------------
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CROCKFORD_INDEX: Record<string, number> = {};
for (let i = 0; i < CROCKFORD.length; i++) CROCKFORD_INDEX[CROCKFORD[i]!] = i;

/** バイト列を Crockford Base32（大文字、チェック文字なし）にする。5 バイトで 8 文字。 */
export function crockfordEncode(bytes: Uint8Array): string {
  let out = '';
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += CROCKFORD[(acc >> bits) & 31]!;
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += CROCKFORD[(acc << (5 - bits)) & 31]!;
  return out;
}

/**
 * 正規化済みの Crockford Base32 をバイト列に戻す。`expectedBytes` に合わない長さ、
 * 表にない文字、末尾の余りビットが 0 でない入力は例外にする。
 */
export function crockfordDecode(text: string, expectedBytes: number): Uint8Array {
  if (text.length !== Math.ceil((expectedBytes * 8) / 5)) throw new Error('base32: invalid length');
  const out = new Uint8Array(expectedBytes);
  let acc = 0;
  let bits = 0;
  let o = 0;
  for (const ch of text) {
    const v = CROCKFORD_INDEX[ch];
    if (v === undefined) throw new Error('base32: invalid character');
    acc = (acc << 5) | v;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 0xff;
      acc &= (1 << bits) - 1;
    }
  }
  if (acc !== 0) throw new Error('base32: non-canonical trailing bits');
  return out;
}

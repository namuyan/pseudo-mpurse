// メッセージ署名のテストベクタを、参照実装（bitcore-lib 8.13.0 + bitcore-message）から生成する（06 章 4、V5）。
//
// 使い方（リポジトリの依存にはしない。作業用のディレクトリに入れて実行する）:
//   mkdir /tmp/ref && cd /tmp/ref && npm init -y
//   npm i --ignore-scripts bitcore-lib@8.13.0 bitcore-message@1.0.4
//   rm -rf node_modules/bitcore-message/node_modules/bitcore-lib   # 拡張機能のバンドルと同じく、bitcore-lib を 1 つにする
//   node <リポジトリ>/tools/gen-message-vectors.cjs /tmp/ref > packages/core/test/_message-vectors.ts
//
// 参照実装の挙動（拡張機能 `util.bitcore.ts` の initialize / signMessage / verify）をそのまま再現する:
// ネットワークの登録と `MAGIC_BYTES = 'Monacoin Signed Message:\n'`。

'use strict';
const { createRequire } = require('node:module');
const { createHash } = require('node:crypto');

const dir = process.argv[2];
if (!dir) throw new Error('usage: node gen-message-vectors.cjs <dir with bitcore-lib and bitcore-message>');
const req = createRequire(`${dir}/`);
const BitCore = req('bitcore-lib');
const BitCoreMessage = req('bitcore-message');

const mainnet = {
  name: 'livenet', alias: 'mainnet', unit: 'MONA', testnet: false,
  pubkeyhash: 50, privatekey: 176, privatekey_old: 178, scripthash: 55,
  xpubkey: 76067358, xprivkey: 76066276, networkMagic: 4223710939, dnsSeeds: ['dnsseed.monacoin.org'], port: 9401,
};
const testnet = {
  name: 'testnet', alias: 'testnet', unit: 'MONA', testnet: true,
  pubkeyhash: 111, privatekey: 239, scripthash: 117,
  xpubkey: 70617039, xprivkey: 70615956, networkMagic: 4258449649, dnsSeeds: ['testnet-dnsseed.monacoin.org'], port: 19403,
};
BitCoreMessage.MAGIC_BYTES = BitCore.deps.Buffer('Monacoin Signed Message:\n');
BitCore.Networks.remove(BitCore.Networks.testnet);
const NETS = { mainnet: BitCore.Networks.add(mainnet), testnet: BitCore.Networks.add(testnet) };

const sha = (s) => createHash('sha256').update(s).digest('hex');
const KEYS = [
  '0000000000000000000000000000000000000000000000000000000000000001',
  'e8f32e723decf4051aefac8e2c93c9c5b214313817cdb01a1494b917c8436b35', // BIP32 テストベクタ 1 の master
  sha('pseudo-mpurse message vector 0'),
  sha('pseudo-mpurse message vector 1'),
  sha('pseudo-mpurse message vector 2'),
];
// 文字列そのものか、{ unit, count }（繰り返し）。長いメッセージで vint の境界（0xfd・0xfe）を検査する。
const MESSAGES = [
  'hello',
  '',
  'こんにちは、モナコイン',
  'line1\nline2\r\nline3',
  '🐱 cat',
  '\ud800abc', // 孤立サロゲート。UTF-8 では U+FFFD になる（Buffer も TextEncoder も同じ）
  'Monacoin Signed Message:\n',
  { unit: 'a', count: 252 }, // 1 バイトの長さの最大
  { unit: 'a', count: 253 }, // 0xfd 形式の最小
  { unit: 'あ', count: 300 }, // 900 バイト
  { unit: 'x', count: 70000 }, // 0xfe 形式
];
const expand = (m) => (typeof m === 'string' ? m : m.unit.repeat(m.count));

const sign = (network, keyHex, message) =>
  BitCoreMessage(message).sign(new BitCore.PrivateKey(keyHex, NETS[network]));
const addressOf = (network, keyHex) => new BitCore.PrivateKey(keyHex, NETS[network]).toAddress().toString();
const verify = (address, message, signature) => {
  try {
    return BitCoreMessage(message).verify(address, signature);
  } catch (e) {
    return 'throws';
  }
};

const N = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');
const hexOf = (b) => Buffer.from(b).toString('hex');

const sigs = [];
for (const network of ['mainnet', 'testnet']) {
  for (const key of KEYS) {
    for (const m of MESSAGES) {
      // testnet は組み合わせを絞る（鍵 2 つ × メッセージ 3 つ）
      if (network === 'testnet' && (!KEYS.slice(0, 2).includes(key) || !MESSAGES.slice(0, 3).includes(m))) continue;
      const message = expand(m);
      const signature = sign(network, key, message);
      const address = addressOf(network, key);
      if (verify(address, message, signature) !== true) throw new Error('reference cannot verify own signature');
      sigs.push({ network, privateKey: key, address, message: m, signature });
    }
  }
}

// 検証の挙動（参照実装の応答を記録する）。
const base = sigs.find((s) => s.network === 'mainnet' && s.privateKey === KEYS[2] && s.message === 'hello');
const other = sigs.find((s) => s.network === 'mainnet' && s.privateKey === KEYS[3] && s.message === 'hello');
const raw = Buffer.from(base.signature, 'base64');
const withByte = (i, f) => { const b = Buffer.from(raw); b[i] = f(b[i]); return b.toString('base64'); };
const highS = (() => {
  const b = Buffer.from(raw);
  const s = BigInt('0x' + hexOf(b.subarray(33)));
  b.set(Buffer.from((N - s).toString(16).padStart(64, '0'), 'hex'), 33);
  b[0] = 27 + 4 + ((b[0] - 31) ^ 1); // s を反転すると回復 ID の偶奇が変わる
  return b.toString('base64');
})();
const verifies = [
  ['正しい署名', base.address, 'hello', base.signature],
  ['メッセージが違う', base.address, 'hellp', base.signature],
  ['アドレスが違う（別の鍵）', other.address, 'hello', base.signature],
  ['r を 1 ビット変える', base.address, 'hello', withByte(10, (x) => x ^ 1)],
  ['s を 1 ビット変える', base.address, 'hello', withByte(50, (x) => x ^ 1)],
  ['回復 ID を変える', base.address, 'hello', withByte(0, (x) => (x === 31 ? 32 : 31))],
  ['圧縮フラグを落とす（header - 4）', base.address, 'hello', withByte(0, (x) => x - 4)],
  ['high-S（s を N - s にして、回復 ID の偶奇を反転）', base.address, 'hello', highS],
  ['header が範囲外（26）', base.address, 'hello', withByte(0, () => 26)],
  ['header が範囲外（35）', base.address, 'hello', withByte(0, () => 35)],
  ['長さが 64 バイト', base.address, 'hello', raw.subarray(0, 64).toString('base64')],
  ['長さが 66 バイト', base.address, 'hello', Buffer.concat([raw, Buffer.from([0])]).toString('base64')],
  ['base64 でない文字列', base.address, 'hello', '!!!'],
  ['アドレスの文字が不正', base.address.slice(0, -1) + (base.address.endsWith('a') ? 'b' : 'a'), 'hello', base.signature],
  ['testnet のアドレスで検証', addressOf('testnet', KEYS[2]), 'hello', base.signature],
].map(([name, address, message, signature]) => ({
  name, address, message, signature, expected: verify(address, message, signature),
}));

const lit = (v) => JSON.stringify(v, null, 2).replace(/"([A-Za-z_]+)":/g, '$1:');
process.stdout.write(`// 自動生成: tools/gen-message-vectors.cjs（bitcore-lib 8.13.0 + bitcore-message ${req('bitcore-message/package.json').version}）。手で編集しない。
// 参照実装 \`util.bitcore.ts\` の signMessage / verify の出力。V5（06 章 4）。

export interface MessageSpec { unit: string; count: number }
export interface SignVector {
  network: 'mainnet' | 'testnet';
  privateKey: string;
  address: string;
  message: string | MessageSpec;
  signature: string;
}
export interface VerifyVector {
  name: string;
  address: string;
  message: string;
  signature: string;
  /** 参照実装の応答。'throws' は参照実装が例外を投げた場合。 */
  expected: boolean | 'throws';
}

export const signVectors: SignVector[] = ${lit(sigs)};

export const verifyVectors: VerifyVector[] = ${lit(verifies)};
`);

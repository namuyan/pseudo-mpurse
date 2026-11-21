// こちらの署名（packages/core）を、参照実装（bitcore-lib 8.13.0 + bitcore-message）で検証する（06 章 4、V5）。
// 参照実装の署名は nonce が乱数で毎回変わるので、「文字列の一致」ではなく、こちらの署名を参照実装が受け付けることを確かめる。
//
// 使い方（gen-message-vectors.cjs と同じ作業ディレクトリ。Node 22.18 以上、または 26）:
//   node tools/check-message-with-reference.cjs /tmp/ref
'use strict';
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

const dir = process.argv[2];
if (!dir) throw new Error('usage: node check-message-with-reference.cjs <dir with bitcore-lib and bitcore-message>');
const req = createRequire(`${dir}/`);
const BitCore = req('bitcore-lib');
const BitCoreMessage = req('bitcore-message');
BitCoreMessage.MAGIC_BYTES = BitCore.deps.Buffer('Monacoin Signed Message:\n');
// 拡張機能の initialize() と同じネットワーク定義（gen-message-vectors.cjs と同じ）。
BitCore.Networks.remove(BitCore.Networks.testnet);
BitCore.Networks.add({
  name: 'livenet', alias: 'mainnet', unit: 'MONA', testnet: false,
  pubkeyhash: 50, privatekey: 176, privatekey_old: 178, scripthash: 55,
  xpubkey: 76067358, xprivkey: 76066276, networkMagic: 4223710939, dnsSeeds: ['dnsseed.monacoin.org'], port: 9401,
});

(async () => {
  const core = await import(pathToFileURL(path.join(__dirname, '../packages/core/src/index.ts')).href);
  const { createHash } = require('node:crypto');
  const messages = ['hello', '', 'こんにちは、モナコイン', '\ud800abc', 'a'.repeat(253), 'あ'.repeat(300), 'x'.repeat(70000)];
  let n = 0;
  for (let i = 0; i < 40; i++) {
    const keyHex = createHash('sha256').update(`check-message ${i}`).digest('hex');
    const key = Uint8Array.from(Buffer.from(keyHex, 'hex'));
    for (const m of messages) {
      const sig = core.signMessage(key, m);
      const addr = core.address(key, 'mainnet');
      if (BitCoreMessage(m).verify(addr, sig) !== true) throw new Error(`reference rejected ours: ${keyHex} ${m.slice(0, 10)}`);
      if (BitCoreMessage(m + '!').verify(addr, sig) !== false) throw new Error('reference accepted tampered message');
      n++;
    }
  }
  console.log(`OK: reference verified ${n} signatures made by packages/core`);
})();

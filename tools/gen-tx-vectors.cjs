// tx のテストベクタを、参照実装（bitcore-lib 8.13.0）から生成する（07 章、06 章 5）。
//
// 使い方（リポジトリの依存にはしない。作業用のディレクトリに入れて実行する）:
//   mkdir /tmp/ref && cd /tmp/ref && npm init -y && npm i --ignore-scripts bitcore-lib@8.13.0
//   node <リポジトリ>/tools/gen-tx-vectors.cjs /tmp/ref > packages/core/test/_tx-vectors.ts
//
// 作るもの: counterparty 形式の未署名 tx（各入力の scriptSig 欄に、使う UTXO の scriptPubKey が入る）の hex と txid、
// 参照実装の `rebuildScriptPubKey` + `tx.sign(privateKey)`（P2PKH の入力だけ）で署名した hex。
// 署名は RFC6979 の決定的な nonce なので、同じ入力なら同じ hex になる（こちらの実装と完全一致を確かめる）。

'use strict';
const { createRequire } = require('node:module');
const { createHash } = require('node:crypto');

const dir = process.argv[2];
if (!dir) throw new Error('usage: node gen-tx-vectors.cjs <dir with bitcore-lib>');
const BitCore = createRequire(`${dir}/`)('bitcore-lib');
const { Script, Transaction, PrivateKey, PublicKey } = BitCore;
const Buf = BitCore.deps.Buffer;

const sha = (s) => createHash('sha256').update(s).digest('hex');
const keyHex = (n) => sha(`pseudo-mpurse tx vector key ${n}`);
const key = (n) => new PrivateKey(keyHex(n));
const p2pkh = (k) => Script.buildPublicKeyHashOut(k.toPublicKey()).toHex();
const prev = (n) => sha(`prev tx ${n}`);

const input = (n, vout, scriptHex, sequence = 0xffffffff) =>
  new Transaction.Input({ prevTxId: prev(n), outputIndex: vout, script: scriptHex, sequenceNumber: sequence });
const outP2pkh = (k, satoshis) => new Transaction.Output({ script: p2pkh(k), satoshis });
const outData = (hex, satoshis = 0) => new Transaction.Output({ script: Script.buildDataOut(Buf.from(hex, 'hex')).toHex(), satoshis });
const outMultisig = (pubkeysHex, m, satoshis) =>
  new Transaction.Output({ script: Script.buildMultisigOut(pubkeysHex.map((h) => new PublicKey(h)), m, { noSorting: true }).toHex(), satoshis });
const outRaw = (scriptHex, satoshis) => new Transaction.Output({ script: scriptHex, satoshis });

function build({ version = 1, lockTime = 0, inputs, outputs }) {
  const tx = new Transaction();
  inputs.forEach((i) => tx.uncheckedAddInput(i));
  outputs.forEach((o) => tx.addOutput(o));
  tx.version = version;
  tx.nLockTime = lockTime;
  return tx;
}

// 参照実装 `util.bitcore.ts` の rebuildScriptPubKey（P2PKH の入力）+ tx.sign
function referenceSign(unsignedHex, privateKey) {
  const tx = Transaction(unsignedHex);
  for (let i = 0; i < tx.inputs.length; i++) {
    const script = Script(tx.inputs[i]._scriptBuffer.toString('hex'));
    if (script.classify() !== Script.types.PUBKEYHASH_OUT) continue;
    const inputObj = tx.inputs[i].toObject();
    inputObj.output = Transaction.Output({ script: tx.inputs[i]._scriptBuffer.toString('hex'), satoshis: 0 });
    tx.inputs[i] = new Transaction.Input.PublicKeyHash(inputObj);
  }
  return tx.sign(privateKey).uncheckedSerialize();
}

const [k0, k1, k2] = [key(0), key(1), key(2)];
const dataKeys = [k0, k1, k2].map((k) => k.toPublicKey().toString());
const cases = [];
const add = (name, spec, signers) => {
  const tx = build(spec);
  const hex = tx.uncheckedSerialize();
  cases.push({
    name, hex, txid: tx.id,
    signed: signers.map((k) => ({ privateKey: k.toString('hex') === undefined ? '' : k.bn.toString('hex', 64), address: k.toAddress().hashBuffer.toString('hex'), hex: referenceSign(hex, k) })),
  });
};

add('P2PKH の入力 1 つ、OP_RETURN（CNTRPRTY の send）、おつり', {
  inputs: [input(1, 0, p2pkh(k0))],
  outputs: [outP2pkh(k1, 5460), outData('434e545250525459' + '00000000000000010000000000000001' + '0000000005f5e100'), outP2pkh(k0, 98000000)],
}, [k0, k1]);

add('入力 3 つ（k0 が 2 つ、k1 が 1 つ）。署名は自分の入力だけ', {
  version: 2, lockTime: 500000,
  inputs: [input(2, 1, p2pkh(k0), 0xfffffffe), input(3, 0, p2pkh(k1)), input(4, 7, p2pkh(k0), 0)],
  outputs: [outP2pkh(k2, 12345678), outP2pkh(k0, 1)],
}, [k0, k1, k2]);

add('bare multisig（1-of-2、1-of-3）の出力。counterparty の multisig 運搬', {
  inputs: [input(5, 2, p2pkh(k0))],
  outputs: [
    outP2pkh(k1, 5460),
    outMultisig([dataKeys[0], dataKeys[1]], 1, 7800),
    outMultisig(dataKeys, 1, 7800),
    outP2pkh(k0, 90000000),
  ],
}, [k0]);

add('OP_RETURN: データなし、1 バイト、75 バイト（直接の push）、80 バイト（OP_PUSHDATA1）', {
  inputs: [input(6, 0, p2pkh(k0))],
  outputs: [
    new Transaction.Output({ script: '6a', satoshis: 0 }),
    outData('ab'),
    outData('cd'.repeat(75)),
    outData('ef'.repeat(80)),
    outP2pkh(k0, 1000),
  ],
}, [k0]);

add('入力 253 個（CompactSize 0xfd）、出力 1 つ', {
  inputs: Array.from({ length: 253 }, (_, i) => input(100 + i, i % 5, p2pkh(k0))),
  outputs: [outP2pkh(k1, 100)],
}, []); // 署名済みの hex は大きいので、このケースでは作らない（読み書きと txid だけを確かめる）

add('標準でない出力（300 バイトのスクリプト、P2SH、witness v0）', {
  inputs: [input(7, 0, p2pkh(k0))],
  outputs: [
    outRaw('51'.repeat(300), 1),
    outRaw('a914' + '11'.repeat(20) + '87', 2),
    outRaw('0014' + '22'.repeat(20), 3),
    outRaw('0020' + '33'.repeat(32), 4),
  ],
}, [k0]);

add('署名できない入力（P2SH の scriptPubKey）を含む', {
  inputs: [input(8, 0, 'a914' + '44'.repeat(20) + '87')],
  outputs: [outP2pkh(k1, 5)],
}, []);

console.log('// 自動生成: tools/gen-tx-vectors.cjs（bitcore-lib 8.13.0）。手で編集しない。');
console.log('// 参照実装の未署名 tx（counterparty 形式）と、rebuildScriptPubKey + tx.sign による署名済み hex。07 章・06 章 5。\n');
console.log('export interface TxVector {');
console.log('  name: string;');
console.log('  /** 未署名の tx（各入力の scriptSig 欄に、使う UTXO の scriptPubKey）。 */');
console.log('  hex: string;');
console.log('  txid: string;');
console.log('  /** 秘密鍵ごとの、参照実装による署名結果。`hash160` はその鍵のアドレスの hash160。 */');
console.log('  signed: { privateKey: string; hash160: string; hex: string }[];');
console.log('}\n');
const out = cases.map((c) => ({ ...c, signed: c.signed.map(({ privateKey, address, hex }) => ({ privateKey, hash160: address, hex })) }));
console.log('export const txVectors: TxVector[] = ' + JSON.stringify(out, null, 2) + ';');

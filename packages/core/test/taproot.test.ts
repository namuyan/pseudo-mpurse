// Taproot（P2TR）を宛先として扱う（15 章 6）。アカウントにはしない。送れるのは有効化の後・MONA だけ。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { bech32, bech32m } from '@scure/base';
import { address, addressColor, addressScript, decodeAddress, encodeAddress, hash160, publicKey } from '../src/address.ts';
import { Counterblock, type FetchLike } from '../src/counterblock.ts';
import { verifyMessage } from '../src/message.ts';
import { getNetwork, taprootActive } from '../src/networks.ts';
import { inspectRaw } from '../src/raw.ts';
import { classifyScript, p2pkhScript, p2trScript } from '../src/script.ts';
import { buildSend, estimateSendFee, type SendParams } from '../src/send.ts';
import { buildSweepStep } from '../src/sweep.ts';
import { parseTx, serializeTxHex, txid, type Tx, type TxOutput } from '../src/tx.ts';
import { verifyTx } from '../src/verdict.ts';

// BIP86 の公式ベクタの最初の受け取りの出力鍵（m/86'/0'/0'/0/0。Bitcoin では bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr）
const OUTPUT_KEY = hexToBytes('a60869f0dbcf1dc659c9cecbaf8050135ea9e8cdc487053f1dc6880949dc684c');

test('P2TR のアドレス: bech32m の witness v1・32 バイト（BIP350）。v0 は bech32 だけ、v1 は bech32m だけ', () => {
  // 人間可読部だけを替えた BIP86 のベクタと同じ符号化になる
  assert.equal(bech32m.encode('bc', [1, ...bech32m.toWords(OUTPUT_KEY)]), 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr');
  const a = encodeAddress(OUTPUT_KEY, 'p2tr', 'mainnet');
  assert.ok(a.startsWith('mona1p'));
  const d = decodeAddress(a);
  assert.equal(d?.type, 'p2tr');
  assert.equal(d?.network, 'mainnet');
  assert.equal(bytesToHex(d!.hash), bytesToHex(OUTPUT_KEY));
  assert.equal(bytesToHex(addressScript(d!)), `5120${bytesToHex(OUTPUT_KEY)}`);
  assert.equal(decodeAddress(a.toUpperCase())?.type, 'p2tr');
  assert.ok(encodeAddress(OUTPUT_KEY, 'p2tr', 'testnet').startsWith('tmona1p'));
  assert.ok(addressColor(a));
  // 不正: v1 を bech32 で、v0 を bech32m で、v1 の 20 バイト、v2
  assert.equal(decodeAddress(bech32.encode('mona', [1, ...bech32.toWords(OUTPUT_KEY)])), null);
  assert.equal(decodeAddress(bech32m.encode('mona', [0, ...bech32m.toWords(new Uint8Array(20))])), null);
  assert.equal(decodeAddress(bech32m.encode('mona', [1, ...bech32m.toWords(new Uint8Array(20))])), null);
  assert.equal(decodeAddress(bech32m.encode('mona', [2, ...bech32m.toWords(OUTPUT_KEY)])), null);
  assert.throws(() => encodeAddress(new Uint8Array(20), 'p2tr', 'mainnet'), /invalid hash length/);
  // スクリプトの分類
  assert.deepEqual(classifyScript(p2trScript(OUTPUT_KEY)), { type: 'p2tr', hash: OUTPUT_KEY });
  // メッセージ署名は検証しない（Taproot には回復できる署名が無い）
  assert.equal(verifyMessage(a, 'm', 'H'.repeat(88)), false);
});

test('有効化の高さ: mainnet は未定（大きな値）、testnet は最初から。高さが分からなければ無効', () => {
  assert.ok(getNetwork('mainnet').taprootHeight > 100_000_000);
  assert.equal(taprootActive('mainnet', 4_185_901), false);
  assert.equal(taprootActive('mainnet', null), false);
  assert.equal(taprootActive('mainnet', undefined), false);
  assert.equal(taprootActive('mainnet', getNetwork('mainnet').taprootHeight - 1), true); // 次のブロックから有効
  assert.equal(taprootActive('mainnet', getNetwork('mainnet').taprootHeight - 2), false);
  assert.equal(taprootActive('testnet', 0), true);
  assert.equal(taprootActive('testnet', null), false);
  assert.equal(taprootActive('testnet', -1), false);
});

// ---- 送金・判定
const KEY = sha256(new TextEncoder().encode('taproot dest key'));
const SELF = hash160(publicKey(KEY));
const FUND: Tx = { version: 2, lockTime: 0, inputs: [{ txid: '11'.repeat(32), vout: 0, script: Uint8Array.of(1), sequence: 0xffffffff }], outputs: [{ value: 100_000_000n, script: p2pkhScript(SELF) }] };
const FUND_ID = txid(FUND);
const unsigned = (outputs: TxOutput[]): string =>
  serializeTxHex({ version: 2, lockTime: 0, outputs, inputs: [{ txid: FUND_ID, vout: 0, script: p2pkhScript(SELF), sequence: 0xffffffff }] });
const toTaproot: TxOutput[] = [{ value: 10_000_000n, script: p2trScript(OUTPUT_KEY) }, { value: 89_970_000n, script: p2pkhScript(SELF) }];

function server(log: string[]): Counterblock {
  const f: FetchLike = async (_u, init) => {
    const body = JSON.parse(init!.body);
    const method = body.method === 'proxy_to_counterpartyd' ? body.params.method : body.method;
    log.push(method);
    let result: unknown = null;
    if (method === 'getrawtransaction_batch') result = { [FUND_ID]: serializeTxHex(FUND) };
    else if (method === 'create_send') result = { tx_hex: unsigned(toTaproot), btc_fee: 1 };
    return { json: async () => ({ jsonrpc: '2.0', id: 0, result }) };
  };
  return new Counterblock('http://x', f, { version: 'v1' });
}

for (const network of ['mainnet', 'testnet'] as const) {
  test(`判定（${network}）: P2TR への出力は、有効化の前・高さが不明なら taproot-inactive。後なら宛先（mona1p…）として示す`, () => {
    const tx = parseTx(unsigned(toTaproot));
    const prevouts = [{ script: p2pkhScript(SELF), value: 100_000_000n }];
    const base = { network, selfHash: SELF } as const;
    assert.ok(verifyTx(tx, prevouts, base).problems.includes('taproot-inactive'));
    const now = verifyTx(tx, prevouts, { ...base, height: 4_185_901 });
    assert.equal(now.problems.includes('taproot-inactive'), network === 'mainnet');
    const after = verifyTx(tx, prevouts, { ...base, height: getNetwork(network).taprootHeight });
    assert.ok(after.allowed, after.problems.join(','));
    assert.equal(after.flow.toOthers[0]!.address, encodeAddress(OUTPUT_KEY, 'p2tr', network));
  });
}

test('送金: P2TR へは MONA だけ。mainnet の今の高さでは、サーバーに頼む前に止める。高さを確かめるのは宛先が P2TR のときだけ', async () => {
  const dest = encodeAddress(OUTPUT_KEY, 'p2tr', 'mainnet');
  const params: SendParams = { network: 'mainnet', source: address(KEY, 'mainnet'), destination: dest, asset: 'MONA', amount: '0.1', feeRate: 200 };
  let asked = 0;
  const height = async () => { asked++; return 4_185_901; };
  const log: string[] = [];
  await assert.rejects(buildSend(server(log), params, true, { height }), /sendAsset: taproot is not active/);
  await assert.rejects(estimateSendFee(server(log), params, { height }), /taproot is not active/);
  await assert.rejects(buildSend(server(log), params), /taproot is not active/); // 高さの手段が無い
  assert.ok(!log.includes('create_send'));
  await assert.rejects(buildSend(server(log), { ...params, asset: 'XMP' }, true, { height }), /taproot destination supports MONA only/);
  assert.equal(asked, 2);
  // 宛先が P2PKH なら高さを聞かない
  await buildSend(server([]), { ...params, destination: address(sha256(Uint8Array.of(9)), 'mainnet') }, true, { height }).catch(() => undefined);
  assert.equal(asked, 2);
});

test('送金（testnet）: 有効なので、P2TR へ MONA を送る tx を検証して通す', async () => {
  const dest = encodeAddress(OUTPUT_KEY, 'p2tr', 'testnet');
  const params: SendParams = { network: 'testnet', source: address(KEY, 'testnet'), destination: dest, asset: 'MONA', amount: '0.1', feeRate: 200 };
  const built = await buildSend(server([]), params, true, { height: async () => 1000 });
  assert.equal(built.fee, 30_000);
});

test('生の取引: P2TR への出力があるときだけ高さを聞く。mainnet の今の高さでは拒否', async () => {
  let asked = 0;
  const heightOf = async () => { asked++; return 4_185_901; };
  const cb = server([]);
  const plain = await inspectRaw(cb, unsigned([{ value: 99_970_000n, script: p2pkhScript(SELF) }]), { network: 'mainnet', selfHash: SELF }, heightOf);
  assert.ok(plain.verdict.allowed);
  assert.equal(asked, 0);
  const tr = await inspectRaw(cb, unsigned(toTaproot), { network: 'mainnet', selfHash: SELF }, heightOf);
  assert.equal(asked, 1);
  assert.ok(tr.verdict.problems.includes('taproot-inactive'));
});

test('引っ越し: P2TR へは引っ越せない（アセット・発行権を入れられない）', async () => {
  const ctx = { network: 'mainnet' as const, source: address(KEY, 'mainnet'), destination: encodeAddress(OUTPUT_KEY, 'p2tr', 'mainnet'), feeRate: 200 };
  await assert.rejects(buildSweepStep(server([]), { kind: 'mona' } as never, ctx as never, 1000), /taproot destination is not supported/);
});

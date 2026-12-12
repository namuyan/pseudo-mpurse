import { test } from 'node:test';
import assert from 'node:assert/strict';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { address, decodeAddress, hash160, publicKey } from '../src/address.ts';
import { arc4 } from '../src/arc4.ts';
import { Counterblock, type FetchLike } from '../src/counterblock.ts';
import { signMessage, verifyMessage } from '../src/message.ts';
import { MP_PREFIX } from '../src/mp.ts';
import { inspectRaw, signInspected } from '../src/raw.ts';
import { p2pkhScript, p2wpkhScript } from '../src/script.ts';
import { buildSend, sendAsset, type SendParams } from '../src/send.ts';
import { sighashWitnessV0 } from '../src/tx-sign.ts';
import { parseTx, serializeTxHex, txid, vsize, type Tx, type TxOutput } from '../src/tx.ts';
import { estimateSignedVsize, verifyTx } from '../src/verdict.ts';

const key = (n: number): Uint8Array => sha256(new TextEncoder().encode(`segwit flow key ${n}`));
const [K0, K1] = [key(0), key(1)] as const;
const H0 = hash160(publicKey(K0));
const H1 = hash160(publicKey(K1));
const SRC = address(K0, 'mainnet', 'p2wpkh');
const SRC_LEGACY = address(K0, 'mainnet');
const DST = address(K1, 'mainnet', 'p2wpkh');
const DST_LEGACY = address(K1, 'mainnet');

/** 送り元（K0 の P2WPKH）の UTXO を作った元の取引（出力 2 つ、各 1 MONA）。witness 付きの取引として返す。 */
const FUND: Tx = {
  version: 2, lockTime: 0,
  inputs: [{ txid: '77'.repeat(32), vout: 0, script: new Uint8Array(0), sequence: 0xffffffff, witness: [Uint8Array.of(1), Uint8Array.of(2)] }],
  outputs: [0, 1].map(() => ({ value: 100_000_000n, script: p2wpkhScript(H0) })),
};
const FUND_ID = txid(FUND);

/** サーバーが組み立てた未署名の tx。`shape`: 9.x（scriptSig 欄に scriptPubKey、witness の置き場所）か 11.x（空）。 */
function unsigned(outputs: TxOutput[], shape: 'v9' | 'v11', inputs = 1): string {
  return serializeTxHex({
    version: 2, lockTime: 0, outputs,
    inputs: Array.from({ length: inputs }, (_, i) =>
      shape === 'v9'
        ? { txid: FUND_ID, vout: i, script: p2wpkhScript(H0), sequence: 0xffffffff, witness: [new Uint8Array(0), new Uint8Array(0)] }
        : { txid: FUND_ID, vout: i, script: new Uint8Array(0), sequence: 0xffffffff },
    ),
  });
}

interface Rec { method: string; params: any }
function server(createResult: unknown, log: Rec[] = []): Counterblock {
  const f: FetchLike = async (_u, init) => {
    const body = JSON.parse(init!.body);
    const method = body.method === 'proxy_to_counterpartyd' ? body.params.method : body.method;
    log.push({ method, params: body.params });
    let result: unknown;
    if (body.method === 'get_assets_info') result = body.params.assetsList.map((a: string) => ({ asset: a, divisible: true }));
    else if (body.method === 'get_normalized_balances') result = [{ asset: 'XMP', quantity: 1_000_000_000 }];
    else if (method === 'getrawtransaction_batch') result = Object.fromEntries(body.params.params.txhash_list.filter((id: string) => id === FUND_ID).map((id: string) => [id, serializeTxHex(FUND)]));
    else if (body.method === 'proxy_to_counterpartyd') result = createResult;
    else if (body.method === 'broadcast_tx') result = txid(parseTx(body.params.signed_tx_hex, { witness: true }));
    return { json: async () => ({ jsonrpc: '2.0', id: 0, result }) };
  };
  return new Counterblock('http://x', f, { version: 'v1' });
}

const base: SendParams = { network: 'mainnet', source: SRC, destination: DST_LEGACY, asset: 'MONA', amount: '0.5', feeRate: 200 };
const pay = (h: Uint8Array, value: bigint, segwit: boolean): TxOutput => ({ value, script: segwit ? p2wpkhScript(h) : p2pkhScript(h) });

for (const shape of ['v9', 'v11'] as const) {
  test(`segwit の送り元から MONA を送る（${shape} の形）: 検証・BIP143 の署名・txid の照合`, async () => {
    const log: Rec[] = [];
    const hex = unsigned([pay(H1, 50_000_000n, false), pay(H0, 49_970_000n, true)], shape);
    const res = await sendAsset(server({ tx_hex: hex, btc_fee: 1 }, log), base, K0);
    assert.equal(res.fee, 30_000);
    const sentHex = log.find((l) => l.method === 'broadcast_tx')!.params.signed_tx_hex as string;
    const sent = parseTx(sentHex, { witness: true });
    assert.equal(res.txHash, txid(sent));
    assert.equal(txid(sent), txid(parseTx(unsigned([pay(H1, 50_000_000n, false), pay(H0, 49_970_000n, true)], 'v11'))));
    const [sig, pub] = sent.inputs[0]!.witness!;
    assert.deepEqual(pub, publicKey(K0));
    assert.equal(sent.inputs[0]!.script.length, 0);
    const digest = sighashWitnessV0(sent, 0, p2pkhScript(H0), 100_000_000n);
    assert.ok(secp256k1.verify(sig!.subarray(0, -1), digest, pub!, { prehash: false, format: 'der' }));
  });
}

test('segwit の送り元: おつりが別の種類（自分の P2PKH）なら「他人への支払い」になり、送らない。鍵とアドレスの種類の食い違いも拒否', async () => {
  const toLegacySelf = unsigned([pay(H1, 50_000_000n, false), pay(H0, 49_970_000n, false)], 'v9');
  await assert.rejects(sendAsset(server({ tx_hex: toLegacySelf, btc_fee: 1 }), base, K0), /unexpected output|pays others/);
  // 送り元が P2PKH なのに、P2WPKH の UTXO を使う tx（自分の鍵でも別のアドレス）は署名しない
  const legacySource = { ...base, source: SRC_LEGACY };
  const hex = unsigned([pay(H1, 50_000_000n, false), pay(H0, 49_970_000n, false)], 'v11');
  await assert.rejects(buildSend(server({ tx_hex: hex, btc_fee: 1 }), legacySource), /rejected \(foreign-input/);
  await assert.rejects(sendAsset(server({ tx_hex: hex, btc_fee: 1 }), base, K1), /the key does not match/);
});

test('segwit の宛先（mona1…）へアセットを送る: enhanced_send の送り先（0x80 の短い形）が依頼と一致する', async () => {
  const body = [2, ...u64(1n), ...u64(12_345n), 0x80, ...H1];
  const enc = arc4(hexBytes(FUND_ID), Uint8Array.from([...MP_PREFIX, ...body]));
  const data: TxOutput = { value: 0n, script: Uint8Array.from([0x6a, enc.length, ...enc]) };
  // ARC4 の鍵は最初の入力の txid（= FUND_ID）
  const hex = unsigned([data, pay(H0, 99_970_000n, true)], 'v9');
  const params: SendParams = { ...base, destination: DST, asset: 'XMP', amount: '0.00012345' };
  const built = await buildSend(server({ tx_hex: hex, btc_fee: 1 }), params);
  assert.equal(built.fee, 30_000);
  // 送り先が違う（自分の P2PKH）メッセージは拒否する
  const other = [2, ...u64(1n), ...u64(12_345n), 50, ...H1];
  const enc2 = arc4(hexBytes(FUND_ID), Uint8Array.from([...MP_PREFIX, ...other]));
  const hex2 = unsigned([{ value: 0n, script: Uint8Array.from([0x6a, enc2.length, ...enc2]) }, pay(H0, 99_970_000n, true)], 'v9');
  await assert.rejects(buildSend(server({ tx_hex: hex2, btc_fee: 1 }), params), /unexpected recipient/);
});

test('生の取引（signRawTransaction）: segwit のアカウントで判定し、署名する。witness に中身のある tx は拒否する', async () => {
  const options = { network: 'mainnet' as const, selfHash: H0, selfType: 'p2wpkh' as const };
  const hex = unsigned([pay(H1, 150_000_000n, false), pay(H0, 49_000_000n, true)], 'v9', 2);
  const inspected = await inspectRaw(server(null), hex, options);
  assert.ok(inspected.verdict.allowed, inspected.verdict.problems.join(','));
  assert.deepEqual(inspected.verdict.flow.toOthers, [{ address: DST_LEGACY, value: 150_000_000n }]);
  assert.equal(inspected.verdict.flow.toSelf, 49_000_000n);
  const signed = signInspected(inspected, K0, options);
  assert.equal(signed.tx.inputs.filter((i) => i.witness?.length === 2).length, 2);
  // 同じ tx を、P2PKH のアカウントとして判定すると、入力は他人のもの
  assert.ok((await inspectRaw(server(null), hex, { network: 'mainnet', selfHash: H0 })).verdict.problems.includes('foreign-input'));
  // 置き場所ではない witness（署名済みのもの）は拒否する
  const tx = parseTx(hex, { witness: true });
  const tampered = serializeTxHex({ ...tx, inputs: tx.inputs.map((i) => ({ ...i, witness: [Uint8Array.of(1), new Uint8Array(0)] })) });
  assert.ok((await inspectRaw(server(null), tampered, options)).verdict.problems.includes('input-script-mismatch'));
});

test('verifyTx: 自分の P2WPKH へのおつりは自分宛て。宛先は実際のアドレス（bech32）で示す。署名後の仮想サイズで手数料を見る', () => {
  const tx = parseTx(unsigned([pay(H1, 10_000n, true), pay(H0, 99_960_000n, true)], 'v11'));
  const prevouts = [{ script: p2wpkhScript(H0), value: 100_000_000n }];
  const v = verifyTx(tx, prevouts, { network: 'mainnet', selfHash: H0, selfType: 'p2wpkh' });
  assert.ok(v.allowed);
  assert.deepEqual(v.flow.toOthers, [{ address: DST, value: 10_000n }]);
  assert.equal(v.flow.toSelf, 99_960_000n);
  // 1 入力・2 出力の P2WPKH は約 141 vB（P2PKH なら約 226 B）
  assert.ok(v.flow.size >= 140 && v.flow.size <= 142, String(v.flow.size));
  assert.ok(vsize(tx) < v.flow.size); // 未署名より大きい
  const legacy = parseTx(serializeTxHex({ ...tx, outputs: [pay(H1, 10_000n, false), pay(H0, 99_960_000n, false)] }));
  const lv = estimateSignedVsize(legacy, [{ script: p2pkhScript(H0), value: 100_000_000n }]);
  assert.ok(lv >= 225 && lv <= 227, String(lv));
});

test('メッセージの署名: segwit のアドレスは header 39〜42（BIP137）。31〜34 の署名も検証できる。アドレスの種類を取り違えない', () => {
  const msg = 'hello segwit';
  const sig = signMessage(K0, msg, 'p2wpkh');
  const header = Buffer.from(sig, 'base64')[0]!;
  assert.ok(header >= 39 && header <= 42);
  assert.ok(verifyMessage(SRC, msg, sig));
  assert.ok(!verifyMessage(SRC_LEGACY, msg, sig)); // P2PKH のアドレスでは 39〜42 を受け付けない
  const legacySig = signMessage(K0, msg);
  assert.ok(verifyMessage(SRC_LEGACY, msg, legacySig));
  assert.ok(verifyMessage(SRC, msg, legacySig)); // 圧縮公開鍵の署名（種類を区別しない実装）
  assert.ok(!verifyMessage(SRC, 'other', sig));
  assert.ok(!verifyMessage(DST, msg, sig));
  assert.equal(decodeAddress(SRC)?.type, 'p2wpkh');
});

function u64(n: bigint): number[] {
  return Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(56 - 8 * i)) & 0xffn));
}
function hexBytes(s: string): Uint8Array {
  return Uint8Array.from(s.match(/../gu) ?? [], (x) => parseInt(x, 16));
}

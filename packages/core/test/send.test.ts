import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { address, decodeAddress, hash160, publicKey } from '../src/address.ts';
import { Counterblock, type FetchLike } from '../src/counterblock.ts';
import { checkSendOutputs, buildSend, sendAsset, type SendParams } from '../src/send.ts';
import { p2pkhScript } from '../src/script.ts';
import { parseTx, serializeTxHex, txid, type Tx, type TxOutput } from '../src/tx.ts';

const key = (n: number): Uint8Array => sha256(new TextEncoder().encode(`send test key ${n}`));
const [K0, K1, K2] = [key(0), key(1), key(2)] as const;
const SRC = address(K0, 'mainnet');
const DST = address(K1, 'mainnet');
const out = (k: Uint8Array, value: bigint): TxOutput => ({ value, script: p2pkhScript(hash160(publicKey(k))) });
const data = (value = 0n): TxOutput => ({ value, script: Uint8Array.of(0x6a, 4, 1, 2, 3, 4) });
const unsigned = (outputs: TxOutput[], inputKeys: Uint8Array[] = [K0, K0]): string =>
  serializeTxHex({
    version: 1, lockTime: 0, outputs,
    inputs: inputKeys.map((k, i) => ({ txid: 'ab'.repeat(31) + (i + 16).toString(16), vout: i, script: p2pkhScript(hash160(publicKey(k))), sequence: 0xffffffff })),
  });

interface Rec { method: string; params: any }
/** create_send は `createSendResult` を返し、broadcast_tx は受け取った tx の txid を返す偽のサーバー。 */
function server(createSendResult: unknown, log: Rec[] = [], broadcast?: (hex: string) => unknown): Counterblock {
  const f: FetchLike = async (_u, init) => {
    const body = JSON.parse(init.body);
    log.push({ method: body.method === 'proxy_to_counterpartyd' ? body.params.method : body.method, params: body.params });
    let result: unknown;
    if (body.method === 'get_assets_info') result = body.params.assetsList.map((a: string) => ({ asset: a, divisible: a !== 'INDIV' }));
    else if (body.method === 'proxy_to_counterpartyd') result = createSendResult;
    else if (body.method === 'broadcast_tx') result = broadcast ? broadcast(body.params.signed_tx_hex) : txid(parseTx(body.params.signed_tx_hex));
    return { json: async () => ({ jsonrpc: '2.0', id: 0, result }) };
  };
  return new Counterblock('http://x', f);
}
const base: SendParams = { network: 'mainnet', source: SRC, destination: DST, asset: 'MONA', amount: '1.5', feeRate: 101 };
const monaTx = (): string => unsigned([out(K1, 150_000_000n), out(K0, 98_000_000n)]);

test('MONA の送金: create_send の引数、全入力の署名、ブロードキャスト、txid', async () => {
  const log: Rec[] = [];
  const cb = server({ tx_hex: monaTx(), btc_fee: 22600 }, log);
  const res = await sendAsset(cb, base, K0);
  const createSend = log.find((l) => l.method === 'create_send')!;
  assert.deepEqual(createSend.params.params, {
    source: SRC, destination: DST, asset: 'MONA', quantity: 150_000_000, memo: '', memo_is_hex: false,
    fee_per_kb: 101_000, allow_unconfirmed_inputs: true, extended_tx_info: true, disable_utxo_locks: false,
  });
  const sentHex = log.find((l) => l.method === 'broadcast_tx')!.params.signed_tx_hex as string;
  const sent = parseTx(sentHex);
  assert.ok(sent.inputs.every((i) => i.script.length > 100)); // 署名済み（<署名> <公開鍵>）
  assert.equal(res.txHash, txid(sent));
  assert.equal(res.fee, 22600);
});

test('見積もり（buildSend）は UTXO をロックしない。トークンの送金とメモの引数', async () => {
  const log: Rec[] = [];
  const tokenTx = unsigned([out(K1, 5460n), data(), out(K0, 1_000_000n)]);
  const cb = server({ tx_hex: tokenTx, btc_fee: 15000 }, log);
  const built = await buildSend(cb, { ...base, asset: 'XMP', amount: 2, memoType: 'hex', memoValue: 'ABcd' });
  assert.equal(built.quantity, 200_000_000);
  assert.equal(built.fee, 15000);
  const p = log.find((l) => l.method === 'create_send')!.params.params;
  assert.deepEqual([p.memo, p.memo_is_hex, p.disable_utxo_locks, p.quantity], ['ABcd', true, true, 200_000_000]);
  // indivisible は整数のまま、plain のメモ
  const log2: Rec[] = [];
  await buildSend(server({ tx_hex: tokenTx, btc_fee: 1 }, log2), { ...base, asset: 'INDIV', amount: '3', memoType: 'plain', memoValue: 'hi' });
  const p2 = log2.find((l) => l.method === 'create_send')!.params.params;
  assert.deepEqual([p2.quantity, p2.memo, p2.memo_is_hex], [3, 'hi', false]);
});

test('パラメータの検査: アドレス・ネットワーク・数量・メモ・手数料率', async () => {
  const cb = server({ tx_hex: monaTx(), btc_fee: 1 });
  const bad = (patch: Partial<SendParams>, m: RegExp) => assert.rejects(buildSend(cb, { ...base, ...patch }), m);
  await bad({ source: 'x' }, /invalid source address/);
  await bad({ source: DST.replace(/^M/u, 'N') }, /invalid source address/);
  await bad({ source: address(K0, 'testnet') }, /invalid source address/);
  await bad({ destination: 'abc' }, /invalid destination address/);
  await bad({ destination: address(K1, 'testnet') }, /invalid destination address/);
  await bad({ asset: '' }, /invalid asset/);
  await bad({ amount: 0 }, /invalid amount/);
  await bad({ amount: '0.000000001' }, /invalid amount/);
  await bad({ amount: 'x' }, /invalid amount/);
  await bad({ asset: 'INDIV', amount: '1.5' }, /invalid amount/);
  await bad({ memoType: 'hex', memoValue: 'abc' }, /invalid hex memo/);
  await bad({ memoType: 'bin' as never }, /invalid memo type/);
  await bad({ feeRate: 0 }, /invalid fee rate/);
  await bad({ feeRate: '1.0005' }, /invalid fee rate/);
});

test('サーバーの tx を信用しない: 宛先以外への出力・金額の違い・大きすぎるデータ出力', async () => {
  const attacker = out(K2, 150_000_000n);
  const cases: [string, TxOutput[], RegExp][] = [
    ['攻撃者宛ての出力', [out(K1, 150_000_000n), attacker, out(K0, 1n)], /unexpected output/],
    ['MONA の宛先への金額が多い', [out(K1, 150_000_001n), out(K0, 1n)], /unexpected amount/],
    ['MONA の宛先への金額が少ない', [out(K1, 149_999_999n)], /unexpected amount/],
    ['宛先への出力が無い', [out(K0, 150_000_000n)], /unexpected amount/],
    ['MONA だけの送金にデータ出力（OP_RETURN）', [out(K1, 150_000_000n), data(0n), out(K0, 1n)], /unexpected data output in a MONA transfer/],
    ['OP_RETURN に金額（トークンでも）', [out(K1, 150_000_000n), data(1n)], /unexpected (output|data output)/],
    ['標準でない出力', [out(K1, 150_000_000n), { value: 0n, script: Uint8Array.of(0x51) }], /unexpected output/],
  ];
  for (const [name, outputs, m] of cases) {
    await assert.rejects(sendAsset(server({ tx_hex: unsigned(outputs), btc_fee: 1 }), base, K0), m, name);
  }
  // トークン: 宛先への金額が大きい、multisig の金額が大きい
  const token = { ...base, asset: 'XMP' };
  await assert.rejects(sendAsset(server({ tx_hex: unsigned([out(K1, 100_001n), out(K0, 1n)]), btc_fee: 1 }), token, K0), /unexpected amount/);
  const k = publicKey(K2);
  const script = Uint8Array.of(0x51, 33, ...k, 33, ...k, 0x52, 0xae);
  const okTx = unsigned([out(K1, 5460n), { value: 100_000n, script }, out(K0, 1n)]);
  await buildSend(server({ tx_hex: okTx, btc_fee: 1 }), token); // 上限ちょうどは通る
  const bigTx = unsigned([out(K1, 5460n), { value: 100_001n, script }, out(K0, 1n)]);
  await assert.rejects(buildSend(server({ tx_hex: bigTx, btc_fee: 1 }), token), /unexpected output/);
});

test('署名できない入力が残る tx、鍵の不一致、不正な応答、txid の不一致は拒否する', async () => {
  const ok = [out(K1, 150_000_000n), out(K0, 1n)];
  await assert.rejects(sendAsset(server({ tx_hex: unsigned(ok, [K0, K2]), btc_fee: 1 }), base, K0), /could not sign all inputs/);
  await assert.rejects(sendAsset(server({ tx_hex: unsigned(ok), btc_fee: 1 }), base, K2), /does not match the source/);
  for (const r of [null, {}, { tx_hex: 5, btc_fee: 1 }, { tx_hex: unsigned(ok), btc_fee: -1 }, { tx_hex: unsigned(ok), btc_fee: 1.5 }, { tx_hex: unsigned(ok), btc_fee: '1' }]) {
    await assert.rejects(buildSend(server(r), base), /unexpected create_send response/);
  }
  await assert.rejects(buildSend(server({ tx_hex: '0100', btc_fee: 1 }), base), /^Error: tx: /);
  await assert.rejects(sendAsset(server({ tx_hex: unsigned(ok), btc_fee: 1 }, [], () => 'ff'.repeat(32)), base, K0), /txid mismatch/);
  // サーバーのエラー（{ error }）はそのまま通る
  const failing = new Counterblock('http://x', async () => ({ json: async () => ({ error: { code: -32000, message: 'Insufficient' } }) }));
  await assert.rejects(sendAsset(failing, base, K0), (e: any) => e.error?.message === 'Insufficient');
});

test('checkSendOutputs: 自分宛ての送金は、宛先への金額を検査しない。P2SH の宛先に対応する', () => {
  const src = decodeAddress(SRC)!;
  const tx = (outputs: TxOutput[]): Tx => parseTx(unsigned(outputs));
  checkSendOutputs(tx([out(K0, 5n), out(K0, 7n)]), { source: src, destination: src, asset: 'MONA', quantity: 1 });
  const hash = new Uint8Array(20).fill(7);
  const p2sh = { type: 'p2sh' as const, network: 'mainnet' as const, hash };
  const script = new Uint8Array([0xa9, 20, ...hash, 0x87]);
  checkSendOutputs(tx([{ value: 100n, script }, out(K0, 1n)]), { source: src, destination: p2sh, asset: 'MONA', quantity: 100 });
  assert.throws(() => checkSendOutputs(tx([{ value: 100n, script: p2pkhScript(hash) }]), { source: src, destination: p2sh, asset: 'MONA', quantity: 100 }), /unexpected output/);
  assert.equal(bytesToHex(hash).length, 40);
});

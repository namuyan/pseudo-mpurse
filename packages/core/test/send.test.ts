import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { address, decodeAddress, hash160, publicKey } from '../src/address.ts';
import { arc4 } from '../src/arc4.ts';
import { Counterblock, type FetchLike } from '../src/counterblock.ts';
import { fakeServer, rawTx, type Call } from './_server.ts';
import { MP_PREFIX } from '../src/mp.ts';
import type { PrevOutCache } from '../src/raw.ts';
import { checkSendOutputs, buildSend, estimateSendFee, MAX_SEND_INPUTS, sendAsset, type SendParams } from '../src/send.ts';
import { p2pkhScript } from '../src/script.ts';
import { parseTx, serializeTxHex, txid, type Tx, type TxOutput } from '../src/tx.ts';

const key = (n: number): Uint8Array => sha256(new TextEncoder().encode(`send test key ${n}`));
const [K0, K1, K2] = [key(0), key(1), key(2)] as const;
const SRC = address(K0, 'mainnet');
const DST = address(K1, 'mainnet');
const out = (k: Uint8Array, value: bigint): TxOutput => ({ value, script: p2pkhScript(hash160(publicKey(k))) });
const data = (value = 0n): TxOutput => ({ value, script: Uint8Array.of(0x6a, 4, 1, 2, 3, 4) });
/** 送り元の UTXO を作った元の取引（出力 4 つ。各 `sat`、送り元（K0）の P2PKH）。`unsigned()` の入力 i は、この取引の vout i を使う。 */
const funding = (sat: bigint): Tx => ({
  version: 1, lockTime: 0,
  inputs: [{ txid: '99'.repeat(32), vout: 0, script: Uint8Array.of(0x51), sequence: 0xffffffff }],
  outputs: Array.from({ length: 4 }, () => ({ value: sat, script: p2pkhScript(hash160(publicKey(K0))) })),
});
/** 既定の元の取引（各 1.240113 MONA。入力 2 つで 2.480226 MONA）。 */
const FUND = funding(124_011_300n);
/** `unsigned()` の最初の入力の txid（MP のデータの ARC4 の鍵）。 */
const FIRST_TXID = txid(FUND);
const hex = (s: string): Uint8Array => Uint8Array.from(s.match(/../gu) ?? [], (x) => parseInt(x, 16));
const u64 = (n: bigint): number[] => Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(56 - 8 * i)) & 0xffn));
const XMP = 1n;
const INDIV = [...'INDIV'].reduce((n, c) => n * 26n + BigInt(c.charCodeAt(0) - 65), 0n);
/** MP のデータ（種別 + 本体）を、OP_RETURN の出力にする（ノードと同じ: PREFIX を付けて、最初の入力の txid で ARC4）。 */
function opReturn(body: number[], value = 0n): TxOutput {
  const enc = arc4(hex(FIRST_TXID), Uint8Array.from([...MP_PREFIX, ...body]));
  return { value, script: Uint8Array.from([0x6a, ...(enc.length > 75 ? [0x4c, enc.length] : [enc.length]), ...enc]) };
}
/** enhanced_send（ID 2）: アセット・数量・送り先（P2PKH）・メモ。 */
const enhanced = (asset: bigint, quantity: bigint, to: Uint8Array, memo: number[] = []): TxOutput =>
  opReturn([2, ...u64(asset), ...u64(quantity), 50, ...hash160(publicKey(to)), ...memo]);
/** 旧い send（ID 0。4 バイトの種別）: アセット・数量。送り先は出力。 */
const classic = (asset: bigint, quantity: bigint): TxOutput => opReturn([0, 0, 0, 0, ...u64(asset), ...u64(quantity)]);
/** 中身が空の MP のデータを運ぶ multisig（鍵は第三者のもの）。 */
function emptyDataMultisig(value: bigint): TxOutput {
  const plain = new Uint8Array(62);
  plain.set([MP_PREFIX.length, ...MP_PREFIX]);
  const enc = arc4(hex(FIRST_TXID), plain);
  const keys = [Uint8Array.from([2, ...enc.slice(0, 31), 0]), Uint8Array.from([2, ...enc.slice(31), 0]), publicKey(K2)];
  return { value, script: Uint8Array.from([0x51, ...keys.flatMap((k) => [33, ...k]), 0x53, 0xae]) };
}
const unsigned = (outputs: TxOutput[], inputKeys: Uint8Array[] = [K0, K0], fund: Tx = FUND): string =>
  serializeTxHex({
    version: 1, lockTime: 0, outputs,
    inputs: inputKeys.map((k, i) => ({ txid: txid(fund), vout: i, script: p2pkhScript(hash160(publicKey(k))), sequence: 0xffffffff })),
  });

interface Rec { method: string; params: any }
interface ServerOptions {
  /** `getrawtransaction_batch` が答える元の取引。既定は `FUND`。 */
  readonly funds?: readonly Tx[];
  /** `getrawtransaction_batch` の応答を差し替える。 */
  readonly rawTxs?: (ids: readonly string[]) => unknown;
  readonly assetInfo?: (asset: string) => unknown;
  /** 送り元の残高（`get_normalized_balances`）。既定は `BALANCES`。 */
  readonly balances?: readonly unknown[];
}
/** 既定の残高（最小単位）: 十分な XMP・INDIV・サブアセット。 */
const SUB = 95_428_956_661_682_177n; // 26^12 + 1
const BALANCES = [
  { asset: 'XMP', quantity: 1_000_000_000_000 },
  { asset: 'INDIV', quantity: 1000 },
  { asset: `A${SUB}`, quantity: 1000 },
];
/** create_send は `createSendResult` を返し、broadcast_tx は受け取った tx の txid を返す偽のサーバー。 */
function server(createSendResult: unknown, log: Rec[] = [], broadcast?: (hex: string) => unknown, options: ServerOptions = {}): Counterblock {
  const f: FetchLike = async (_u, init) => {
    const body = JSON.parse(init!.body);
    log.push({ method: body.method === 'proxy_to_counterpartyd' ? body.params.method : body.method, params: body.params });
    let result: unknown;
    if (body.method === 'get_assets_info') result = body.params.assetsList.map((a: string) => options.assetInfo?.(a) ?? { asset: a, divisible: a !== 'INDIV' });
    else if (body.method === 'get_normalized_balances') result = options.balances ?? BALANCES;
    else if (body.method === 'proxy_to_counterpartyd' && body.params.method === 'getrawtransaction_batch') {
      const ids: string[] = body.params.params.txhash_list;
      const funds = new Map((options.funds ?? [FUND]).map((t) => [txid(t), serializeTxHex(t)]));
      result = options.rawTxs ? options.rawTxs(ids) : Object.fromEntries(ids.filter((id) => funds.has(id)).map((id) => [id, funds.get(id)]));
    } else if (body.method === 'proxy_to_counterpartyd') result = createSendResult;
    else if (body.method === 'broadcast_tx') result = broadcast ? broadcast(body.params.signed_tx_hex) : txid(parseTx(body.params.signed_tx_hex));
    return { json: async () => ({ jsonrpc: '2.0', id: 0, result }) };
  };
  return new Counterblock('http://x', f, { version: 'v1' });
}
const base: SendParams = { network: 'mainnet', source: SRC, destination: DST, asset: 'MONA', amount: '1.5', feeRate: 101 };
/** 入力 2 つ（248,022,600 sat）− 出力（248,000,000 sat）= 手数料 22,600 sat。 */
const monaTx = (): string => unsigned([out(K1, 150_000_000n), out(K0, 98_000_000n)]);
/** アセットの送金の tx（enhanced_send + おつり）。手数料は 15,000 sat。 */
const CHANGE = 248_007_600n;
const tokenTx = (payload: TxOutput, more: TxOutput[] = []): string => unsigned([payload, ...more, out(K0, CHANGE)]);

test('MONA の送金: create_send の引数、全入力の署名、ブロードキャスト、txid', async () => {
  const log: Rec[] = [];
  const cb = server({ tx_hex: monaTx(), btc_fee: 1 }, log); // サーバーが申告する手数料（1）は使わない
  const res = await sendAsset(cb, base, K0);
  const createSend = log.find((l) => l.method === 'create_send')!;
  assert.deepEqual(createSend.params.params, {
    source: SRC, destination: DST, asset: 'MONA', quantity: 150_000_000, memo: null,
    fee_per_kb: 101_000, allow_unconfirmed_inputs: true, extended_tx_info: true, disable_utxo_locks: false,
  });
  const sentHex = log.find((l) => l.method === 'broadcast_tx')!.params.signed_tx_hex as string;
  const sent = parseTx(sentHex);
  assert.ok(sent.inputs.every((i) => i.script.length > 100)); // 署名済み（<署名> <公開鍵>）
  assert.equal(res.txHash, txid(sent));
  assert.equal(res.fee, 22600);
});

test('見積もり（buildSend）は UTXO をロックしない。トークンの送金とメモの引数。手数料は tx から計算する', async () => {
  const log: Rec[] = [];
  const cb = server({ tx_hex: tokenTx(enhanced(XMP, 200_000_000n, K1, [0xab, 0xcd])), btc_fee: 1 }, log);
  const built = await buildSend(cb, { ...base, asset: 'XMP', amount: 2, memoType: 'hex', memoValue: 'ABcd' });
  assert.equal(built.quantity, 200_000_000);
  assert.equal(built.fee, 15000); // 入力 − 出力（サーバーの申告の 1 ではない）
  const p = log.find((l) => l.method === 'create_send')!.params.params;
  assert.deepEqual([p.memo, p.memo_is_hex, p.disable_utxo_locks, p.quantity], ['ABcd', true, true, 200_000_000]);
  // indivisible は整数のまま、plain のメモ
  const log2: Rec[] = [];
  const hi = [...new TextEncoder().encode('hi')];
  await buildSend(server({ tx_hex: tokenTx(enhanced(INDIV, 3n, K1, hi)), btc_fee: 1 }, log2), { ...base, asset: 'INDIV', amount: '3', memoType: 'plain', memoValue: 'hi' });
  const p2 = log2.find((l) => l.method === 'create_send')!.params.params;
  assert.deepEqual([p2.quantity, p2.memo, p2.memo_is_hex], [3, 'hi', false]);
  // 旧い send（送り先は出力）も、依頼どおりなら通る
  await buildSend(server({ tx_hex: unsigned([out(K1, 5460n), classic(XMP, 200_000_000n), out(K0, CHANGE - 5460n)]), btc_fee: 1 }), { ...base, asset: 'XMP', amount: 2 });
});

test('アセットの送金: 埋め込まれたメッセージが依頼と違えば、署名しない', async () => {
  const token: SendParams = { ...base, asset: 'XMP', amount: 2 };
  const q = 200_000_000n;
  const cases: [string, string, RegExp, Partial<SendParams>?][] = [
    ['送り先が第三者', tokenTx(enhanced(XMP, q, K2)), /unexpected recipient/],
    ['別のアセット', tokenTx(enhanced(INDIV, q, K1)), /unexpected recipient/],
    ['数量が違う', tokenTx(enhanced(XMP, q + 1n, K1)), /unexpected recipient/],
    ['頼んでいないメモ', tokenTx(enhanced(XMP, q, K1, [1])), /unexpected send/],
    ['メモが違う', tokenTx(enhanced(XMP, q, K1, [0xab, 0xce])), /unexpected send/, { memoType: 'hex', memoValue: 'abcd' }],
    ['メモが無い', tokenTx(enhanced(XMP, q, K1)), /unexpected send/, { memoType: 'plain', memoValue: 'hi' }],
    ['旧い send にメモの依頼', unsigned([out(K1, 5460n), classic(XMP, q), out(K0, CHANGE - 5460n)]), /unexpected send/, { memoType: 'plain', memoValue: 'hi' }],
    ['旧い send で、送り先の出力が第三者', unsigned([out(K2, 5460n), classic(XMP, q), out(K0, CHANGE - 5460n)]), /unexpected output/],
    ['送金ではないメッセージ（sweep）', tokenTx(opReturn([4, 50, ...hash160(publicKey(K1)), 3])), /rejected \(.*mp-sweep/],
    ['送金ではないメッセージ（destroy）', tokenTx(opReturn([110, ...u64(XMP), ...u64(q), 0, 0, 0, 0, 0, 0, 0, 0])), /unexpected recipient/],
    ['MP として読めないデータ', unsigned([out(K1, 5460n), data(), out(K0, CHANGE - 5460n)]), /rejected \(.*unexplained-output/],
    ['データが無い（送り先への少額だけ）', unsigned([out(K1, 5460n), out(K0, CHANGE - 5460n)]), /not a Monaparty transaction/],
    ['enhanced_send に、送り先への余計な出力', unsigned([out(K1, 5460n), enhanced(XMP, q, K1), out(K0, CHANGE - 5460n)]), /unexpected send/],
    ['第三者の鍵の multisig（空のデータ）をいくつも足す', unsigned([enhanced(XMP, q, K1), emptyDataMultisig(100_000n), emptyDataMultisig(100_000n), emptyDataMultisig(100_000n), out(K0, CHANGE - 300_000n)]), /unexpected data outputs/],
    ['おつりを減らして手数料に回す', unsigned([enhanced(XMP, q, K1), out(K0, 1000n)]), /rejected \(.*fee-too-high/],
  ];
  for (const [name, txHex, m, patch] of cases) {
    await assert.rejects(sendAsset(server({ tx_hex: txHex, btc_fee: 15000 }), { ...token, ...patch }, K0), m, name);
    await assert.rejects(buildSend(server({ tx_hex: txHex, btc_fee: 15000 }), { ...token, ...patch }), m, `${name}（見積もり）`);
  }
  // 入力の金額が合わない（出力のほうが多い）
  const small = funding(100_000_000n);
  const over = unsigned([out(K1, 150_000_000n), out(K0, 98_000_000n)], [K0, K0], small);
  await assert.rejects(buildSend(server({ tx_hex: over, btc_fee: 1 }, [], undefined, { funds: [small] }), base), /rejected \(.*fee-negative/);
});

test('MONA の送金: おつりを減らして手数料に回した tx には署名しない', async () => {
  const burn = unsigned([out(K1, 150_000_000n), out(K0, 1000n)]); // 約 0.98 MONA が手数料になる
  await assert.rejects(sendAsset(server({ tx_hex: burn, btc_fee: 22600 }), base, K0), /rejected \(.*fee-too-high/);
  await assert.rejects(buildSend(server({ tx_hex: burn, btc_fee: 22600 }), base), /rejected \(.*fee-too-high/);
});

test('前の出力の金額を偽れない: 元の取引の txid を照合する（おつりを手数料に回し、入力を少なく申告しても見破る）', async () => {
  const burn = unsigned([out(K1, 150_000_000n), out(K0, 1000n)]); // 本当は約 0.98 MONA が手数料になる
  // 入力を 0.75 MONA ずつと申告すれば、手数料はふつうに見える。しかし、その取引の txid は入力が指す txid と違う
  const lie = funding(75_011_300n);
  const rawTxs = (ids: readonly string[]) => Object.fromEntries(ids.map((id) => [id, serializeTxHex(lie)]));
  await assert.rejects(sendAsset(server({ tx_hex: burn, btc_fee: 22600 }, [], undefined, { rawTxs }), base, K0), /previous transaction mismatch/);
  // 元の取引が取れなければ、送らない
  await assert.rejects(buildSend(server({ tx_hex: monaTx(), btc_fee: 1 }, [], undefined, { funds: [] }), base), /previous transaction not found/);
});

test('アセットの数量: 分割の可否が真偽値でない・以前と違う・残高を超えるなら、送らない', async () => {
  const send = (txHex: string, params: Partial<SendParams>, options: ServerOptions = {}, known?: (a: string) => boolean | undefined) =>
    buildSend(server({ tx_hex: txHex, btc_fee: 1 }, [], undefined, options), { ...base, ...params }, true, known ? { knownDivisible: known } : {});
  const indiv = tokenTx(enhanced(INDIV, 3n, K1));
  await send(indiv, { asset: 'INDIV', amount: '3' }, {}, () => false); // 以前と同じ（分割できない）
  // 分割できない INDIV を「分割できる」と偽ると、「3」は 300,000,000 単位になる: 以前に見た値と違うので送らない
  const lieDivisible = (a: string) => ({ asset: a, divisible: true });
  const amplified = tokenTx(enhanced(INDIV, 300_000_000n, K1));
  await assert.rejects(send(amplified, { asset: 'INDIV', amount: '3' }, { assetInfo: lieDivisible }, () => false), /divisibility changed/);
  // 以前に見ていなくても、残高（1000 単位）を超えるので送らない
  await assert.rejects(send(amplified, { asset: 'INDIV', amount: '3' }, { assetInfo: lieDivisible }), /insufficient asset balance/);
  // 分割の可否が無い応答は、分割できるとみなさない
  await assert.rejects(send(indiv, { asset: 'INDIV', amount: '3' }, { assetInfo: (a) => ({ asset: a }) }), /unexpected asset info/);
  // 残高が無い・足りない・読めない
  const xmp = tokenTx(enhanced(XMP, 200_000_000n, K1));
  await send(xmp, { asset: 'XMP', amount: 2 }, { balances: [{ asset: 'XMP', quantity: '200000000' }] }); // ちょうどは通る
  for (const balances of [[], [{ asset: 'XMP', quantity: 199_999_999 }], [{ asset: 'XMP', normalized_quantity: 5 }], [{ asset: 'XMP', quantity: 'x' }]]) {
    await assert.rejects(send(xmp, { asset: 'XMP', amount: 2 }, { balances }), /insufficient asset balance/);
  }
  // MONA の送金は、アセットの残高を見ない
  const log: Rec[] = [];
  await buildSend(server({ tx_hex: monaTx(), btc_fee: 1 }, log), base, true, { knownDivisible: () => false });
  assert.equal(log.some((l) => l.method === 'get_normalized_balances'), false);
});

test('サブアセットを表示名で指定したときだけ、サーバーが答えた A… の名前で照合する', async () => {
  const numeric = SUB;
  const info = (asset: string) => ({ asset: `A${numeric}`, asset_longname: asset, divisible: false });
  const tx = tokenTx(enhanced(numeric, 3n, K1));
  await buildSend(server({ tx_hex: tx, btc_fee: 1 }, [], undefined, { assetInfo: info }), { ...base, asset: 'PARENT.child', amount: '3' });
  // 表示名でない依頼に、別の名前を答える
  const lie = (): unknown => ({ asset: 'XMP', divisible: false });
  await assert.rejects(buildSend(server({ tx_hex: tokenTx(enhanced(XMP, 3n, K1)), btc_fee: 1 }, [], undefined, { assetInfo: lie }), { ...base, asset: 'INDIV', amount: '3' }), /unexpected asset info/);
  // 表示名の依頼に、A… でない名前・違う表示名を答える
  const lie2 = (asset: string): unknown => ({ asset: 'XMP', asset_longname: asset, divisible: false });
  await assert.rejects(buildSend(server({ tx_hex: tx, btc_fee: 1 }, [], undefined, { assetInfo: lie2 }), { ...base, asset: 'PARENT.child', amount: '3' }), /unexpected asset info/);
  const lie3 = (): unknown => ({ asset: `A${numeric}`, asset_longname: 'OTHER.name', divisible: false });
  await assert.rejects(buildSend(server({ tx_hex: tx, btc_fee: 1 }, [], undefined, { assetInfo: lie3 }), { ...base, asset: 'PARENT.child', amount: '3' }), /unexpected asset info/);
});

test('estimateSendFee は前の出力を取らない。buildSend は、取得済みの前の出力を取り直さない。入力が多すぎる tx は拒否する', async () => {
  const count = (log: Rec[]): number => log.filter((l) => l.method === 'getrawtransaction_batch').length;
  const log: Rec[] = [];
  assert.equal(await estimateSendFee(server({ tx_hex: monaTx(), btc_fee: 22600 }, log), base), 22600);
  assert.equal(count(log), 0);
  const cache: PrevOutCache = new Map();
  const log2: Rec[] = [];
  const cb = server({ tx_hex: monaTx(), btc_fee: 1 }, log2);
  await buildSend(cb, base, true, { prevouts: cache });
  assert.equal(count(log2), 1); // 入力 2 つは同じ元の取引なので、1 回で取る
  await sendAsset(cb, base, K0, { prevouts: cache });
  assert.equal(count(log2), 1);
  const many = unsigned([out(K1, 150_000_000n), out(K0, 1n)], Array.from({ length: MAX_SEND_INPUTS + 1 }, () => K0));
  await assert.rejects(buildSend(server({ tx_hex: many, btc_fee: 1 }), base), /too many inputs/);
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
  // 上限ちょうどは、出力の形の検査（checkSendOutputs）は通る。ただし MP のデータとして読めないので、署名はしない
  checkSendOutputs(parseTx(okTx), { source: decodeAddress(SRC)!, destination: decodeAddress(DST)!, asset: 'XMP', quantity: 1 });
  await assert.rejects(buildSend(server({ tx_hex: okTx, btc_fee: 1 }), token), /rejected \(.*unexplained-output/);
  const bigTx = unsigned([out(K1, 5460n), { value: 100_001n, script }, out(K0, 1n)]);
  await assert.rejects(buildSend(server({ tx_hex: bigTx, btc_fee: 1 }), token), /unexpected output/);
});

test('署名できない入力が残る tx、鍵の不一致、不正な応答、txid の不一致は拒否する', async () => {
  const ok = [out(K1, 150_000_000n), out(K0, 98_000_000n)];
  await assert.rejects(sendAsset(server({ tx_hex: unsigned(ok, [K0, K2]), btc_fee: 1 }), base, K0), /rejected \(.*foreign-input|rejected \(.*input-script-mismatch/);
  await assert.rejects(sendAsset(server({ tx_hex: unsigned(ok), btc_fee: 1 }), base, K2), /does not match the source/);
  for (const r of [null, {}, { tx_hex: 5, btc_fee: 1 }, { tx_hex: unsigned(ok), btc_fee: -1 }, { tx_hex: unsigned(ok), btc_fee: 1.5 }, { tx_hex: unsigned(ok), btc_fee: '1' }]) {
    await assert.rejects(buildSend(server(r), base), { error: 'Unexpected compose response' });
  }
  await assert.rejects(buildSend(server({ tx_hex: '0100', btc_fee: 1 }), base), /^Error: tx: /);
  await assert.rejects(sendAsset(server({ tx_hex: unsigned(ok), btc_fee: 1 }, [], () => 'ff'.repeat(32)), base, K0), /txid mismatch/);
  // サーバーのエラー（{ error }）はそのまま通る
  const failing = new Counterblock('http://x', async () => ({ json: async () => ({ error: { code: -32000, message: 'Insufficient' } }) }), { version: 'v1' });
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

test('API v2: compose/send を GET で呼び（手数料は sat/vbyte）、元の取引は /bitcoin/transactions で取って照合する', async () => {
  const log: Call[] = [];
  const funds = new Map([[txid(FUND), serializeTxHex(FUND)]]);
  const cb = fakeServer(({ method, params }) => {
    if (method === 'get_normalized_balances') return BALANCES;
    if (method === 'get_assets_info') return params.assetsList.map((a: string) => ({ asset: a, divisible: true }));
    if (method === 'compose/send') return { rawtransaction: monaTx(), btc_fee: 22600 };
    if (method === 'transaction') return rawTx(funds, params.txid);
    if (method === 'broadcast_tx') return txid(parseTx(params.signed_tx_hex));
    return undefined;
  }, log);
  await sendAsset(cb, { ...base, feeRate: 101 }, K0);
  assert.deepEqual(log.find((l) => l.method === 'compose/send')!.params, {
    source: SRC, destination: DST, asset: 'MONA', quantity: '150000000',
    sat_per_vbyte: '101', allow_unconfirmed_inputs: 'true', disable_utxo_locks: 'false', verbose: 'true',
  });
  assert.deepEqual(log.filter((l) => l.method === 'transaction').map((l) => l.params.txid), [txid(FUND)]);
});

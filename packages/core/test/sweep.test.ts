// 引っ越し（13 章）: 計画、依頼との一致の確認、取引の作成、状態の読み取り。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hexToBytes } from '@noble/hashes/utils.js';
import { address, hash160, publicKey } from '../src/address.ts';
import { arc4 } from '../src/arc4.ts';
import type { Counterblock } from '../src/counterblock.ts';
import { fakeServer, rawTx, type Call } from './_server.ts';
import { assetName, mpAddress, MP_PREFIX } from '../src/mp.ts';
import {
  blockHeight,
  buildSweepStep,
  checkSweepIntent,
  issuanceFlags,
  loadSweepState,
  planSweep,
  sameStep,
  signSweepStep,
  txConfirmations,
  type OwnedAsset,
  type SweepState,
  type SweepStep,
} from '../src/sweep.ts';
import { parseTx, serializeTxHex, txid, type Tx } from '../src/tx.ts';
import { verifyTx } from '../src/verdict.ts';

const KEY = hexToBytes('11'.repeat(32));
const SELF = hash160(publicKey(KEY));
const SOURCE = address(KEY, 'mainnet');
const DEST_HASH = new Uint8Array(20).fill(0x77);
const DEST = mpAddress(50, DEST_HASH, 'mainnet')!;
const OTHER = mpAddress(50, new Uint8Array(20).fill(0x55), 'mainnet')!;
const p2pkh = (h: Uint8Array): Uint8Array => Uint8Array.from([0x76, 0xa9, 20, ...h, 0x88, 0xac]);
/** 入力が使う UTXO（自分の 0.01 MONA）を作った元の取引。 */
const FUND: Tx = {
  version: 1, lockTime: 0,
  inputs: [{ txid: '99'.repeat(32), vout: 0, script: Uint8Array.of(0x51), sequence: 0xffffffff }],
  outputs: [{ value: 1_000_000n, script: p2pkh(SELF) }],
};
/** 入力の txid（MP のデータの ARC4 の鍵）。 */
const KEY_TXID = txid(FUND);
const u64 = (n: bigint): number[] => Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(56 - 8 * i)) & 0xffn));
const B26 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const assetId = (name: string): bigint => [...name].reduce((n, c) => n * 26n + BigInt(B26.indexOf(c)), 0n);

function multisig(chunks: Uint8Array[]): Uint8Array {
  const keys = chunks.map((c) => Uint8Array.from([0x02, ...c, 0x00]));
  keys.push(new Uint8Array(33).fill(3));
  return Uint8Array.from([0x51, ...keys.flatMap((k) => [33, ...k]), 0x50 + keys.length, 0xae]);
}
/** MP のデータ（種別 + 本体）を multisig 運搬の出力にする（`mp-messages.test.ts` と同じ）。 */
function mpOutputs(body: number[]): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let i = 0; i === 0 || i < body.length; i += 53) {
    const piece = body.slice(i, i + 53);
    const plain = new Uint8Array(62);
    plain.set([MP_PREFIX.length + piece.length, ...MP_PREFIX, ...piece]);
    const enc = arc4(hexToBytes(KEY_TXID), plain);
    out.push(multisig([enc.slice(0, 31), enc.slice(31, 62)]));
  }
  return out;
}
/** 自分の入力 1 つ（1,000,000 sat）、[宛先の出力]、データ、おつり。 */
const mpTx = (body: number[], destinationOutput?: Uint8Array): Tx => ({
  version: 1,
  inputs: [{ txid: KEY_TXID, vout: 0, script: p2pkh(SELF), sequence: 0xffffffff }],
  outputs: [
    ...(destinationOutput ? [{ value: 5430n, script: destinationOutput }] : []),
    ...mpOutputs(body).map((script) => ({ value: 1000n, script })),
    { value: 900_000n, script: p2pkh(SELF) },
  ],
  lockTime: 0,
});
const inspect = (tx: Tx, allowSweep = false) => {
  const prevouts = [{ script: p2pkh(SELF), value: 1_000_000n }];
  return { tx, prevouts, verdict: verifyTx(tx, prevouts, { network: 'mainnet', selfHash: SELF, allowSweep }) };
};

const sweepBody = (hash: Uint8Array, flags: number): number[] => [4, 50, ...hash, flags];
const sendBody = (asset: string, q: bigint, hash: Uint8Array): number[] => [2, ...u64(assetId(asset)), ...u64(q), 50, ...hash];
const transferBody = (asset: string, flags: number, description: string): number[] => {
  const d = [...new TextEncoder().encode(description)];
  return [20, ...u64(assetId(asset)), ...u64(0n), flags, 0, 0, 0, 0, 0, 0, 0, 0, 0, d.length, ...d];
};

const owned = (asset: string, more: Partial<OwnedAsset> = {}): OwnedAsset => ({
  asset,
  longname: '',
  divisible: true,
  listed: true,
  reassignable: true,
  vendable: true,
  fungible: true,
  description: 'desc',
  ...more,
});
const state = (more: Partial<SweepState>): SweepState => ({ monaSat: 1_000_000, balances: [], owned: [], openOrders: false, openDispensers: false, ...more });

// ---- 計画
test('planSweep: XMP が 0.5 以上で MP の取引が 2 件以上なら sweep 1 件 + 行の無い発行権 + MONA。非代替で行が無いものは移せない', () => {
  const plan = planSweep(
    state({
      balances: [{ asset: 'XMP', quantity: 99_000_000n }, { asset: 'MONANA', quantity: 5n }, { asset: 'OWNROW', quantity: 0n }],
      owned: [owned('OWNROW'), owned('NOROW'), owned('NFTNOROW', { fungible: false })],
    }),
  );
  assert.equal(plan.mode, 'sweep');
  assert.deepEqual(plan.steps.map((s) => s.kind), ['mp-sweep', 'transfer', 'mona']);
  assert.equal((plan.steps[1] as Extract<SweepStep, { kind: 'transfer' }>).owned.asset, 'NOROW');
  assert.deepEqual(plan.unmovable, ['NFTNOROW']);
});

test('planSweep: XMP が 0.5 未満なら個別（数量のあるアセットの送信 + 代替の発行権の移転 + MONA）', () => {
  const plan = planSweep(
    state({
      balances: [{ asset: 'XMP', quantity: 49_999_999n }, { asset: 'MONANA', quantity: 5n }, { asset: 'EMPTY', quantity: 0n }],
      owned: [owned('MONANA'), owned('NFT', { fungible: false })],
    }),
  );
  assert.equal(plan.mode, 'individual');
  assert.deepEqual(
    plan.steps.map((s) => (s.kind === 'send' ? `send ${s.asset} ${s.quantity}` : s.kind === 'transfer' ? `transfer ${s.owned.asset}` : s.kind)),
    ['send XMP 49999999', 'send MONANA 5', 'transfer MONANA', 'mona'],
  );
  assert.deepEqual(plan.unmovable, ['NFT']);
});

test('planSweep: XMP が 0.5 以上でも、MP の取引が 1 件（XMP だけ）なら個別。何も無く MONA が下限以下なら空', () => {
  const plan = planSweep(state({ balances: [{ asset: 'XMP', quantity: 100_000_000n }] }));
  assert.equal(plan.mode, 'individual');
  assert.deepEqual(plan.steps.map((s) => s.kind), ['send', 'mona']);
  assert.deepEqual(planSweep(state({ monaSat: 5000, balances: [{ asset: 'X', quantity: 0n }] }), 5000).steps, []);
});

test('sameStep: 種別とアセットで比べる', () => {
  assert.ok(sameStep({ kind: 'send', asset: 'A', quantity: 1n }, { kind: 'send', asset: 'A', quantity: 2n }));
  assert.ok(!sameStep({ kind: 'send', asset: 'A', quantity: 1n }, { kind: 'send', asset: 'B', quantity: 1n }));
  assert.ok(sameStep({ kind: 'transfer', owned: owned('A') }, { kind: 'transfer', owned: owned('A', { description: 'x' }) }));
  assert.ok(sameStep({ kind: 'mona' }, { kind: 'mona' }) && !sameStep({ kind: 'mona' }, { kind: 'mp-sweep' }));
});

// ---- 依頼との一致
test('checkSweepIntent: sweep は flags = 3 と送り先が一致すること。sweep の許可が無い判定は拒否', () => {
  checkSweepIntent(inspect(mpTx(sweepBody(DEST_HASH, 3)), true), { kind: 'mp-sweep' }, DEST);
  assert.throws(() => checkSweepIntent(inspect(mpTx(sweepBody(DEST_HASH, 3))), { kind: 'mp-sweep' }, DEST), /rejected \(mp-sweep\)/u);
  assert.throws(() => checkSweepIntent(inspect(mpTx(sweepBody(DEST_HASH, 1)), true), { kind: 'mp-sweep' }, DEST), /unexpected sweep/u);
  assert.throws(() => checkSweepIntent(inspect(mpTx(sweepBody(DEST_HASH, 3)), true), { kind: 'mp-sweep' }, OTHER), /unexpected sweep/u);
  assert.throws(() => checkSweepIntent(inspect(mpTx(sendBody('MONANA', 5n, DEST_HASH))), { kind: 'mp-sweep' }, DEST), /unexpected sweep/u);
});

test('checkSweepIntent: 送信はアセット・全量・送り先、移転はアセット・数量 0・フラグ・説明・移転先が一致すること', () => {
  const send: SweepStep = { kind: 'send', asset: 'MONANA', quantity: 5n };
  checkSweepIntent(inspect(mpTx(sendBody('MONANA', 5n, DEST_HASH))), send, DEST);
  assert.throws(() => checkSweepIntent(inspect(mpTx(sendBody('MONANA', 4n, DEST_HASH))), send, DEST), /unexpected send/u);
  assert.throws(() => checkSweepIntent(inspect(mpTx(sendBody('MONANA', 5n, DEST_HASH))), send, OTHER), /unexpected send/u);

  const o = owned('MONANA', { reassignable: false });
  const transfer: SweepStep = { kind: 'transfer', owned: o };
  assert.equal(issuanceFlags(o), 1 | 4);
  checkSweepIntent(inspect(mpTx(transferBody('MONANA', 5, 'desc'), p2pkh(DEST_HASH))), transfer, DEST);
  assert.throws(() => checkSweepIntent(inspect(mpTx(transferBody('MONANA', 5, 'other'), p2pkh(DEST_HASH))), transfer, DEST), /unexpected transfer/u);
  assert.throws(() => checkSweepIntent(inspect(mpTx(transferBody('MONANA', 1, 'desc'), p2pkh(DEST_HASH))), transfer, DEST), /unexpected transfer/u);
  assert.throws(() => checkSweepIntent(inspect(mpTx(transferBody('MONANA', 5, 'desc'))), transfer, DEST), /unexpected transfer/u); // 移転先なし = 説明の書き換えだけ
  assert.throws(
    () => checkSweepIntent(inspect(mpTx(transferBody('MONANA', 5, 'desc'), p2pkh(new Uint8Array(20).fill(0x55)))), transfer, DEST),
    /pays others|unexpected transfer/u,
  );
  assert.equal(assetName(assetId('MONANA')), 'MONANA');
});

// ---- 取引の作成
const fakeCb = (txHex: string, calls: Call[] = [], version: 'v1' | 'v2' = 'v1') =>
  fakeServer(({ method, params }) => {
    if (method.startsWith('create_')) return { tx_hex: txHex, btc_fee: 1000 };
    if (method.startsWith('compose/')) return { rawtransaction: txHex, btc_fee: 1000 };
    if (method === 'getrawtransaction_batch') return Object.fromEntries((params.txhash_list as string[]).filter((id) => id === KEY_TXID).map((id) => [id, serializeTxHex(FUND)]));
    if (method === 'transaction') return rawTx(new Map([[KEY_TXID, serializeTxHex(FUND)]]), params.txid);
    return undefined;
  }, calls, version);
const CTX = { network: 'mainnet', source: SOURCE, destination: DEST, feeRate: 101 } as const;

test('buildSweepStep: create_sweep（v1）・compose/sweep（v2）の tx を判定・照合して返し、署名できる。中身が違えば例外', async () => {
  const calls: Call[] = [];
  const built = await buildSweepStep(fakeCb(serializeTxHex(mpTx(sweepBody(DEST_HASH, 3))), calls), { kind: 'mp-sweep' }, CTX);
  assert.deepEqual(calls[0], {
    method: 'create_sweep',
    params: { source: SOURCE, destination: DEST, flags: 3, memo: null, fee_per_kb: 101_000, allow_unconfirmed_inputs: true, extended_tx_info: true, disable_utxo_locks: false },
  });
  const signed = signSweepStep(built, KEY, CTX);
  assert.equal(parseTx(signed.hex).inputs.length, 1);
  assert.match(signed.txid, /^[0-9a-f]{64}$/u);
  const v2: Call[] = [];
  await buildSweepStep(fakeCb(serializeTxHex(mpTx(sweepBody(DEST_HASH, 3))), v2, 'v2'), { kind: 'mp-sweep' }, CTX);
  assert.deepEqual(v2[0], {
    method: 'compose/sweep',
    params: { source: SOURCE, destination: DEST, flags: '3', sat_per_vbyte: '101', allow_unconfirmed_inputs: 'true', disable_utxo_locks: 'false', verbose: 'true' },
  });
  assert.equal(v2[1]!.method, 'transaction');
  await assert.rejects(buildSweepStep(fakeCb(serializeTxHex(mpTx(sweepBody(DEST_HASH, 2)))), { kind: 'mp-sweep' }, CTX), /unexpected sweep/u);
  await assert.rejects(buildSweepStep(fakeCb('00'), { kind: 'mp-sweep' }, CTX), /raw: invalid transaction/u);
  await assert.rejects(buildSweepStep(fakeCb(''), { kind: 'mp-sweep' }, { ...CTX, destination: SOURCE }), /the destination is the source/u);
});

test('buildSweepStep: 発行権の移転（create_issuance・compose/issuance）に現在のフラグと説明を渡す', async () => {
  const o = owned('MONANA');
  const hex = serializeTxHex(mpTx(transferBody('MONANA', 1, 'desc'), p2pkh(DEST_HASH)));
  for (const [version, method, expected] of [
    ['v1', 'create_issuance', ['MONANA', 0, DEST, 'desc', true, true, true, true, true]],
    ['v2', 'compose/issuance', ['MONANA', '0', DEST, 'desc', 'true', 'true', 'true', 'true', 'true']],
  ] as const) {
    const calls: Call[] = [];
    await buildSweepStep(fakeCb(hex, calls, version), { kind: 'transfer', owned: o }, CTX);
    const p = calls[0]!.params as Record<string, unknown>;
    assert.equal(calls[0]!.method, method);
    assert.equal('memo' in p, false);
    assert.deepEqual([p['asset'], p['quantity'], p['transfer_destination'], p['description'], p['divisible'], p['listed'], p['reassignable'], p['vendable'], p['fungible']], expected);
  }
});

// ---- 状態・承認の読み取り
const EXPECTED_OWNED = [
  ['KEPT', true, false, false, 'd'],
  ['NFT', false, false, true, ''],
];

test('loadSweepState（v1）: 残高の行（0 を含む）、現在も発行者のアセットだけ、注文・ディスペンサーの有無', async () => {
  const cb = fakeServer(({ method, params }) => {
    switch (method) {
      case 'get_chain_address_info':
        return [{ addr: SOURCE, info: { balanceSat: 123 } }];
      case 'get_balances':
        return [{ address: SOURCE, asset: 'XMP', quantity: 7 }, { address: SOURCE, asset: 'GONE', quantity: 0 }];
      case 'get_issuances':
        return [
          { issuer: SOURCE, asset: 'KEPT', fungible: 1 },
          { issuer: SOURCE, asset: 'GIVEN', fungible: 1 },
          { issuer: SOURCE, asset: 'NFT', fungible: 0 },
        ];
      case 'get_asset_info':
        assert.deepEqual(params.assets, ['KEPT', 'GIVEN', 'NFT']);
        return [
          { asset: 'KEPT', owner: SOURCE, divisible: false, listed: true, reassignable: false, vendable: true, description: 'd', asset_longname: null },
          { asset: 'GIVEN', owner: OTHER, divisible: true, listed: true, reassignable: true, vendable: true, description: '' },
          { asset: 'NFT', owner: SOURCE, divisible: false, listed: true, reassignable: true, vendable: true, description: '' },
        ];
      case 'get_orders':
        return [{}];
      case 'get_dispensers':
        return [];
    }
    throw new Error(method);
  }, [], 'v1');
  const s = await loadSweepState(cb, SOURCE);
  assert.equal(s.monaSat, 123);
  assert.deepEqual(s.balances, [{ asset: 'XMP', quantity: 7n }, { asset: 'GONE', quantity: 0n }]);
  assert.deepEqual(s.owned.map((o) => [o.asset, o.fungible, o.divisible, o.reassignable, o.description]), EXPECTED_OWNED);
  assert.equal(s.openOrders, true);
  assert.equal(s.openDispensers, false);
});

test('loadSweepState（v2）: 残高・現在の所有者が自分のアセット・注文・ディスペンサーを API v2 で読む', async () => {
  const cb = fakeServer(({ method, params }) => {
    if (method === 'get_chain_address_info') return [{ addr: SOURCE, info: { balanceSat: 123 } }];
    assert.equal(params.address, SOURCE);
    switch (method) {
      case 'addresses/balances':
        return [{ address: SOURCE, asset: 'XMP', quantity: 7 }, { address: SOURCE, asset: 'GONE', quantity: 0 }, { address: OTHER, asset: 'X', quantity: 1 }];
      case 'addresses/assets/owned':
        return [
          { asset: 'NFT', owner: SOURCE, divisible: false, listed: true, reassignable: true, vendable: true, fungible: false, description: '' },
          { asset: 'KEPT', owner: SOURCE, divisible: false, listed: true, reassignable: false, vendable: true, fungible: true, description: 'd', asset_longname: null },
          { asset: 'GIVEN', owner: OTHER, divisible: true, listed: true, reassignable: true, vendable: true, fungible: true, description: '' },
        ];
      case 'addresses/orders':
        assert.equal(params.status, 'open');
        return [];
      case 'addresses/dispensers':
        assert.equal(params.status, 'open');
        return [{}];
    }
    throw new Error(method);
  });
  const s = await loadSweepState(cb, SOURCE);
  assert.equal(s.monaSat, 123);
  assert.deepEqual(s.balances, [{ asset: 'XMP', quantity: 7n }, { asset: 'GONE', quantity: 0n }]);
  assert.deepEqual(s.owned.map((o) => [o.asset, o.fungible, o.divisible, o.reassignable, o.description]), EXPECTED_OWNED);
  assert.equal(s.openOrders, false);
  assert.equal(s.openDispensers, true);
});

test('txConfirmations: 承認数、未承認は 0、見つからなければ null', async () => {
  const cb = (result: unknown) => ({ async cb() { return result; } }) as unknown as Counterblock;
  assert.equal(await txConfirmations(cb([{ tx_hash: 'aa', confirmations: 3 }]), 'aa'), 3);
  assert.equal(await txConfirmations(cb([{ tx_hash: 'aa', blockhash: null }]), 'aa'), 0);
  assert.equal(await txConfirmations(cb([]), 'aa'), null);
});

test('blockHeight: get_chain_block_height（v1・v2 共通）。数でなければ null', async () => {
  assert.equal(await blockHeight(fakeServer(() => 4171945)), 4171945);
  assert.equal(await blockHeight(fakeServer(() => null, [], 'v1')), null);
  assert.equal(await blockHeight(fakeServer(() => -1)), null);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDelta, loadPendingAssets, summarizeMempool } from '../src/pending.ts';
import { fakeServer, type Call } from './_server.ts';

const ME = 'MMeAddress';
const OTHER = 'MMeAddressLonger'; // 部分一致で返ってくるが、別のアドレス
const id = (c: string): string => c.repeat(64);

const events = [
  { tx_hash: id('1'), event: 'DEBIT', params: { address: ME, asset: 'XMP', quantity: 50000000, asset_info: { divisible: true } } },
  { tx_hash: id('1'), event: 'CREDIT', params: { address: ME, asset: 'CARD', quantity: 2, asset_info: { divisible: false } } },
  { tx_hash: id('2'), event: 'CREDIT', params: { address: ME, asset: 'XMP', quantity: 20000000 } },
  { tx_hash: id('3'), event: 'CREDIT', params: { address: OTHER, asset: 'XMP', quantity: 999 } },
  { tx_hash: id('4'), event: 'CREDIT', params: { address: null, utxo: `${id('5')}:0`, asset: 'XMP', quantity: 7 } }, // UTXO の残高は数えない
  { tx_hash: id('6'), event: 'DEBIT', params: { address: ME, asset: 'GONE', quantity: 4 } },
  { tx_hash: id('6'), event: 'CREDIT', params: { address: ME, asset: 'GONE', quantity: 4 } }, // 差し引き 0 は入れない
  { tx_hash: id('1'), event: 'ENHANCED_SEND', params: { source: OTHER, destination: ME, asset: 'CARD', quantity: 2, status: 'valid' } },
  { tx_hash: id('7'), event: 'SEND', params: { source: ME, destination: OTHER, asset: 'XMP', quantity: 1, status: 'invalid: insufficient funds' } },
  { tx_hash: id('8'), event: 'ENHANCED_SEND', params: { source: OTHER, destination: 'MSomeoneElse', asset: 'XMP', quantity: 1, status: 'valid' } },
];

test('mempool のイベントのまとめ: 完全に一致するアドレスの CREDIT・DEBIT を足し引き、有効な送金だけを txid ごとに', () => {
  const s = summarizeMempool(ME, events);
  assert.deepEqual([...s.deltas], [['XMP', -30000000n], ['CARD', 2n]]);
  assert.deepEqual([...s.sends.keys()], [id('1')]);
  assert.deepEqual(s.sends.get(id('1')), [{ source: OTHER, destination: ME, asset: 'CARD', quantity: 2n }]);
  assert.deepEqual([...s.divisible], [['XMP', true], ['CARD', false]]);
  assert.equal(summarizeMempool(ME, [null, 1, { tx_hash: 'x' }, { tx_hash: 'x', params: { asset: 'A', quantity: -1 } }]).deltas.size, 0);
});

test('増減の表示: 符号付き。分割可能は小数 8 桁', () => {
  assert.equal(formatDelta(-30000000n, true), '-0.30000000');
  assert.equal(formatDelta(150000000n, true), '+1.50000000');
  assert.equal(formatDelta(2n, false), '+2');
  assert.equal(formatDelta(-5n, false), '-5');
});

test('読み込み: v2 は /addresses/mempool（verbose）。分割可否の分からないアセットだけ get_assets_info。v1・失敗は null', async () => {
  const calls: Call[] = [];
  const server = fakeServer(({ method }) => {
    if (method === 'addresses/mempool') return [...events, { tx_hash: id('9'), event: 'CREDIT', params: { address: ME, asset: 'NEW', quantity: 3 } }];
    if (method === 'get_assets_info') return [{ asset: 'NEW', divisible: false }];
    return undefined;
  }, calls);
  const p = await loadPendingAssets(server, ME);
  assert.ok(p);
  assert.equal(p.divisible.get('NEW'), false);
  assert.deepEqual(calls.map((c) => c.method), ['addresses/mempool', 'get_assets_info']);
  assert.deepEqual([calls[0]!.params.addresses, calls[0]!.params.verbose], [ME, 'true']);
  assert.deepEqual(calls[1]!.params.assetsList, ['NEW']);
  assert.equal(await loadPendingAssets(fakeServer(() => undefined, [], 'v1'), ME), null);
  assert.equal(await loadPendingAssets(fakeServer(() => undefined), ME), null); // 形が違う → null
});

test('未承認の MONA: monapablock の実際の形（"-643.0" のような float の文字列。使った額が多ければマイナス）を読める', async () => {
  const cb = fakeServer(({ method }) => (method === 'get_chain_address_info' ? [{ addr: ME, info: { balanceSat: '327921153.0', unconfirmedBalanceSat: '-643.0' } }] : undefined));
  const info = await cb.getAddressInfo(ME, []);
  assert.equal(info.mona_balance, '3.27921153');
  assert.equal(info.unconfirmed_mona_balance, '-0.00000643');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CounterpartyV2, RETRY_WAITS, v2Path, v2Query } from '../src/v2.ts';

const API = 'https://mb.example/api';

/** 応答を順に返す偽の fetch。`'throw'` は通信の失敗。 */
function fake(responses: ({ status: number; body: unknown } | 'throw' | { status: number; text: string })[]) {
  const urls: string[] = [];
  const waits: number[] = [];
  const v2 = new CounterpartyV2(API, {
    fetch: async (url) => {
      urls.push(url);
      const r = responses.shift();
      if (r === undefined || r === 'throw') throw new TypeError('Failed to fetch');
      return { status: r.status, json: async () => ('text' in r ? JSON.parse(r.text) : r.body) };
    },
    sleep: async (ms) => { waits.push(ms); },
  });
  return { v2, urls, waits };
}

test('パス: 先頭の /v2 は省略可。末尾の / は落とす。.・..・空の部分・? # などは拒否', () => {
  assert.equal(v2Path('/addresses/MAddr/balances'), '/addresses/MAddr/balances');
  assert.equal(v2Path('addresses/MAddr/balances/'), '/addresses/MAddr/balances');
  assert.equal(v2Path('/v2/assets/XMP'), '/assets/XMP');
  assert.equal(v2Path('v2/assets/A.B'), '/assets/A.B');
  assert.equal(v2Path('/v2'), '/');
  assert.equal(v2Path('/'), '/');
  assert.equal(v2Path(''), '/');
  assert.equal(v2Path('/v2assets'), '/v2assets');
  for (const bad of ['/assets/../api', '/./x', '//x', '/a//b', '/a?b=1', '/a#b', '/a b', 'https://evil.example/x', 5, null]) {
    assert.throws(() => v2Path(bad), { error: 'Invalid argument' }, String(bad));
  }
});

test('問い合わせ: 文字列・数・真偽・配列（, でつなぐ）。undefined・null は送らない。他は拒否', () => {
  assert.equal(v2Query(undefined), '');
  assert.equal(v2Query({}), '');
  assert.equal(v2Query({ limit: 10, verbose: true, cursor: undefined, x: null }), '?limit=10&verbose=true');
  assert.equal(v2Query({ addresses: ['MA', 'MB'], q: 'a&b' }), '?addresses=MA%2CMB&q=a%26b');
  for (const bad of [[1], 'x', { a: {} }, { a: [{}] }, { a: Number.NaN }, { a: () => 1 }]) {
    assert.throws(() => v2Query(bad), { error: 'Invalid argument' });
  }
});

test('API と同じオリジンの /v2 を GET で呼び、応答の JSON をそのまま返す', async () => {
  const body = { result: [{ asset: 'XMP' }], next_cursor: 7, result_count: 2 };
  const { v2, urls } = fake([{ status: 200, body }]);
  assert.equal(v2.baseUrl, 'https://mb.example/v2');
  assert.deepEqual(await v2.call('/addresses/MA/balances', { limit: 1 }), body);
  assert.deepEqual(urls, ['https://mb.example/v2/addresses/MA/balances?limit=1']);
});

test('429 は決まった時間を待ってやり直す。使い切ったらサーバーの応答で reject', async () => {
  const limited = { status: 429, body: { error: 'Too many requests: 30 per 30 seconds' } };
  const ok = fake([limited, limited, { status: 200, body: { result: 1 } }]);
  assert.deepEqual(await ok.v2.call('/'), { result: 1 });
  assert.deepEqual(ok.waits, [2000, 4000]);
  assert.equal(ok.urls.length, 3);

  const ng = fake(Array.from({ length: RETRY_WAITS.length + 1 }, () => limited));
  await assert.rejects(ng.v2.call('/'), { error: 'Too many requests: 30 per 30 seconds' });
  assert.deepEqual(ng.waits, [...RETRY_WAITS]);
  assert.equal(ng.urls.length, RETRY_WAITS.length + 1);
});

test('エラー: サーバーのエラーは応答の JSON、通信の失敗・JSON でない応答は api dead。やり直さない', async () => {
  const notFound = fake([{ status: 404, body: { error: 'Not found' } }]);
  await assert.rejects(notFound.v2.call('/assets/NOPE'), { error: 'Not found' });
  assert.equal(notFound.urls.length, 1);
  const errorIn200 = fake([{ status: 200, body: { error: 'bad' } }]);
  await assert.rejects(errorIn200.v2.call('/'), { error: 'bad' });
  await assert.rejects(fake(['throw']).v2.call('/'), { error: 'api dead' });
  await assert.rejects(fake([{ status: 502, text: '<html>' }]).v2.call('/'), { error: 'api dead' });
  await assert.rejects(fake([{ status: 200, body: [1] }]).v2.call('/'), { error: 'api dead' });
  const bad = fake([]);
  await assert.rejects(bad.v2.call('/a/../b'), { error: 'Invalid argument' });
  assert.equal(bad.urls.length, 0);
});

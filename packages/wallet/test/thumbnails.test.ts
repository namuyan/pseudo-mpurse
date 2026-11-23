import { test } from 'node:test';
import assert from 'node:assert/strict';
import { imageSize, loadImage, MAX_IMAGE_BYTES, MemoryThumbnailStore, sizeOk, ThumbnailService, type FetchImage } from '../src/thumbnails.ts';

const V1A = 'bafybmidtnmp3y34aphf6re5nusrvia7j5rzv7kdfy2ke6kobduzguxokla';
const V1B = 'bafkrmiatgngtzhljgskpswetjylo6f7gpcdylo5njavzsne5q7rgalvhxi';
const card = (cid: string) => JSON.stringify({ monacard: { name: 'x', cid, ver: '2' } });

/** 寸法だけを持つ PNG のヘッダー（IHDR まで）。 */
function png(width: number, height: number): Uint8Array {
  const b = new Uint8Array(33);
  const v = new DataView(b.buffer);
  v.setUint32(0, 0x89504e47);
  v.setUint32(4, 0x0d0a1a0a);
  v.setUint32(8, 13);
  v.setUint32(12, 0x49484452);
  v.setUint32(16, width);
  v.setUint32(20, height);
  return b;
}

/** APP0 → DQT のようなほかのマーカーを挟んだ、SOF0 つきの JPEG のヘッダー。 */
function jpeg(width: number, height: number): Uint8Array {
  const out = [0xff, 0xd8, 0xff, 0xe0, 0, 6, 1, 2, 3, 4, 0xff, 0xff, 0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0];
  return Uint8Array.from(out);
}

test('imageSize: PNG・JPEG のヘッダーから寸法を読む。それ以外・壊れたものは null', () => {
  assert.deepEqual(imageSize(png(1260, 1800)), { type: 'image/png', width: 1260, height: 1800 });
  assert.deepEqual(imageSize(jpeg(840, 1200)), { type: 'image/jpeg', width: 840, height: 1200 });
  assert.equal(imageSize(new Uint8Array(0)), null);
  assert.equal(imageSize(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(imageSize(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0])), null); // GIF は対象外
  assert.equal(imageSize(Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0, 2])), null); // 寸法の前に本体
  assert.equal(imageSize(Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8])), null); // 途中で切れた
});

test('sizeOk: 仕様の最大（1260×1800）は通し、巨大な寸法・0 は拒否する', () => {
  assert.equal(sizeOk({ width: 1260, height: 1800 }), true);
  assert.equal(sizeOk({ width: 0, height: 10 }), false);
  assert.equal(sizeOk({ width: 8193, height: 10 }), false);
  assert.equal(sizeOk({ width: 8000, height: 8000 }), false); // 画素数
});

function setup(files: Record<string, Uint8Array | number>) {
  const store = new MemoryThumbnailStore();
  const urls: string[] = [];
  const fetchImage: FetchImage = async (url) => {
    urls.push(url);
    const f = files[url.split('/').pop()!];
    if (f === undefined || typeof f === 'number') {
      return { ok: false, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) };
    }
    return { ok: true, headers: { get: () => null }, arrayBuffer: async () => f.slice().buffer };
  };
  const shrunk: number[] = [];
  const service = new ThumbnailService({
    store,
    baseUrl: () => 'https://ipfs.example/img/',
    fetchImage,
    shrink: async (bytes) => {
      shrunk.push(bytes.length);
      return { type: 'image/webp', data: new Uint8Array([1, 2, 3]).buffer };
    },
    now: () => 1000,
  });
  return { store, urls, service, shrunk };
}

test('取り込み: モナカードだけを、`<URL>/<CID>` から取り、縮小して保存する。モナカードでないアセットは対象外', async () => {
  const { store, urls, service } = setup({ [V1A]: png(840, 1200) });
  const r = await service.sync([{ asset: 'A1', description: card(V1A) }, { asset: 'XMPX', description: '' }, { asset: 'B', description: '{"x":1}' }]);
  assert.deepEqual(r, { fetched: 1, current: 0, failed: 0 });
  assert.deepEqual(urls, [`https://ipfs.example/img/${V1A}`]); // 末尾の / は重ならない
  assert.deepEqual(await store.get('A1'), { asset: 'A1', cid: V1A, type: 'image/webp', data: new Uint8Array([1, 2, 3]).buffer, savedAt: 1000 });
  assert.equal(await store.get('XMPX'), null);
});

test('一括の確認: 最新のものは取り直さず、CID が変わったもの・新しいものだけ取る', async () => {
  const { store, urls, service } = setup({ [V1A]: png(560, 800), [V1B]: jpeg(560, 800) });
  await service.sync([{ asset: 'A1', description: card(V1A) }]);
  urls.length = 0;
  const r = await service.sync([{ asset: 'A1', description: card(V1A) }, { asset: 'A2', description: card(V1B) }]);
  assert.deepEqual(r, { fetched: 1, current: 1, failed: 0 });
  assert.deepEqual(urls, [`https://ipfs.example/img/${V1B}`]);
  urls.length = 0;
  const changed = await service.sync([{ asset: 'A1', description: card(V1B) }]); // 画像（CID）が差し替えられた
  assert.deepEqual(changed, { fetched: 1, current: 0, failed: 0 });
  assert.equal((await store.cids()).get('A1'), V1B);
});

test('受け取り時（onlyMissing）: 保存済みのアセットは、CID が変わっていても確かめない', async () => {
  const { urls, service } = setup({ [V1A]: png(560, 800), [V1B]: png(560, 800) });
  await service.sync([{ asset: 'A1', description: card(V1A) }]);
  urls.length = 0;
  const r = await service.sync([{ asset: 'A1', description: card(V1B) }, { asset: 'A2', description: card(V1B) }], { onlyMissing: true });
  assert.deepEqual(r, { fetched: 1, current: 1, failed: 0 });
  assert.equal(urls.length, 1);
});

test('失敗: 1 つの失敗はほかを止めない。失敗は数え、同じものはこのページの間は取り直さない', async () => {
  const { store, urls, service, shrunk } = setup({ [V1A]: png(560, 800), [V1B]: 404, ['b' + 'a'.repeat(52)]: new TextEncoder().encode('not an image') });
  const list = [{ asset: 'A1', description: card(V1A) }, { asset: 'A2', description: card(V1B) }, { asset: 'A3', description: card('b' + 'a'.repeat(52)) }];
  const r = await service.sync(list);
  assert.deepEqual(r, { fetched: 1, current: 0, failed: 2 });
  assert.deepEqual([...(await store.cids()).keys()], ['A1']);
  assert.equal(shrunk.length, 1); // 画像でないものは、縮小に渡さない
  urls.length = 0;
  assert.deepEqual(await service.sync(list), { fetched: 0, current: 1, failed: 0 }); // 失敗したものは、いまは取り直さない
  assert.equal(urls.length, 0);
  assert.deepEqual(await service.sync(list, { retryFailed: true }), { fetched: 0, current: 1, failed: 2 }); // 利用者の一括の確認は、取り直す
  assert.equal(urls.length, 2);
});

test('大きすぎる寸法の画像は、縮小に渡さず拒否する', async () => {
  const { store, service, shrunk } = setup({ [V1A]: png(20000, 20000) });
  assert.deepEqual(await service.sync([{ asset: 'A1', description: card(V1A) }]), { fetched: 0, current: 0, failed: 1 });
  assert.equal(shrunk.length, 0);
  assert.equal((await store.stats()).count, 0);
});

test('進み具合を知らせる。保存数と大きさは stats で分かり、clear で消える', async () => {
  const { store, service } = setup({ [V1A]: png(560, 800), [V1B]: png(560, 800) });
  const progress: [number, number][] = [];
  await service.sync([{ asset: 'A1', description: card(V1A) }, { asset: 'A2', description: card(V1B) }], { onProgress: (d, t) => progress.push([d, t]) });
  assert.deepEqual(progress, [[1, 2], [2, 2]]);
  assert.deepEqual(await store.stats(), { count: 2, bytes: 6 });
  await store.clear();
  assert.deepEqual(await store.stats(), { count: 0, bytes: 0 });
});

test('loadImage: 上限（10MB）を超えるもの・失敗の応答は投げる', async () => {
  const make = (ok: boolean, length: string | null, size: number): FetchImage => async () => ({
    ok,
    headers: { get: () => length },
    arrayBuffer: async () => new ArrayBuffer(size),
  });
  assert.equal((await loadImage('https://x.example', V1A, make(true, '10', 10))).length, 10);
  await assert.rejects(loadImage('https://x.example', V1A, make(false, null, 0)));
  await assert.rejects(loadImage('https://x.example', V1A, make(true, String(MAX_IMAGE_BYTES + 1), 10))); // 宣言が大きい
  await assert.rejects(loadImage('https://x.example', V1A, make(true, null, MAX_IMAGE_BYTES + 1))); // 宣言が無く、実際が大きい
});

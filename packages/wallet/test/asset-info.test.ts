import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ASSET_INFO_TTL_MS, AssetInfoDb, isNumericAsset, MemoryAssetInfoStore, type AssetInfoRecord } from '../src/asset-info.ts';

const info = { asset: 'A14505735517963521282', longname: 'MAGIC.POINT', description: 'MP', divisible: true };

test('AssetInfoDb: put したものは get で返り、保存先にも書かれる。読み込み後は保存済みを使う', async () => {
  const store = new MemoryAssetInfoStore();
  const db = new AssetInfoDb(store, () => 1000);
  await db.ready;
  assert.equal(db.get(info.asset), undefined);
  db.put(info);
  assert.deepEqual(db.get(info.asset), { ...info, savedAt: 1000 });
  await new Promise((r) => setImmediate(r)); // 保存先への書き込み
  assert.deepEqual(store.map.get(info.asset), { ...info, savedAt: 1000 });

  const again = new AssetInfoDb(store, () => 2000); // 開き直し（別のページ）
  await again.ready;
  assert.equal(again.get(info.asset)?.longname, 'MAGIC.POINT');
});

test('AssetInfoDb: 期限（7 日）が切れた情報は get で返さないが、表示名は返す', async () => {
  const store = new MemoryAssetInfoStore();
  let now = 0;
  const db = new AssetInfoDb(store, () => now);
  db.put(info);
  now = ASSET_INFO_TTL_MS - 1;
  assert.ok(db.get(info.asset));
  now = ASSET_INFO_TTL_MS;
  assert.equal(db.get(info.asset), undefined); // 取り直す
  assert.equal(db.longname(info.asset), 'MAGIC.POINT'); // 表示名は変わらない
  assert.equal(db.longname('NOPE'), undefined);
  // 分割の可否も変わらないので、期限を見ずに返す（送金の検証で、サーバーの答えと照らし合わせる）
  assert.equal(db.divisible(info.asset), true);
  assert.equal(db.divisible('NOPE'), undefined);
});

test('AssetInfoDb: 保存先の読み込み・書き込みが失敗しても、投げずにメモリだけで動く', async () => {
  const broken = {
    all: async (): Promise<AssetInfoRecord[]> => {
      throw new Error('idb');
    },
    put: async (): Promise<void> => {
      throw new Error('idb');
    },
  };
  const db = new AssetInfoDb(broken);
  await db.ready;
  db.put(info);
  await new Promise((r) => setImmediate(r));
  assert.equal(db.get(info.asset)?.description, 'MP');
});

test('isNumericAsset: サブアセットの ID（A + 数字）だけ', () => {
  assert.ok(isNumericAsset('A14505735517963521282'));
  for (const a of ['XMP', 'A', 'AB1', 'MAGIC.POINT', 'a1', 'A1x', '']) assert.equal(isNumericAsset(a), false);
});

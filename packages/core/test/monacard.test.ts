import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCid, monacardCid, monacardName } from '../src/monacard.ts';

// 実 API（Mainnet、2026-11-23）のモナカードの説明（cid は v1。v0 は下で別に試す）
const V1 = 'bafybmidtnmp3y34aphf6re5nusrvia7j5rzv7kdfy2ke6kobduzguxokla';
const V0 = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
const card = (cid: unknown) => JSON.stringify({ monacard: { name: '金木犀', owner: '百太', desc: '2023年の金木犀', tag: 'a,b', cid, ver: '2' } });

test('モナカードの説明から、画像の CID（v1・v0）を取り出す', () => {
  assert.equal(monacardCid(card(V1)), V1);
  assert.equal(monacardCid(card(V0)), V0);
});

test('モナカードでない説明・壊れた JSON・CID の形が違うものは null（URL に入れても安全な形だけ通す）', () => {
  for (const d of ['', 'plain text', '{', '[]', 'null', '{"monacard":null}', '{"monacard":{}}', '{"other":{"cid":"' + V1 + '"}}', undefined, null, 5, {}]) {
    assert.equal(monacardCid(d), null, String(d));
  }
  for (const cid of [5, null, '', 'Qm', V1 + '/../x', V1 + '?a=b', '../' + V0, 'http://evil/x', V0.slice(1), V1.toUpperCase(), ' ' + V1]) {
    assert.equal(monacardCid(card(cid)), null, String(cid));
  }
  assert.equal(isCid(V1), true);
  assert.equal(isCid('x'), false);
});

test('monacardName: monacard.name だけを取り出す（モナカードでない・名前が無いときは null）', () => {
  assert.equal(monacardName(card(V1)), '金木犀');
  for (const d of ['', 'plain text', '{', '{"monacard":null}', '{"monacard":{}}', '{"monacard":{"name":5}}', '{"monacard":{"name":""}}', undefined, 5]) assert.equal(monacardName(d), null);
});

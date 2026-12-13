import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { webcrypto } from 'node:crypto';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { base58 } from '@scure/base';
import {
  address, createTransferBundle, createTransferRequest, importTransferBundle, parseTransferRequest,
  TRANSFER_MAX_AGE_MS, transferCode, transferCodeChoices, wif, type TransferAccount,
} from '../src/index.ts';

const mk = (n: number, network: 'mainnet' | 'testnet' = 'mainnet'): TransferAccount => {
  const key = randomBytes(32);
  return { address: address(key, network), wif: wif(key, network), name: `acct${n}`, source: n % 2 ? 'wif' : 'hd', index: n };
};
const base = { vaultId: 'ab'.repeat(16), network: 'mainnet' as const };
const NOW = 1_700_000_000_000;
const rejects = (p: Promise<unknown>, m: RegExp): Promise<void> => assert.rejects(p, m);
const CODE = /^[1-9A-HJ-NP-Za-km-z]{4}-[1-9A-HJ-NP-Za-km-z]{4}$/u;

/** 3 回のコピーを通した往復。アプリ側は、確認コードの一致を確かめたものとして進める。 */
async function roundTrip(accounts: TransferAccount[], network: 'mainnet' | 'testnet' = 'mainnet', createdAt = NOW) {
  const req = await createTransferRequest(); // ブラウザ
  const got = parseTransferRequest(req.text); // アプリ
  assert.equal(got.code, req.code);
  const text = await createTransferBundle(got.publicKey, { vaultId: base.vaultId, network, accounts, createdAt });
  return { req, text };
}

test('往復: 複数アカウント（HD 由来・WIF 由来）で、WIF・アドレス・名前・vaultId が一致する。空白・改行は無視される', async () => {
  const accounts = [mk(0), mk(1), mk(2)];
  const { req, text } = await roundTrip(accounts);
  const bundle = await importTransferBundle(text, req, 'mainnet', NOW + 1000);
  assert.equal(bundle.vaultId, base.vaultId);
  assert.deepEqual(bundle.accounts, accounts);
  assert.deepEqual((await importTransferBundle(` ${text.slice(0, 30)}\n${text.slice(30)} `, req, 'mainnet', NOW)).accounts, accounts);
  const t = [mk(0, 'testnet')];
  const tt = await roundTrip(t, 'testnet');
  assert.deepEqual((await importTransferBundle(tt.text, tt.req, 'testnet', NOW)).accounts, t);
});

test('文字列は Base58 だけ（記号なし）で、種別は先頭の 1 バイト。要求は 33 バイト', async () => {
  const { req, text } = await roundTrip([mk(0)]);
  assert.match(req.text, /^[1-9A-HJ-NP-Za-km-z]+$/u);
  assert.match(text, /^[1-9A-HJ-NP-Za-km-z]+$/u);
  const rawReq = base58.decode(req.text);
  assert.equal(rawReq.length, 33);
  assert.equal(rawReq[0], 1);
  assert.deepEqual(rawReq.slice(1), req.publicKey);
  assert.equal(base58.decode(text)[0], 2);
});

test('平文にシードを含まない。作成のたびに、アプリ側の鍵・salt・IV が変わる', async () => {
  const req = await createTransferRequest();
  const accounts = [mk(0)];
  const make = () => createTransferBundle(req.publicKey, { ...base, accounts, createdAt: NOW });
  const [a, b] = [await make(), await make()];
  assert.notEqual(a, b);
  const [ra, rb] = [base58.decode(a), base58.decode(b)];
  assert.notDeepEqual(ra.slice(1, 33), rb.slice(1, 33)); // B
  assert.notDeepEqual(ra.slice(33, 49), rb.slice(33, 49)); // salt
  // 手順どおりに復号して、平文のフィールドを確かめる（秘密鍵は取り出せないので、importTransferBundle の結果と照合する）
  const got = await importTransferBundle(a, req, 'mainnet', NOW);
  assert.deepEqual(got.accounts, accounts);
  const raw = base58.decode(a);
  assert.ok(raw.length < 1 + 32 + 16 + 12 + JSON.stringify({ ...base, accounts }).length + 200);
  assert.ok(!JSON.stringify(got).includes('mnemonic'));
});

test('ブラウザの秘密鍵は取り出せない（取り出し不可の CryptoKey）', async () => {
  const req = await createTransferRequest();
  await assert.rejects(crypto.subtle.exportKey('pkcs8', req.privateKey as webcrypto.CryptoKey));
  await assert.rejects(crypto.subtle.exportKey('raw', req.privateKey as webcrypto.CryptoKey));
});

test('確認コード: 8 文字の Base58 を 4-4 で区切る。同じ鍵なら同じ、鍵が違えば別。SHA-256 の先頭から決まる', async () => {
  const [r1, r2] = [await createTransferRequest(), await createTransferRequest()];
  assert.match(r1.code, CODE);
  assert.equal(transferCode(r1.publicKey), r1.code);
  assert.notEqual(r1.code, r2.code);
  // 固定ベクタ（回帰用）: 鍵が全バイト 0〜31 のとき
  const fixed = Uint8Array.from({ length: 32 }, (_, i) => i);
  const h = sha256(fixed);
  let n = 0n;
  for (let i = 0; i < 8; i++) n = (n << 8n) | BigInt(h[i]!);
  n %= 58n ** 8n;
  const digits = [];
  for (let i = 0; i < 8; i++) {
    digits.unshift(base58.encode(Uint8Array.of(Number(n % 58n))));
    n /= 58n;
  }
  assert.equal(transferCode(fixed), `${digits.slice(0, 4).join('')}-${digits.slice(4).join('')}`);
});

test('確認コードの 4 択: 本物 1 つ + おとり 3 つ。重ならず、書式は同じ。本物の位置はどこにも出る', async () => {
  const code = transferCode(randomBytes(32));
  const seen = new Set<number>();
  for (let i = 0; i < 200; i++) {
    const { choices, index } = transferCodeChoices(code);
    assert.equal(choices.length, 4);
    assert.equal(new Set(choices).size, 4);
    assert.equal(choices[index], code);
    for (const c of choices) assert.match(c, CODE);
    seen.add(index);
  }
  assert.deepEqual([...seen].sort(), [0, 1, 2, 3]);
  assert.equal(transferCodeChoices(code, 2).choices.length, 2);
  assert.throws(() => transferCodeChoices(code, 1), /invalid choice count/);
  assert.throws(() => transferCodeChoices(code, 17), /invalid choice count/);
});

test('要求の文字列の不正: 種別違い・長さ違い・文字違い', async () => {
  const req = await createTransferRequest();
  const raw = base58.decode(req.text);
  const bad = (u: Uint8Array) => assert.throws(() => parseTransferRequest(base58.encode(u)), /invalid format/);
  bad(Uint8Array.of(2, ...raw.slice(1))); // 種別
  bad(raw.slice(0, 32)); // 短い
  bad(concatBytes(raw, Uint8Array.of(0))); // 長い
  assert.throws(() => parseTransferRequest(req.text + '0'), /invalid format/); // Base58 にない文字
  assert.throws(() => parseTransferRequest(''), /invalid format/);
  assert.throws(() => parseTransferRequest('pmk1.' + req.text), /invalid format/);
  assert.deepEqual(parseTransferRequest(` ${req.text.slice(0, 10)}\n${req.text.slice(10)} `).publicKey, req.publicKey);
});

test('失敗: 1 バイトの改ざん（B・salt・IV・暗号文・タグ）は復号失敗、種別・欠け・足しは形式の不正', async () => {
  const { req, text } = await roundTrip([mk(0), mk(1)]);
  const raw = base58.decode(text);
  for (const i of [1, 20, 40, 60, raw.length - 1]) {
    const t = raw.slice();
    t[i] = t[i]! ^ 1;
    await rejects(importTransferBundle(base58.encode(t), req, 'mainnet', NOW), /decryption failed/);
  }
  const t0 = raw.slice();
  t0[0] = 1;
  await rejects(importTransferBundle(base58.encode(t0), req, 'mainnet', NOW), /invalid format/);
  await rejects(importTransferBundle(text.slice(0, -4), req, 'mainnet', NOW), /decryption failed|invalid format/);
  await rejects(importTransferBundle(text.slice(0, 20), req, 'mainnet', NOW), /invalid format/);
  await rejects(importTransferBundle(text + '1', req, 'mainnet', NOW), /decryption failed|invalid format/);
  await rejects(importTransferBundle('0OIl', req, 'mainnet', NOW), /invalid format/);
  await rejects(importTransferBundle(req.text, req, 'mainnet', NOW), /invalid format/); // 要求を渡した
  await rejects(importTransferBundle(text, req, 'testnet', NOW), /decryption failed/); // AAD の network
});

test('失敗: 別の要求の鍵では復号できない。B だけの差し替えも、暗号文の流用もできない', async () => {
  const { req, text } = await roundTrip([mk(0)]);
  const other = await createTransferRequest();
  await rejects(importTransferBundle(text, other, 'mainnet', NOW), /decryption failed/);
  const second = await roundTrip([mk(0)]);
  const a = base58.decode(text);
  const b = base58.decode(second.text);
  const swapped = a.slice();
  swapped.set(b.slice(1, 33), 1); // 別の応答の B に差し替え
  await rejects(importTransferBundle(base58.encode(swapped), req, 'mainnet', NOW), /decryption failed/);
});

test('中間者: A を A\' に差し替えられると、ブラウザは復号できず、確認コードも一致しない。攻撃者は復号できる（だから確認が要る）', async () => {
  const req = await createTransferRequest(); // ブラウザの鍵
  const attacker = await createTransferRequest(); // 攻撃者の鍵（A'）
  const got = parseTransferRequest(attacker.text); // アプリが受け取るのは A'
  assert.notEqual(got.code, req.code); // 確認コードの照合で気づける
  const accounts = [mk(0)];
  const text = await createTransferBundle(got.publicKey, { ...base, accounts, createdAt: NOW });
  await rejects(importTransferBundle(text, req, 'mainnet', NOW), /decryption failed/);
  assert.deepEqual((await importTransferBundle(text, attacker, 'mainnet', NOW)).accounts, accounts);
});

test('小位数の公開鍵（全ゼロ）は拒否される', async () => {
  await rejects(createTransferBundle(new Uint8Array(32), { ...base, accounts: [mk(0)] }), /invalid format/);
  await rejects(createTransferBundle(randomBytes(31), { ...base, accounts: [mk(0)] }), /invalid format/);
});

test('期限: 30 分以内は可、超えると拒否。未来すぎる作成時刻も拒否', async () => {
  const { req, text } = await roundTrip([mk(0)]);
  await importTransferBundle(text, req, 'mainnet', NOW + TRANSFER_MAX_AGE_MS);
  await rejects(importTransferBundle(text, req, 'mainnet', NOW + TRANSFER_MAX_AGE_MS + 1), /expired/);
  await rejects(importTransferBundle(text, req, 'mainnet', NOW - 6 * 60 * 1000), /expired/);
});

test('アドレスの照合: 作成時にも取り込み時にも、WIF とアドレスが合わなければ拒否', async () => {
  const req = await createTransferRequest();
  const [a, b] = [mk(0), mk(1)];
  await rejects(createTransferBundle(req.publicKey, { ...base, accounts: [{ ...a, address: b.address }] }), /address mismatch/);
  await rejects(createTransferBundle(req.publicKey, { ...base, accounts: [{ ...a, wif: 'invalid' }] }), /invalid format/);
});

/** 公開の API では作れない平文を、手順どおりに自前で暗号化する（アプリ側の検査をすり抜けた場合・中間者の備えを確かめる）。 */
async function sealRaw(reqPublicKey: Uint8Array, plain: unknown): Promise<string> {
  const eph = (await crypto.subtle.generateKey({ name: 'X25519' }, false, ['deriveBits'])) as webcrypto.CryptoKeyPair;
  const B = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const peer = await crypto.subtle.importKey('raw', reqPublicKey, { name: 'X25519' }, true, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'X25519', public: peer }, eph.privateKey, 256));
  const salt = randomBytes(16), iv = randomBytes(12);
  const L = 'pseudo-mpurse/transfer/v2';
  const key = await crypto.subtle.importKey('raw', hkdf(sha256, shared, salt, concatBytes(utf8ToBytes(L), reqPublicKey, B), 32), 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: concatBytes(utf8ToBytes(`${L}/mainnet`), reqPublicKey, B) }, key, utf8ToBytes(JSON.stringify(plain))));
  return base58.encode(concatBytes(Uint8Array.of(2), B, salt, iv, ct));
}
const plainOf = (accounts: unknown, extra: Record<string, unknown> = {}) =>
  ({ v: 2, vaultId: base.vaultId, network: 'mainnet', createdAt: NOW, accounts, ...extra });

test('取り込み時の照合: 平文のアドレスが WIF と合わないバンドルは拒否（アプリ側の検査をすり抜けた場合の備え）', async () => {
  const req = await createTransferRequest();
  const [a, b] = [mk(0), mk(1)];
  await rejects(importTransferBundle(await sealRaw(req.publicKey, plainOf([{ ...a, address: b.address }])), req, 'mainnet', NOW), /address mismatch/);
  // 同じ手順で正しい平文なら通る（手順の再現が合っていることの確認）
  const good = await importTransferBundle(await sealRaw(req.publicKey, plainOf([a])), req, 'mainnet', NOW);
  assert.deepEqual(good.accounts, [a]);
});

test('平文の形の検査: null・型違い・負の index・重複・vaultId の形式違い・空のアカウントは invalid format。余分な項目は捨てる', async () => {
  const req = await createTransferRequest();
  const a = mk(0);
  const bad: unknown[] = [
    plainOf([null]),
    plainOf([{ ...a, name: 1 }]),
    plainOf([{ ...a, source: 'seed' }]),
    plainOf([{ ...a, index: -1 }]),
    plainOf([{ ...a, index: 0.5 }]),
    plainOf([a, a]),
    plainOf([]),
    plainOf('x'),
    plainOf([a], { vaultId: 'ZZ' }),
    plainOf([a], { vaultId: 'AB'.repeat(16) }),
    plainOf([a], { createdAt: '1' }),
    plainOf([a], { v: 1 }),
    plainOf([a], { network: 'testnet' }),
  ];
  for (const plain of bad) await rejects(importTransferBundle(await sealRaw(req.publicKey, plain), req, 'mainnet', NOW), /invalid format/);
  const got = await importTransferBundle(await sealRaw(req.publicKey, plainOf([{ ...a, extra: 'x' }])), req, 'mainnet', NOW);
  assert.deepEqual(got.accounts, [a]);
  assert.deepEqual(Object.keys(got.accounts[0]!).sort(), ['address', 'index', 'name', 'source', 'wif']);
});

test('作成時にも同じ形の検査をする（vaultId の形式違い・重複したアドレス）', async () => {
  const req = await createTransferRequest();
  const a = mk(0);
  await rejects(createTransferBundle(req.publicKey, { ...base, vaultId: 'xyz', accounts: [a] }), /invalid format/);
  await rejects(createTransferBundle(req.publicKey, { ...base, accounts: [a, a] }), /invalid format/);
  await rejects(createTransferBundle(req.publicKey, { ...base, accounts: [] }), /invalid format/);
});

test('segwit のアカウント（type: p2wpkh）: P2WPKH のアドレスで照合して取り込む。種類とアドレスが合わなければ拒否する', async () => {
  const key = randomBytes(32);
  key[0] = 1;
  const w = wif(key, 'mainnet');
  const segwit: TransferAccount = { address: address(key, 'mainnet', 'p2wpkh'), wif: w, name: 'sw', source: 'wif', index: 0, type: 'p2wpkh' };
  const { req, text } = await roundTrip([segwit, mk(1)]);
  const bundle = await importTransferBundle(text, req, 'mainnet', NOW);
  assert.equal(bundle.accounts[0]!.type, 'p2wpkh');
  assert.equal(bundle.accounts[1]!.type, undefined); // P2PKH は項目を付けない（古い形と同じ）
  // 種類を付けずに segwit のアドレスを渡す（古い取り込み側の読み方）と、アドレスが合わない
  const { type: _drop, ...untyped } = segwit;
  await rejects(roundTrip([untyped]).then(() => undefined), /address mismatch/);
});

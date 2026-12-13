import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AddressCache, type StorageLike } from '../src/address-cache.ts';
import { UpdateEmitter } from '../src/emitter.ts';
import { install, type ReadyKind, type WindowLike } from '../src/install.ts';
import { PseudoMpurse } from '../src/mpurse.ts';
import { ForceFlag, makeLog } from '../src/debug.ts';
import { WALLET } from './_fake.ts';

const ADDR = 'MKdqxpWJ1ZbtBhwjV7f61BrHFACtSfe4Jn';
const ADDR2 = 'MWKSVRLftgCcZeCBE83Eyw9D51W9ZkEB7w';

class MemStorage implements StorageLike {
  readonly map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}

test('アドレスのキャッシュ: アドレスの形だけ保存・返却する。ウォレットごとに別のキー。保存できなくても例外にしない', () => {
  const s = new MemStorage();
  const c = new AddressCache(WALLET, s);
  assert.equal(c.get(), null);
  c.set('not an address');
  c.set(5);
  assert.equal(c.get(), null);
  c.set(ADDR);
  assert.equal(c.get(), ADDR);
  assert.equal(new AddressCache('https://other.example', s).get(), null);
  s.setItem([...s.map.keys()][0]!, '<script>'); // 書き換えられても、形が違えば使わない
  assert.equal(c.get(), null);
  c.set(ADDR);
  c.clear();
  assert.equal(c.get(), null);
  const broken: StorageLike = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); }, removeItem() { throw new Error('x'); } };
  const b = new AddressCache(WALLET, broken);
  b.set(ADDR);
  b.clear();
  assert.equal(b.get(), null);
  assert.equal(new AddressCache(WALLET, null).get(), null);
});

test('updateEmitter: メソッドチェーンが通り、once は 1 回、リスナーの例外は他を止めない', () => {
  const e = new UpdateEmitter();
  const calls: string[] = [];
  assert.equal(e.removeAllListeners().on('a', () => calls.push('on')).once('a', () => calls.push('once')), e);
  e.on('a', () => { throw new Error('site bug'); });
  e.on('a', () => calls.push('after'));
  assert.equal(e.emit('a'), true);
  e.emit('a');
  assert.deepEqual(calls, ['on', 'once', 'after', 'on', 'after']);
  assert.equal(e.emit('none'), false);
  const f = () => calls.push('f');
  e.on('b', f).off('b', f);
  assert.equal(e.emit('b'), false);
  e.on('c', f).removeListener('c', f).removeAllListeners('c');
  assert.equal(e.on('d', 5 as never), e);
});

function setup(real: any = undefined, userActive?: () => boolean) {
  const storage = new MemStorage();
  const cache = new AddressCache(WALLET, storage);
  const requests: { method: string; params: unknown }[] = [];
  const reply: { value: { result: unknown; address?: string } | Error } = { value: { result: ADDR, address: ADDR } };
  const cbCalls: string[] = [];
  const m = new PseudoMpurse({
    client: {
      request: (method, params) => {
        requests.push({ method, params });
        return reply.value instanceof Error ? Promise.reject(reply.value) : Promise.resolve(reply.value);
      },
    },
    cache,
    cb: {
      cb: async (method) => { cbCalls.push(`cb:${method}`); return 1; },
      cp: async (method) => { cbCalls.push(`cp:${method}`); return 2; },
      mp: async (method) => { cbCalls.push(`mp:${method}`); return 3; },
    },
    v2: { call: async (path) => { cbCalls.push(`v2:${String(path)}`); return { result: 4 }; } },
    version: '9.9.9',
    real: () => real.current,
    ...(userActive ? { userActive } : {}),
  });
  return { m, cache, requests, reply, cbCalls };
}

test('getAddress: キャッシュが無ければウォレットへ。応答のアドレスを保存して、次からは即答する。pseudoDisconnect で消える', async () => {
  const real = { current: undefined as any };
  const { m, requests, reply, cache } = setup(real);
  const events: unknown[][] = [];
  (m.updateEmitter as UpdateEmitter).on('addressChanged', (a) => events.push(['addressChanged', a])).on('stateChanged', (s) => events.push(['stateChanged', s]));
  assert.equal(await m.getAddress(), ADDR);
  assert.equal(requests.length, 1);
  assert.deepEqual(events, [['addressChanged', ADDR], ['stateChanged', true]]);
  assert.equal(await m.getAddress(), ADDR); // 即答
  assert.equal(requests.length, 1);
  m.pseudoDisconnect();
  assert.equal(cache.get(), null);
  reply.value = { result: ADDR2, address: ADDR2 };
  assert.equal(await m.getAddress(), ADDR2);
  assert.equal(requests.length, 2);
  assert.equal(m.isPseudo, true);
  assert.equal(m.pseudoVersion, '9.9.9');
});

test('getAddress: 利用者の操作の中では、保存したアドレスがあってもウォレットへ問い合わせる。外では即答する', async () => {
  let active = false;
  const { m, requests, reply, cache } = setup({ current: undefined }, () => active);
  cache.set(ADDR);
  assert.equal(await m.getAddress(), ADDR);
  assert.equal(requests.length, 0);
  active = true;
  reply.value = { result: ADDR2, address: ADDR2 };
  assert.equal(await m.getAddress(), ADDR2);
  assert.equal(requests.length, 1);
  assert.equal(cache.get(), ADDR2);
  reply.value = new Error('x');
  await assert.rejects(m.getAddress(), /x/); // 失敗しても、保存したアドレスで代わりに答えない
  active = false;
  assert.equal(await m.getAddress(), ADDR2);
  assert.equal(requests.length, 2);
});

test('承認・署名の系は、引数をオブジェクトにしてウォレットへ取り次ぎ、結果を返す。応答のアドレスでキャッシュを更新する', async () => {
  const { m, requests, reply, cache } = setup({ current: undefined });
  reply.value = { result: 'txhash', address: ADDR2 };
  assert.equal(await m.sendAsset('Mto', 'XMP', 1.5, 'plain', 'hi'), 'txhash');
  assert.equal(cache.get(), ADDR2);
  assert.deepEqual(requests[0], { method: 'sendAsset', params: { to: 'Mto', asset: 'XMP', amount: 1.5, memoType: 'plain', memoValue: 'hi' } });
  reply.value = { result: 'sig' };
  assert.equal(await m.signMessage('hello'), 'sig');
  assert.equal(cache.get(), ADDR2); // address が無い応答は、キャッシュを変えない
  await m.signRawTransaction('aa');
  await m.sendRawTransaction('bb');
  assert.deepEqual(requests.slice(1).map((r) => [r.method, r.params]), [
    ['signMessage', { message: 'hello' }], ['signRawTransaction', { tx: 'aa' }], ['sendRawTransaction', { tx: 'bb' }],
  ]);
  reply.value = new Error('x');
  await assert.rejects(m.signMessage('x'), /x/);
});

test('読み取り系は、ウォレットを通さず API へつなぐ', async () => {
  const { m, requests, cbCalls } = setup({ current: undefined });
  assert.equal(await m.counterBlock('get_assets_info', {}), 1);
  assert.equal(await m.counterParty('get_balances', {}), 2);
  assert.equal(await m.mpchain('balance', {}), 3);
  assert.deepEqual(await m.counterPartyV2('/assets/XMP'), { result: 4 });
  assert.deepEqual(cbCalls, ['cb:get_assets_info', 'cp:get_balances', 'mp:balance', 'v2:/assets/XMP']);
  assert.equal(requests.length, 0);
});

test('本物（拡張機能）が現れたら、すべてのメソッドが本物へ委譲される（古い参照を持っていても）', async () => {
  const real = { current: undefined as any };
  const { m, requests, cbCalls } = setup(real);
  const log: string[] = [];
  real.current = {
    updateEmitter: { real: true },
    getAddress: async () => (log.push('getAddress'), 'REAL'),
    sendAsset: async (...a: unknown[]) => (log.push(`sendAsset:${a.join(',')}`), 'REAL'),
    signMessage: async (x: string) => (log.push(`signMessage:${x}`), 'REAL'),
    signRawTransaction: async () => (log.push('signRaw'), 'REAL'),
    sendRawTransaction: async () => (log.push('sendRaw'), 'REAL'),
    mpchain: async () => (log.push('mpchain'), 'REAL'),
    counterBlock: async () => (log.push('counterBlock'), 'REAL'),
    counterParty: async () => (log.push('counterParty'), 'REAL'),
  };
  assert.equal(await m.getAddress(), 'REAL');
  assert.equal(await m.sendAsset('a', 'b', 1, 'no', ''), 'REAL');
  assert.equal(await m.signMessage('hi'), 'REAL');
  await m.signRawTransaction('x');
  await m.sendRawTransaction('x');
  await m.mpchain('a', {});
  await m.counterBlock('a', {});
  await m.counterParty('a', {});
  assert.equal(log.length, 8);
  // counterPartyV2 は拡張機能版に無いので、本物が居ても PseudoMpurse が答える
  assert.deepEqual(await m.counterPartyV2('/assets/XMP'), { result: 4 });
  assert.deepEqual(cbCalls, ['v2:/assets/XMP']);
  assert.equal(log[1], 'sendAsset:a,b,1,no,');
  assert.deepEqual(m.updateEmitter, { real: true });
  assert.equal(requests.length, 0);
});

// ---- install: 本物の検出（03 章 1）

class FakeWindow implements WindowLike {
  mpurse?: unknown;
  pseudoMpurse?: unknown;
  dispatchEvent(): boolean {
    return true;
  }
}
const run = (win: WindowLike) => {
  const kinds: ReadyKind[] = [];
  const pseudo = { isPseudo: true as const };
  const ok = install(win, () => pseudo, (k) => kinds.push(k));
  return { ok, kinds, pseudo };
};
const REAL = { getAddress() {} };

test('install: 本物が無ければ PseudoMpurse が window.mpurse になり、後から本物が代入されると本物に替わる（拡張が後から来る場合）', () => {
  const win = new FakeWindow();
  const { ok, kinds, pseudo } = run(win);
  assert.equal(ok, true);
  assert.equal(win.mpurse, pseudo); // 常に存在する
  assert.deepEqual(kinds, ['pseudo']);
  const held = win.mpurse; // サイトが先に取った参照
  win.mpurse = REAL; // 拡張の inpage.js の代入
  assert.equal(win.mpurse, REAL);
  assert.equal(held, pseudo);
  assert.deepEqual(kinds, ['pseudo', 'extension']);
  assert.ok(Object.keys(win).includes('mpurse')); // enumerable
});

test('install: 本物が先に居たら本物のまま（シムが後から来る場合）。後から本物が替わっても追随する', () => {
  const win = new FakeWindow();
  win.mpurse = REAL;
  const { kinds } = run(win);
  assert.equal(win.mpurse, REAL);
  assert.deepEqual(kinds, ['extension']);
  const REAL2 = { other: true };
  win.mpurse = REAL2;
  assert.equal(win.mpurse, REAL2);
});

test('install: 偽物・空の代入では本物を失わない。シムが二重に読み込まれても壊れない。書き換えられないプロパティには触らない', () => {
  const win = new FakeWindow();
  const { pseudo } = run(win);
  win.mpurse = REAL;
  win.mpurse = undefined; // 本物がいなくなる（拡張の無効化など）
  assert.equal(win.mpurse, pseudo);
  win.mpurse = null;
  assert.equal(win.mpurse, pseudo);
  win.mpurse = { isPseudo: true }; // 別のシム
  assert.equal(win.mpurse, pseudo);
  assert.equal(run(win).ok, false); // 二重
  const locked = new FakeWindow();
  Object.defineProperty(locked, 'mpurse', { value: REAL, configurable: false });
  assert.equal(run(locked).ok, false);
  assert.equal(locked.mpurse, REAL);
  const dup = new FakeWindow();
  dup.mpurse = { isPseudo: true };
  assert.equal(run(dup).ok, false);
});

// ---- デバッグ: 強制（pseudoForce）と pseudoInfo

test('makeLog: 無効なら何もしない。有効なら [pseudo-mpurse] を付けて出す', () => {
  const out: unknown[][] = [];
  makeLog(false, (...a) => out.push(a))('x');
  makeLog(true, (...a) => out.push(a))('要求', { id: 1 });
  makeLog(true, (...a) => out.push(a))('ready');
  assert.deepEqual(out, [['[pseudo-mpurse]', '要求', { id: 1 }], ['[pseudo-mpurse]', 'ready']]);
});

test('ForceFlag: ウォレットごとのキーで保存し、false で消す。保存できない環境では常に偽', () => {
  const s = new MemStorage();
  const f = new ForceFlag(WALLET, s);
  assert.equal(f.get(), false);
  f.set(true);
  assert.equal(f.get(), true);
  assert.equal(new ForceFlag('https://other.example', s).get(), false);
  f.set(false);
  assert.equal(f.get(), false);
  assert.equal(s.map.size, 0);
  const broken: StorageLike = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); }, removeItem() { throw new Error('x'); } };
  new ForceFlag(WALLET, broken).set(true);
  assert.equal(new ForceFlag(WALLET, broken).get(), false);
  assert.equal(new ForceFlag(WALLET, null).get(), false);
});

test('install: 強制中は、本物が居ても PseudoMpurse を返し、外すと本物に戻る。window.pseudoMpurse は常に PseudoMpurse', () => {
  const win = new FakeWindow();
  const force = { on: false };
  const kinds: ReadyKind[] = [];
  let realFn: () => any = () => undefined;
  let detectedFn: () => boolean = () => false;
  const pseudo = { isPseudo: true as const };
  install(win, (real, detected) => ((realFn = real), (detectedFn = detected), pseudo), (k) => kinds.push(k), () => force.on);
  assert.equal(win.pseudoMpurse, pseudo);
  assert.ok(!Object.keys(win).includes('pseudoMpurse')); // 列挙されない
  win.mpurse = REAL;
  assert.equal(win.mpurse, REAL);
  assert.equal(realFn(), REAL);
  force.on = true;
  assert.equal(win.mpurse, pseudo);
  assert.equal(realFn(), undefined); // PseudoMpurse は委譲しない
  assert.equal(detectedFn(), true); // 本物が居ることは分かる
  win.mpurse = { another: true }; // 強制中に本物が来ても、知らせは pseudo
  assert.deepEqual(kinds, ['pseudo', 'extension', 'pseudo']);
  force.on = false;
  assert.deepEqual(win.mpurse, { another: true });
  assert.equal(win.pseudoMpurse, pseudo);
});

test('pseudoInfo と pseudoForce: 状態を読める。強制で委譲をやめ、外すと本物へ。force が無ければ何もしない', async () => {
  const storage = new MemStorage();
  const force = new ForceFlag(WALLET, storage);
  const cache = new AddressCache(WALLET, storage);
  const real = { getAddress: async () => 'REAL' };
  const m = new PseudoMpurse({
    client: { request: async () => ({ result: ADDR, address: ADDR }) },
    cache,
    cb: { cb: async () => 1, cp: async () => 2, mp: async () => 3 },
    v2: { call: async () => ({}) },
    version: '0.1.0',
    real: () => (force.get() ? undefined : real),
    info: { protocol: 1, network: 'testnet', walletOrigin: WALLET, debug: true },
    detected: () => true,
    force,
  });
  assert.deepEqual(m.pseudoInfo, {
    protocol: 1, network: 'testnet', walletOrigin: WALLET, debug: true,
    version: '0.1.0', mode: 'extension', extension: true, forced: false, addressSaved: false,
  });
  assert.ok(Object.isFrozen(m.pseudoInfo));
  assert.equal(await m.getAddress(), 'REAL');
  assert.equal(m.pseudoForce(true), true);
  assert.equal(await m.getAddress(), ADDR); // 強制中はウォレットへ
  assert.equal(m.pseudoInfo.mode, 'pseudo');
  assert.equal(m.pseudoInfo.forced, true);
  assert.equal(m.pseudoInfo.addressSaved, true);
  assert.equal(m.pseudoForce(false), false);
  assert.equal(await m.getAddress(), 'REAL');
  const { m: plain } = setup({ current: undefined });
  assert.equal(plain.pseudoForce(true), false);
  assert.equal(plain.pseudoInfo.forced, false);
  assert.equal(plain.pseudoInfo.mode, 'pseudo');
});

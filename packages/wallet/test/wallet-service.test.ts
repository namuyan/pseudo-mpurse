import { test } from 'node:test';
import assert from 'node:assert/strict';
import { address, deriveAccountKey, wif, parseTx, txid, verifyMessage, hash160, publicKey, p2pkhScript, serializeTxHex, type SeedSpec } from '@pseudo-mpurse/core';
import { vectors } from '../../core/test/_vectors.ts';
import { AppTransfer, BrowserTransfer } from '../src/transfer-session.ts';
import { MemoryVaultStore } from '../src/vault-store.ts';
import { BROWSER, fakeCb, PASSWORD, setup } from './_fake.ts';

const wallet = vectors.wallets.find((w) => w.name.startsWith('Electrum1 "'))!;
const spec: SeedSpec = { seedVersion: wallet.seedVersion, mnemonic: wallet.mnemonic, basePath: wallet.basePath };

test('生成と作成はアプリだけ。ブラウザ文脈・要求処理中は、サービス層で拒否する', async () => {
  const b = setup({ gate: BROWSER });
  assert.throws(() => b.service.generateSeed({ seedVersion: 'Bip39' }), /gate: generate-seed/);
  await assert.rejects(b.service.createVault(spec, PASSWORD), /gate: generate-seed/);
  assert.equal(await b.service.status(), 'none');
  const a = setup({ gate: { context: 'app', request: true } });
  assert.throws(() => a.service.generateSeed({ seedVersion: 'Electrum1' }), /gate: generate-seed/);
});

test('アプリで生成して作成 → ロック → 間違ったパスワードは拒否 → 解錠', async () => {
  const { service, session } = setup();
  const seed = service.generateSeed({ seedVersion: 'Bip39', language: 'japanese' });
  assert.equal(seed.seedVersion, 'Bip39');
  assert.match(seed.basePath, /^m\/44'\/22'\/0'\/0\/$/);
  const accounts = await service.createVault(seed, PASSWORD);
  assert.equal(accounts.length, 1);
  assert.equal(await service.status(), 'unlocked');
  service.lock();
  assert.equal(await service.status(), 'locked');
  assert.deepEqual(service.accounts(), []);
  await assert.rejects(service.unlock('Wrong-pass1'), /vault: decryption failed/);
  assert.equal((await service.unlock(PASSWORD))[0]!.address, accounts[0]!.address);
  assert.equal(session.check(), true);
  await assert.rejects(service.createVault(seed, PASSWORD), /already exists/);
  await assert.rejects(setup().service.createVault(seed, 'weak'), /password/);
});

test('復元はブラウザでも可。取引のあるアカウントまで探索し、最低 1 つ作る', async () => {
  const used = new Set([address(deriveAccountKey(spec, 2), 'mainnet')]);
  const { service } = setup({ gate: BROWSER, cb: fakeCb(used).cb });
  const r = await service.restoreFromSeed(spec, PASSWORD);
  assert.deepEqual(r.accounts.map((a) => a.address), wallet.accounts.slice(0, 3).map((a) => a[0]));
  assert.equal(r.differsFromBip32, false);
  const none = setup({ gate: BROWSER });
  assert.equal((await none.service.restoreFromSeed(spec, PASSWORD)).accounts.length, 1);
});

test('復元: 非準拠導出の影響を受けるシードは differsFromBip32 を返す', async () => {
  const w = vectors.wallets.find((x) => x.name.includes('non-compliant') && x.seedVersion === 'Bip39')!;
  const { service } = setup({ gate: BROWSER });
  const r = await service.restoreFromSeed({ seedVersion: 'Bip39', mnemonic: w.mnemonic, basePath: w.basePath }, PASSWORD);
  assert.equal(r.differsFromBip32, true);
  assert.equal(r.accounts[0]!.address, w.accounts[0]![0]);
});

test('WIF から復元。アカウント管理はパスワードを毎回確認する（追加・名前変更・削除）', async () => {
  const { service } = setup({ gate: BROWSER });
  await service.restoreFromWif(vectors.imported.wif, PASSWORD);
  await assert.rejects(service.addAccount(PASSWORD), /no seed/);
  await assert.rejects(service.rename('Wrong-pass1', vectors.imported.address, 'x'), /decryption failed/);
  const renamed = await service.rename(PASSWORD, vectors.imported.address, 'お財布');
  assert.equal(renamed[0]!.name, 'お財布');
  const list = await service.remove(PASSWORD, vectors.imported.address);
  assert.equal(list.length, 0);
});

test('要求処理中は、アカウントの削除・復元・取り込みを拒否する', async () => {
  const { service, state } = setup();
  await service.restoreFromWif(vectors.imported.wif, PASSWORD);
  state.gate = { context: 'app', request: true };
  await assert.rejects(service.remove(PASSWORD, vectors.imported.address), /gate: delete-account/);
  await assert.rejects(service.deleteVault(), /gate: delete-account/);
  const other = setup({ gate: { context: 'browser', request: true } });
  await assert.rejects(other.service.restoreFromWif(vectors.imported.wif, PASSWORD), /gate: restore/);
});

test('シードの表示・WIF の表示・Vault の書き出し・転送バンドルの作成は、アプリだけ。パスワードを再入力', async () => {
  const store = new MemoryVaultStore();
  const app = setup({ store });
  await app.service.restoreFromSeed(spec, PASSWORD);
  assert.deepEqual(await app.service.revealSeed(PASSWORD), spec);
  await assert.rejects(app.service.revealSeed('Wrong-pass1'), /decryption failed/);
  const addr = wallet.accounts[0]![0];
  assert.equal(await app.service.revealWif(PASSWORD, addr), wallet.accounts[0]![1]);
  assert.ok((await app.service.exportVaultFile(PASSWORD)).startsWith('{'));
  const input = await app.service.bundleInput(PASSWORD, [addr]);
  assert.equal(input.accounts[0]!.wif, wallet.accounts[0]![1]);

  const browser = setup({ store, gate: BROWSER });
  await assert.rejects(browser.service.revealSeed(PASSWORD), /gate: show-seed/);
  await assert.rejects(browser.service.revealWif(PASSWORD, addr), /gate: show-wif/);
  await assert.rejects(browser.service.exportVaultFile(PASSWORD), /gate: export-vault/);
  await assert.rejects(browser.service.bundleInput(PASSWORD, [addr]), /gate: create-transfer-bundle/);
});

test('バックアップファイルの書き出し → 別のブラウザで取り込み（パスワードで検証）', async () => {
  const app = setup();
  await app.service.restoreFromSeed(spec, PASSWORD);
  const file = await app.service.exportVaultFile(PASSWORD);
  const b = setup({ gate: BROWSER });
  await assert.rejects(b.service.importVaultFile(file, 'Wrong-pass1'), /decryption failed/);
  await assert.rejects(b.service.importVaultFile('{}', PASSWORD), /invalid file/);
  assert.equal((await b.service.importVaultFile(file, PASSWORD))[0]!.address, wallet.accounts[0]![0]);
  assert.equal(await b.service.status(), 'unlocked');
});

test('転送の往復: アプリ → ブラウザ。ブラウザ側は別のパスワード。同じ Vault なら追加分だけ足し、別の Vault は拒否', async () => {
  const app = setup();
  await app.service.restoreFromSeed(spec, PASSWORD);
  await app.service.addAccount(PASSWORD);
  const [a1, a2] = app.service.accounts().map((a) => a.address) as [string, string];

  const browser = setup({ gate: BROWSER });
  const bt = new BrowserTransfer();
  const req = await bt.begin();
  const at = AppTransfer.open(req.text);
  const text = await at.choose(at.choices.indexOf(req.code), () => app.service.bundleInput(PASSWORD, [a1]));
  const bundle = await bt.import(text, 'mainnet');
  const BROWSER_PASSWORD = 'Browser-pass9';
  assert.deepEqual((await browser.service.importTransfer(bundle, BROWSER_PASSWORD)).map((a) => a.address), [a1]);
  assert.deepEqual(browser.service.accounts().map((a) => a.address), [a1]);

  // 2 回目: a2 を追加で転送（同じ Vault）
  const bt2 = new BrowserTransfer();
  const req2 = await bt2.begin();
  const at2 = AppTransfer.open(req2.text);
  const bundle2 = await bt2.import(await at2.choose(at2.choices.indexOf(req2.code), () => app.service.bundleInput(PASSWORD, [a1, a2])), 'mainnet');
  const merged = await browser.service.importTransfer(bundle2, BROWSER_PASSWORD);
  assert.deepEqual(merged.map((a) => a.address), [a1, a2]);

  // 別の Vault の転送は拒否
  const other = setup();
  await other.service.restoreFromWif(vectors.imported.wif, PASSWORD);
  const bt3 = new BrowserTransfer();
  const req3 = await bt3.begin();
  const at3 = AppTransfer.open(req3.text);
  const bundle3 = await bt3.import(await at3.choose(at3.choices.indexOf(req3.code), () => other.service.bundleInput(PASSWORD, [vectors.imported.address])), 'mainnet');
  await assert.rejects(browser.service.importTransfer(bundle3, BROWSER_PASSWORD), /different vault/);
  // ブラウザ側は転送バンドルの作成ができない
  await assert.rejects(browser.service.bundleInput(BROWSER_PASSWORD, [a1]), /gate: create-transfer-bundle/);
});

test('署名: ロック中は unlock: locked。解錠後は検証できる署名を返す。要求処理中でも可', async () => {
  const { service, state } = setup({ gate: BROWSER });
  await service.restoreFromSeed(spec, PASSWORD);
  const addr = wallet.accounts[0]![0];
  service.lock();
  await assert.rejects(service.sign(addr, 'hello'), /unlock: locked/);
  await service.unlock(PASSWORD);
  state.gate = { context: 'browser', request: true };
  const sig = await service.sign(addr, 'hello');
  assert.equal(verifyMessage(addr, 'hello', sig), true);
  await assert.rejects(service.sign('MNOPE', 'hello'), /unknown address/);
});

/** 送り元の UTXO（vout 0）を作った元の取引と、それを返す `getrawtransaction_batch` の応答。 */
function funding(sat: bigint, script: Uint8Array): { txid: string; answer: (params: any) => unknown } {
  const tx = { version: 1, lockTime: 0, inputs: [{ txid: '99'.repeat(32), vout: 0, script: Uint8Array.of(0x51), sequence: 0xffffffff }], outputs: [{ value: sat, script }] };
  const id = txid(tx);
  return { txid: id, answer: (params) => Object.fromEntries((params.params.txhash_list as string[]).filter((t) => t === id).map((t) => [t, serializeTxHex(tx)])) };
}

test('送金: 解錠した鍵で署名して送る。ロック中は unlock: locked', async () => {
  const key = deriveAccountKey(spec, 0);
  const src = address(key, 'mainnet');
  const dst = address(deriveAccountKey(spec, 1), 'mainnet');
  const script = (k: Uint8Array) => p2pkhScript(hash160(publicKey(k)));
  // 入力 150,022,600 sat − 出力 150,000,000 sat = 手数料 22,600 sat
  const fund = funding(150_022_600n, script(key));
  const unsigned = serializeTxHex({
    version: 1, lockTime: 0,
    inputs: [{ txid: fund.txid, vout: 0, script: script(key), sequence: 0xffffffff }],
    outputs: [{ value: 100_000_000n, script: script(deriveAccountKey(spec, 1)) }, { value: 50_000_000n, script: script(key) }],
  });
  let broadcast = '';
  const { cb } = fakeCb(new Set(), (method, params) => {
    if (method === 'get_assets_info') return params.assetsList.map((a: string) => ({ asset: a, divisible: true }));
    if (method === 'proxy_to_counterpartyd' && params.method === 'getrawtransaction_batch') return fund.answer(params);
    if (method === 'proxy_to_counterpartyd') return { tx_hex: unsigned, btc_fee: 1 }; // 申告の手数料は使わない
    if (method === 'broadcast_tx') {
      broadcast = params.signed_tx_hex;
      return txid(parseTx(broadcast));
    }
    return undefined;
  });
  const { service } = setup({ gate: BROWSER, cb });
  await service.restoreFromSeed(spec, PASSWORD);
  const params = { source: src, destination: dst, asset: 'MONA', amount: '1', feeRate: 101 };
  service.lock();
  await assert.rejects(service.send(params), /unlock: locked/);
  await service.unlock(PASSWORD);
  const res = await service.send(params);
  assert.equal(res.txHash, txid(parseTx(broadcast)));
  assert.equal(res.fee, 22600);
  await assert.rejects(service.send({ ...params, source: dst }), /unknown address/);
});

test('見積もり: 鍵を使わず手数料を返す。全額は、残高から手数料を引いた額を探す', async () => {
  const key = deriveAccountKey(spec, 0);
  const src = address(key, 'mainnet');
  const dst = address(deriveAccountKey(spec, 1), 'mainnet');
  const script = (k: Uint8Array) => p2pkhScript(hash160(publicKey(k)));
  const calls: unknown[] = [];
  // 入力 100,020,000 sat。1 MONA を送る tx の手数料は 20,000 sat
  const fund = funding(100_020_000n, script(key));
  const { cb } = fakeCb(new Set(), (method, params) => {
    if (method === 'get_assets_info') return params.assetsList.map((a: string) => ({ asset: a, divisible: true }));
    if (method === 'proxy_to_counterpartyd' && params.method === 'getrawtransaction_batch') return fund.answer(params);
    if (method === 'proxy_to_counterpartyd') {
      calls.push(params.params.quantity);
      const q = BigInt(params.params.quantity);
      return {
        btc_fee: 20_000,
        tx_hex: serializeTxHex({
          version: 1, lockTime: 0,
          inputs: [{ txid: fund.txid, vout: 0, script: script(key), sequence: 0xffffffff }],
          outputs: [{ value: q, script: script(deriveAccountKey(spec, 1)) }],
        }),
      };
    }
    return undefined;
  });
  const { service } = setup({ gate: BROWSER, cb });
  await service.restoreFromSeed(spec, PASSWORD);
  service.lock(); // 見積もりは鍵を使わないので、ロック中でも動く
  const base = { source: src, destination: dst, feeRate: 101 };
  assert.deepEqual(await service.estimate({ ...base, asset: 'MONA', amount: '1' }), { fee: 20_000 });
  const max = await service.maxMona(base, 100_000_000);
  assert.equal(max, 100_000_000 - 20_000);
  assert.ok(calls.length >= 2);
});

test('見積もり・送金: 保存したアセットの分割の可否と、サーバーの答えが違えば送らない', async () => {
  const key = deriveAccountKey(spec, 0);
  const src = address(key, 'mainnet');
  const dst = address(deriveAccountKey(spec, 1), 'mainnet');
  let created = 0;
  const { cb } = fakeCb(new Set(), (method, params) => {
    if (method === 'get_assets_info') return params.assetsList.map((a: string) => ({ asset: a, divisible: true })); // 分割できると偽る
    if (method === 'proxy_to_counterpartyd') created++;
    return undefined;
  });
  const asked: string[] = [];
  const { service } = setup({ gate: BROWSER, cb, knownDivisible: (a) => (asked.push(a), false) });
  await service.restoreFromSeed(spec, PASSWORD);
  const params = { source: src, destination: dst, asset: 'INDIV', amount: '3', feeRate: 101 };
  await assert.rejects(service.estimate(params), /divisibility changed/);
  await assert.rejects(service.send(params), /divisibility changed/);
  assert.deepEqual(asked, ['INDIV', 'INDIV']);
  assert.equal(created, 0); // create_send を呼ぶ前に止める
});

test('Vault の削除（初期化）: ロックして保存を消す', async () => {
  const { service } = setup();
  await service.restoreFromWif(vectors.imported.wif, PASSWORD);
  await service.deleteVault();
  assert.equal(await service.status(), 'none');
  assert.deepEqual(service.accounts(), []);
});

test('Vault を保存した時点で、永続化を要求する。失敗しても作成は成功する', async () => {
  let calls = 0;
  const a = setup({ persist: async () => { calls++; return true; } });
  await a.service.createVault(spec, PASSWORD);
  assert.equal(calls, 1);
  const b = setup({ gate: BROWSER, persist: () => Promise.reject(new Error('denied')) });
  assert.equal((await b.service.restoreFromWif(vectors.imported.wif, PASSWORD)).length, 1);
  const c = setup({ persist: () => { throw new Error('sync'); } });
  assert.equal((await c.service.createVault(spec, PASSWORD)).length, 1);
});

test('もう一方のネットワークのシードから導出: BIP39 の既定パスは替わり、シード・アカウント数・名前・パスワードは引き継ぐ', async () => {
  const main = setup();
  const seed = main.service.generateSeed({ seedVersion: 'Bip39' });
  await main.service.createVault(seed, PASSWORD);
  await main.service.addAccount(PASSWORD, 'Second');
  const test = setup({ network: 'testnet', other: { network: 'mainnet', store: main.store } });
  assert.equal(await test.service.hasOtherNetworkVault(), true);
  assert.equal(await main.service.hasOtherNetworkVault(), false);
  await assert.rejects(test.service.deriveFromOtherNetwork('Wrong-pass1'), /vault: decryption failed/);
  const r = await test.service.deriveFromOtherNetwork(PASSWORD);
  assert.deepEqual(r.accounts.map((a) => a.name), ['Account 1', 'Second']);
  assert.match(r.accounts[0]!.address, /^[mn]/u); // testnet のアドレス
  const revealed = await test.service.revealSeed(PASSWORD);
  assert.equal(revealed.mnemonic, seed.mnemonic);
  assert.equal(revealed.basePath, "m/44'/1'/0'/0/");
  // 元の（mainnet の）Vault は変わらない
  assert.equal((await main.service.revealSeed(PASSWORD)).basePath, "m/44'/22'/0'/0/");
  // 作り終えたら、もう作れない
  await assert.rejects(test.service.deriveFromOtherNetwork(PASSWORD), /already exists/);
});

test('もう一方のネットワークから導出: 導出パスを変えていたらそのまま。Electrum1 も同じシード。WIF だけの Vault・ブラウザ文脈は拒否', async () => {
  const main = setup();
  const custom = { ...main.service.generateSeed({ seedVersion: 'Bip39' }), basePath: "m/44'/22'/5'/0/" };
  await main.service.createVault(custom, PASSWORD);
  const t1 = setup({ network: 'testnet', other: { network: 'mainnet', store: main.store } });
  await t1.service.deriveFromOtherNetwork(PASSWORD);
  assert.equal((await t1.service.revealSeed(PASSWORD)).basePath, "m/44'/22'/5'/0/");

  const e = setup();
  await e.service.createVault(spec, PASSWORD);
  const t2 = setup({ network: 'testnet', other: { network: 'mainnet', store: e.store } });
  await t2.service.deriveFromOtherNetwork(PASSWORD);
  assert.deepEqual(await t2.service.revealSeed(PASSWORD), spec);

  const w = setup({ gate: BROWSER });
  await w.service.restoreFromWif(vectors.imported.wif, PASSWORD);
  const t3 = setup({ network: 'testnet', other: { network: 'mainnet', store: w.store } });
  await assert.rejects(t3.service.deriveFromOtherNetwork(PASSWORD), /no seed/);
  const t4 = setup({ gate: BROWSER, network: 'testnet', other: { network: 'mainnet', store: e.store } });
  await assert.rejects(t4.service.deriveFromOtherNetwork(PASSWORD), /gate: generate-seed/);
});

test('reseed: 新しいシード + 旧のアカウントの WIF。名前を引き継ぎ、旧の導出アカウントに印を付ける。組は同じ番号。ブラウザでは不可', async () => {
  const { service } = setup();
  const before = await service.createVault(spec, PASSWORD);
  await service.addAccount(PASSWORD, 'Second');
  const wifKey = address(deriveAccountKey(spec, 9), 'mainnet');
  const imported = await service.importWif(PASSWORD, wif(deriveAccountKey(spec, 9), 'mainnet'), 'Imp');
  assert.equal(imported.length, 3);
  const fresh = service.generateSeed({ seedVersion: 'Bip39' });
  const r = await service.reseed(PASSWORD, fresh, '（旧）');
  const names = r.accounts.map((a) => [a.name, a.derived]);
  assert.deepEqual(names, [[before[0]!.name, true], ['Second', true], [`${before[0]!.name}（旧）`, false], ['Second（旧）', false], ['Imp', false]]);
  assert.equal(r.accounts[2]!.address, before[0]!.address);
  assert.equal(r.accounts[4]!.address, wifKey);
  assert.deepEqual(r.pairs, [
    { from: before[0]!.address, to: r.accounts[0]!.address },
    { from: imported[1]!.address, to: r.accounts[1]!.address },
  ]);
  assert.notEqual(r.accounts[0]!.address, before[0]!.address);
  assert.deepEqual((await service.revealSeed(PASSWORD)).mnemonic, fresh.mnemonic);
  const b = setup({ gate: BROWSER });
  await assert.rejects(b.service.reseed(PASSWORD, fresh, 'x'), /gate: generate-seed/);
  await assert.rejects(b.service.sweepPlan(before[0]!.address), /gate: sweep/);
});

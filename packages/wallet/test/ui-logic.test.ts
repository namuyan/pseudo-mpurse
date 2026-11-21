import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assetList, cleanPasted, monaToSat, passwordState, pickPositions, remainingMona, satToMona, sendFormProblem, splitAddress, wordMatches } from '../src/ui-logic.ts';

test('控えの確認の位置: 重ならず昇順。乱数に依らず条件を満たす', () => {
  for (let i = 0; i < 200; i++) {
    const p = pickPositions(12, 3, (max) => Math.floor(Math.random() * max));
    assert.equal(new Set(p).size, 3);
    assert.deepEqual([...p].sort((a, b) => a - b), p);
    assert.ok(p.every((x) => x >= 0 && x < 12));
  }
  assert.deepEqual(pickPositions(3, 3, () => 0), [0, 1, 2]);
  assert.throws(() => pickPositions(2, 3, () => 0), /invalid positions/);
});

test('単語の照合: 大文字小文字・前後の空白を無視。違う語は不一致', () => {
  assert.equal(wordMatches('abandon', '  Abandon '), true);
  assert.equal(wordMatches('abandon', 'abandoned'), false);
  assert.equal(wordMatches('あいこくしん', 'あいこくしん'), true);
});

test('パスワードの状態: 条件と確認入力', () => {
  assert.deepEqual(passwordState('Passw0rd', 'Passw0rd'), { ok: true, problems: [], mismatch: false });
  assert.equal(passwordState('Passw0rd', 'Passw0rx').ok, false);
  assert.equal(passwordState('Passw0rd', 'Passw0rx').mismatch, true);
  assert.equal(passwordState('Passw0rd', '').mismatch, false);
  assert.deepEqual(passwordState('abc', 'abc').problems, ['too-short', 'no-upper', 'no-digit']);
});

test('アドレスの分割と金額', () => {
  assert.deepEqual(splitAddress('MKdqxpWJ1ZbtBhwjV7f61BrHFACtSfe4Jn'), { head: 'MKdqxp', middle: 'WJ1ZbtBhwjV7f61BrHFACt', tail: 'Sfe4Jn' });
  assert.equal(splitAddress('short').middle, '');
  assert.equal(monaToSat('1.5'), 150_000_000n);
  assert.equal(monaToSat('0'), 0n);
  assert.equal(monaToSat('-1'), null);
  assert.equal(monaToSat('0.123456789'), null);
  assert.equal(monaToSat('abc'), null);
  assert.equal(satToMona(5_934_047n), '0.05934047');
  assert.equal(satToMona(0n), '0.00000000');
});

test('送金後の残り: 残高 - 手数料 - 送る MONA。足りなければ null', () => {
  assert.equal(remainingMona('1.00000000', 22_600, '0.5'), '0.49977400');
  assert.equal(remainingMona('1.00000000', 22_600, 0), '0.99977400');
  assert.equal(remainingMona('0.0001', 22_600, 0), null);
  assert.equal(remainingMona('x', 1, 0), null);
});

test('送金フォームの検査', () => {
  const addr = 'MKdqxpWJ1ZbtBhwjV7f61BrHFACtSfe4Jn';
  const ok = { to: addr, asset: 'XMP', amount: '1', memoType: 'no', memoValue: '', feeRate: '101' } as const;
  assert.equal(sendFormProblem(ok, 'mainnet'), null);
  assert.equal(sendFormProblem(ok, 'testnet'), 'error.invalidAddress');
  assert.equal(sendFormProblem({ ...ok, to: 'nope' }, 'mainnet'), 'error.invalidAddress');
  assert.equal(sendFormProblem({ ...ok, amount: '0' }, 'mainnet'), 'error.invalidAmount');
  assert.equal(sendFormProblem({ ...ok, amount: '' }, 'mainnet'), 'error.invalidAmount');
  assert.equal(sendFormProblem({ ...ok, memoType: 'hex', memoValue: 'abc' }, 'mainnet'), 'error.invalidMemo');
  assert.equal(sendFormProblem({ ...ok, memoType: 'hex', memoValue: 'deadbeef' }, 'mainnet'), null);
  assert.equal(sendFormProblem({ ...ok, feeRate: '0' }, 'mainnet'), 'error.invalidFee');
});

test('貼り付けの整形', () => {
  assert.equal(cleanPasted(' ab cd\nef\t'), 'abcdef');
});

test('送れるアセットの一覧: XMP が先頭。MONA・数量 0・重複は除く', () => {
  assert.deepEqual(assetList('2.5', [{ asset: 'AAA', quantity: '1' }, { asset: 'MONA', quantity: '9' }, { asset: 'ZERO', quantity: '0.00000000' }, { asset: 'AAA', quantity: '3' }]),
    [{ asset: 'XMP', quantity: '2.5' }, { asset: 'AAA', quantity: '1' }]);
  assert.deepEqual(assetList('0', []), []);
  assert.deepEqual(assetList('0', [{ asset: 'XMP', quantity: '4' }, { asset: 'BBB', quantity: '2' }]), [{ asset: 'XMP', quantity: '4' }, { asset: 'BBB', quantity: '2' }]);
});

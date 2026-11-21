import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findMaxSendAmount } from '../src/max-send.ts';

// 参照実装 `max-send.spec.ts` の移植。counterparty-server のふるまいを真似た偽のサーバー:
// `amount + fee` が賄えるまで UTXO を足し、手数料は入力の数で増え、ダスト未満のおつりは手数料に含める。
function fakeServer(utxos: number[], feeRate: number) {
  const dust = 5460;
  let calls = 0;
  return {
    calls: () => calls,
    attempt: (amount: number): Promise<number> => {
      calls++;
      let selected = 0;
      for (let inputs = 1; inputs <= utxos.length; inputs++) {
        selected += utxos[inputs - 1]!;
        const feeWithChange = feeRate * (10 + 148 * inputs + 34 + 34);
        if (selected >= amount + feeWithChange) {
          const change = selected - amount - feeWithChange;
          return Promise.resolve(change > dust ? feeWithChange : selected - amount);
        }
      }
      return Promise.reject(new Error('Insufficient MONA'));
    },
  };
}

const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0);

/** 最大額は、組み立てられて、（ほぼ）何も残さない。 */
async function expectSpendsEverything(utxos: number[], feeRate: number): Promise<void> {
  const balance = sum(utxos);
  const server = fakeServer(utxos, feeRate);
  const max = await findMaxSendAmount(balance, feeRate, server.attempt);
  const fee = await server.attempt(max);
  const left = balance - max - fee;
  assert.ok(max > 0);
  assert.ok(left > -1);
  assert.ok(left < 5460 + feeRate * 200, `残りがダスト程度ではない: ${left}`); // 残りは使える額ではなく、ダスト程度
}

test('max-send: 1 つの UTXO を、手数料込みで全部送る', async () => {
  await expectSpendsEverything([98568725], 101);
});

test('max-send: 手数料率が高くても動く', async () => {
  await expectSpendsEverything([98568725], 201);
});

test('max-send: 複数の UTXO が要る場合', async () => {
  await expectSpendsEverything([50000000, 48568725], 101);
  await expectSpendsEverything([20000000, 20000000, 20000000, 20000000, 18568725], 201);
});

test('max-send: 小さい UTXO が多い場合', async () => {
  await expectSpendsEverything(new Array<number>(20).fill(5000000), 101);
});

test('max-send: 残高から手数料を引いた額を超えない', async () => {
  const balance = 98568725;
  const server = fakeServer([balance], 101);
  const max = await findMaxSendAmount(balance, 101, server.attempt);
  assert.ok(max + (await server.attempt(max)) < balance + 1);
});

test('max-send: 試しの tx は 12 回以内', async () => {
  const server = fakeServer([98568725], 101);
  await findMaxSendAmount(98568725, 101, server.attempt);
  assert.ok(server.calls() < 13);
});

test('max-send: どうやっても組み立てられなければ reject', async () => {
  await assert.rejects(findMaxSendAmount(1000, 101, () => Promise.reject(new Error('Insufficient MONA'))));
});

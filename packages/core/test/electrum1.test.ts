import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bytesToHex } from '@noble/hashes/utils.js';
import { electrum1Seed, electrum1WordsFromSeed, isValidElectrum1 } from '../src/index.ts';
import { ELECTRUM1_WORDS } from '../src/electrum1-words.ts';
import { vectors, reference, referenceWordList } from './_vectors.ts';

test('単語表は原本（test-vectors/external/mnemonic.js）と同一', () => {
  assert.equal(ELECTRUM1_WORDS.length, 1626);
  assert.equal(referenceWordList.wc, 1626);
  assert.deepEqual([...ELECTRUM1_WORDS], referenceWordList.words);
  assert.equal(new Set(ELECTRUM1_WORDS).size, 1626);
});

test('ベクタの Electrum1 シードが参照実装と一致する', () => {
  for (const w of vectors.wallets.filter((x) => x.seedVersion === 'Electrum1')) {
    const expected = Buffer.from(reference.electrum1Seed(w.mnemonic, referenceWordList.words)).toString('hex');
    assert.equal(bytesToHex(electrum1Seed(w.mnemonic)), expected, w.name);
    assert.equal(isValidElectrum1(w.mnemonic), true);
  }
});

test('ランダムな 12 語で参照実装と一致する（20,000 件、32 ビットを超える値を含む）', () => {
  let state = 0x12345678;
  const rnd = (n: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0; // 再現できる疑似乱数（テスト専用）
    return state % n;
  };
  for (let i = 0; i < 20000; i++) {
    const words = Array.from({ length: 12 }, () => ELECTRUM1_WORDS[rnd(1626)]!).join(' ');
    const expected = Buffer.from(reference.electrum1Seed(words, referenceWordList.words)).toString('hex');
    assert.equal(bytesToHex(electrum1Seed(words)), expected, words);
  }
});

test('大文字・余分な空白は受け付ける', () => {
  const m = vectors.wallets.find((x) => x.seedVersion === 'Electrum1')!.mnemonic;
  assert.equal(bytesToHex(electrum1Seed(`  ${m.toUpperCase().replace(/ /g, '  ')} `)), bytesToHex(electrum1Seed(m)));
});

test('語数が 3 の倍数でない・単語表にない語・空は拒否する', () => {
  assert.throws(() => electrum1Seed('like just'));
  assert.throws(() => electrum1Seed('like just zzzzz'));
  assert.throws(() => electrum1Seed(''));
  assert.equal(isValidElectrum1('like just zzzzz'), false);
  assert.equal(isValidElectrum1('like just'), false);
});

test('シード → 単語 → シードの往復（生成の検査用）', () => {
  const seed = Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0, 0x12, 0x34, 0x56, 0x78, 0xca, 0xfe, 0xba, 0xbe]);
  // 3 語では 32 ビットの全域を表せない（1626³ > 2³² だが、その逆は 2³² 超の組み合わせが存在する）ので、
  // 往復が成り立つのは、表現できる値だけ。ここでは単語 → シード → 単語の往復で確かめる。
  const words = electrum1WordsFromSeed(seed).join(' ');
  assert.equal(bytesToHex(electrum1Seed(words)), bytesToHex(seed));
});

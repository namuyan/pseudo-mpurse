import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bytesToHex, hexToBytes, concatBytes, equalBytes } from '../src/index.ts';

test('hex の往復', () => {
  const b = new Uint8Array([0x00, 0x01, 0x7f, 0x80, 0xfe, 0xff]);
  assert.equal(bytesToHex(b), '00017f80feff');
  assert.deepEqual(hexToBytes('00017F80FEff'), b);
  assert.deepEqual(hexToBytes(''), new Uint8Array());
});

test('不正な hex は例外', () => {
  assert.throws(() => hexToBytes('abc'), /odd length/);
  assert.throws(() => hexToBytes('zz'), /invalid character/);
});

test('連結と比較', () => {
  const c = concatBytes(new Uint8Array([1, 2]), new Uint8Array(), new Uint8Array([3]));
  assert.deepEqual(c, new Uint8Array([1, 2, 3]));
  assert.equal(equalBytes(c, new Uint8Array([1, 2, 3])), true);
  assert.equal(equalBytes(c, new Uint8Array([1, 2, 4])), false);
  assert.equal(equalBytes(c, new Uint8Array([1, 2])), false);
});

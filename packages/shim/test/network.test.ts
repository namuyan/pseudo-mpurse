import { test } from 'node:test';
import assert from 'node:assert/strict';
import { networkOf } from '../src/network.ts';

const tag = (attrs: Record<string, string>) => ({
  hasAttribute: (n: string) => n in attrs,
  getAttribute: (n: string) => attrs[n] ?? null,
});

test('is_testnet 属性があれば Testnet、無ければ（<script> が分からなくても）Mainnet', () => {
  assert.equal(networkOf(null), 'mainnet');
  assert.equal(networkOf(tag({ src: 'x.js' })), 'mainnet');
  assert.equal(networkOf(tag({ is_testnet: '' })), 'testnet'); // <script is_testnet src=…>
  assert.equal(networkOf(tag({ is_testnet: 'true' })), 'testnet');
  assert.equal(networkOf(tag({ is_testnet: 'false' })), 'mainnet');
  assert.equal(networkOf(tag({ is_testnet: '0' })), 'mainnet');
});

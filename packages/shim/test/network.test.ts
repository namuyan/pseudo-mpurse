import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flagOf, networkOf } from '../src/network.ts';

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

test('debug 属性: あれば真（false・0 は偽）、無ければ偽', () => {
  assert.equal(flagOf(null, 'debug'), false);
  assert.equal(flagOf(tag({ src: 'x.js' }), 'debug'), false);
  assert.equal(flagOf(tag({ debug: '' }), 'debug'), true);
  assert.equal(flagOf(tag({ debug: 'FALSE' }), 'debug'), false);
  assert.equal(flagOf(tag({ debug: '0' }), 'debug'), false);
});

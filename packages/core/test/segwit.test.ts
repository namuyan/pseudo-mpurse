import { test } from 'node:test';
import assert from 'node:assert/strict';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes, randomBytes } from '@noble/hashes/utils.js';
import { bech32 } from '@scure/base';
import { address, addressColor, addressScript, decodeAddress, encodeAddress, hash160, publicKey } from '../src/address.ts';
import { defaultBip84Path } from '../src/networks.ts';
import { classifyScript, p2pkhScript, p2wpkhScript } from '../src/script.ts';
import { parseTx, serializeTxHex, txid, vsize, type Tx } from '../src/tx.ts';
import { sighashAll, sighashWitnessV0, signInputs } from '../src/tx-sign.ts';

// Monacoin mainnet の実在のアドレスと、その scriptPubKey（2026-12-10、Monaparty の API と esplora で確認）
const ONCHAIN = { address: 'mona1q694wf8gx9jh09vfklu2dsgl0r7zqszeu2jq6rs', program: 'd16ae49d062caef2b136ff14d823ef1f84080b3c' };

// 同じアドレスから送る XMP の未署名の tx。counterparty 9.x（monapa.electrum-mona.org の `create_send`、2026-12-11 に取得）の形:
// witness 付きで、scriptSig 欄に使う UTXO の scriptPubKey、witness に空の値 2 つ（置き場所）
const V9_UNSIGNED =
  '0200000000010142653a6268f5c93da9a33e093008b6321b39fc953f2fecdd6450932a3d35ebf501000000160014d16ae49d062caef2b136ff14d823ef1f84080b3c' +
  'ffffffff020000000000000000306a2ea4add999682f02d092b231aaa25ac5780cdfeead678203c24d4748a6f890cbfa577e8772aad998ee2e9cce15e4e800233f1100000000' +
  '160014d16ae49d062caef2b136ff14d823ef1f84080b3c02000000000000';

test('bech32（P2WPKH）: 実在のアドレスと往復する。人間可読部は mainnet が mona、testnet が tmona', () => {
  const d = decodeAddress(ONCHAIN.address);
  assert.ok(d);
  assert.equal(d.network, 'mainnet');
  assert.equal(d.type, 'p2wpkh');
  assert.equal(bytesToHex(d.hash), ONCHAIN.program);
  assert.equal(encodeAddress(d.hash, 'p2wpkh', 'mainnet'), ONCHAIN.address);
  assert.equal(bytesToHex(addressScript(d)), `0014${ONCHAIN.program}`);
  assert.equal(decodeAddress(ONCHAIN.address.toUpperCase())?.type, 'p2wpkh'); // すべて大文字は可（QR 用）

  const t = encodeAddress(d.hash, 'p2wpkh', 'testnet');
  assert.ok(t.startsWith('tmona1q'));
  assert.equal(decodeAddress(t)?.network, 'testnet');
  assert.equal(defaultBip84Path('mainnet'), "m/84'/22'/0'/0/");
  assert.equal(defaultBip84Path('testnet'), "m/84'/1'/0'/0/");
});

test('bech32: 不正なもの（チェックサム・大小の混在・別の人間可読部・P2WSH・v1 を bech32 で書いたもの）は null', () => {
  const a = ONCHAIN.address;
  assert.equal(decodeAddress(a.slice(0, -1) + (a.endsWith('s') ? 'q' : 's')), null); // チェックサム
  assert.equal(decodeAddress(a.slice(0, 10) + a.slice(10).toUpperCase()), null); // 大小の混在
  assert.equal(decodeAddress(`bc1${a.slice(5)}`), null); // Bitcoin の人間可読部
  // 32 バイトの program の v0（P2WSH）と、v1 を bech32（m でない）で書いたものは受け付けない（Taproot は taproot.test.ts）
  assert.equal(decodeAddress(bech32.encode('mona', [0, ...bech32.toWords(new Uint8Array(32))])), null);
  assert.equal(decodeAddress(bech32.encode('mona', [1, ...bech32.toWords(new Uint8Array(32))])), null);
  assert.equal(decodeAddress(''), null);
  assert.equal(decodeAddress('mona1'), null);
});

test('アカウントのアドレス: 同じ鍵から P2PKH と P2WPKH を作る（hash160 が同じ）。色は scriptPubKey で決まり、別になる', () => {
  const key = randomBytes(32);
  key[0] = 1; // 位数未満にする
  const legacy = address(key, 'mainnet');
  const segwit = address(key, 'mainnet', 'p2wpkh');
  assert.equal(legacy, address(key, 'mainnet', 'p2pkh'));
  assert.ok(segwit.startsWith('mona1q'));
  assert.deepEqual(decodeAddress(segwit)!.hash, decodeAddress(legacy)!.hash);
  assert.notEqual(addressColor(segwit), addressColor(legacy));
  assert.equal(classifyScript(p2wpkhScript(hash160(publicKey(key)))).type, 'p2wpkh');
});

test('BIP143 の公式ベクタ（native P2WPKH）: sighash と署名が一致する', () => {
  const unsigned = parseTx(
    '0100000002fff7f7881a8099afa6940d42d1e7f6362bec38171ea3edf433541db4e4ad969f0000000000eeffffffef51e1b804cc89d182d279655c3aa89e815b1b309fe287d9b2b55d57b90ec68a0100000000ffffffff02202cb206000000001976a9148280b37df378db99f66f85c95a783a76ac7a6d5988ac9093510d000000001976a9143bde42dbee7e4dbe6a21b2d50ce2f0167faa815988ac11000000',
  );
  const key = hexToBytes('619c335025c7f4012e556c2a58b2506e30b8511b53ade95ea316fd8c3286feb9');
  assert.equal(
    bytesToHex(sighashWitnessV0(unsigned, 1, p2pkhScript(hash160(publicKey(key))), 600_000_000n)),
    'c37af31116d1b27caf68aae9e3ac82f1477929014d5b917657d0eb49478cb670',
  );
  const prevouts = [
    { script: hexToBytes('2103c9f4836b9a4f77fc0d81f7bcb01b7f1b35916864b9476c241ce9fc198bd25432ac'), value: 625_000_000n }, // 他人の P2PK
    { script: hexToBytes('00141d0f172a0ecb48aee1be1f2687d2963ae33f71a1'), value: 600_000_000n },
  ];
  const signed = signInputs(unsigned, prevouts, key);
  assert.deepEqual(signed.signed, [1]);
  const [sig, pub] = signed.tx.inputs[1]!.witness!;
  assert.equal(
    bytesToHex(sig!),
    '304402203609e17b84f6a7d30c80bfa610b5b4542f32a8a0d5447a12fb1366d7f01cc44a0220573a954c4518331561406f90300e8f3358f51928d43c212a8caed02de67eebee01',
  );
  assert.equal(bytesToHex(hash160(pub!)), '1d0f172a0ecb48aee1be1f2687d2963ae33f71a1'); // ベクタの scriptPubKey の鍵
  assert.equal(signed.tx.inputs[1]!.script.length, 0);
  assert.equal(signed.tx.inputs[0]!.witness, undefined); // 他人の入力は触らない
});

test('counterparty 9.x の未署名の tx（witness 付き・置き場所あり）: witness: true でだけ読め、往復し、txid は witness を除く', () => {
  assert.throws(() => parseTx(V9_UNSIGNED), /segwit or empty inputs/);
  const tx = parseTx(V9_UNSIGNED, { witness: true });
  assert.equal(serializeTxHex(tx), V9_UNSIGNED);
  assert.deepEqual(tx.inputs[0]!.witness!.map((w) => w.length), [0, 0]);
  assert.equal(bytesToHex(tx.inputs[0]!.script), `0014${ONCHAIN.program}`);
  const stripped: Tx = { ...tx, inputs: tx.inputs.map((i) => ({ txid: i.txid, vout: i.vout, script: i.script, sequence: i.sequence })) };
  assert.equal(txid(tx), txid(stripped));
  assert.ok(vsize(tx) < V9_UNSIGNED.length / 2);
  // witness がすべて空のもの（0 個）は、witness なしの形で書くべきなので拒否する
  const empty = V9_UNSIGNED.slice(0, -14) + '00' + '00000000';
  assert.throws(() => parseTx(empty, { witness: true }), /empty witness/);
});

/** 9.x の未署名の tx の入力を、指定した鍵の P2WPKH の UTXO に差し替えた tx と、その前の出力。 */
function ownSegwitTx(key: Uint8Array, scriptSig: 'v9' | 'v11'): { tx: Tx; prevouts: { script: Uint8Array; value: bigint }[] } {
  const base = parseTx(V9_UNSIGNED, { witness: true });
  const script = p2wpkhScript(hash160(publicKey(key)));
  const input = base.inputs[0]!;
  const inputs = [
    scriptSig === 'v9'
      ? { ...input, script, witness: [new Uint8Array(0), new Uint8Array(0)] }
      : { txid: input.txid, vout: input.vout, script: new Uint8Array(0), sequence: input.sequence },
  ];
  return { tx: { ...base, inputs }, prevouts: [{ script, value: 289_399_800n }] };
}

test('自分の P2WPKH の入力に署名する: 9.x（scriptSig 欄に scriptPubKey）と 11.x（空）で同じ署名済みの tx になり、署名が検証できる', () => {
  const key = secp256k1.utils.randomSecretKey();
  const a = ownSegwitTx(key, 'v9');
  const b = ownSegwitTx(key, 'v11');
  const sa = signInputs(a.tx, a.prevouts, key);
  const sb = signInputs(b.tx, b.prevouts, key);
  assert.deepEqual(sa.signed, [0]);
  assert.equal(sa.hex, sb.hex);
  assert.equal(txid(sa.tx), txid(b.tx)); // 署名で txid は変わらない（segwit）
  const signedInput = sa.tx.inputs[0]!;
  assert.equal(signedInput.script.length, 0);
  const [sig, pub] = signedInput.witness!;
  assert.deepEqual(pub, publicKey(key));
  assert.equal(sig![sig!.length - 1], 1); // SIGHASH_ALL
  const digest = sighashWitnessV0(b.tx, 0, p2pkhScript(hash160(publicKey(key))), 289_399_800n);
  assert.ok(secp256k1.verify(sig!.subarray(0, -1), digest, pub!, { prehash: false, format: 'der' }));
  // 金額を偽ると、署名の対象が変わる（BIP143 は金額を含む）
  assert.notEqual(bytesToHex(digest), bytesToHex(sighashWitnessV0(b.tx, 0, p2pkhScript(hash160(publicKey(key))), 289_399_799n)));
  // 署名済みの tx は witness 付きで読み直せる
  assert.equal(serializeTxHex(parseTx(sa.hex, { witness: true })), sa.hex);
});

test('P2PKH と P2WPKH が混ざった tx: 両方に署名する（旧来の sighash と BIP143）。他人の入力は残す', () => {
  const key = secp256k1.utils.randomSecretKey();
  const other = secp256k1.utils.randomSecretKey();
  const h = hash160(publicKey(key));
  const base = parseTx(V9_UNSIGNED, { witness: true });
  const mk = (n: number): string => n.toString(16).padStart(64, '0');
  const tx: Tx = {
    ...base,
    inputs: [
      { txid: mk(1), vout: 0, script: p2pkhScript(h), sequence: 0xffffffff },
      { txid: mk(2), vout: 1, script: new Uint8Array(0), sequence: 0xffffffff },
      { txid: mk(3), vout: 2, script: new Uint8Array(0), sequence: 0xffffffff },
    ],
  };
  const prevouts = [
    { script: p2pkhScript(h), value: 1000n },
    { script: p2wpkhScript(h), value: 2000n },
    { script: p2wpkhScript(hash160(publicKey(other))), value: 3000n },
  ];
  const signed = signInputs(tx, prevouts, key);
  assert.deepEqual(signed.signed, [0, 1]);
  // P2PKH の入力: <署名> <公開鍵> で、旧来の sighash に対して検証できる
  const s0 = signed.tx.inputs[0]!.script;
  const sig0 = s0.subarray(1, 1 + s0[0]! - 1);
  assert.ok(secp256k1.verify(sig0, sighashAll(tx, 0, p2pkhScript(h)), publicKey(key), { prehash: false, format: 'der' }));
  assert.equal(signed.tx.inputs[0]!.witness, undefined);
  assert.equal(signed.tx.inputs[1]!.witness!.length, 2);
  assert.equal(signed.tx.inputs[2]!.witness, undefined);
  // 前の出力の数が入力と合わなければ例外
  assert.throws(() => signInputs(tx, prevouts.slice(1), key), /prevouts/);
});

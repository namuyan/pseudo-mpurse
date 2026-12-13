import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sweepFeeEstimateSat, ASSET_SELECT_MAX, assetLabel, searchAssets, assetList, assetNote, cleanPasted, maxPhraseWords, monaToSat, passwordState, phraseState, pickPositions, remainingMona, satToMona, sendFormProblem, splitAddress, resolveWord, takeWords, parseSeedQr, parseWifQr, wordCandidates, wordMatches, readPhrase, amountText, escapeInvisible, historyTime, parsePayment, paymentAsset, trimAmount, remainingMinutes, pendingMonaText, pendingOnlyAssets } from '../src/ui-logic.ts';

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
  assert.deepEqual(splitAddress('MKdqxpWJ1ZbtBhwjV7f61BrHFACtSfe4Jn'), { prefix: '', head: 'MKdqxp', middle: 'WJ1ZbtBhwjV7f61BrHFACt', tail: 'Sfe4Jn' });
  // segwit: 共通の mona1q は強調しない
  assert.deepEqual(splitAddress('mona1q694wf8gx9jh09vfklu2dsgl0r7zqszeu2jq6rs'), { prefix: 'mona1q', head: '694wf8', middle: 'gx9jh09vfklu2dsgl0r7zqszeu', tail: '2jq6rs' });
  assert.equal(splitAddress('mona1qxxxxxxxxxxxxxxxxxxxxxx').prefix, ''); // 読めないものは分けない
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
  assert.equal(sendFormProblem({ ...ok, asset: '' }, 'mainnet'), 'error.noAsset');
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

test('単語の候補: 2 文字以上、前方一致が 6 つ以下のときだけ。完全一致の語は先頭に出す', () => {
  const list = ['abandon', 'ability', 'able', 'about', 'above', 'absent', 'absorb', 'abstract', 'act', 'actor', 'actress'];
  assert.deepEqual(wordCandidates(list, ''), []);
  assert.deepEqual(wordCandidates(list, 'a'), []); // 1 文字は出さない
  assert.deepEqual(wordCandidates(list, 'ab'), []); // 8 つ: 多すぎる
  assert.deepEqual(wordCandidates(list, 'abs'), ['absent', 'absorb', 'abstract']);
  assert.deepEqual(wordCandidates(list, ' ABS '), ['absent', 'absorb', 'abstract']); // 大文字・空白は無視
  assert.deepEqual(wordCandidates(list, 'act'), ['act', 'actor', 'actress']); // 完全一致が先頭
  assert.deepEqual(wordCandidates(list, 'zz'), []);
  // 完全一致のある語は、前方一致が 6 つを超えても出す（上限 6 つに切る）
  const many = ['the', 'them', 'then', 'there', 'these', 'they', 'thing', 'think'];
  assert.deepEqual(wordCandidates(many, 'the'), ['the', 'them', 'then', 'there', 'these', 'they']);
  // 日本語の語（合成の違いを無視して前方一致）
  assert.deepEqual(wordCandidates(['あいこくしん'.normalize('NFKD'), 'あいさつ'.normalize('NFKD')], 'あいさ'), ['あいさつ'.normalize('NFKD')]);
});

test('シードフレーズの状態: 必要な語数に達したときだけ valid / invalid を判定する', () => {
  const yes = () => true;
  const no = () => false;
  assert.equal(phraseState(0, 'Bip39', yes), 'empty');
  assert.equal(phraseState(5, 'Bip39', yes), 'incomplete');
  assert.equal(phraseState(12, 'Bip39', yes), 'valid');
  assert.equal(phraseState(12, 'Bip39', no), 'invalid');
  assert.equal(phraseState(13, 'Bip39', yes), 'incomplete');
  assert.equal(phraseState(24, 'Bip39', yes), 'valid');
  assert.equal(phraseState(12, 'Electrum1', yes), 'valid');
  assert.equal(phraseState(12, 'Electrum1', no), 'invalid');
  assert.equal(phraseState(15, 'Electrum1', yes), 'incomplete');
  assert.equal(maxPhraseWords('Bip39'), 24);
  assert.equal(maxPhraseWords('Electrum1'), 12);
});

test('amountText: 指数表記にならない小数の文字列。使えない値は空', () => {
  assert.equal(amountText(1), '1');
  assert.equal(amountText(1.5), '1.5');
  assert.equal(amountText(0.00000001), '0.00000001');
  assert.equal(amountText(1e-7), '0.0000001');
  assert.equal(amountText(100), '100');
  assert.equal(amountText(0), '');
  assert.equal(amountText(-1), '');
  assert.equal(amountText(NaN), '');
  assert.equal(amountText(1e21), '');
});

test('escapeInvisible: 見えない文字・向きの制御を見える形にする。改行と通常の文字はそのまま', () => {
  assert.equal(escapeInvisible('hello\nworld 日本語'), 'hello\nworld 日本語');
  assert.equal(escapeInvisible('a\u200Bb'), 'a\\u{200B}b'); // ゼロ幅スペース
  assert.equal(escapeInvisible('pay\u202Eevil'), 'pay\\u{202E}evil'); // 右から左への上書き
  assert.equal(escapeInvisible('a\u0000b\tc'), 'a\\u{0}b\\u{9}c');
  assert.equal(escapeInvisible('\u2028'), '\\u{2028}');
});

const WORDS = ['abandon', 'ability', 'able', 'about', 'above', 'zoo', 'zone'];

test('resolveWord: 完全一致、または前方一致が 1 つだけのとき決まる', () => {
  assert.equal(resolveWord(WORDS, 'able'), 'able'); // 完全一致（abandon などとは別）
  assert.equal(resolveWord(WORDS, 'aba'), 'abandon'); // 前方一致が 1 つ
  assert.equal(resolveWord(WORDS, 'ab'), null); // 複数
  assert.equal(resolveWord(WORDS, 'a'), null); // 短すぎる
  assert.equal(resolveWord(WORDS, 'ABANDON'), 'abandon');
  assert.equal(resolveWord(WORDS, 'xyz'), null);
});

test('takeWords: 空白で区切った語を順に取り出す。途中の語は残す。打ち間違いで止まる', () => {
  assert.deepEqual(takeWords(WORDS, 'abandon ', 5), { words: ['abandon'], rest: '' });
  assert.deepEqual(takeWords(WORDS, 'abandon abo', 5), { words: ['abandon'], rest: 'abo' }); // 最後の語は入力の途中
  assert.deepEqual(takeWords(WORDS, 'abandon\u3000able\nzoo ', 5), { words: ['abandon', 'able', 'zoo'], rest: '' }); // 全角空白・改行
  assert.deepEqual(takeWords(WORDS, 'abandon xyz zoo ', 5), { words: ['abandon'], rest: 'xyz zoo' }); // 打ち間違いで止まる
  assert.deepEqual(takeWords(WORDS, 'abandon able zoo ', 2), { words: ['abandon', 'able'], rest: 'zoo' }); // 上限
  assert.deepEqual(takeWords(WORDS, ' abandon ', 5), { words: ['abandon'], rest: '' }); // 先頭の空白
  assert.deepEqual(takeWords(WORDS, 'abo', 5), { words: [], rest: 'abo' });
});

test('readPhrase: 語数・決まった語・単語表にない入力（位置は 1 から）', () => {
  assert.deepEqual(readPhrase(WORDS, ''), { count: 0, words: [], unknown: [] });
  assert.deepEqual(readPhrase(WORDS, '  Abandon\u3000able\nzoo '), { count: 3, words: ['abandon', 'able', 'zoo'], unknown: [] });
  assert.deepEqual(readPhrase(WORDS, 'abandon xyz zoo'), { count: 3, words: ['abandon', 'zoo'], unknown: [{ position: 2, token: 'xyz' }] });
});

const MAIN = 'MKdqxpWJ1ZbtBhwjV7f61BrHFACtSfe4Jn';
const TEST = 'mqyF9nXhYpsWHftB7V3nN8s36FkkNthw9'; // 形だけ（testnet のバージョンバイトではないので null になる）

test('送金先の QR: アドレスだけ・BIP21。amount は任意で、不正なら捨てる。別のネットワーク・req- は拒否', () => {
  assert.deepEqual(parsePayment(MAIN, 'mainnet'), { address: MAIN });
  assert.deepEqual(parsePayment(` ${MAIN}\n`, 'mainnet'), { address: MAIN });
  assert.deepEqual(parsePayment(`monacoin:${MAIN}`, 'mainnet'), { address: MAIN });
  assert.deepEqual(parsePayment(`MONACOIN:${MAIN}?amount=1.5`, 'mainnet'), { address: MAIN, amount: '1.5' });
  assert.deepEqual(parsePayment(`monacoin:${MAIN}?label=x&amount=0.00000001&message=y`, 'mainnet'), { address: MAIN, amount: '0.00000001' });
  assert.deepEqual(parsePayment(`monacoin:${MAIN}?label=x`, 'mainnet'), { address: MAIN });
  // 不正な amount（桁・符号・指数・0）は、アドレスだけを使う
  for (const a of ['1.123456789', '-1', '1e3', '0', '', 'abc']) assert.deepEqual(parsePayment(`monacoin:${MAIN}?amount=${a}`, 'mainnet'), { address: MAIN }, a);
  // 拒否: ネットワーク違い・知らない必須の属性・アドレスの誤り・別のスキーム・空
  assert.equal(parsePayment(MAIN, 'testnet'), null);
  assert.equal(parsePayment(`monacoin:${MAIN}?req-x=1`, 'mainnet'), null);
  assert.equal(parsePayment(`monacoin:${MAIN}x?amount=1`, 'mainnet'), null);
  assert.equal(parsePayment(`bitcoin:${MAIN}`, 'mainnet'), null);
  assert.equal(parsePayment(TEST, 'mainnet'), null);
  assert.equal(parsePayment('', 'mainnet'), null);
  assert.equal(parsePayment('monacoin:', 'mainnet'), null);
});

test('請求書の QR: asset= を読む（MONA・名前付き・数値・サブアセット）。形が不正なら全体を拒否', () => {
  assert.deepEqual(parsePayment(`monacoin:${MAIN}?amount=1.5&asset=PARENT.child`, 'mainnet'), { address: MAIN, amount: '1.5', asset: 'PARENT.child' });
  assert.deepEqual(parsePayment(`monacoin:${MAIN}?asset=XMP`, 'mainnet'), { address: MAIN, asset: 'XMP' });
  assert.deepEqual(parsePayment(`monacoin:${MAIN}?asset=A95428956661682177&amount=3`, 'mainnet'), { address: MAIN, amount: '3', asset: 'A95428956661682177' });
  assert.deepEqual(parsePayment(`monacoin:${MAIN}?asset=mona&amount=0.5`, 'mainnet'), { address: MAIN, amount: '0.5', asset: 'MONA' });
  assert.deepEqual(parsePayment(`monacoin:${MAIN}?asset=PARENT.a%40b`, 'mainnet'), { address: MAIN, asset: 'PARENT.a@b' });
  for (const a of ['parent', 'ABC', 'AB.', 'PARENT..x', 'PARENT.x.', 'A12', '', 'PARENT.a b']) assert.equal(parsePayment(`monacoin:${MAIN}?amount=1&asset=${encodeURIComponent(a)}`, 'mainnet'), null, a);
});

test('請求書のアセット: MONA、持っているアセット（長い名前でも）、持っていなければ null', () => {
  const assets = [
    { asset: 'XMP', quantity: '1', divisible: true },
    { asset: 'A95428956661682177', longname: 'PARENT.child', quantity: '1', divisible: true },
  ] as unknown as Parameters<typeof paymentAsset>[1];
  assert.equal(paymentAsset('MONA', assets), 'MONA');
  assert.equal(paymentAsset('XMP', assets), 'XMP');
  assert.equal(paymentAsset('PARENT.child', assets), 'A95428956661682177');
  assert.equal(paymentAsset('A95428956661682177', assets), 'A95428956661682177');
  assert.equal(paymentAsset('OTHER', assets), null);
});

test('履歴の表示: 数量の末尾の 0 を落とす。未承認の時刻は空', () => {
  assert.equal(trimAmount('0.10000000'), '0.1');
  assert.equal(trimAmount('5.00000000'), '5');
  assert.equal(trimAmount('7'), '7');
  assert.equal(trimAmount('10'), '10');
  assert.equal(historyTime(null, 'ja'), '');
  assert.match(historyTime(1795240176, 'en'), /2026/u);
});

test('formatBytes: 小数点第 3 桁まで、k・M・G（1024 進。k は小文字）', async () => {
  const { formatBytes } = await import('../src/ui-logic.ts');
  assert.equal(formatBytes(0), '0.000 k');
  assert.equal(formatBytes(512), '0.500 k');
  assert.equal(formatBytes(1024), '1.000 k');
  assert.equal(formatBytes(12345), '12.056 k');
  assert.equal(formatBytes(1024 ** 2 * 1.5), '1.500 M');
  assert.equal(formatBytes(1024 ** 3 * 2.25), '2.250 G');
  assert.equal(formatBytes(Number.NaN), '0.000 k');
});

test('シードフレーズの QR: 単語表の語だけなら語を返す。知らない語・多すぎる語・空は null', () => {
  assert.deepEqual(parseSeedQr(WORDS, 'abandon able zoo', 24), ['abandon', 'able', 'zoo']);
  assert.deepEqual(parseSeedQr(WORDS, '  abandon　able\nzoo  ', 24), ['abandon', 'able', 'zoo']); // 全角空白・改行・前後の空白
  assert.equal(parseSeedQr(WORDS, 'abandon xyz', 24), null); // 表にない語（別の種類・言語）
  assert.equal(parseSeedQr(WORDS, 'abandon able zoo', 2), null); // 上限を超える
  assert.equal(parseSeedQr(WORDS, '', 24), null);
  assert.equal(parseSeedQr(WORDS, 'MKdqxpWJ1ZbtBhwjV7f61BrHFACtSfe4Jn', 24), null); // アドレスなど別の QR
});

test('WIF の QR: 空白のない 20〜100 文字だけ。前後の空白は除く', () => {
  const wif = 'T'.repeat(52);
  assert.equal(parseWifQr(`  ${wif}\n`), wif);
  assert.equal(parseWifQr('short'), null);
  assert.equal(parseWifQr('abandon able zoo abandon able zoo'), null); // 空白を含む（シードフレーズの QR）
  assert.equal(parseWifQr('x'.repeat(101)), null);
});

test('assetLabel: サブアセットは表示名、通常のアセットはそのまま', () => {
  assert.equal(assetLabel('A14505735517963521282', 'MAGIC.POINT'), 'MAGIC.POINT');
  assert.equal(assetLabel('XMP'), 'XMP');
  assert.equal(assetLabel('XMP', ''), 'XMP');
});

test('assetNote: 説明を短い 1 行にする（モナカードは名前、ほかの JSON は出さない、15 文字で切る）', () => {
  assert.equal(assetNote('MP'), 'MP');
  assert.equal(assetNote(''), '');
  assert.equal(assetNote(undefined), '');
  assert.equal(assetNote('  いち  に\tさん\n二行目'), 'いち に さん');
  assert.equal(assetNote('0123456789abcdefghij'), '0123456789abcde…');
  assert.equal(assetNote('0123456789abcde'), '0123456789abcde'); // ちょうど 15 文字は切らない
  assert.equal(assetNote('😀'.repeat(16)), `${'😀'.repeat(15)}…`); // コードポイントで数える
  assert.equal(assetNote('a\u202Eb\u0007c'), 'abc'); // 方向制御・制御文字は除く
  assert.equal(assetNote(JSON.stringify({ monacard: { name: '金木犀', cid: 'x' } })), '金木犀');
  assert.equal(assetNote('{"foo":1}'), ''); // モナカード以外の JSON
  assert.equal(assetNote('[1,2]'), '');
});

test('searchAssets: 2 文字未満は空。先頭一致ではなく、途中でも一致する。大文字小文字・全角半角を区別しない。表示名・アセット名の両方', () => {
  const assets = [
    { asset: 'XMP', quantity: '1' },
    { asset: 'MONACARD', quantity: '1' },
    { asset: 'SAKURA', quantity: '1' },
    { asset: 'A12345678901234567', quantity: '1', longname: 'PARENT.CHILDNAME' },
  ];
  const names = (q: string) => searchAssets(assets, q).map((a) => a.asset);
  assert.deepEqual(names(''), []);
  assert.deepEqual(names('M'), []); // 1 文字
  assert.deepEqual(names(' M '), []); // 前後の空白は数えない
  assert.deepEqual(names('MO'), ['MONACARD']); // 先頭
  assert.deepEqual(names('ard'), ['MONACARD']); // 途中・小文字
  assert.deepEqual(names('ＫＵ'), ['SAKURA']); // 全角
  assert.deepEqual(names('child'), ['A12345678901234567']); // サブアセットは表示名で探せる
  assert.deepEqual(names('A123'), ['A12345678901234567']); // アセット名（ID）でも探せる
  assert.deepEqual(names('zz'), []);
  assert.equal(ASSET_SELECT_MAX, 50);
});

test('sweepFeeEstimateSat: MP の取引・発行権の移転・MONA の送金の目安', () => {
  assert.equal(sweepFeeEstimateSat([], 101), 0);
  assert.equal(sweepFeeEstimateSat([{ kind: 'mona' }], 100), 40_000);
  assert.equal(sweepFeeEstimateSat([{ kind: 'mp-sweep' }, { kind: 'transfer' }, { kind: 'mona' }], 100), 2 * 62_000 + 5430 + 40_000);
});

test('残りの時間（分）: 1 件あたりの時間 × 残り。1 分未満は 1 分。始まる前・終わったら出さない', () => {
  assert.equal(remainingMinutes(0, 0, 10), null);
  assert.equal(remainingMinutes(60_000, 10, 10), null);
  assert.equal(remainingMinutes(5_000, 1, 2), 1);
  assert.equal(remainingMinutes(30_000, 1, 11), 5); // 30 秒 × 10 件
  assert.equal(remainingMinutes(61_000, 2, 4), 2); // 30.5 秒 × 2 件 → 61 秒 → 2 分
  assert.equal(remainingMinutes(Number.NaN, 1, 3), null);
});

test('未承認の表示: MONA は 0 なら出さず、符号を付ける。残高に無いアセットの未承認は数量 0 の行にする', () => {
  assert.equal(pendingMonaText('0'), null);
  assert.equal(pendingMonaText('0.00000000'), null);
  assert.equal(pendingMonaText('-0.00000000'), null);
  assert.equal(pendingMonaText('0.10000000'), '+0.10000000');
  assert.equal(pendingMonaText('-0.25000000'), '-0.25000000');
  assert.equal(pendingMonaText('abc'), null);
  const held = [{ asset: 'XMP', quantity: '0' }, { asset: 'CARD', quantity: 5 }];
  const deltas = new Map([['XMP', '+0.50000000'], ['CARD', '+1'], ['NEW', '+2']]);
  assert.deepEqual(pendingOnlyAssets(held, deltas), [{ asset: 'XMP', quantity: '0' }, { asset: 'NEW', quantity: '0' }]);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headTags, isIndexable, PRODUCTION_ORIGIN, robotsTxt } from '../seo.ts';

const join = (tags: string[]) => tags.join('\n');

test('本番のオリジン: index・OGP・canonical・構造化データが入る', () => {
  const html = join(headTags('browser', PRODUCTION_ORIGIN));
  assert.match(html, /name="robots" content="index, follow/);
  assert.match(html, /property="og:image" content="https:\/\/monakeys\.org\/app\/ogp-1200\.png"/);
  assert.match(html, /property="og:image:width" content="1200"/);
  assert.match(html, /property="og:image:height" content="630"/);
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
  assert.match(html, /rel="canonical" href="https:\/\/monakeys\.org\/"/);
  assert.match(html, /application\/ld\+json/);
});

test('/app/ の canonical と og:url は自分の URL', () => {
  const html = join(headTags('app', PRODUCTION_ORIGIN));
  assert.match(html, /rel="canonical" href="https:\/\/monakeys\.org\/app\/"/);
  assert.match(html, /property="og:url" content="https:\/\/monakeys\.org\/app\/"/);
});

test('本番以外のオリジン（試験用）は noindex。構造化データは入れない', () => {
  const html = join(headTags('browser', 'https://pseudo-mpurse-wallet.vercel.app'));
  assert.match(html, /name="robots" content="noindex, nofollow"/);
  assert.doesNotMatch(html, /ld\+json/);
  assert.equal(isIndexable('https://pseudo-mpurse-wallet.vercel.app'), false);
});

test('オリジン未設定（開発・E2E）は noindex で、絶対 URL の項目を出さない', () => {
  const html = join(headTags('browser', undefined));
  assert.match(html, /noindex/);
  assert.doesNotMatch(html, /og:image"|canonical|og:url/);
});

test('/connect/ は本番でも noindex だけ', () => {
  const tags = headTags('connect', PRODUCTION_ORIGIN);
  assert.equal(tags.length, 1);
  assert.match(tags[0]!, /noindex/);
});

test('robots.txt: 本番は全許可（/connect/ 以外）と Sitemap', () => {
  const t = robotsTxt(PRODUCTION_ORIGIN);
  assert.match(t, /Disallow: \/connect\//);
  assert.match(t, /Sitemap: https:\/\/monakeys\.org\/sitemap\.xml/);
  assert.doesNotMatch(t, /Disallow: \/\n/);
});

test('robots.txt: 試験用は検索エンジンを締め出し、SNS のカード用クローラーだけ許可する', () => {
  for (const origin of ['https://pseudo-mpurse-wallet.vercel.app', undefined]) {
    const t = robotsTxt(origin);
    assert.match(t, /User-agent: Twitterbot\nUser-agent: /); // 同じ規則を共有する
    assert.match(t, /User-agent: facebookexternalhit/);
    assert.match(t, /Allow: \/\nDisallow: \/connect\/\n\nUser-agent: \*\nDisallow: \/\n$/);
  }
});

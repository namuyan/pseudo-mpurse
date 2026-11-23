import type { Plugin } from 'vite';

// 検索・SNS 向けのメタ情報（OGP・Twitter Card・canonical・robots・JSON-LD）と、robots.txt・sitemap.xml を、ビルドで作る。
// 絶対 URL（og:image・canonical など）が要るので、ウォレットのオリジン（環境変数 PSEUDO_MPURSE_WALLET_ORIGIN。シムと同じ値）を使う。
//   - 本番のオリジン（PRODUCTION_ORIGIN）のときだけ、検索に載せる（index）。
//   - それ以外（未設定の開発・E2E、vercel.app での試験）は noindex と、`Disallow: /`（検索エンジン向け）。試験用のオリジンが検索に出ないように。
//     ただし SNS のカード用クローラー（SOCIAL_BOTS）は robots.txt に従うので、`Disallow: /` だと入口の HTML を取れず OGP が出ない。
//     それらだけ許可する（noindex の meta は残るので、検索エンジンには載らない）。
//   - /connect/（サイトから開くポップアップ）は、本番でも noindex。
// OGP 画像は `public/app/ogp-1200.png`（1200×630）。

export const PRODUCTION_ORIGIN = 'https://monakeys.org';
const OGP_IMAGE_PATH = '/app/ogp-1200.png';

// SNS・チャットがリンクのカード（OGP）を作るときに使うクローラー。robots.txt の User-agent に使う。
export const SOCIAL_BOTS = ['facebookexternalhit', 'Facebot', 'Twitterbot', 'Slackbot', 'Discordbot', 'LinkedInBot', 'Line', 'WhatsApp'];

const SITE_NAME = 'Monakeys';
const TITLE = 'Monakeys | Monacoin・Monaparty の Web ウォレット（Mpurse 互換）';
const DESCRIPTION =
  'Monakeys は、Monacoin と Monaparty のアセットを扱える Web ウォレットです。配信が終了したモバイル版 Mpurse の代わりに、ホーム画面に追加して使えます。対応サイトでの送金・署名・認証に使えます。';
const IMAGE_ALT = 'Monakeys — Monacoin・Monaparty の Web ウォレット';

type Page = 'browser' | 'app' | 'connect';
const PATHS: Record<Page, string> = { browser: '/', app: '/app/', connect: '/connect/' };

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** 本番のオリジンなら、検索に載せてよい。 */
export const isIndexable = (origin: string | undefined) => origin === PRODUCTION_ORIGIN;

/** robots.txt の中身。 */
export function robotsTxt(origin: string | undefined): string {
  if (isIndexable(origin)) return `User-agent: *\nDisallow: /connect/\n\nSitemap: ${origin}/sitemap.xml\n`;
  const social = SOCIAL_BOTS.map((b) => `User-agent: ${b}`).join('\n');
  return `${social}\nAllow: /\nDisallow: /connect/\n\nUser-agent: *\nDisallow: /\n`;
}

/** `<head>` に足すタグ。`origin` が無ければ（開発・E2E）絶対 URL の項目は出さない。 */
export function headTags(page: Page, origin: string | undefined): string[] {
  const tags: string[] = [];
  const meta = (attr: 'name' | 'property', key: string, value: string) =>
    tags.push(`<meta ${attr}="${key}" content="${escapeAttr(value)}">`);

  if (page === 'connect' || !isIndexable(origin)) {
    meta('name', 'robots', 'noindex, nofollow');
    if (page === 'connect') return tags;
  } else {
    meta('name', 'robots', 'index, follow, max-image-preview:large');
  }
  meta('name', 'description', DESCRIPTION);

  meta('property', 'og:type', 'website');
  meta('property', 'og:site_name', SITE_NAME);
  meta('property', 'og:title', TITLE);
  meta('property', 'og:description', DESCRIPTION);
  meta('property', 'og:locale', 'ja_JP');
  meta('property', 'og:locale:alternate', 'en_US');
  meta('name', 'twitter:card', 'summary_large_image');
  meta('name', 'twitter:title', TITLE);
  meta('name', 'twitter:description', DESCRIPTION);

  if (origin !== undefined) {
    const url = origin + PATHS[page];
    const image = origin + OGP_IMAGE_PATH;
    tags.push(`<link rel="canonical" href="${url}">`);
    meta('property', 'og:url', url);
    meta('property', 'og:image', image);
    meta('property', 'og:image:type', 'image/png');
    meta('property', 'og:image:width', '1200');
    meta('property', 'og:image:height', '630');
    meta('property', 'og:image:alt', IMAGE_ALT);
    meta('name', 'twitter:image', image);
    meta('name', 'twitter:image:alt', IMAGE_ALT);
    if (isIndexable(origin)) {
      // 検索エンジン向けの構造化データ。実行されないデータなので CSP の script-src の対象にならない。
      const ld = {
        '@context': 'https://schema.org',
        '@type': 'WebApplication',
        name: SITE_NAME,
        url: origin + '/',
        description: DESCRIPTION,
        applicationCategory: 'FinanceApplication',
        operatingSystem: 'Any',
        inLanguage: ['ja', 'en'],
        image,
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'JPY' },
      };
      tags.push(`<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`);
    }
  }
  return tags;
}

const pageOf = (filename: string): Page => (filename.includes('/connect/') ? 'connect' : filename.includes('/app/') ? 'app' : 'browser');

/** 3 つの入口の HTML にメタ情報を足し、robots.txt と sitemap.xml を出力する。 */
export function seoPlugin(originEnv: string | undefined): Plugin {
  const origin = originEnv || undefined; // 空文字は未設定として扱う
  return {
    name: 'monakeys-seo',
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        const page = pageOf(ctx.filename.replace(/\\/g, '/'));
        const tags = headTags(page, origin);
        // 検索結果とタブに出るタイトルは、入口の画面（/ と /app/）だけ詳しくする
        const out = page === 'connect' ? html : html.replace('<title>Monakeys</title>', `<title>${escapeAttr(TITLE)}</title>`);
        return out.replace('  </head>', `    ${tags.join('\n    ')}\n  </head>`);
      },
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robotsTxt(origin) });
      if (isIndexable(origin)) {
        const urls = (['browser', 'app'] as const).map((p) => `  <url><loc>${origin}${PATHS[p]}</loc></url>`).join('\n');
        const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
        this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemap });
      }
    },
  };
}

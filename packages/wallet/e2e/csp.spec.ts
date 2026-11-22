// 本番と同じヘッダ（vercel.json。`vite preview` が配信する）のもとで、画面が CSP・Trusted Types に引っかからないこと（09 章 3）。
import assert from 'node:assert/strict';
import { expect, test } from '@playwright/test';
import { createWallet, newContext } from './helpers.ts';

test('ヘッダ: CSP・X-Frame-Options などが付く', async ({ request }) => {
  for (const path of ['/', '/app/', '/connect/', '/app/sw.js']) {
    const r = await request.get(path);
    const h = r.headers();
    assert.match(h['content-security-policy'] ?? '', /require-trusted-types-for 'script'/u, path);
    assert.match(h['content-security-policy'] ?? '', /frame-ancestors 'none'/u, path);
    assert.equal(h['x-frame-options'], 'DENY', path);
    assert.equal(h['cross-origin-resource-policy'], 'same-origin', path);
  }
});

test('CSP のもとで、作成 → 残高 → 送金画面まで、違反が 1 件も出ない。Service Worker が登録される', async ({ browser }) => {
  const { page } = await newContext(browser, 'app');
  const violations: string[] = [];
  await page.exposeFunction('reportViolation', (v: string) => violations.push(v));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      void (window as unknown as { reportViolation: (v: string) => void }).reportViolation(`${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}:${e.columnNumber} ${e.sample}`);
    });
  });
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await createWallet(page);
  await expect(page.getByText('1.23456789 Mona')).toBeVisible();
  await expect(page.locator('.addr-block .addr .dot')).toBeVisible();
  const registered = await page.evaluate(async () => (await navigator.serviceWorker.getRegistration('/app/'))?.scope ?? null);
  assert.deepEqual(violations, []);
  assert.deepEqual(errors.filter((e) => /Content Security Policy|Trusted Type/iu.test(e)), []);
  assert.match(registered ?? '', /\/app\/$/u);
});

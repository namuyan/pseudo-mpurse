import { render } from 'preact';
import { App } from './ui/App.tsx';
import './ui/styles.css';

const root = document.getElementById('root');
if (root) render(<App />, root);

// iOS Safari は viewport の user-scalable=no を無視するので、ピンチ（gesture）も止める。
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(type, (e) => e.preventDefault());

// Service Worker は /app/ だけ（08 章 2.1、Q23）。ブラウザ文脈（/・/connect/）には置かない。
// CSP の `require-trusted-types-for 'script'` のもとでは、register() に文字列を渡せない（TrustedScriptURL が要る）。
// 許す URL を /app/sw.js だけに絞った policy を作る（CSP の `trusted-types` で、この名前の policy だけを許す）。
// Trusted Types を持たないブラウザ（CSP も効かない）は、文字列のままでよい。
if ('serviceWorker' in navigator && document.body.dataset['entry'] === 'app') {
  const SW_URL = '/app/sw.js';
  // lib.dom に Trusted Types の型が無いので、使う部分だけ宣言する（TrustedScriptURL は、実行時は register() が受け付ける）
  const tt = (window as unknown as { trustedTypes?: { createPolicy(name: string, rules: { createScriptURL(url: string): string }): { createScriptURL(url: string): string } } }).trustedTypes;
  const policy = tt?.createPolicy('pseudo-mpurse-sw', {
    createScriptURL: (url) => {
      if (url !== SW_URL) throw new TypeError('許可していない Service Worker の URL');
      return url;
    },
  });
  navigator.serviceWorker.register(policy ? policy.createScriptURL(SW_URL) : SW_URL, { scope: '/app/' }).catch(() => {});
}

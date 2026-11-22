import { render } from 'preact';
import { App } from './ui/App.tsx';
import './ui/styles.css';

const root = document.getElementById('root');
if (root) render(<App />, root);

// iOS Safari は viewport の user-scalable=no を無視するので、ピンチ（gesture）も止める。
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(type, (e) => e.preventDefault());

// Service Worker は /app/ だけ（08 章 2.1、Q23）。ブラウザ文脈（/・/connect/）には置かない。
if ('serviceWorker' in navigator && document.body.dataset['entry'] === 'app') {
  navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(() => {});
}

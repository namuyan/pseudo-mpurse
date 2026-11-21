import { render } from 'preact';
import { App } from './ui/App.tsx';
import './ui/styles.css';

const root = document.getElementById('root');
if (root) render(<App />, root);

// Service Worker は /app/ だけ（08 章 2.1、Q23）。ブラウザ文脈（/・/connect/）には置かない。
if ('serviceWorker' in navigator && document.body.dataset['entry'] === 'app') {
  navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(() => {});
}

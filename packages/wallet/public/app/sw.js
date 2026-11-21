// アプリ（/app/）専用の Service Worker。インストール条件（fetch ハンドラ）を満たすための最小実装。
// キャッシュと更新の方針は Q16（08 章 2.2）で決めるまで入れない。すべて素通しする。
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});

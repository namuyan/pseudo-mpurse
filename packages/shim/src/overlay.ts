// ポップアップがブロックされたときの、固定オーバーレイ（03 章 2）。Shadow DOM（closed）の中に置き、サイトの CSS・JS の影響を受けにくくする。
// 文字は `textContent` で入れる（`innerHTML` は使わない）。

import type { Overlay } from './client.ts';

const TEXT = {
  ja: {
    title: 'ウォレットを開いて続けます',
    body: 'ポップアップがブロックされました。下のボタンを押すと、ウォレットが開きます。',
    open: 'ウォレットを開く',
    cancel: 'キャンセル',
  },
  en: {
    title: 'Open your wallet to continue',
    body: 'The popup was blocked. Press the button below to open your wallet.',
    open: 'Open wallet',
    cancel: 'Cancel',
  },
} as const;

const STYLE = `
:host { all: initial; }
.back { position: fixed; inset: 0; z-index: 2147483647; display: flex; align-items: center; justify-content: center; background: rgba(0,0,0,.5); font: 16px/1.5 system-ui, sans-serif; }
.card { box-sizing: border-box; width: min(92vw, 380px); padding: 20px; border-radius: 12px; background: #fff; color: #1c1c1e; }
h2 { margin: 0 0 8px; font-size: 18px; }
p { margin: 0 0 16px; }
button { display: block; width: 100%; margin: 8px 0 0; padding: 12px; font: inherit; border-radius: 8px; border: 1px solid #3880ff; cursor: pointer; }
.open { background: #3880ff; color: #fff; }
.cancel { background: #fff; color: #3880ff; }
`;

export function createOverlay(doc: Document, language: string): Overlay {
  const text = language.toLowerCase().startsWith('ja') ? TEXT.ja : TEXT.en;
  let host: HTMLElement | null = null;

  return {
    blocked(retry, cancel) {
      if (host !== null) return; // すでに出している
      host = doc.createElement('div');
      const root = host.attachShadow({ mode: 'closed' });
      const style = doc.createElement('style');
      style.textContent = STYLE;
      const back = doc.createElement('div');
      back.className = 'back';
      const card = doc.createElement('div');
      card.className = 'card';
      card.setAttribute('role', 'dialog');
      const title = doc.createElement('h2');
      title.textContent = text.title;
      const body = doc.createElement('p');
      body.textContent = text.body;
      const open = doc.createElement('button');
      open.className = 'open';
      open.textContent = text.open;
      open.addEventListener('click', () => retry()); // 利用者のクリックの中で呼ぶ（window.open がブロックされない）
      const no = doc.createElement('button');
      no.className = 'cancel';
      no.textContent = text.cancel;
      no.addEventListener('click', () => {
        this.hide();
        cancel();
      });
      card.append(title, body, open, no);
      back.append(card);
      root.append(style, back);
      doc.documentElement.append(host);
    },
    hide() {
      host?.remove();
      host = null;
    },
  };
}

import { render } from 'preact';
import { PROTOCOL_VERSION } from '@pseudo-mpurse/protocol';
import { detectContext } from './context.ts';

function App() {
  const context = detectContext();
  return (
    <main>
      <h1>PseudoMpurse</h1>
      <p>開発中です。まだ使えません。</p>
      <dl>
        <dt>文脈</dt>
        <dd>{context === 'app' ? 'アプリ' : 'ブラウザ（複製）'}</dd>
        <dt>パス</dt>
        <dd>{location.pathname}</dd>
        <dt>プロトコル</dt>
        <dd>v{PROTOCOL_VERSION}</dd>
      </dl>
    </main>
  );
}

const root = document.getElementById('root');
if (root) render(<App />, root);

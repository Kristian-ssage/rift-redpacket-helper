import { createRoot } from 'react-dom/client';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Application root is missing');
}

createRoot(root).render(
  <main>
    <h1>峡谷红包局结算助手</h1>
    <p>工程已启动，等待赛后结算模块接入。</p>
  </main>,
);

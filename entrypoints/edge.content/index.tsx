import { createRoot } from 'react-dom/client';
import App from './App';
import { followTheme } from '../../lib/theme';
import { runEdgeCommand, type EdgeCommand } from '../../lib/edge-driver';
// Same look as the Chrome console panel, in its own shadow root.
import css from '../console.content/style.css?inline';

export default defineContentScript({
  matches: ['https://partner.microsoft.com/*/dashboard/microsoftedge/*'],
  runAt: 'document_idle',
  cssInjectionMode: 'manual',
  main() {
    if (document.getElementById('cwsagent-host')) return; // already mounted
    // The driver: the worker's commands for this Partner Center page (lib/edge-driver.ts).
    browser.runtime.onMessage.addListener((msg: EdgeCommand & { type?: string }, sender, reply) => {
      if (sender.id !== browser.runtime.id || msg?.type !== 'cwsagent:driver') return;
      runEdgeCommand(msg).then((result) => reply({ result }), (e: Error) => reply({ error: e.message || 'failed' }));
      return true;
    });
    const host = document.createElement('div');
    host.id = 'cwsagent-host';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = css;
    const mount = document.createElement('div');
    shadow.append(style, mount);
    document.documentElement.append(host);
    followTheme(host);
    createRoot(mount).render(<App />);
  },
});

import { createRoot } from 'react-dom/client';
import App from './App';
import { followTheme } from '../../lib/theme';
import { runCommand, type DriverCommand } from '../../lib/driver';
// Inlined as a string and put inside our own shadow root: the console's styles
// can't reach the card, and the bundle needs no extension URL to load CSS.
import css from './style.css?inline';

export default defineContentScript({
  matches: ['https://chrome.google.com/webstore/devconsole/*'],
  runAt: 'document_idle',
  cssInjectionMode: 'manual',
  main() {
    if (document.getElementById('cwsagent-host')) return; // already mounted
    // The driver: the worker's commands for this page (lib/driver.ts). Stateless.
    browser.runtime.onMessage.addListener((msg: DriverCommand & { type?: string }, sender, reply) => {
      if (sender.id !== browser.runtime.id || msg?.type !== 'cwsagent:driver') return;
      runCommand(msg).then((result) => reply({ result }), (e: Error) => reply({ error: e.message || 'failed' }));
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
    createRoot(mount).render(<App host={host} />);
  },
});

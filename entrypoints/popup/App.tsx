// The toolbar popup: the paired items, each with Open console and Revoke, and
// the notice when Chrome blocks CWS Agent on the Web Store console, with the
// command that starts a publishing window where it doesn't. Pairing itself
// happens on the item's console page (Copy prompt on the CWS Agent card).
import { useEffect, useState } from 'react';
import { agentState, ago, GALLERY_FLAG, revokePairing, type Pairing } from '../../lib/agent';

const CONSOLE = 'https://chrome.google.com/webstore/devconsole';
const SETUP_URL = 'https://github.com/Vadagon/cwsagent#install';
const COMMANDS = {
  mac: `open -na "Google Chrome" --args --user-data-dir="$HOME/Chrome Publishing" ${GALLERY_FLAG} ${CONSOLE}`,
  win: `"%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" --user-data-dir="%USERPROFILE%\\Chrome Publishing" ${GALLERY_FLAG} ${CONSOLE}`,
  linux: `google-chrome --user-data-dir="$HOME/.chrome-publishing" ${GALLERY_FLAG} ${CONSOLE}`,
};
type Os = keyof typeof COMMANDS;
type Tab = { kind: 'loading' } | { kind: 'active'; detail: string } | { kind: 'blocked' } | { kind: 'elsewhere' };

const PAGES: Record<string, string> = {
  listing: 'Store listing', privacy: 'Privacy', test: 'Test instructions', distribution: 'Distribution', item: 'Item page', other: 'Developer console',
};

export default function App() {
  const [tab, setTab] = useState<Tab>({ kind: 'loading' });
  const [setup, setSetup] = useState(false);
  const [state, setState] = useState<{ chromeSeen: boolean; pairings: Pairing[] } | null>(null);
  const [error, setError] = useState('');

  const load = async () => {
    try { setState(await agentState()); } catch (e) { setError((e as Error).message); setState({ chromeSeen: true, pairings: [] }); }
  };

  useEffect(() => {
    (async () => {
      // The content-script match grants host access to the console, so its URL
      // is visible without the "tabs" permission; other tabs show no URL.
      const [current] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!current?.url?.startsWith(CONSOLE) || current.id === undefined) return setTab({ kind: 'elsewhere' });
      try {
        const status = await browser.tabs.sendMessage(current.id, { type: 'cwsagent:status' }) as { active?: boolean; page?: string; paired?: boolean };
        if (!status?.active) throw new Error('no reply');
        setTab({ kind: 'active', detail: `${PAGES[status.page ?? 'other'] ?? 'Console'}${status.paired ? ' · paired' : ''}` });
      } catch {
        // No content script answered on a console tab: still loading, or Chrome
        // refused to inject it (the Web Store restriction).
        setTab(current.status === 'loading' ? { kind: 'active', detail: 'The page is still loading.' } : { kind: 'blocked' });
      }
    })();
    load();
  }, []);

  if (tab.kind === 'loading' || !state) return null;
  if (tab.kind === 'blocked' || setup) return <Setup blocked={tab.kind === 'blocked'} onBack={setup ? () => setSetup(false) : undefined} />;

  const openConsole = async (url: string) => { await browser.tabs.create({ url }); window.close(); };
  const revoke = async (p: Pairing) => {
    if (p.chrome) await revokePairing('chrome', p.chrome.itemId).catch(() => {});
    else if (p.edge) await revokePairing('edge', p.edge.productId).catch(() => {});
    await load();
  };

  return (
    <>
      {tab.kind === 'active' && <p className="status ok">Running on this page <span className="muted">· {tab.detail}</span></p>}
      {!state.chromeSeen && (
        <div className="notice" role="note">
          <b>Chrome blocks CWS Agent on the Web Store console</b>
          <span>Enable access before updating on Chrome.</span>
          <span><a href={SETUP_URL} target="_blank" rel="noreferrer">How to enable</a> · <button className="link" onClick={() => setSetup(true)}>Show the command</button></span>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {state.pairings.length === 0 ? (
        <p className="muted">Nothing paired yet. Open an item in the developer console and press <b>Copy prompt</b> on the CWS Agent card, then give the prompt to your AI in the extension’s folder.</p>
      ) : (
        <ul className="list">
          {state.pairings.map((p) => (
            <li key={p.key}>
              <span className="name" title={p.chrome?.name ?? p.edge?.productId}>
                {p.chrome?.name ?? p.chrome?.itemId ?? 'Edge product'}
                <span className="muted sub">{p.lastPush ? `Last push ${ago(p.lastPush.at)}` : 'No push yet'}{p.edge && p.chrome ? ' · Chrome + Edge' : p.edge ? ' · Edge' : ''}</span>
              </span>
              <span className="stores">
                {p.chrome && <button className="store" onClick={() => openConsole(p.chrome!.consoleUrl)}>Chrome</button>}
                {p.edge && <button className="store" onClick={() => openConsole(p.edge!.consoleUrl)}>Edge</button>}
                <button className="store" title="The key in meta/cwsagent.json stops working" onClick={() => revoke(p)}>Revoke</button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Setup({ blocked, onBack }: { blocked: boolean; onBack?: () => void }) {
  const [os, setOs] = useState<Os>(/Mac/i.test(navigator.platform) ? 'mac' : /Win/i.test(navigator.platform) ? 'win' : 'linux');
  const [copied, setCopied] = useState(false);
  return (
    <>
      <p className="status warn">{blocked ? 'Chrome is blocking extensions on the developer console' : 'Enable CWS Agent on the developer console'}</p>
      <p>Chrome won't let any extension run on <b>chrome.google.com</b> unless it was started with a special setting. Start a separate publishing window with it, so your everyday Chrome stays as it is:</p>
      <div className="tabs" role="group" aria-label="Your system">
        {(['mac', 'win', 'linux'] as Os[]).map((o) => (
          <button key={o} aria-pressed={o === os} onClick={() => { setOs(o); setCopied(false); }}>{{ mac: 'macOS', win: 'Windows', linux: 'Linux' }[o]}</button>
        ))}
      </div>
      <pre>{COMMANDS[os]}</pre>
      <button className="primary" onClick={async () => { await navigator.clipboard.writeText(COMMANDS[os]); setCopied(true); }}>{copied ? 'Copied' : 'Copy command'}</button>
      <ol className="muted">
        <li>Run it in Terminal. Your current Chrome can stay open; this starts a separate one.</li>
        <li>In that window, open chrome://extensions, turn on Developer mode, choose Load unpacked and pick the unzipped CWS Agent folder. Then sign in to the console.</li>
        <li>Always open that window with the same command. The cwsagent CLI opens it the same way.</li>
      </ol>
      <p className="muted"><a href={SETUP_URL} target="_blank" rel="noreferrer">Full setup guide</a>{onBack && <> · <button className="link" onClick={onBack}>Back</button></>}</p>
    </>
  );
}

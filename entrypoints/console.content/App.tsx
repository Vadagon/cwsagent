// The card under an item's Store listing, Privacy and Test instructions heading.
// UI only: Copy prompt pairs the item, the card shows what the worker is doing
// (it runs every job), and Settings holds the pairing, Extract to ZIP and History.
import { useEffect, useState, type ReactNode } from 'react';
import { Icon } from '../../components/Icon';
import { RANGE_LABELS, type RangeChoice } from '../../lib/analytics';
import {
  agentReady, ago, browserFacts, extractZip, getPairing, markSeen, nudgeWorker, pair, promptText, revokePairing, type ChromeFacts, type Pairing,
} from '../../lib/agent';
import { clean, languageOptions, main, toLocalesCode, visible } from '../../lib/dom';
import type { RunRecord } from '../../lib/types';

type Tab = 'listing' | 'privacy' | 'test';
const TAB_NAMES: Record<Tab, string> = { listing: 'Store listing', privacy: 'Privacy', test: 'Test instructions' };
const ITEM = /\/devconsole\/([0-9a-f-]{36})\/([a-p]{32})(\/.*)?$/;

function pageOf(path = location.pathname): { tab: Tab | null; itemId: string | null; publisherId: string | null } {
  const m = path.match(ITEM);
  const rest = m?.[3] ?? '';
  const tab = !m ? null : /^\/edit\/?$|^\/edit\/listing/.test(rest) ? 'listing' : /^\/edit\/privacy/.test(rest) ? 'privacy' : /^\/testcredentials/.test(rest) ? 'test' : null;
  return { tab, itemId: m?.[2] ?? null, publisherId: m?.[1] ?? null };
}

/** Keeps the card right after the tab's heading (or the top of the page content). */
function usePlacement(host: HTMLElement, tab: Tab | null) {
  const [inline, setInline] = useState(false);
  useEffect(() => {
    if (!tab) { document.documentElement.append(host); setInline(false); return; }
    const place = () => {
      const heading = [...document.querySelectorAll<HTMLElement>('h1, h2, h3, [role="heading"]')].find((h) => visible(h) && clean(h.textContent) === TAB_NAMES[tab]);
      if (heading) { if (heading.nextElementSibling !== host) heading.after(host); setInline(true); }
    };
    const o = new MutationObserver(() => place());
    o.observe(document.body, { childList: true, subtree: true });
    place();
    const fallback = setTimeout(() => { if (!host.isConnected || host.parentElement === document.documentElement) { main().prepend(host); setInline(true); } }, 4000);
    return () => { o.disconnect(); clearTimeout(fallback); };
  }, [host, tab]);
  return inline;
}

const HISTORY = 'cwsagent-history';
const readHistory = (): { at: number; records: RunRecord[]; ok: boolean }[] => { try { return JSON.parse(localStorage.getItem(HISTORY) ?? '[]'); } catch { return []; } };

export default function App({ host }: { host: HTMLElement }) {
  const [page, setPage] = useState(pageOf());
  const [pairing, setPairing] = useState<Pairing | null | undefined>(undefined);
  const [status, setStatus] = useState<{ text: ReactNode; tone?: 'ok' | 'bad'; busy?: boolean } | null>(null);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [panel, setPanel] = useState<'settings' | 'prompt' | 'extract' | 'history' | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [history, setHistory] = useState(readHistory);
  const inline = usePlacement(host, page.tab);

  // The console is a single-page app: follow its address.
  useEffect(() => {
    let last = location.pathname;
    const t = setInterval(() => { if (location.pathname !== last) { last = location.pathname; setPage(pageOf()); } }, 700);
    if (agentReady()) { markSeen(); nudgeWorker(); }
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!agentReady() || !page.itemId) { setPairing(null); return; }
    getPairing('chrome', page.itemId, page.publisherId).then((r) => setPairing(r.pairing), () => setPairing(null));
  }, [page.itemId, page.publisherId]);

  // What the worker is doing in this tab.
  useEffect(() => {
    const runtime = (globalThis as any).chrome?.runtime;
    if (!runtime?.onMessage) return;
    const listener = (msg: any, sender: { id?: string }, reply: (r: unknown) => void) => {
      if (sender.id !== runtime.id) return;
      if (msg?.type === 'cwsagent:status') { reply({ active: true, page: pageOf().tab ?? 'other', paired: !!pairing }); return; }
      if (msg?.type !== 'cwsagent:job') return;
      setWaiting(false);
      if (!msg.done) { setStatus({ text: msg.text, busy: true }); return; }
      const records = (msg.records ?? []) as RunRecord[];
      const fails = records.filter((r) => r.status === 'fail').length;
      setStatus(fails ? { text: `Synced with ${fails} problem${fails > 1 ? 's' : ''} — see History`, tone: 'bad' } : { text: 'Done', tone: 'ok' });
      const next = [{ at: Date.now(), records, ok: !fails }, ...readHistory()].slice(0, 15);
      try { localStorage.setItem(HISTORY, JSON.stringify(next)); } catch { /* blocked */ }
      setHistory(next);
    };
    runtime.onMessage.addListener(listener);
    return () => runtime.onMessage.removeListener(listener);
  }, [pairing]);

  const copyPrompt = async () => {
    if (!page.itemId) return;
    const facts: ChromeFacts = {
      itemId: page.itemId, publisherId: page.publisherId, consoleUrl: `${location.origin}${location.pathname.replace(/(\/[a-p]{32}).*$/, '$1')}/edit`,
      storeUrl: `https://chromewebstore.google.com/detail/${page.itemId}`, name: clean(document.querySelector('h1')?.textContent) || null,
      languages: languageOptions().map(toLocalesCode),
    };
    try {
      const { pairing: p, installId } = await pair('chrome', facts);
      const text = promptText('chrome', p, await browserFacts(installId));
      setPairing(p); setPrompt(text); setWaiting(true);
      await navigator.clipboard.writeText(text).then(() => setPanel(null), () => setPanel('prompt'));
    } catch (e) { setStatus({ text: (e as Error).message, tone: 'bad' }); }
  };

  const revoke = async () => {
    if (!page.itemId) return;
    await revokePairing('chrome', page.itemId, page.publisherId).catch(() => {});
    setPairing(null); setPanel(null); setStatus({ text: 'Key revoked: it no longer works for any item that shares it.' });
  };

  const runExtract = async (listing: boolean, reports: string[], range: RangeChoice) => {
    setPanel(null);
    setStatus({ text: 'Extracting…', busy: true });
    try {
      const r = await extractZip(listing, reports, range);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([Uint8Array.from(atob(r.base64), (c) => c.charCodeAt(0))], { type: 'application/zip' }));
      a.download = r.name;
      a.click();
      setStatus({ text: `Saved ${r.name} (${r.count} files) to Downloads`, tone: 'ok' });
    } catch (e) { setStatus({ text: (e as Error).message, tone: 'bad' }); }
  };

  if (!inline && !status) return null;
  const title = clean(document.querySelector('h1')?.textContent) || 'CWS Agent';
  const shown = status ?? (!agentReady() ? { text: 'Open this page with CWS Agent installed' }
    : pairing === undefined ? { text: 'Loading…' }
      : waiting ? { text: 'Prompt copied. Paste it into your AI in the extension’s folder; it runs the push.', busy: true }
        : pairing ? { text: `Paired · ${pairing.lastPush ? `last push ${ago(pairing.lastPush.at)}${pairing.lastPush.failed ? ` · ✗ ${pairing.lastPush.failed}` : ''}` : 'no push yet'}` }
          : { text: 'Your AI updates this listing from the extension’s meta/ folder. Copy the prompt into it, in the extension’s folder.' });

  return (
    <section className={`cws ${inline ? '' : 'floating'}`} aria-label="CWS Agent">
      <div className="cws-bar">
        <span className="cws-brand"><Mark /><span>CWS Agent</span></span>
        {inline && (
          <button className={`icon ${panel === 'settings' ? 'pressed' : ''}`} title="Settings" aria-label="Settings" onClick={() => setPanel(panel === 'settings' ? null : 'settings')}>
            <Icon name="settings" />
          </button>
        )}
      </div>
      <div className="cws-row">
        <div className="cws-source">
          <span className={`cws-tile ${shown.busy ? 'busy' : ''} ${shown.tone === 'bad' ? 'bad' : ''}`}>
            <Icon name={shown.busy ? 'sync' : shown.tone === 'bad' ? 'error' : pairing ? 'check' : 'extension'} />
          </span>
          <div className="cws-source-text">
            <div className="cws-name">{title}</div>
            <div className={`cws-sub ${shown.tone ?? ''}`} aria-live="polite">{shown.text}</div>
          </div>
        </div>
        {inline && agentReady() && page.itemId && pairing !== undefined && !shown.busy && (
          <div className="cws-actions">
            <button className={`btn ${pairing ? 'ghost' : ''}`} onClick={copyPrompt}><Icon name="copy" /><span>Copy prompt</span></button>
          </div>
        )}
      </div>
      {inline && panel === 'prompt' && prompt && (
        <div className="cws-prompt">
          <textarea readOnly value={prompt} aria-label="Prompt for your AI" onFocus={(e) => e.currentTarget.select()} />
          <span className="muted">Copy this into your AI. It holds the pairing key: keep it private.</span>
        </div>
      )}
      {inline && panel === 'settings' && (
        <div className="more">
          {pairing && (
            <div className="set-row">
              <span><b>Paired</b> <span className="muted">· key {pairing.key.slice(0, 9)}… · {new Date(pairing.createdAt).toLocaleDateString()}</span></span>
              <span className="links">
                {prompt && <button className="link" onClick={() => setPanel('prompt')}>Show prompt</button>}
                <button className="link" onClick={revoke}>Revoke</button>
              </span>
            </div>
          )}
          <div className="links">
            <button className="link" disabled={!page.itemId} onClick={() => setPanel('extract')}>Extract to ZIP</button>
            {history.length > 0 && <button className="link" onClick={() => setPanel('history')}>History</button>}
          </div>
          <div className="muted">Never submits for review, ticks certifications, changes visibility or uploads a package.</div>
        </div>
      )}
      {inline && panel === 'extract' && <ExtractPanel onStart={runExtract} onCancel={() => setPanel(null)} />}
      {inline && panel === 'history' && <HistoryPanel history={history} onClear={() => { try { localStorage.removeItem(HISTORY); } catch { /* blocked */ } setHistory([]); setPanel(null); }} />}
    </section>
  );
}

const Mark = () => (
  <svg viewBox="0 0 32 35" width="16" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m4 10 12-6 12 6-12 6L4 10Z" /><path d="m4 17 12 6 12-6M4 24l12 6 12-6" />
  </svg>
);

const REPORTS: [string, string][] = [['installs', 'Installs & uninstalls'], ['impressions', 'Impressions'], ['users', 'Users'], ['ratings', 'Ratings'], ['support', 'User support']];

function ExtractPanel({ onStart, onCancel }: { onStart: (listing: boolean, reports: string[], range: RangeChoice) => void; onCancel: () => void }) {
  const [listing, setListing] = useState(true);
  const [reports, setReports] = useState<string[]>([]);
  const [range, setRange] = useState<RangeChoice>('90');
  return (
    <div className="more">
      <div className="cols">
        <div><div className="sec-title">Listing</div><label className="opt"><input type="checkbox" checked={listing} onChange={(e) => setListing(e.target.checked)} /> Texts, images, privacy, test instructions</label></div>
        <div>
          <div className="sec-title">Stats & feedback</div>
          {REPORTS.map(([k, label]) => (
            <label key={k} className="opt"><input type="checkbox" checked={reports.includes(k)} onChange={(e) => setReports(e.target.checked ? [...reports, k] : reports.filter((x) => x !== k))} /> {label}</label>
          ))}
        </div>
      </div>
      {reports.some((r) => r !== 'support') && (
        <label className="range"><span className="sec-title">Date range</span>
          <select value={range} onChange={(e) => setRange(e.target.value as RangeChoice)}>
            {(Object.keys(RANGE_LABELS) as RangeChoice[]).map((r) => <option key={r} value={r}>{RANGE_LABELS[r]}</option>)}
          </select>
        </label>
      )}
      <div className="buttons">
        <button className="btn" disabled={!listing && !reports.length} onClick={() => onStart(listing, reports, range)}><Icon name="extract" /><span>Extract to ZIP</span></button>
        <button className="btn ghost" onClick={onCancel}><span>Cancel</span></button>
      </div>
    </div>
  );
}

function HistoryPanel({ history, onClear }: { history: { at: number; records: RunRecord[]; ok: boolean }[]; onClear: () => void }) {
  const [open, setOpen] = useState(history[0]?.at ?? 0);
  return (
    <div className="more">
      {history.map((h) => (
        <div key={h.at}>
          <button className="hist-row" onClick={() => setOpen(open === h.at ? 0 : h.at)}>
            <span className="sec-title" style={{ margin: 0 }}>Push</span>
            <span className="muted">{new Date(h.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · <span className="ok-text">✓ {h.records.filter((r) => r.status === 'ok').length}</span>{!h.ok && <> · <span className="bad-text">✗ {h.records.filter((r) => r.status === 'fail').length}</span></>}</span>
          </button>
          {open === h.at && <div className="log">{h.records.map((r) => `${{ ok: '✓', fail: '✗', skip: '–', info: '·' }[r.status]} ${r.text}`).join('\n')}</div>}
        </div>
      ))}
      <div className="links"><button className="link" onClick={onClear}>Clear history</button></div>
    </div>
  );
}

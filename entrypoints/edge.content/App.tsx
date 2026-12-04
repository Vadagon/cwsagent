// The panel on Partner Center's Edge pages. UI only: Copy prompt pairs the
// product, and the panel shows what the worker is doing (it runs every job).
import { useEffect, useState, type ReactNode } from 'react';
import { Icon, type IconName } from '../../components/Icon';
import { agentReady, ago, browserFacts, getPairing, listPairings, nudgeWorker, pair, promptText, revokePairing, type EdgeFacts, type Pairing } from '../../lib/agent';
import { edgePage } from '../../lib/edge';
import type { RunRecord } from '../../lib/types';

const productBase = () => location.pathname.match(/^(.*\/microsoftedge\/[0-9a-f]{8}-[0-9a-f-]{27})/i)?.[1] ?? null;

export default function App() {
  const [open, setOpen] = useState(false);
  const [productId, setProductId] = useState(edgePage().productId);
  const [pairing, setPairing] = useState<Pairing | null | undefined>(undefined);
  const [others, setOthers] = useState<Pairing[]>([]);
  const [join, setJoin] = useState('');
  const [status, setStatus] = useState<{ text: ReactNode; tone?: 'ok' | 'bad'; busy?: boolean; fails?: string[] } | null>(null);
  const [prompt, setPrompt] = useState<string | null>(null);

  useEffect(() => {
    const t = setInterval(() => setProductId(edgePage().productId), 700);
    if (agentReady()) nudgeWorker();
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!agentReady() || !productId) { setPairing(null); return; }
    (async () => {
      const r = await getPairing('edge', productId).catch(() => null);
      setPairing(r?.pairing ?? null);
      setOthers(((await listPairings().catch(() => null))?.pairings ?? []).filter((p) => p.chrome && !p.edge));
      if (r?.pairing) setOpen(true);
    })();
  }, [productId]);

  useEffect(() => {
    const runtime = (globalThis as any).chrome?.runtime;
    if (!runtime?.onMessage) return;
    const listener = (msg: any, sender: { id?: string }) => {
      if (sender.id !== runtime.id || msg?.type !== 'cwsagent:job') return;
      setOpen(true);
      if (!msg.done) { setStatus({ text: msg.text, busy: true }); return; }
      const fails = ((msg.records ?? []) as RunRecord[]).filter((r) => r.status === 'fail').map((r) => r.text);
      setStatus(fails.length ? { text: `Synced with ${fails.length} problems`, tone: 'bad', fails } : { text: 'Done · Publish yourself', tone: 'ok' });
    };
    runtime.onMessage.addListener(listener);
    return () => runtime.onMessage.removeListener(listener);
  }, []);

  const copyPrompt = async () => {
    const base = productBase();
    if (!productId || !base) return;
    try {
      const facts: EdgeFacts = { productId, consoleUrl: `${location.origin}${base}/listings` };
      const { pairing: p, installId } = await pair('edge', facts, join || undefined);
      const text = promptText('edge', p, await browserFacts(installId));
      setPairing(p);
      setPrompt(text);
      await navigator.clipboard.writeText(text).then(() => setPrompt(null), () => {});
      setStatus({ text: 'Prompt copied. Paste it into your AI in the extension’s folder.' });
    } catch (e) { setStatus({ text: (e as Error).message, tone: 'bad' }); }
  };

  const revoke = async () => {
    if (!productId) return;
    await revokePairing('edge', productId).catch(() => {});
    setPairing(null); setPrompt(null); setStatus({ text: 'Pairing revoked' });
  };

  const shown = status ?? (!agentReady() ? { text: 'Open this page with CWS Agent installed' } : !productId ? { text: 'Open an extension in Partner Center' }
    : pairing === undefined ? { text: 'Loading…' } : pairing ? { text: `Paired · ${pairing.lastPush ? `last push ${ago(pairing.lastPush.at)}` : 'no push yet'}` }
      : { text: 'Your AI updates this listing from the extension’s meta/ folder. Copy the prompt into it.' });
  const icon: IconName = shown.busy ? 'sync' : shown.tone === 'bad' ? 'error' : pairing ? 'check' : 'extension';

  if (!open) return <div className="wrap"><button className="bubble" title="CWS Agent" aria-label="Open CWS Agent" onClick={() => setOpen(true)}><Icon name="extension" /></button></div>;
  return (
    <div className="wrap">
      <div className={`card ${shown.busy ? 'working' : ''}`}>
        <div className="top">
          <span className="cws-brand">CWS Agent</span>
          <button className="icon" title="Minimize" aria-label="Minimize" onClick={() => setOpen(false)}><Icon name="minimize" /></button>
        </div>
        <div className={`panel-status ${shown.tone ?? ''}`} role="status" aria-live="polite"><Icon name={icon} /><div className="status">{shown.text}</div></div>
        {agentReady() && productId && pairing !== undefined && !shown.busy && (
          <>
            {!pairing && others.length > 0 && (
              <label className="range"><span className="muted">Same meta/ as</span>
                <select value={join} onChange={(e) => setJoin(e.target.value)}>
                  <option value="">A new pairing</option>
                  {others.map((p) => <option key={p.key} value={p.key}>{p.chrome?.name ?? p.chrome?.itemId} (Chrome)</option>)}
                </select>
              </label>
            )}
            <div className="buttons">
              <button className={`btn ${pairing ? 'ghost' : ''}`} onClick={copyPrompt}><Icon name="copy" /><span>Copy prompt</span></button>
              {pairing && <button className="btn ghost" onClick={revoke}><span>Revoke</span></button>}
            </div>
          </>
        )}
        {prompt && <textarea className="prompt-box" readOnly value={prompt} aria-label="Prompt for your AI" onFocus={(e) => e.currentTarget.select()} />}
        {status?.fails?.length ? <div className="fails">{status.fails.slice(0, 5).map((f, i) => <div key={i} className="bad-text">{f}</div>)}</div> : null}
      </div>
    </div>
  );
}

// The panel on Microsoft Partner Center's Edge pages. Like the Chrome card, the
// listing comes from the extension project's meta/ folder through the cwsagent
// CLI (`npx -y cwsagent push meta --store edge`): Copy prompt pairs the product,
// and a push fills Properties, Privacy and every language on Store listings.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from '../../components/Icon';
import {
  agentReady, ago, browserFacts, checkJob, getPairing, jobFiles, listPairings, pair, promptText, recordPushed, refOf, revokePairing,
  sendProgress, sendReport, watchJobs, WATCH_MS, openJobPort, focusFinished, ownJob, releaseJob, type EdgeFacts, type Found, type JobRef, type Pairing,
} from '../../lib/agent';
import { clearStop, requestStop, sleep, Stopped, waitFor } from '../../lib/dashboard';
import { edgePage, fillAllLanguages, fillPrivacy, fillProperties, pageButtonEdge, savePage, SAVE_LABEL, type EdgePage } from '../../lib/edge';
import { selectPackage, selection, selectionLabel, untouched } from '../../lib/fields';
import { buildPackage, loadPackage, savePackage, videosFromMeta } from '../../lib/reader';
import { showFinished } from '../../lib/finish';
import { store } from '../../lib/store';
import type { RunContext, RunRecord } from '../../lib/types';

type EdgeTab = 'properties' | 'privacy' | 'listing';
const TAB_NAMES: Record<EdgeTab, string> = { properties: 'Properties', privacy: 'Privacy', listing: 'Store listings' };
const PAGE_OF: Record<EdgeTab, EdgePage['kind']> = { properties: 'properties', privacy: 'privacy', listing: 'listings' };
const isEdgeTab = (t: string): t is EdgeTab => t in TAB_NAMES;

interface JobState { found: Found; index: number; records: Partial<Record<EdgeTab, RunRecord[]>>; startedAt: number }
const JOB_KEY = 'edgeJob';
const JOB_MAX_AGE = 2 * 60 * 60 * 1000;
// Only the tab that took the job carries it on (IndexedDB is shared by every tab).
const TAB_JOB = 'cwsagent-edge-job';
const claimJob = (id: string | null) => { try { if (id) sessionStorage.setItem(TAB_JOB, id); else sessionStorage.removeItem(TAB_JOB); } catch { /* blocked */ } };
const WAIT_MS = 15 * 60 * 1000;

/** The product's base path, from the address. */
const productBase = () => location.pathname.match(/^(.*\/microsoftedge\/[0-9a-f]{8}-[0-9a-f-]{27})/i)?.[1] ?? null;
const tabUrl = (tab: EdgeTab) => { const b = productBase(); return b ? `${b}/${tab === 'listing' ? 'listings' : tab}` : null; };

function makeCtx(onProgress: (t: string) => void) {
  const records: RunRecord[] = [];
  let stop = false;
  clearStop();
  const push = (status: RunRecord['status'], text: string, copy?: string) => { records.push({ status, text, copy }); if (status !== 'fail') onProgress(text); };
  const ctx: RunContext = {
    records, ok: (t) => push('ok', t), fail: (t, c) => push('fail', t, c), skip: (t) => push('skip', t), info: (t) => push('info', t),
    progress: onProgress, check() { if (stop) throw new Stopped('Stopped'); },
  };
  return { ctx, stop: () => { stop = true; requestStop(); } };
}

function throttled(send: (text: string) => void) {
  let last = 0;
  return (text: string) => { const now = Date.now(); if (now - last > 1000) { last = now; send(text); } };
}

export default function App() {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<EdgePage>(edgePage);
  const [pairing, setPairing] = useState<Pairing | null | undefined>(undefined);
  const [others, setOthers] = useState<Pairing[]>([]);
  const [join, setJoin] = useState('');
  const [busy, setBusy] = useState<{ text: string; stop?: () => void } | null>(null);
  const [result, setResult] = useState<{ text: ReactNode; tone?: 'ok' | 'bad'; fails: RunRecord[] } | null>(null);
  const [job, setJob] = useState<JobState | null>(null);
  const [waitingUntil, setWaitingUntil] = useState<number | null>(null);
  const [prompt, setPrompt] = useState<string | null>(null);
  const busyRef = useRef(false);

  // Partner Center is a single-page app: follow its URL and heading.
  useEffect(() => {
    let last = JSON.stringify(edgePage());
    const timer = setInterval(() => {
      const next = edgePage();
      if (JSON.stringify(next) === last) return;
      last = JSON.stringify(next);
      setPage(next); setResult(null);
    }, 700);
    return () => clearInterval(timer);
  }, []);

  const endJob = useCallback(async () => {
    const id = edgePage().productId;
    await store.delete(JOB_KEY).catch(() => {});
    claimJob(null);
    setJob(null);
    if (id) releaseJob('edge', id);
  }, []);

  const continueJob = useCallback(async (s: JobState) => {
    if (busyRef.current) return;
    const j = s.found.job;
    const tabs = j.tabs.filter(isEdgeTab);
    const tab = tabs[s.index];
    const here = edgePage();
    if (!tab || here.productId !== j.itemId) return;
    if (here.kind !== PAGE_OF[tab]) {
      if (j.save || s.index === 0) { const url = tabUrl(tab); if (url) location.assign(url); }
      return;
    }
    busyRef.current = true;
    const ref: JobRef = refOf(s.found);
    const jobPortHere = openJobPort(); // quiet in the background: no discard, toolbar badge
    const progress = throttled((t: string) => { sendProgress('edge', j.itemId, ref, t); jobPortHere.progress(t); });
    const { ctx, stop } = makeCtx((t) => { setBusy((b) => (b ? { ...b, text: t } : b)); progress(t); });
    setBusy({ text: `Filling ${TAB_NAMES[tab]}…`, stop });
    setResult(null);
    let stopped = false;
    try {
      const p = await loadPackage().catch(() => undefined);
      if (!p || p.itemId !== j.itemId) throw new Error('The pushed files were lost on this page. Run the push again.');
      await waitFor(() => document.querySelector('input, textarea, table, v6_he-button'), { timeout: 20000 });
      await sleep(800);
      const sel = selection(j);
      const left = untouched(sel.fields, sel.languages);
      if (left) ctx.info(left);
      try {
        if (tab === 'properties') await fillProperties(ctx, p);
        else if (tab === 'privacy') await fillPrivacy(ctx, p);
        else await fillAllLanguages(ctx, p, j.itemId); // saves each language as a draft
        if (j.save && tab !== 'listing') { ctx.check(); await savePage(ctx, SAVE_LABEL[tab]); }
      } catch (e) {
        if (e instanceof Stopped) { stopped = true; ctx.info('Stopped in the browser'); } else ctx.fail(`Unexpected error: ${(e as Error).message}`);
      }
      setBusy(null);
      const last = stopped || s.index >= tabs.length - 1;
      const next: JobState = { ...s, index: s.index + 1, records: { ...s.records, [tab]: ctx.records } };
      const installId = (await getPairing('edge', j.itemId).catch(() => null))?.installId ?? '';
      await sendReport('edge', j.itemId, ref, { tab, records: ctx.records, done: last, browser: last ? await browserFacts(installId) : undefined });
      const fails = ctx.records.filter((r) => r.status === 'fail');
      if (last) {
        await endJob();
        const all = Object.values(next.records).flat() as RunRecord[];
        const n = (st: RunRecord['status']) => all.filter((r) => r.status === st).length;
        jobPortHere.done(!n('fail') && !stopped, n('fail') ? `${n('fail')} not done — see the CLI report` : 'pushed');
        // Focus only when the owner acts: Publish after a sync, or problems. Nothing changed: close a tab CWS Agent opened.
        const changed = all.some((r) => r.status === 'ok' && !/unchanged|nothing|none \(/i.test(r.text));
        if (!stopped && (n('fail') || changed)) {
          await focusFinished();
          showFinished(n('fail') ? null : pageButtonEdge(/^Publish$/i), n('fail') ? all.filter((r) => r.status === 'fail').map((r) => r.text) : 0);
        } else if (!stopped) jobPortHere.done(true, 'nothing to change', 'close');
        await recordPushed('edge', j.itemId, { at: Date.now(), ok: n('ok'), failed: n('fail'), skipped: n('skip'), tabs: Object.keys(next.records) }).catch(() => {});
        setPairing((await getPairing('edge', j.itemId).catch(() => null))?.pairing ?? null);
        setResult(n('fail')
          ? { text: <><span className="ok-text">✓ {n('ok')}</span> · <span className="bad-text">✗ {n('fail')}</span></>, tone: 'bad', fails: all.filter((r) => r.status === 'fail') }
          : { text: stopped ? 'Push stopped' : `Updated: ${selectionLabel(sel.fields, sel.languages)} · ✓ ${n('ok')}${j.save ? '' : ' · review and save each page'} · Publish yourself`, tone: 'ok', fails: [] });
        return;
      }
      await store.set(JOB_KEY, next);
      setJob(next);
      const after = tabs[next.index]!;
      if (j.save) { const url = tabUrl(after); if (url) location.assign(url); }
      else setResult({ text: `Filled ${TAB_NAMES[tab]}. ${tab === 'listing' ? '' : `Press ${SAVE_LABEL[tab]}, then `}open ${TAB_NAMES[after]}.`, tone: fails.length ? 'bad' : 'ok', fails });
    } catch (e) {
      setBusy(null);
      const message = (e as Error).message;
      await sendReport('edge', j.itemId, ref, { tab, records: [{ status: 'fail', text: message }], done: true }).catch(() => {});
      await endJob();
      setResult({ text: message, tone: 'bad', fails: [] });
      jobPortHere.done(false, message);
      await focusFinished();
      showFinished(null, [message]);
    } finally { busyRef.current = false; jobPortHere.close(); }
  }, [endJob]);

  const startJob = useCallback(async (found: Found) => {
    const j = found.job;
    if (busyRef.current || j.kind !== 'push' || edgePage().productId !== j.itemId) return;
    busyRef.current = true;
    setOpen(true);
    setWaitingUntil(null);
    const ref = refOf(found);
    try {
      setBusy({ text: `Connected · receiving ${j.files.length} files…` });
      const files = await jobFiles('edge', j.itemId, found, (done, total) => setBusy({ text: `Connected · receiving files ${done}/${total}` }));
      // Only the selected groups and languages are kept, so each fill leaves the rest alone.
      const sel = selection(j);
      const built = await buildPackage(files);
      const p = selectPackage(sel.fields.includes('videos') ? videosFromMeta(built) : built, sel.fields, sel.languages);
      p.itemId = j.itemId;
      await savePackage(p);
      sendProgress('edge', j.itemId, ref, `Received ${files.length} files`);
      const s: JobState = { found, index: 0, records: {}, startedAt: Date.now() };
      claimJob(j.id);
      await store.set(JOB_KEY, s);
      setJob(s);
      setBusy(null);
      busyRef.current = false;
      await continueJob(s);
    } catch (e) {
      busyRef.current = false;
      setBusy(null);
      const message = (e as Error).message;
      await sendReport('edge', j.itemId, ref, { tab: null, records: [{ status: 'fail', text: message }], done: true }).catch(() => {});
      setResult({ text: message, tone: 'bad', fails: [] });
    }
  }, [continueJob]);

  const lookForJob = useCallback(async () => {
    const id = edgePage().productId;
    if (!agentReady() || !id || busyRef.current) return;
    const { found, elsewhere } = await checkJob('edge', id).catch(() => ({ found: null, elsewhere: false }));
    if (elsewhere) { setResult({ text: 'Running in another tab', fails: [] }); return; }
    if (found) await startJob(found);
  }, [startJob]);

  // Boot: carry on a push across page loads, else ask the CLI once.
  useEffect(() => {
    if (!agentReady()) return;
    (async () => {
      const s = await store.get<JobState>(JOB_KEY).catch(() => undefined);
      if (s && Date.now() - s.startedAt > JOB_MAX_AGE) await store.delete(JOB_KEY).catch(() => {});
      else if (s && s.found.job.itemId === edgePage().productId) {
        // Only the tab the background lets own the job goes on (this one after a reload, or a new one once it closed).
        if ((await ownJob('edge', s.found.job.itemId, s.found.job.id).catch(() => ({ ok: true }))).ok) { claimJob(s.found.job.id); setJob(s); continueJob(s); }
        else { setOpen(true); setResult({ text: 'Running in another tab', fails: [] }); }
        return;
      }
      lookForJob();
    })();
  }, []);

  // The product's pairing; Chrome pairings it could join (same meta/ folder).
  useEffect(() => {
    if (!agentReady() || !page.productId) { setPairing(null); return; }
    let gone = false;
    (async () => {
      const r = await getPairing('edge', page.productId!).catch(() => null);
      const all = (await listPairings().catch(() => null))?.pairings ?? [];
      if (gone) return;
      setPairing(r?.pairing ?? null);
      setOthers(all.filter((p) => p.chrome && !p.edge));
      if (r?.pairing) setOpen(true);
    })();
    return () => { gone = true; };
  }, [page.productId]);

  useEffect(() => {
    if (job && page.kind === PAGE_OF[job.found.job.tabs[job.index] as EdgeTab]) continueJob(job);
  }, [page.kind, job, continueJob]);

  // Like the Chrome card: look for a waiting push, so the CLI doesn't open a second tab.
  useEffect(() => {
    if (!agentReady()) return;
    let gone = false;
    (async () => {
      while (!gone) {
        await sleep(WATCH_MS);
        if (!gone && !busyRef.current) await watchJobs().catch(() => {});
      }
    })();
    const runtime = (globalThis as any).chrome?.runtime;
    const listener = (msg: any, sender: { id?: string }, reply: (r: unknown) => void) => { if (sender.id === runtime?.id && msg?.type === 'cwsagent:check') { reply({ ok: true }); lookForJob(); } };
    runtime?.onMessage?.addListener(listener);
    return () => { gone = true; runtime?.onMessage?.removeListener(listener); };
  }, [lookForJob]);

  useEffect(() => {
    if (!waitingUntil) return;
    const timer = setInterval(() => { if (Date.now() > waitingUntil) setWaitingUntil(null); else lookForJob(); }, 2000);
    return () => clearInterval(timer);
  }, [waitingUntil, lookForJob]);

  const copyPrompt = async () => {
    const base = productBase();
    if (!page.productId || !base) return;
    try {
      const facts: EdgeFacts = { productId: page.productId, consoleUrl: `${location.origin}${base}/listings` };
      const { pairing: p, installId } = await pair('edge', facts, join || undefined);
      const text = promptText('edge', p, await browserFacts(installId));
      setPairing(p);
      setPrompt(text);
      await navigator.clipboard.writeText(text).then(() => setPrompt(null), () => {});
      setResult({ text: 'Prompt copied. Paste it into your AI in the extension’s folder. Waiting for its push…', fails: [] });
      setWaitingUntil(Date.now() + WAIT_MS);
    } catch (e) { setResult({ text: (e as Error).message, tone: 'bad', fails: [] }); }
  };

  const revoke = async () => {
    if (!page.productId) return;
    await revokePairing('edge', page.productId).catch(() => {});
    setPairing(null); setWaitingUntil(null); setPrompt(null);
    setResult({ text: 'Pairing revoked', fails: [] });
  };

  // ---- What the panel shows ---------------------------------------------------

  const tabs = (job?.found.job.tabs.filter(isEdgeTab) ?? []) as EdgeTab[];
  const nextTab = job ? tabs[job.index] : undefined;
  let status: ReactNode;
  let icon: IconName = 'extension';
  let tone = '';
  let main: ReactNode = null;
  if (busy) { status = busy.text; icon = 'sync'; main = busy.stop && <button className="btn danger" onClick={busy.stop}><Icon name="stop" /><span>Stop</span></button>; }
  else if (result) { status = result.text; tone = result.tone ?? ''; icon = tone === 'bad' ? 'error' : 'check'; }
  else if (!agentReady()) status = 'Open this page with CWS Agent installed';
  else if (!page.productId) status = 'Open an extension in Partner Center';
  else if (pairing === undefined) status = 'Loading…';
  else if (job && nextTab) status = `Next: open ${TAB_NAMES[nextTab]}`;
  else if (waitingUntil) status = 'Waiting for your AI’s push…';
  else if (!pairing) status = 'Your AI updates this listing from the extension’s meta/ folder. Copy the prompt into it.';
  else { status = `Paired · ${pairing.lastPush ? `last push ${ago(pairing.lastPush.at)}` : 'no push yet'}`; icon = 'check'; }

  const canPair = !busy && agentReady() && !!page.productId && pairing !== undefined && !job;
  if (!main && job && nextTab) main = <a className="btn" href={tabUrl(nextTab) ?? '#'}><span>{TAB_NAMES[nextTab]}</span><Icon name="next" /></a>;
  if (!main && canPair) {
    main = (
      <>
        <button className={`btn ${pairing ? 'ghost' : ''}`} onClick={copyPrompt}><Icon name="copy" /><span>Copy prompt</span></button>
        {pairing && <button className="btn ghost" onClick={revoke}><span>Revoke</span></button>}
      </>
    );
  }

  if (!open) {
    return <div className="wrap"><button className="bubble" title="CWS Agent" aria-label="Open CWS Agent" onClick={() => setOpen(true)}><Icon name="extension" /></button></div>;
  }
  return (
    <div className="wrap">
      <div className={`card ${busy ? 'working' : ''}`}>
        <div className="top">
          <span className="cws-brand">CWS Agent</span>
          <button className="icon" title="Minimize" aria-label="Minimize" onClick={() => setOpen(false)}><Icon name="minimize" /></button>
        </div>
        <div className={`panel-status ${tone}`} role="status" aria-live="polite">
          <Icon name={icon} />
          <div className="status">{status}</div>
        </div>
        {canPair && !pairing && others.length > 0 && (
          <label className="range">
            <span className="muted">Same meta/ as</span>
            <select value={join} onChange={(e) => setJoin(e.target.value)}>
              <option value="">A new pairing</option>
              {others.map((p) => <option key={p.key} value={p.key}>{p.chrome?.name ?? p.chrome?.itemId} (Chrome)</option>)}
            </select>
          </label>
        )}
        {main && <div className="buttons">{main}</div>}
        {prompt && <textarea className="prompt-box" readOnly value={prompt} aria-label="Prompt for your AI" onFocus={(e) => e.currentTarget.select()} />}
        {result?.fails.length ? <div className="fails">{result.fails.slice(0, 5).map((f, i) => <div key={i} className="bad-text">{f.text}</div>)}</div> : null}
      </div>
    </div>
  );
}

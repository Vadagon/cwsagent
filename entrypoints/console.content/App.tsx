// The card on an item's Store listing, Privacy and Test instructions tabs, right
// under the tab's heading. The listing lives in the extension project's meta/
// folder: Copy prompt gives the user's AI this item's facts and a pairing key,
// the AI prepares meta/ and runs `npx -y cwsagent push meta`, and the card picks
// the job up from that local CLI, fills each tab and reports back. Settings
// holds the pairing, fill options, Extract and History. Elsewhere nothing shows,
// unless a run has something to say.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../../components/Icon';
import { RANGE_LABELS, type RangeChoice } from '../../lib/analytics';
import {
  agentReady, ago, browserFacts, checkJob, getPairing, jobFiles, markSeen, pair, promptText, recordPushed, refOf, reportLogin, revokePairing,
  sendProgress, sendReport, watchJobs, WATCH_MS, openJobPort, focusFinished, ownJob, releaseJob, type ChromeFacts, type Found, type JobRef, type Pairing,
} from '../../lib/agent';
import {
  retryListing, retryTab, verifyListing, verifyPrivacy, verifyTest, formLocked,
  cardAnchor, fillListing, fillPrivacy, fillTest, itemTitle, languageOptions, main, pageButton, pageKind, saveTab, sleep, tabUrl, toLocalesCode, waitFor,
  Stopped, clearStop, requestStop, type TabKind,
} from '../../lib/dashboard';
import {
  cancelExport, continueExport, DEFAULT_EXTRACT, exportState, startExport, stepsFor, type ExtractOptions,
} from '../../lib/extract';
import { bothOptions, listingOptions, selectPackage, selection, selectionLabel, untouched } from '../../lib/fields';
import { buildPackage, loadPackage, savePackage, videosFromMeta } from '../../lib/reader';
import { showFinished } from '../../lib/finish';
import { store } from '../../lib/store';
import type { ListingOptions, Package, Page, RunContext, RunRecord } from '../../lib/types';

const TAB_NAMES: Record<TabKind, string> = { listing: 'Store listing', privacy: 'Privacy', test: 'Test instructions' };
const SAVE_LABEL: Record<TabKind, string> = { listing: 'Save draft', privacy: 'Save draft', test: 'Save changes' };
const ORDER: TabKind[] = ['listing', 'privacy', 'test'];
const isTab = (k: string): k is TabKind => (ORDER as string[]).includes(k);

function has(p: Package | null, kind: TabKind): boolean {
  if (!p) return false;
  if (kind === 'listing') return !!(Object.keys(p.languages).length || p.images.screenshots.length || p.images.icon || p.images.smallTile || p.images.marquee || Object.keys(p.details).length);
  if (kind === 'privacy') return Object.keys(p.privacy).length > 0;
  return !!p.test && Object.keys(p.test).length > 0;
}

// ---- Saved preferences (this browser only) ----------------------------------------

const EXTRACT_KEY = 'cwsagent-extract';
function readExtract(): ExtractOptions {
  try {
    const saved = JSON.parse(localStorage.getItem(EXTRACT_KEY) ?? 'null');
    if (saved && typeof saved === 'object') return { ...DEFAULT_EXTRACT, ...saved };
  } catch { /* storage blocked or bad JSON */ }
  return DEFAULT_EXTRACT;
}
const writeExtract = (o: ExtractOptions) => { try { localStorage.setItem(EXTRACT_KEY, JSON.stringify(o)); } catch { /* blocked */ } };

/** What a push fills on Store listing. All on unless turned off in Settings. */
const FILL_KEY = 'cwsagent-fill';
const ALL_FILL: ListingOptions = { descriptions: true, videos: true, localizedImages: true, globalScreenshots: true, icon: true, tiles: true, details: true };
function readFill(): ListingOptions {
  try {
    const saved = JSON.parse(localStorage.getItem(FILL_KEY) ?? 'null');
    if (saved && typeof saved === 'object') {
      // 0.x had one "images" switch for icon, tiles and global screenshots.
      const old = saved.images === false ? { icon: false, tiles: false, globalScreenshots: false } : {};
      const { images: _old, ...rest } = saved;
      return { ...ALL_FILL, ...old, ...rest, languages: null };
    }
  } catch { /* storage blocked or bad JSON */ }
  return ALL_FILL;
}
const writeFill = (o: ListingOptions) => { try { localStorage.setItem(FILL_KEY, JSON.stringify(o)); } catch { /* blocked */ } };

// ---- Run history and the push in progress (kept across page loads) -------------------

interface HistoryEntry { title: string; at: number; records: RunRecord[] }
const HISTORY_KEY = 'history';
const HISTORY_MAX = 20;

/** A push from the CLI, kept in this origin's IndexedDB while the console reloads between tabs. */
/**
 * phase: 'verify' after the tab's Save draft: the page reloads and reads back what
 * the console saved; filled holds that tab's fill lines meanwhile.
 */
interface JobState { found: Found; index: number; records: Partial<Record<TabKind, RunRecord[]>>; startedAt: number; phase?: 'fill' | 'verify'; filled?: RunRecord[] }
const JOB_KEY = 'job';
const JOB_MAX_AGE = 2 * 60 * 60 * 1000;
// The run state is in this origin's IndexedDB, which every console tab shares.
// sessionStorage is per tab and survives its reloads: only the tab that took
// the job carries it on, so a second tab of the same item doesn't fill too.
const TAB_JOB = 'cwsagent-job';
const claimJob = (id: string | null) => { try { if (id) sessionStorage.setItem(TAB_JOB, id); else sessionStorage.removeItem(TAB_JOB); } catch { /* blocked */ } };
const langsKey = (itemId: string) => `langs-${itemId}`;

const WAIT_MS = 15 * 60 * 1000;
const POLL_MS = 2000;

interface Run { ctx: RunContext; status: string; stop: () => void; stopping: boolean }
interface Status { text: ReactNode; tone?: 'ok' | 'bad'; onClick?: () => void }
type PanelName = 'settings' | 'info' | 'history' | 'extract' | 'prompt';

const HEADING_WAIT_MS = 4000;
const counts = (records: RunRecord[]) => ({
  ok: records.filter((r) => r.status === 'ok').length,
  failed: records.filter((r) => r.status === 'fail').length,
  skipped: records.filter((r) => r.status === 'skip').length,
});

/**
 * Keeps the host right after the open tab's heading, through the console's
 * client-side navigation and re-renders. Off a tab it waits on the document,
 * showing nothing of its own. A tab whose heading can't be found gets the card
 * at the top of the page content after a moment. Returns whether it's inline.
 */
function useCardPlacement(host: HTMLElement, page: Page) {
  const [inline, setInline] = useState(false);
  useEffect(() => {
    const kind = page.kind;
    if (!isTab(kind)) {
      if (host.parentElement !== document.documentElement) document.documentElement.append(host);
      host.style.margin = '';
      setInline(false);
      return;
    }
    const since = Date.now();
    const place = () => {
      const anchor = cardAnchor(TAB_NAMES[kind]);
      if (anchor) {
        if (host.previousElementSibling !== anchor.after) anchor.after.after(host);
        host.style.margin = `0 ${anchor.inset}px`;
      } else if (Date.now() - since > HEADING_WAIT_MS) {
        if (main().firstElementChild !== host) main().prepend(host);
        host.style.margin = '';
      } else return;
      setInline(true);
    };
    let queued = 0;
    const later = () => { if (!queued) queued = window.setTimeout(() => { queued = 0; place(); }, 200); };
    const observer = new MutationObserver(later);
    observer.observe(document.body, { childList: true, subtree: true });
    const fallback = window.setTimeout(place, HEADING_WAIT_MS + 100);
    place();
    return () => { observer.disconnect(); clearTimeout(queued); clearTimeout(fallback); };
  }, [host, page.kind, page.itemId]);
  return inline;
}

function makeCtx(onProgress: (text: string) => void) {
  const records: RunRecord[] = [];
  let stopRequested = false;
  clearStop();
  const push = (status: RunRecord['status'], text: string, copy?: string) => {
    records.push({ status, text, copy });
    if (status === 'info' || status === 'ok') onProgress(text);
  };
  const ctx: RunContext = {
    records,
    ok: (t) => push('ok', t),
    fail: (t, copy) => push('fail', t, copy),
    skip: (t) => push('skip', t),
    info: (t) => push('info', t),
    progress: onProgress,
    check() { if (stopRequested) throw new Stopped('Stopped'); },
  };
  return { ctx, stop: () => { stopRequested = true; requestStop(); } };
}

/** Sends progress lines to the CLI at most once a second. */
function throttled(send: (text: string) => void) {
  let last = 0;
  return (text: string) => { const now = Date.now(); if (now - last > 1000) { last = now; send(text); } };
}

/** The item's facts for cwsagent.json, read from the page. */
/** The publisher in the console's address: the real one for the open item. */
const pagePublisher = () => location.pathname.match(/\/devconsole\/([0-9a-f-]{36})(?:\/|$)/)?.[1] ?? null;

async function chromeFacts(itemId: string): Promise<ChromeFacts> {
  const publisherId = pagePublisher();
  const offered = languageOptions();
  const languages = offered.length ? offered.map(toLocalesCode) : (await store.get<string[]>(langsKey(itemId)).catch(() => undefined)) ?? [];
  return {
    itemId, publisherId, consoleUrl: `${location.origin}${tabUrl('listing')}`, storeUrl: `https://chromewebstore.google.com/detail/${itemId}`,
    name: itemTitle(), languages,
  };
}

/** The console asks to sign in instead of showing items. */
const signedOut = () => !!document.querySelector('a[href*="accounts.google.com/ServiceLogin"], a[href*="accounts.google.com/v3/signin"], a[href*="accounts.google.com/signin"]')
  && !document.querySelector('a[href*="/devconsole/"][href*="/edit"]');

export default function App({ host }: { host: HTMLElement }) {
  const [panel, setPanel] = useState<PanelName | null>(null);
  const [pkg, setPkg] = useState<Package | null>(null);
  const [page, setPage] = useState<Page>(pageKind());
  const [run, setRun] = useState<Run | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [flash, setFlash] = useState<Status | null>(null);
  const [extract, setExtract] = useState<ExtractOptions>(readExtract);
  const [fill, setFill] = useState<ListingOptions>(readFill);
  // undefined while loading; null: this item isn't paired.
  const [pairing, setPairing] = useState<Pairing | null | undefined>(undefined);
  const [waitingUntil, setWaitingUntil] = useState<number | null>(null);
  const [job, setJob] = useState<JobState | null>(null);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const busyRef = useRef(false);
  const inline = useCardPlacement(host, page);

  const addHistory = useCallback(async (entry: HistoryEntry) => {
    const saved = (await store.get<HistoryEntry[]>(HISTORY_KEY).catch(() => undefined)) ?? [];
    const next = [entry, ...saved].slice(0, HISTORY_MAX);
    setHistory(next);
    await store.set(HISTORY_KEY, next).catch(() => {});
  }, []);

  // ---- Runs -----------------------------------------------------------------

  const execute = useCallback(async (title: string, fn: (ctx: RunContext) => Promise<void>, onText?: (text: string) => void) => {
    const { ctx, stop } = makeCtx((text) => { setRun((cur) => (cur ? { ...cur, status: text } : cur)); onText?.(text); });
    setFlash(null);
    setRun({ ctx, status: `${title}…`, stop, stopping: false });
    let stopped = false;
    try {
      await fn(ctx);
    } catch (e) {
      if (e instanceof Stopped) stopped = true;
      else ctx.fail(`Unexpected error: ${(e as Error).message}`);
    }
    return { ctx, stopped };
  }, []);

  const resultStatus = useCallback((records: RunRecord[], done: string): Status => {
    const { ok, failed } = counts(records);
    return failed
      ? { text: <><span className="ok-text">✓ {ok}</span> · <span className="bad-text">✗ {failed} not filled — see history</span></>, tone: 'bad', onClick: () => setPanel('history') }
      : { text: done, tone: 'ok', onClick: () => setPanel('history') };
  }, []);

  // ---- Extract, and `cwsagent pull` (the same steps, sent to the CLI) ----------------

  const resumeExport = useCallback(async () => {
    const before = await exportState().catch(() => undefined);
    let outcome = 'none' as Awaited<ReturnType<typeof continueExport>>;
    const res = await execute(before?.bridge ? 'Pulling for the CLI' : 'Extracting', async (ctx) => { outcome = await continueExport(ctx); },
      before?.bridge ? throttled((t) => sendProgress('chrome', before.itemId, before.bridge!, t)) : undefined);
    if (outcome === 'navigated') { setRun((cur) => (cur ? { ...cur, status: `${before?.bridge ? 'Pulling' : 'Extracting'}… next tab` } : cur)); return; }
    setRun(null);
    if (res.stopped) await cancelExport();
    if (before) releaseJob('chrome', before.itemId);
    const state = await exportState();
    const records = outcome === 'done' ? res.ctx.records : [...(state?.log ?? []), ...res.ctx.records];
    if (before?.bridge && (outcome === 'done' || res.stopped || counts(res.ctx.records).failed)) {
      if (!res.stopped && outcome !== 'done') await cancelExport();
      const b = await browserFacts((await getPairing('chrome', before.itemId).catch(() => null))?.installId ?? '');
      await sendReport('chrome', before.itemId, before.bridge, { tab: null, records, done: true, browser: b, item: await chromeFacts(before.itemId) }).catch(() => {});
      // A pull only reads: a tab CWS Agent opened for it closes quietly once the CLI has the listing.
      const port = openJobPort();
      port.done(!counts(records).failed, 'pulled', 'close');
      setTimeout(() => port.close(), 500);
    }
    await addHistory({ title: `${before?.bridge ? 'Pull' : 'Extract'}${res.stopped ? ' (stopped)' : ''}`, at: Date.now(), records });
    setFlash(res.stopped ? { text: 'Stopped' } : resultStatus(records, before?.bridge ? 'Sent to the cwsagent CLI' : 'Saved to Downloads'));
  }, [execute, addHistory, resultStatus]);

  const startExtract = async () => {
    if (!page.itemId) return;
    setPanel(null);
    try {
      await startExport(page.itemId, extract);
      const started = await exportState();
      if (started && agentReady() && !(await ownJob('chrome', page.itemId, `extract-${started.startedAt}`).catch(() => ({ ok: true }))).ok) {
        await cancelExport();
        throw new Error('A push or extract is running in another tab for this item.');
      }
      resumeExport();
    } catch (e) {
      setFlash({ text: (e as Error).message, tone: 'bad' });
    }
  };

  const changeExtract = (o: ExtractOptions) => { setExtract(o); writeExtract(o); };
  const changeFill = (o: ListingOptions) => { setFill(o); writeFill(o); };

  // ---- Push: a job from the CLI ---------------------------------------------------

  const endJob = useCallback(async () => {
    const itemId = pageKind().itemId;
    await store.delete(JOB_KEY).catch(() => {});
    claimJob(null);
    setJob(null);
    if (itemId) releaseJob('chrome', itemId);
  }, []);

  /** Fills the job's tab when this page is it; otherwise goes there (or waits for the user, without --save). */
  const continueJob = useCallback(async (s: JobState) => {
    if (busyRef.current) return;
    const { job: j } = s.found;
    const tabs = j.tabs.filter(isTab);
    const tab = tabs[s.index];
    const here = pageKind();
    if (!tab || here.itemId !== j.itemId) return;
    if (here.kind !== tab) {
      if (j.save || s.index === 0) location.assign(tabUrl(tab)!);
      return;
    }
    busyRef.current = true;
    const ref: JobRef = refOf(s.found);
    // Quiet in the background: a port to the worker keeps this tab from being discarded and drives the toolbar badge.
    const jobPortHere = openJobPort();
    // Heartbeat: the CLI hears from the page at least every 15 s while it works.
    let lastText = `Working on ${TAB_NAMES[tab]}`;
    const say = throttled((t) => { lastText = t; sendProgress('chrome', j.itemId, ref, t); jobPortHere.progress(t); });
    const beat = window.setInterval(() => { sendProgress('chrome', j.itemId, ref, lastText); jobPortHere.progress(lastText); }, 15000);
    try {
      const p = await loadPackage().catch(() => undefined);
      if (!p || p.itemId !== j.itemId) throw new Error('The pushed files were lost on this page. Run the push again.');
      setPkg(p);
      await waitFor(() => main().querySelector('textarea, input'), { timeout: 15000 });
      await sleep(300);
      const sel = selection(j);
      const opts = bothOptions(listingOptions(sel.fields, sel.languages), fill);
      const verifying = s.phase === 'verify';
      if (!verifying && s.index === 0) {
        // The console's languages now (they change with each package upload), and its version, for the CLI's summary.
        if (tab === 'listing') await waitFor(() => languageOptions().length > 0, { timeout: 8000 });
        const offered = languageOptions().map(toLocalesCode);
        const cached = (await store.get<string[]>(langsKey(j.itemId)).catch(() => undefined)) ?? [];
        if (offered.length) store.set(langsKey(j.itemId), offered).catch(() => {});
        const version = document.body.innerText.match(/\bVersion:?\s*v?(\d+(?:\.\d+)*)/i)?.[1] ?? null;
        sendProgress('chrome', j.itemId, ref, `Console: ${offered.length || cached.length} languages${offered.length ? '' : ' (last seen)'}`, {
          languages: offered.length ? offered : cached, live: offered.length > 0, version,
        });
      }
      let saved = false;
      const res = await execute(verifying ? `Checking ${TAB_NAMES[tab]}` : `Filling ${TAB_NAMES[tab]}`, async (ctx) => {
        if (verifying) {
          // Only what this push wrote is read back (unchanged items were equal already).
          const written = new Set((s.filled ?? []).filter((r) => r.status === 'ok' && !r.verify && r.group && !/unchanged|nothing|none \(/i.test(r.text))
            .flatMap((r) => (r.group === '*' ? ['descriptions', 'videos', 'screenshots:localized'] : [r.group!]).map((g) => `${g}|${r.lang ?? ''}`)));
          if (tab === 'listing') await verifyListing(ctx, p, opts, written);
          else if (tab === 'privacy') verifyPrivacy(ctx, p);
          else verifyTest(ctx, p);
          return;
        }
        // A locked form (the item is in review) can't take anything: say so instead of filling.
        const locked = formLocked();
        if (locked) { ctx.records.push({ status: 'fail', text: `${TAB_NAMES[tab]}: nothing was changed: ${locked}`, group: 'locked' }); return; }
        const left = untouched(sel.fields, sel.languages);
        if (left) ctx.info(left);
        if (!has(p, tab)) { ctx.records.push({ status: 'info', text: `${TAB_NAMES[tab]}: nothing selected in meta/ for this tab`, group: tab === 'test' ? 'test' : tab === 'privacy' ? 'privacy' : undefined }); return; }
        if (tab === 'listing') {
          await fillListing(ctx, p, opts);
          await retryListing(ctx, p, opts); // the failed items once more, in this run
        } else {
          const one = (c: RunContext) => (tab === 'privacy' ? fillPrivacy(c, p) : fillTest(c, p));
          await one(ctx);
          await retryTab(ctx, one);
          for (const r of ctx.records) r.group ??= tab === 'privacy' ? 'privacy' : 'test';
        }
        if (j.save) {
          ctx.check();
          const wrote = ctx.records.some((r) => r.status === 'ok' && !/unchanged|nothing|none \(/.test(r.text));
          saved = await saveTab(ctx, SAVE_LABEL[tab], wrote);
        }
      }, say);
      setRun(null);
      if (res.stopped) res.ctx.info('Stopped in the browser');
      // Saved: reload and read back what the console kept, then report the tab.
      if (!verifying && saved && !res.stopped) {
        await store.set(JOB_KEY, { ...s, phase: 'verify', filled: res.ctx.records } satisfies JobState);
        sendProgress('chrome', j.itemId, ref, `${TAB_NAMES[tab]} saved; reloading to check what the console kept`);
        location.reload();
        return;
      }
      const records = verifying ? [...(s.filled ?? []), ...res.ctx.records] : res.ctx.records;
      const last = res.stopped || s.index >= tabs.length - 1;
      const next: JobState = { ...s, index: s.index + 1, phase: 'fill', filled: undefined, records: { ...s.records, [tab]: records } };
      const installId = (await getPairing('chrome', j.itemId, pagePublisher()).catch(() => null))?.installId ?? '';
      await sendReport('chrome', j.itemId, ref, {
        tab, records, done: last, browser: last ? await browserFacts(installId) : undefined, item: last ? await chromeFacts(j.itemId) : undefined,
      });
      await addHistory({ title: `Push · ${TAB_NAMES[tab]}${res.stopped ? ' (stopped)' : ''}`, at: Date.now(), records });
      if (last) {
        await endJob();
        const all = Object.values(next.records).flat() as RunRecord[];
        const c = counts(all);
        const checked = all.filter((r) => r.verify);
        const failed = all.filter((r) => r.status === 'fail');
        const failedN = failed.length;
        // Did this push change anything? Unchanged / nothing-in-meta lines, saves and read-backs don't count.
        const changed = all.some((r) => r.status === 'ok' && !r.verify && r.group && !/unchanged|nothing|none \(/i.test(r.text));
        // Focus only when the owner has something to do: submit after a sync, or problems to look at.
        // A push that changed nothing was only a check: the tab CWS Agent opened for it closes quietly.
        const ownerActs = !res.stopped && (failedN > 0 || changed);
        jobPortHere.done(!failedN && !res.stopped, failedN ? `synced with ${failedN} problems` : changed ? 'synced, ready to submit' : 'nothing to change', ownerActs ? undefined : 'close');
        if (ownerActs) {
          await focusFinished();
          if (failedN) showFinished(null, failed.map((r) => r.text.replace(/^(retry|mismatch): /, '')));
          else if (j.save) showFinished(pageButton('Submit for review'), 0);
          else showFinished(null, 0, 'Filled: press Save draft on each tab');
        }
        await recordPushed('chrome', j.itemId, { at: Date.now(), ...c, tabs: Object.keys(next.records) }).catch(() => {});
        setPairing((await getPairing('chrome', j.itemId, pagePublisher()).catch(() => null))?.pairing ?? null);
        setFlash(res.stopped ? { text: 'Push stopped — see history', onClick: () => setPanel('history') }
          : resultStatus(all, `Updated: ${selectionLabel(sel.fields, sel.languages)} · ${j.save
            ? `saved · verified ${checked.filter((r) => r.status === 'ok').length}/${checked.length}`
            : `review, then press ${SAVE_LABEL[tab]}`}`));
        return;
      }
      await store.set(JOB_KEY, next);
      setJob(next);
      const after = tabs[next.index]!;
      if (j.save) location.assign(tabUrl(after)!);
      else setFlash(resultStatus(records, `Filled. Press ${SAVE_LABEL[tab]}, then Next: ${TAB_NAMES[after]}`));
    } catch (e) {
      setRun(null);
      const message = (e as Error).message;
      await sendReport('chrome', j.itemId, ref, { tab, records: [{ status: 'fail', text: message }], done: true }).catch(() => {});
      jobPortHere.done(false, message);
      await endJob();
      setFlash({ text: message, tone: 'bad' });
      // The end step always runs: the owner needs to look, so the one focus, with what went wrong.
      await focusFinished();
      showFinished(null, [message]);
    } finally { busyRef.current = false; clearInterval(beat); jobPortHere.close(); }
  }, [execute, fill, addHistory, resultStatus, endJob]);

  // Without --save, between tabs: keep telling the CLI what it waits for, so its silence timeout doesn't fire.
  useEffect(() => {
    if (!job || job.found.job.save || run) return;
    const tabs = job.found.job.tabs.filter(isTab);
    const prev = tabs[job.index - 1];
    const next = tabs[job.index];
    if (!prev || !next) return;
    const text = `Waiting for you: press ${SAVE_LABEL[prev]}, then open ${TAB_NAMES[next]}`;
    const timer = window.setInterval(() => sendProgress('chrome', job.found.job.itemId, refOf(job.found), text), 20000);
    return () => clearInterval(timer);
  }, [job, run]);

  /** Takes a job the CLI offers: a pull runs Extract's steps; a push downloads meta/ and fills. */
  const startJob = useCallback(async (found: Found) => {
    const { job: j } = found;
    if (busyRef.current || pageKind().itemId !== j.itemId) return;
    const ref = refOf(found);
    if (j.kind === 'status') {
      // `cwsagent status`: the console's languages and version, read now (live on Store listing).
      const offered = languageOptions().map(toLocalesCode);
      const cached = (await store.get<string[]>(langsKey(j.itemId)).catch(() => undefined)) ?? [];
      const version = document.body.innerText.match(/\bVersion:?\s*v?(\d+(?:\.\d+)*)/i)?.[1] ?? null;
      await sendProgress('chrome', j.itemId, ref, 'Console facts', { languages: offered.length ? offered : cached, live: offered.length > 0, version });
      await sendReport('chrome', j.itemId, ref, { tab: null, records: [], done: true, item: await chromeFacts(j.itemId) }).catch(() => {});
      return;
    }
    setWaitingUntil(null);
    setPanel(null);
    if (j.kind === 'pull') {
      const want = (t: string) => j.tabs.includes(t);
      await startExport(j.itemId, {
        ...DEFAULT_EXTRACT, listing: want('listing'), images: want('listing'), privacy: want('privacy'), test: want('test'),
        installs: false, impressions: false, users: false, ratings: false, support: false,
      }, ref);
      sendProgress('chrome', j.itemId, ref, 'Reading the console listing…');
      resumeExport();
      return;
    }
    busyRef.current = true;
    try {
      setFlash({ text: `Connected · receiving ${j.files.length} files…` });
      const files = await jobFiles('chrome', j.itemId, found, (done, total) => {
        setFlash({ text: `Connected · receiving files ${done}/${total}` });
      });
      // Only the selected groups and languages are kept; videos are cleared when absent only if they're selected.
      const sel = selection(j);
      const built = await buildPackage(files);
      const p = selectPackage(sel.fields.includes('videos') ? videosFromMeta(built) : built, sel.fields, sel.languages);
      p.itemId = j.itemId;
      await savePackage(p);
      setPkg(p);
      sendProgress('chrome', j.itemId, ref, `Received ${files.length} files`);
      const s: JobState = { found, index: 0, records: {}, startedAt: Date.now() };
      claimJob(j.id);
      await store.set(JOB_KEY, s);
      setJob(s);
      setFlash(null);
      busyRef.current = false;
      await continueJob(s);
    } catch (e) {
      busyRef.current = false;
      const message = (e as Error).message;
      await sendReport('chrome', j.itemId, ref, { tab: null, records: [{ status: 'fail', text: message }], done: true }).catch(() => {});
      setFlash({ text: message, tone: 'bad' });
    }
  }, [continueJob, resumeExport]);

  const lookForJob = useCallback(async () => {
    const itemId = pageKind().itemId;
    if (!agentReady() || !itemId || busyRef.current) return false;
    const { found, elsewhere } = await checkJob('chrome', itemId, pagePublisher()).catch(() => ({ found: null, elsewhere: false }));
    if (elsewhere) { setFlash({ text: 'Running in another tab' }); return false; }
    if (found) { await startJob(found); return true; }
    return false;
  }, [startJob]);

  // ---- Pairing ------------------------------------------------------------------

  const copyPrompt = async () => {
    if (!page.itemId) return;
    try {
      const { pairing: p, installId } = await pair('chrome', await chromeFacts(page.itemId));
      const text = promptText('chrome', p, await browserFacts(installId));
      setPairing(p);
      setPrompt(text);
      try {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setPanel(null);
      } catch {
        setCopied(false);
        setPanel('prompt'); // copy it from the box instead
      }
      setFlash(null);
      setWaitingUntil(Date.now() + WAIT_MS);
    } catch (e) { setFlash({ text: (e as Error).message, tone: 'bad' }); }
  };

  const revoke = async () => {
    if (!page.itemId) return;
    await revokePairing('chrome', page.itemId, pagePublisher()).catch(() => {});
    setPairing(null); setWaitingUntil(null); setPrompt(null); setPanel(null);
    setFlash({ text: 'Key revoked. It no longer works for any item that shares it (meta/cwsagent.json).' });
  };

  // While waiting for the AI's first push, ask the CLI every two seconds.
  useEffect(() => {
    if (!waitingUntil) return;
    const timer = setInterval(async () => {
      if (Date.now() > waitingUntil) { setWaitingUntil(null); return; }
      await lookForJob();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [waitingUntil, lookForJob]);

  // ---- Boot, navigation, popup status ---------------------------------------------

  useEffect(() => {
    (async () => {
      const here = pageKind();
      if (agentReady()) markSeen().catch(() => {});
      setHistory((await store.get<HistoryEntry[]>(HISTORY_KEY).catch(() => undefined)) ?? []);
      const p = (await loadPackage().catch(() => undefined)) ?? null;
      if (p && p.itemId && p.itemId === here.itemId) setPkg(p);
      // A run kept across page loads goes on only in the tab the background lets own it:
      // the same tab after a reload, or another tab once the first closed or left the item.
      const owns = async (job: string) => !agentReady() || (await ownJob('chrome', here.itemId!, job).catch(() => ({ ok: true }))).ok;
      const exp = await exportState().catch(() => undefined);
      if (exp && exp.itemId === here.itemId) {
        if (await owns(exp.bridge?.job ?? `extract-${exp.startedAt}`)) { resumeExport(); return; }
        setFlash({ text: 'Running in another tab' });
        return;
      }
      const s = await store.get<JobState>(JOB_KEY).catch(() => undefined);
      if (s && Date.now() - s.startedAt > JOB_MAX_AGE) await store.delete(JOB_KEY).catch(() => {});
      else if (s && s.found.job.itemId === here.itemId) {
        if (await owns(s.found.job.id)) { claimJob(s.found.job.id); setJob(s); continueJob(s); }
        else setFlash({ text: 'Running in another tab' });
        return;
      }
      if (!agentReady()) return;
      if (here.itemId) lookForJob();
      else {
        // Signed out: tell a waiting CLI, so it stops with that reason.
        await sleep(3000);
        if (signedOut()) {
          await reportLogin().catch(() => {});
          // The owner has to act: the one focus, to sign in. The tab stays.
          await focusFinished();
          showFinished(null, 0, 'Sign in to continue');
        }
      }
    })();
    let last = location.pathname;
    const timer = setInterval(() => {
      if (location.pathname === last) return;
      last = location.pathname;
      const next = pageKind();
      setPage(next);
      setFlash(null);
      setPanel((cur) => (cur === 'prompt' ? cur : null));
    }, 800);
    return () => clearInterval(timer);
  }, []);

  // The item's pairing, and the console's languages (Store listing only shows them).
  useEffect(() => {
    if (!agentReady() || !page.itemId) { setPairing(null); return; }
    let gone = false;
    getPairing('chrome', page.itemId, pagePublisher()).then((r) => { if (!gone) setPairing(r.pairing); }, () => { if (!gone) setPairing(null); });
    if (page.kind === 'listing') {
      const itemId = page.itemId;
      waitFor(() => languageOptions().length > 0, { timeout: 15000 }).then((ok) => {
        if (ok) store.set(langsKey(itemId), languageOptions().map(toLocalesCode)).catch(() => {});
      });
    }
    return () => { gone = true; };
  }, [page.itemId, page.kind]);

  // Without --save the user moves to the next tab: carry the job on there.
  useEffect(() => {
    if (job && isTab(page.kind) && page.kind === job.found.job.tabs[job.index]) continueJob(job);
  }, [page.kind, job, continueJob]);

  // Coming back to the tab: the AI may have started a push meanwhile.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible' && pairing && !job && !run) lookForJob(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [pairing, job, run, lookForJob]);

  useEffect(() => {
    const runtime = (globalThis as any).chrome?.runtime;
    if (!runtime?.onMessage) return;
    const listener = (msg: any, sender: { id?: string }, reply: (r: unknown) => void) => {
      if (sender.id !== runtime.id) return;
      // The background focused this tab for a waiting push: take it now.
      if (msg?.type === 'cwsagent:check') { reply({ ok: true }); lookForJob(); return; } // the answer tells the worker this page is alive
      if (msg?.type !== 'cwsagent:status') return;
      reply({ active: true, page: pageKind().kind, paired: !!pairing, lastPush: pairing?.lastPush?.at ?? null });
    };
    runtime.onMessage.addListener(listener);
    return () => runtime.onMessage.removeListener(listener);
  }, [pairing, lookForJob]);

  // Every open console page looks for a waiting push, so the CLI doesn't open
  // another tab: the background focuses this item's tab, or opens it (lib/bridge.ts watch).
  useEffect(() => {
    if (!agentReady()) return;
    let gone = false;
    (async () => {
      while (!gone) {
        await sleep(WATCH_MS);
        if (!gone && !busyRef.current) await watchJobs().catch(() => {});
      }
    })();
    return () => { gone = true; };
  }, []);

  // ---- What the card shows ----------------------------------------------------------

  const jobTabs = (job?.found.job.tabs.filter(isTab) ?? []) as TabKind[];
  const nextTab = job ? jobTabs[job.index] : undefined;
  const prevTab = job && job.index > 0 ? jobTabs[job.index - 1] : undefined;
  const waiting = !!waitingUntil && !job && !run;
  const title: ReactNode = itemTitle() ?? 'CWS Agent';
  let status: Status;
  if (run) status = { text: run.status };
  else if (flash) status = flash;
  else if (!agentReady()) status = { text: 'Open this page with CWS Agent installed' };
  else if (pairing === undefined) status = { text: 'Loading…' };
  else if (job && nextTab && prevTab) status = { text: `Filled ${TAB_NAMES[prevTab]}. Press ${SAVE_LABEL[prevTab]}, then open ${TAB_NAMES[nextTab]}.` };
  else if (waiting) status = { text: copied ? 'Prompt copied. Paste it into your AI (Claude Code, Codex, Cursor) in the extension’s folder. Waiting for its push…' : 'Copy the prompt below into your AI. Waiting for its push…' };
  else if (!pairing) status = { text: 'Your AI updates this listing from the extension’s meta/ folder. Copy the prompt into it, in the extension’s folder.' };
  else status = { text: `Paired · ${pairing.lastPush ? `last push ${ago(pairing.lastPush.at)}${pairing.lastPush.failed ? ` · ✗ ${pairing.lastPush.failed}` : ''}` : 'no push yet'}` };

  let actions: ReactNode = null;
  if (run) {
    actions = (
      <button className="btn danger" disabled={run.stopping} onClick={() => { run.stop(); setRun({ ...run, stopping: true }); }}>
        <Icon name="stop" /><span>{run.stopping ? 'Stopping…' : 'Stop'}</span>
      </button>
    );
  } else if (inline && agentReady() && pairing !== undefined && page.itemId) {
    if (job && nextTab) {
      actions = (
        <>
          <button className="btn ghost" onClick={async () => {
            await sendReport('chrome', job.found.job.itemId, refOf(job.found), { tab: null, records: [{ status: 'info', text: 'Stopped in the browser' }], done: true }).catch(() => {});
            await endJob();
          }}><span>Stop push</span></button>
          <a className="btn" href={tabUrl(nextTab) ?? '#'}><span>Next: {TAB_NAMES[nextTab]}</span><Icon name="next" /></a>
        </>
      );
    } else if (waiting) {
      actions = (
        <>
          <button className="btn ghost" onClick={() => setWaitingUntil(null)}><span>Cancel</span></button>
          <button className="btn" onClick={copyPrompt}><Icon name="copy" /><span>{copied ? 'Copy again' : 'Copy prompt'}</span></button>
        </>
      );
    } else {
      actions = <button className={`btn ${pairing ? 'ghost' : ''}`} onClick={copyPrompt}><Icon name="copy" /><span>Copy prompt</span></button>;
    }
  }

  const showCard = inline || !!run || !!flash;
  const busy = !!run || waiting;

  return (
    <>
      {showCard && (
        <section className={`cws ${inline ? '' : 'floating'}`} aria-label="CWS Agent">
          <div className="cws-bar">
            <span className="cws-brand"><Mark /><span>CWS Agent</span></span>
            {inline && (
              <button className={`icon ${panel === 'settings' ? 'pressed' : ''}`} title="Settings" aria-label="Settings" aria-expanded={panel === 'settings'}
                onClick={() => setPanel(panel === 'settings' ? null : 'settings')}>
                <Icon name="settings" />
              </button>
            )}
          </div>
          <div className="cws-row">
            <div className="cws-source">
              <span className={`cws-tile ${busy ? 'busy' : ''} ${status.tone === 'bad' ? 'bad' : ''}`}>
                <Icon name={busy ? 'sync' : status.tone === 'bad' ? 'error' : pairing ? 'check' : 'extension'} />
              </span>
              <div className="cws-source-text">
                <div className="cws-name">{title}</div>
                {status.onClick
                  ? <button className={`cws-sub ${status.tone ?? ''}`} aria-live="polite" onClick={status.onClick}>{status.text}</button>
                  : <div className={`cws-sub ${status.tone ?? ''}`} aria-live="polite">{status.text}</div>}
              </div>
            </div>
            {actions && <div className="cws-actions">{actions}</div>}
          </div>
          {inline && job && jobTabs.length > 0 && (
            <nav className="cws-steps" aria-label="Tabs to fill">
              {jobTabs.map((k, i) => {
                const state = i < job.index ? 'done' : k === page.kind ? 'current' : '';
                return (
                  <a key={k} className={`step ${state}`} href={tabUrl(k) ?? '#'} aria-current={k === page.kind ? 'page' : undefined}>
                    <span className="dot">{i < job.index ? <Icon name="done" /> : i + 1}</span>
                    <span>{TAB_NAMES[k]}</span>
                  </a>
                );
              })}
            </nav>
          )}
          {inline && panel === 'prompt' && prompt && (
            <div className="cws-prompt">
              <textarea readOnly value={prompt} aria-label="Prompt for your AI" onFocus={(e) => e.currentTarget.select()} />
              <span className="muted">Copy this into your AI. It holds the pairing key: keep it private.</span>
            </div>
          )}
          {inline && panel === 'extract' && !run && (
            <ExtractPanel options={extract} onChange={changeExtract} onStart={startExtract} onCancel={() => setPanel(null)} />
          )}
          {inline && panel === 'settings' && (
            <SettingsPanel
              page={page} fill={fill} setFill={changeFill} pairing={pairing ?? null} onRevoke={revoke}
              onShowPrompt={prompt ? () => setPanel('prompt') : undefined}
              hasHistory={history.length > 0} hasPackage={!!pkg} onPanel={setPanel}
            />
          )}
          {inline && panel === 'info' && pkg && <InfoPanel pkg={pkg} page={page} />}
          {inline && panel === 'history' && history.length > 0 && (
            <HistoryPanel history={history} onClear={async () => { setHistory([]); setPanel(null); await store.delete(HISTORY_KEY).catch(() => {}); }} />
          )}
        </section>
      )}
    </>
  );
}

const Mark = () => (
  <svg viewBox="0 0 32 35" width="16" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m4 10 12-6 12 6-12 6L4 10Z" /><path d="m4 17 12 6 12-6M4 24l12 6 12-6" />
  </svg>
);

// ---- Extract: what to save -------------------------------------------------------------

const EXTRACT_GROUPS: { title: string; items: [keyof ExtractOptions, string][] }[] = [
  { title: 'Listing', items: [['listing', 'Descriptions & details'], ['images', 'Icon, tiles & screenshots'], ['privacy', 'Privacy answers'], ['test', 'Test instructions']] },
  { title: 'Stats & feedback', items: [['installs', 'Installs & uninstalls'], ['impressions', 'Impressions'], ['users', 'Users'], ['ratings', 'Ratings'], ['support', 'User support']] },
];
const RANGE_ORDER: RangeChoice[] = ['30', '90', '180', '365', 'longest'];

function ExtractPanel({ options, onChange, onStart, onCancel }: {
  options: ExtractOptions; onChange: (o: ExtractOptions) => void; onStart: () => void; onCancel: () => void;
}) {
  const withRange = options.installs || options.impressions || options.users || options.ratings;
  const nothing = stepsFor(options).length === 0;
  return (
    <div className="more">
      <div className="cols">
        {EXTRACT_GROUPS.map((g) => (
          <div key={g.title}>
            <div className="sec-title">{g.title}</div>
            {g.items.map(([key, label]) => (
              <label key={key} className="opt">
                <input type="checkbox" checked={!!options[key]} onChange={(e) => onChange({ ...options, [key]: e.target.checked })} /> {label}
              </label>
            ))}
          </div>
        ))}
      </div>
      {withRange && (
        <label className="range">
          <span className="sec-title">Date range</span>
          <select value={options.range} onChange={(e) => onChange({ ...options, range: e.target.value as RangeChoice })}>
            {RANGE_ORDER.map((r) => <option key={r} value={r}>{RANGE_LABELS[r]}</option>)}
          </select>
        </label>
      )}
      <div className="buttons">
        <button className="btn" disabled={nothing} onClick={onStart}><Icon name="extract" /><span>Extract to ZIP</span></button>
        <button className="btn ghost" onClick={onCancel}><span>Cancel</span></button>
      </div>
    </div>
  );
}

// ---- Settings ----------------------------------------------------------------------------

function SettingsPanel(props: {
  page: Page; fill: ListingOptions; setFill: (o: ListingOptions) => void; pairing: Pairing | null; onRevoke: () => void;
  onShowPrompt?: () => void; hasHistory: boolean; hasPackage: boolean; onPanel: (p: PanelName) => void;
}) {
  const { fill, setFill, pairing } = props;
  const optRows: [Exclude<keyof ListingOptions, 'languages'>, string][] = [
    ['descriptions', 'Descriptions'], ['videos', 'Promo videos'], ['localizedImages', 'Localized screenshots'],
    ['globalScreenshots', 'Global screenshots'], ['icon', 'Icon'], ['tiles', 'Small tile & marquee'], ['details', 'Category, URLs, mature content'],
  ];
  return (
    <div className="more">
      {pairing && (
        <div className="set-row">
          <span><b>Paired</b> <span className="muted">· key {pairing.key.slice(0, 9)}… · {new Date(pairing.createdAt).toLocaleDateString()}</span></span>
          <span className="links">
            {props.onShowPrompt && <button className="link" onClick={props.onShowPrompt}>Show prompt</button>}
            <button className="link" onClick={props.onRevoke}>Revoke</button>
          </span>
        </div>
      )}
      <div>
        <div className="sec-title">A push fills on Store listing</div>
        {optRows.map(([k, label]) => (
          <label key={k} className="opt">
            <input type="checkbox" checked={fill[k]} onChange={(e) => setFill({ ...fill, [k]: e.target.checked })} /> {label}
          </label>
        ))}
      </div>
      <div className="links">
        <button className="link" disabled={!props.page.itemId} onClick={() => props.onPanel('extract')}>Extract to ZIP</button>
        {props.hasHistory && <button className="link" onClick={() => props.onPanel('history')}>History</button>}
        {props.hasPackage && <button className="link" onClick={() => props.onPanel('info')}>Last push</button>}
      </div>
      <div className="muted">Never submits for review, ticks certifications, changes visibility or uploads a package. Saves only when the push asks (--save).</div>
    </div>
  );
}

// ---- Info: the last pushed listing ---------------------------------------------------------

function InfoPanel({ pkg, page }: { pkg: Package; page: Page }) {
  const langs = Object.values(pkg.languages);
  const chips: string[] = [];
  const d = langs.filter((l) => l.description).length;
  const ls = langs.filter((l) => l.screenshots?.length).length;
  if (d) chips.push(`${d} descriptions`);
  if (pkg.images.screenshots.length) chips.push(`${pkg.images.screenshots.length} screenshots`);
  if (ls) chips.push(`localized shots × ${ls}`);
  if (pkg.images.smallTile) chips.push('small tile');
  if (pkg.images.marquee) chips.push('marquee');
  if (pkg.images.icon) chips.push('icon');
  if (Object.keys(pkg.privacy).length) chips.push('privacy');
  if (pkg.test) chips.push('test instructions');
  return (
    <div className="more">
      <div>
        <div className="sec-title">{pkg.name} <span className="muted">· {new Date(pkg.loadedAt).toLocaleString()}</span></div>
        <div className="chips">{chips.map((c) => <span key={c} className="chip">{c}</span>)}</div>
        {pkg.notes.map((n) => <div key={n} className="muted" style={{ marginTop: 4 }}>{n}</div>)}
      </div>
      {page.itemId && isTab(page.kind) && (
        <div className="links">
          <button className="link" onClick={() => pageButton(SAVE_LABEL[page.kind as TabKind])?.click()}>{SAVE_LABEL[page.kind as TabKind]}</button>
        </div>
      )}
    </div>
  );
}

// ---- History: past runs ------------------------------------------------------------------

function HistoryPanel({ history, onClear }: { history: HistoryEntry[]; onClear: () => void }) {
  const [openAt, setOpenAt] = useState<number>(history[0]?.at ?? 0);
  const [copied, setCopied] = useState<string | null>(null);
  return (
    <div className="more">
      {history.map((h) => {
        const ok = h.records.filter((r) => r.status === 'ok').length;
        const fails = h.records.filter((r) => r.status === 'fail');
        const isOpen = h.at === openAt;
        return (
          <div key={h.at}>
            <button className="hist-row" onClick={() => setOpenAt(isOpen ? 0 : h.at)} aria-expanded={isOpen}>
              <span className="sec-title" style={{ margin: 0 }}>{h.title}</span>
              <span className="muted">
                {new Date(h.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                {' · '}<span className="ok-text">✓ {ok}</span>{fails.length > 0 && <> · <span className="bad-text">✗ {fails.length}</span></>}
              </span>
            </button>
            {isOpen && (
              <>
                {fails.map((f, i) => (
                  <div key={i} className="fail-row">
                    <span>{f.text}</span>
                    {f.copy && (
                      <button className="mini" onClick={async () => { await navigator.clipboard.writeText(f.copy!).catch(() => {}); setCopied(`${h.at}-${i}`); }}>
                        {copied === `${h.at}-${i}` ? 'Copied' : 'Copy'}
                      </button>
                    )}
                  </div>
                ))}
                <div className="log">{h.records.map((r) => `${{ ok: '✓', fail: '✗', skip: '–', info: '·' }[r.status]} ${r.text}`).join('\n')}</div>
              </>
            )}
          </div>
        );
      })}
      <div className="links"><button className="link" onClick={onClear}>Clear history</button></div>
    </div>
  );
}

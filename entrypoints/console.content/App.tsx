// The card on an item's Store listing, Privacy and Test instructions tabs, right
// under the tab's heading. Listings come only from Extension Tower: the card
// finds the item's listing in the account (asking for the API token when there
// is none), and Sync loads that listing and autofills the open tab. Settings
// holds the account, autofill choices, Extract and History. Elsewhere nothing
// shows, unless a run or a popup-started update has something to say.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from '../../components/Icon';
import { RANGE_LABELS, type RangeChoice } from '../../lib/analytics';
import {
  absentLanguages, cardAnchor, fillListing, fillPrivacy, fillTest, itemTitle, main, pageButton, pageKind, planListing, planPrivacy, planTest,
  findItem, isItemList, listedItems, newItemButton, readyLanguageCount, Stopped, tabUrl, waitFor, type TabKind,
} from '../../lib/dashboard';
import {
  cancelExport, continueExport, DEFAULT_EXTRACT, exportState, startExport, stepsFor, type ExtractOptions,
} from '../../lib/extract';
import { buildPackage, loadPackage, savePackage, videosFromTower } from '../../lib/reader';
import { store } from '../../lib/store';
import { NotFound } from '../../components/NotFound';
import { matchName } from '../../lib/match';
import {
  towerAssign, towerCached, towerConnect, towerDisconnect, towerDone, towerUnlink, towerFiles, towerHello, towerLink, towerMatch, towerMode, towerReady,
  type Pending, type TowerDetails, type TowerExtension, type TowerMatch,
} from '../../lib/tower';
import type { ListingOptions, Package, Page, PlanStep, RunContext, RunRecord } from '../../lib/types';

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

function listingDefaults(p: Package): ListingOptions {
  const langs = Object.values(p.languages);
  return {
    descriptions: langs.some((l) => l.description || l.promoVideo),
    localizedImages: langs.some((l) => l.screenshots?.length),
    images: !!(p.images.icon || p.images.smallTile || p.images.marquee || p.images.screenshots.length),
    details: Object.keys(p.details).length > 0,
  };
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

// ---- Run history (kept across page loads) ------------------------------------------

interface HistoryEntry { title: string; at: number; records: RunRecord[] }
const HISTORY_KEY = 'history';
const HISTORY_MAX = 20;

interface Run { ctx: RunContext; status: string; stop: () => void; stopping: boolean }
interface Status { text: ReactNode; tone?: 'ok' | 'bad'; onClick?: () => void }
interface Confirm { kind: TabKind; opts: ListingOptions; steps: PlanStep[] }
type PanelName = 'settings' | 'info' | 'history' | 'extract';
type Tower = TowerMatch & { error?: string };

const HEADING_WAIT_MS = 4000;

/** Languages the console can't offer: the uploaded extension's _locales decides. */
const absentNote = (codes: string[]) =>
  `${codes.length} language${codes.length > 1 ? 's aren’t' : ' isn’t'} in your uploaded extension, so the store can’t show ${codes.length > 1 ? 'them' : 'it'}: ${codes.join(', ')}. Add ${codes.length > 1 ? 'them' : 'it'} to _locales and upload a new version.`;
const counted = (n: number, word: string) => (n ? `${n} ${word}${n > 1 ? 's' : ''}` : null);
const detailParts = (d?: TowerDetails) => (d ? [
  counted(d.languages, 'language'), counted(d.screenshots, 'global screenshot'),
  d.localized ? `Screenshots in ${d.localized} language${d.localized > 1 ? 's' : ''}` : d.localized === 0 && 'No localized screenshots', d.icon && 'Icon', d.smallTile && 'Small tile', d.marquee && 'Marquee',
  d.category, d.privacy && 'Privacy answers',
].filter((x): x is string => !!x) : []);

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
  return { ctx, stop: () => { stopRequested = true; } };
}

export default function App({ host }: { host: HTMLElement }) {
  const [panel, setPanel] = useState<PanelName | null>(null);
  const [pkg, setPkg] = useState<Package | null>(null);
  const [page, setPage] = useState<Page>(pageKind());
  const [run, setRun] = useState<Run | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [flash, setFlash] = useState<Status | null>(null);
  const [opts, setOpts] = useState<ListingOptions | null>(null);
  const [extract, setExtract] = useState<ExtractOptions>(readExtract);
  const [tower, setTower] = useState<Tower | null>(null);
  const [matching, setMatching] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [iconFailed, setIconFailed] = useState<string | null>(null);
  const [autoFill, setAutoFill] = useState(false);
  const [notFound, setNotFound] = useState<Pending | null>(null);
  const [pick, setPick] = useState<Pending | null>(null);
  // Tabs filled since the last sync, per item: drives the stepper and the Next button.
  const [filled, setFilled] = useState<TabKind[]>([]);
  const [choosing, setChoosing] = useState(false);
  // Images the last sync couldn't load: the fill leaves those slots as they are.
  const [skipped, setSkipped] = useState<string[]>([]);
  // Image download progress while syncing, sent by the background worker.
  const [download, setDownload] = useState<{ done: number; total: number } | null>(null);
  const pkgRef = useRef(pkg);
  pkgRef.current = pkg;
  const inline = useCardPlacement(host, page);

  const addHistory = useCallback(async (entry: HistoryEntry) => {
    const saved = (await store.get<HistoryEntry[]>(HISTORY_KEY).catch(() => undefined)) ?? [];
    const next = [entry, ...saved].slice(0, HISTORY_MAX);
    setHistory(next);
    await store.set(HISTORY_KEY, next).catch(() => {});
  }, []);

  // ---- Runs -----------------------------------------------------------------

  const execute = useCallback(async (title: string, fn: (ctx: RunContext) => Promise<void>) => {
    const { ctx, stop } = makeCtx((text) => setRun((cur) => (cur ? { ...cur, status: text } : cur)));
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
    const fails = records.filter((r) => r.status === 'fail').length;
    const oks = records.filter((r) => r.status === 'ok').length;
    return fails
      ? { text: <><span className="ok-text">✓ {oks}</span> · <span className="bad-text">✗ {fails} not filled — see history</span></>, tone: 'bad', onClick: () => setPanel('history') }
      : { text: done, tone: 'ok', onClick: () => setPanel('history') };
  }, []);

  const filledKey = (itemId?: string | null) => `filled-${itemId ?? ''}`;
  const markFilled = (kind: TabKind) => {
    setFilled((cur) => {
      const next = cur.includes(kind) ? cur : [...cur, kind];
      store.set(filledKey(page.itemId), next).catch(() => {});
      return next;
    });
  };

  const fill = async (kind: TabKind, o: ListingOptions) => {
    const p = pkgRef.current!;
    const res = await execute('Autofilling', async (ctx) => {
      if (kind === 'listing') await fillListing(ctx, p, o);
      else if (kind === 'privacy') await fillPrivacy(ctx, p);
      else await fillTest(ctx, p);
    });
    setRun(null);
    if (!res.stopped) markFilled(kind);
    await addHistory({ title: `Autofill · ${TAB_NAMES[kind]}${res.stopped ? ' (stopped)' : ''}`, at: Date.now(), records: res.ctx.records });
    const next = ORDER.slice(ORDER.indexOf(kind) + 1).find((k) => has(p, k));
    const done = resultStatus(res.ctx.records, `Filled. Review, then press ${SAVE_LABEL[kind]}${next ? ` and go to ${TAB_NAMES[next]}` : ''}.`);
    const absent = kind === 'listing' ? absentLanguages(p) : [];
    if (absent.length && !res.stopped) done.text = <>{done.text} · <span className="bad-text">{absentNote(absent)}</span></>;
    const notLoaded = kind === 'listing' && skipped.length
      ? { text: <>{done.text} · <span className="bad-text">{skipped.length} image{skipped.length > 1 ? 's' : ''} couldn’t be loaded and stayed as they were</span></>, tone: 'bad' as const, onClick: () => setPanel('info') }
      : null;
    setFlash(res.stopped ? { text: 'Stopped — see history', onClick: () => setPanel('history') } : notLoaded ?? done);
  };

  const requestFill = (kind: TabKind) => {
    if (!pkg) return;
    const o = opts ?? listingDefaults(pkg);
    const steps = kind === 'listing' ? planListing(pkg, o) : kind === 'privacy' ? planPrivacy(pkg) : planTest(pkg);
    if (steps.some((s) => s.destructive)) setConfirm({ kind, opts: o, steps });
    else fill(kind, o);
  };

  const resumeExport = useCallback(async () => {
    let outcome = 'none' as Awaited<ReturnType<typeof continueExport>>;
    const res = await execute('Extracting', async (ctx) => { outcome = await continueExport(ctx); });
    if (outcome === 'navigated') { setRun((cur) => (cur ? { ...cur, status: 'Extracting… next tab' } : cur)); return; }
    setRun(null);
    if (res.stopped) await cancelExport();
    const state = await exportState();
    const records = outcome === 'done' ? res.ctx.records : [...(state?.log ?? []), ...res.ctx.records];
    await addHistory({ title: res.stopped ? 'Extract (stopped)' : 'Extract', at: Date.now(), records });
    setFlash(res.stopped ? { text: 'Extract stopped' } : resultStatus(records, 'Saved to Downloads'));
  }, [execute, addHistory, resultStatus]);

  const startExtract = async () => {
    if (!page.itemId) return;
    setPanel(null);
    try {
      await startExport(page.itemId, extract);
      resumeExport();
    } catch (e) {
      setFlash({ text: (e as Error).message, tone: 'bad' });
    }
  };

  const changeExtract = (o: ExtractOptions) => { setExtract(o); writeExtract(o); };

  // ---- Extension Tower -----------------------------------------------------------

  // quiet: a remembered match is already shown, so the card doesn't switch to "Finding…".
  const refreshTower = useCallback(async (quiet = false) => {
    if (!towerReady() || !page.itemId || !isTab(page.kind)) return;
    if (!quiet) setMatching(true);
    try {
      await waitFor(itemTitle, { timeout: 3000 });
      setTower(await towerMatch(page.itemId, itemTitle()));
    } catch (e) {
      // Keep a remembered match when only the refresh failed.
      setTower((cur) => (quiet && cur?.source ? cur : { connected: true, error: (e as Error).message }));
    }
    setMatching(false);
  }, [page.itemId, page.kind]);
  useEffect(() => {
    if (!towerReady() || !page.itemId || !isTab(page.kind)) return;
    let gone = false;
    (async () => {
      const cached = (await towerCached(page.itemId!).catch(() => null))?.match ?? null;
      if (gone) return;
      if (cached?.source) setTower(cached);
      refreshTower(!!cached?.source);
    })();
    return () => { gone = true; };
  }, [refreshTower]);

  // The listing is loaded for this console item, whatever ID it has in Extension Tower.
  const syncFrom = async (id: string) => {
    setSyncing(true);
    setDownload(null);
    setFlash(null);
    try {
      // Only Store listing uses images: other tabs load the text alone.
      const { files, missing } = await towerFiles(id, page.kind === 'listing');
      if (!files.length) throw new Error('The ExtensionTower listing is empty.');
      const next = videosFromTower(await buildPackage(files, 'Extension Tower'));
      next.itemId = page.itemId ?? null;
      if (missing.length) next.notes.push(`Not loaded, left as they are in the console: ${missing.join(', ')}`);
      setSkipped(missing);
      await savePackage(next);
      setPkg(next);
      setOpts(listingDefaults(next));
      setConfirm(null);
      setFilled([]);
      await store.set(filledKey(page.itemId), []).catch(() => {});
      return true;
    } catch (e) {
      const message = (e as Error).message;
      setFlash({ text: message, tone: 'bad' });
      if (/token/i.test(message)) refreshTower(); // revoked since the match: ask for a new one
      return false;
    } finally { setSyncing(false); }
  };
  const source = tower?.source ?? null;
  const sync = async () => { if (source && await syncFrom(source.id)) setAutoFill(true); };
  const linkHere = async (id: string) => {
    if (!page.itemId) return;
    try {
      await towerLink('chrome', page.itemId);
      setPick(null);
      await towerDone();
      refreshTower();
      if (await syncFrom(id)) setAutoFill(true);
    } catch (e) { setFlash({ text: (e as Error).message, tone: 'bad' }); }
  };

  // Tell the background CWSAgent runs here (the popup warns until it has), and
  // carry on an update the popup started: on the item list, find the item and
  // open it (or offer a new listing); on the item, link it, sync and autofill.
  useEffect(() => {
    if (!towerReady()) return;
    let gone = false;
    (async () => {
      const publisher = location.pathname.match(/\/devconsole\/([0-9a-f-]{36})(?:\/|$)/)?.[1] ?? null;
      const h = await towerHello('chrome', page.itemId ?? null, publisher).catch(() => null);
      if (!h || gone) return;
      const p = h.pending;
      if (!p) return;
      if (page.itemId) {
        if (h.linked?.id === p.id) { await towerDone(); if (await syncFrom(p.id)) setAutoFill(true); }
        else if (!h.linked && p.mode === 'create' && !p.existing?.includes(page.itemId)) await linkHere(p.id);
        else if (!h.linked) setPick(p);
        return;
      }
      if (p.mode !== 'find' || !isItemList()) return;
      setFlash({ text: `Looking for ${p.name}…` });
      const hit = await findItem(p.itemId, p.name, matchName);
      if (gone) return;
      setFlash(null);
      if (!hit) return setNotFound(p);
      await towerLink('chrome', hit.id).catch(() => {});
      location.href = hit.href;
    })();
    return () => { gone = true; };
  }, [page.itemId]);
  const connect = async (key: string) => {
    setConnecting(true);
    try { await towerConnect(key); setTower({ connected: true }); setPanel(null); await refreshTower(); } catch (e) { setTower({ connected: false, error: (e as Error).message }); }
    setConnecting(false);
  };
  const [linking, setLinking] = useState(false);
  const choose = async (id: string) => {
    if (!page.itemId) return;
    setLinking(true);
    try {
      const res = await towerAssign('chrome', page.itemId, id);
      setChoosing(false); setPanel(null); setPkg(null); setFilled([]);
      await refreshTower();
      setFlash(res.saved
        ? { text: 'Linked and saved to ExtensionTower. Press Sync.', tone: 'ok' }
        : { text: res.note ? `Linked in this browser. ${res.note}` : 'Linked in this browser. Press Sync.', tone: 'ok' });
    } catch (e) { setFlash({ text: (e as Error).message, tone: 'bad' }); }
    setLinking(false);
  };
  const unlink = async () => {
    if (!page.itemId) return;
    await towerUnlink('chrome', page.itemId).catch(() => {});
    setPanel(null); setPkg(null); setFilled([]); setFlash(null);
    await refreshTower();
  };
  const disconnect = async () => { await towerDisconnect().catch(() => {}); setTower({ connected: false }); setPanel(null); };

  // ---- Boot, navigation, popup status ---------------------------------------------

  useEffect(() => {
    (async () => {
      // A synced listing belongs to the item it was synced on; any other saved one is dropped.
      const p = (await loadPackage().catch(() => undefined)) ?? null;
      if (p && p.itemId && p.itemId === pageKind().itemId) {
        setPkg(p); setOpts(listingDefaults(p));
        // A reload of a tab drops its unsaved fill, so that tab no longer counts as filled.
        let marks = (await store.get<TabKind[]>(filledKey(p.itemId)).catch(() => undefined)) ?? [];
        const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
        const here = pageKind().kind;
        if (nav?.type === 'reload' && isTab(here) && marks.includes(here)) {
          marks = marks.filter((k) => k !== here);
          await store.set(filledKey(p.itemId), marks).catch(() => {});
        }
        setFilled(marks);
      }
      setHistory((await store.get<HistoryEntry[]>(HISTORY_KEY).catch(() => undefined)) ?? []);
      const state = await exportState().catch(() => undefined);
      if (state && state.itemId === pageKind().itemId) resumeExport();
    })();
    let last = location.pathname;
    const timer = setInterval(() => {
      if (location.pathname === last) return;
      last = location.pathname;
      const next = pageKind();
      setPage(next);
      if (pkgRef.current && pkgRef.current.itemId !== next.itemId) { setPkg(null); setFilled([]); }
      setConfirm(null);
      setFlash(null);
    }, 800);
    return () => clearInterval(timer);
  }, [resumeExport]);

  useEffect(() => {
    const runtime = (globalThis as any).chrome?.runtime;
    if (!runtime?.onMessage) return;
    const listener = (msg: any, sender: { id?: string }, reply: (r: unknown) => void) => {
      if (sender.id !== runtime.id) return;
      if (msg?.type === 'cwsagent:progress') { setDownload({ done: msg.done, total: msg.total }); return; }
      if (msg?.type !== 'cwsagent:status') return;
      reply({ active: true, page: pageKind().kind, package: pkgRef.current ? source?.name ?? pkgRef.current.name : null });
    };
    runtime.onMessage.addListener(listener);
    return () => runtime.onMessage.removeListener(listener);
  }, [source]);

  // ---- What the card shows ----------------------------------------------------------

  const canFill = !!pkg && isTab(page.kind) && has(pkg, page.kind);
  useEffect(() => {
    if (!autoFill || !pkg) return;
    setAutoFill(false);
    if (canFill) requestFill(page.kind as TabKind);
    else if (isTab(page.kind)) setFlash({ text: `Nothing to fill on ${TAB_NAMES[page.kind]}` });
  }, [autoFill, pkg]);

  // Title and status line for the card, in priority order.
  const connected = !!tower?.connected;
  const needsToken = towerReady() && !!tower && !tower.connected;
  let title: ReactNode = source?.name ?? 'CWS Agent';
  let status: Status;
  let chips: string[] = [];
  if (run) status = { text: run.status };
  else if (confirm) {
    const shots: string[] = [];
    for (const s of confirm.steps.filter((x) => x.destructive)) {
      if (/^Global screenshots/.test(s.text)) shots.push('global');
      const m = s.text.match(/^Localized screenshots[^:]*: (.*)$/);
      if (m?.[1]) shots.push(...m[1].split(', '));
    }
    status = { text: shots.length ? `Replaces the ${shots.join(', ')} screenshots` : 'Replaces what is in the console', tone: 'bad', onClick: () => setPanel('info') };
  } else if (flash) status = flash;
  else if (pick && !source) { title = pick.name; status = { text: 'Link this item to it?' }; }
  else if (!towerReady()) { title = 'CWS Agent'; status = { text: 'Open this page with CWS Agent installed' }; }
  else if (!tower || matching) status = { text: 'Finding this item in ExtensionTower…' };
  else if (needsToken) {
    title = 'Connect ExtensionTower';
    status = tower.invalid ? { text: 'ExtensionTower rejected the saved token. Paste a new one.', tone: 'bad' } : { text: 'Paste your API token to sync this item’s listing.' };
  } else if (tower.error) { title = 'Couldn’t load your ExtensionTower listings'; status = { text: tower.error, tone: 'bad' }; }
  else if (choosing) { title = 'Link a different listing'; status = { text: 'Search your ExtensionTower listings.' }; }
  else if (!source && tower.options?.length) { title = 'Link this item to ExtensionTower'; status = { text: 'Choose its listing once. CWS Agent finds it by itself after that.' }; }
  else if (!source) { title = 'Not in your ExtensionTower account'; status = { text: 'Add this extension in ExtensionTower, then check again.' }; }
  else if (tower.locked) status = { text: 'Sync needs the ExtensionTower subscription.' };
  else if (syncing) status = { text: download?.total ? `Downloading images ${download.done}/${download.total}…` : 'Downloading the listing…' };
  else if (pkg && canFill && filled.includes(page.kind as TabKind)) {
    status = { text: `Filled. Review, then press ${SAVE_LABEL[page.kind as TabKind]}.`, tone: 'ok' };
  } else if (pkg && canFill) {
    const n = page.kind === 'listing' ? readyLanguageCount(pkg) : 0;
    const absent = page.kind === 'listing' ? absentLanguages(pkg) : [];
    status = { text: page.kind === 'listing' ? `${n ? `${n} language${n > 1 ? 's' : ''}` : 'Listing'} ready to fill` : `${TAB_NAMES[page.kind as TabKind]} ready to fill` };
    if (absent.length) status = { text: <>{status.text} · <span className="bad-text">{absentNote(absent)}</span></> };
  } else if (pkg && isTab(page.kind)) {
    status = { text: `The listing has nothing for ${TAB_NAMES[page.kind]}.` };
  } else {
    status = tower.via === 'name'
      ? { text: <>Matched by name · <button className="link" onClick={() => setChoosing(true)}>Not this listing?</button></> }
      : { text: 'Ready to sync' };
    chips = detailParts(tower.details);
  }

  let actions: ReactNode = null;
  if (run) {
    actions = (
      <button className="btn danger" disabled={run.stopping} onClick={() => { run.stop(); setRun({ ...run, stopping: true }); }}>
        <Icon name="stop" /><span>{run.stopping ? 'Stopping…' : 'Stop'}</span>
      </button>
    );
  } else if (confirm) {
    actions = (
      <>
        <button className="btn ghost" onClick={() => setConfirm(null)}><span>Cancel</span></button>
        <button className="btn danger" onClick={() => { const c = confirm; setConfirm(null); fill(c.kind, c.opts); }}>
          <Icon name="autofill" /><span>Replace</span>
        </button>
      </>
    );
  } else if (pick && !source && page.itemId) {
    actions = <button className="btn" onClick={() => linkHere(pick.id)}><Icon name="check" /><span>Link</span></button>;
  } else if (inline && towerReady() && tower && !matching && !needsToken) {
    if (tower.error) actions = <button className="btn ghost" onClick={() => refreshTower()}><Icon name="sync" /><span>Retry</span></button>;
    else if (choosing) actions = <button className="btn ghost" onClick={() => setChoosing(false)}><span>Cancel</span></button>;
    else if (!source && tower.options?.length) actions = <a className="btn ghost" href={TOWER_URL} target="_blank" rel="noreferrer"><span>Open ExtensionTower</span></a>;
    else if (!source) actions = (
      <>
        <a className="btn ghost" href={TOWER_URL} target="_blank" rel="noreferrer"><span>Open ExtensionTower</span></a>
        <button className="btn ghost" onClick={() => refreshTower()}><Icon name="sync" /><span>Check again</span></button>
      </>
    );
    else if (tower.locked) actions = <a className="btn" href={PRICING_URL} target="_blank" rel="noreferrer"><span>Subscribe</span></a>;
    else if (!pkg || syncing) {
      actions = (
        <button className={`btn ${syncing ? 'spin' : ''}`} disabled={syncing} onClick={sync}>
          <Icon name="sync" /><span>{syncing ? 'Syncing…' : 'Sync'}</span>
        </button>
      );
    } else {
      const kind = page.kind as TabKind;
      const done = filled.includes(kind);
      const next = isTab(page.kind) ? ORDER.slice(ORDER.indexOf(kind) + 1).find((k) => has(pkg, k) && !filled.includes(k))
        ?? ORDER.find((k) => has(pkg, k) && !filled.includes(k) && k !== kind) : undefined;
      actions = (
        <>
          {canFill && (
            <button className={`btn ${done ? 'ghost' : ''}`} onClick={sync} title="Loads the latest listing from ExtensionTower, then fills this tab">
              <Icon name="autofill" /><span>{done ? 'Fill again' : `Fill ${TAB_NAMES[kind]}`}</span>
            </button>
          )}
          {next && (done || !canFill) && (
            <a className="btn" href={tabUrl(next) ?? '#'}><span>Next: {TAB_NAMES[next]}</span><Icon name="next" /></a>
          )}
        </>
      );
    }
  }

  const showCard = inline || !!run || !!flash || (!!pick && !!page.itemId);
  const busy = !!run || syncing || (towerReady() && (!tower || matching));
  // The synced listing's own icon covers listings the account shows without one.
  const pkgIcon = useMemo(() => {
    const blob = pkg?.images.icon ? pkg.blobs[pkg.images.icon] : undefined;
    return blob ? URL.createObjectURL(blob) : null;
  }, [pkg]);
  useEffect(() => () => { if (pkgIcon) URL.revokeObjectURL(pkgIcon); }, [pkgIcon]);
  const iconSrc = source?.icon || tower?.details?.iconData || pkgIcon || null;
  const showIcon = !!iconSrc && iconFailed !== iconSrc && !needsToken;

  return (
    <>
      {notFound && (
        <NotFound name={notFound.name} store="this Chrome Web Store account"
          onCreate={async () => { setNotFound(null); await towerMode('create', listedItems()).catch(() => {}); newItemButton()?.click(); setFlash({ text: 'Upload the extension ZIP; CWS Agent links the new item' }); }}
          onPick={() => { setPick(notFound); setNotFound(null); towerMode('pick').catch(() => {}); setFlash({ text: `Open ${notFound.name}, then press Link` }); }}
          onCancel={() => { setNotFound(null); towerDone().catch(() => {}); }}
        />
      )}
      {showCard && (
        <section className={`cws ${inline ? '' : 'floating'}`} aria-label="CWS Agent">
          <div className="cws-bar">
            <span className="cws-brand"><TowerMark /><span>CWS Agent</span></span>
            {inline && (
              <button className={`icon ${panel ? 'pressed' : ''}`} title="Settings" aria-label="Settings" aria-expanded={!!panel} onClick={() => setPanel(panel ? null : 'settings')}>
                <Icon name="settings" />
              </button>
            )}
          </div>
          <div className="cws-row">
            <div className="cws-source">
              {showIcon
                ? <img src={iconSrc!} alt="" width={44} height={44} onError={() => setIconFailed(iconSrc)} />
                : <span className={`cws-tile ${busy ? 'busy' : ''} ${tower?.error || status.tone === 'bad' ? 'bad' : ''}`}><Icon name={busy ? 'sync' : tower?.error ? 'error' : 'extension'} /></span>}
              <div className="cws-source-text">
                {source && !choosing
                  ? (
                    <a className="cws-name" href={`${tower?.server || 'https://extensiontower.com'}/dashboard/${source.id}`} target="_blank" rel="noreferrer"
                      title="Open this listing in ExtensionTower">{title}<Icon name="open" /></a>
                  )
                  : <div className="cws-name">{title}</div>}
                {status.onClick
                  ? <button className={`cws-sub ${status.tone ?? ''}`} aria-live="polite" onClick={status.onClick}>{status.text}</button>
                  : <div className={`cws-sub ${status.tone ?? ''}`} aria-live="polite">{status.text}</div>}
                {chips.length > 0 && <div className="chips">{chips.map((c) => <span key={c} className="chip">{c}</span>)}</div>}
              </div>
            </div>
            {actions && <div className="cws-actions">{actions}</div>}
          </div>
          {inline && pkg && source && !needsToken && !tower?.error && (
            <nav className="cws-steps" aria-label="Tabs to fill">
              {ORDER.filter((k) => has(pkg, k)).map((k, i) => {
                const state = filled.includes(k) ? 'done' : k === page.kind ? 'current' : '';
                return (
                  <a key={k} className={`step ${state}`} href={tabUrl(k) ?? '#'} aria-current={k === page.kind ? 'page' : undefined}>
                    <span className="dot">{filled.includes(k) ? <Icon name="done" /> : i + 1}</span>
                    <span>{TAB_NAMES[k]}</span>
                  </a>
                );
              })}
            </nav>
          )}
          {inline && !run && !needsToken && tower?.options?.length && (choosing || !source) ? (
            <ListingPicker options={tower.options} current={source?.id ?? null} title={itemTitle()} busy={linking} onPick={choose} />
          ) : null}
          {inline && needsToken && !run && <TokenForm onConnect={connect} busy={connecting} error={tower?.error} />}
          {inline && panel === 'extract' && !run && (
            <ExtractPanel options={extract} onChange={changeExtract} onStart={startExtract} onCancel={() => setPanel(null)} />
          )}
          {inline && panel === 'settings' && (
            <SettingsPanel
              pkg={pkg} page={page} opts={opts} setOpts={setOpts} connected={connected} onDisconnect={disconnect}
              onChoose={source && tower?.options && tower.options.length > 1 ? () => { setChoosing(true); setPanel(null); } : undefined}
              onUnlink={tower?.via === 'link' ? unlink : undefined} linkedName={source?.name}
              hasHistory={history.length > 0} onPanel={setPanel}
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

const TOWER_URL = 'https://extensiontower.com/dashboard';
const SIGNUP_URL = 'https://extensiontower.com/signup';
const PRICING_URL = 'https://extensiontower.com/pricing';

const TowerMark = () => (
  <svg viewBox="0 0 32 35" width="16" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m4 10 12-6 12 6-12 6L4 10Z" /><path d="m4 17 12 6 12-6M4 24l12 6 12-6" />
  </svg>
);

function TokenForm({ onConnect, busy, error }: { onConnect: (key: string) => void; busy: boolean; error?: string }) {
  return (
    <div className="cws-connect">
      <form className="cws-token" onSubmit={(e) => {
        e.preventDefault();
        const input = e.currentTarget.elements.namedItem('key') as HTMLInputElement;
        if (!input.value.trim()) return input.focus();
        onConnect(input.value);
        input.value = '';
      }}>
        <input name="key" type="password" placeholder="et_api_…" autoComplete="off" spellCheck={false} aria-label="ExtensionTower API token" />
        <button className="btn" type="submit" disabled={busy}><span>{busy ? 'Connecting…' : 'Connect'}</span></button>
      </form>
      {error && <div className="bad-text" role="alert">{error}</div>}
      <div className="links">
        <a href={TOWER_URL} target="_blank" rel="noreferrer">Get a token</a>
        <a href={SIGNUP_URL} target="_blank" rel="noreferrer">Create an account</a>
      </div>
    </div>
  );
}

// ---- Listing picker: search the account's listings ------------------------------------

const words = (s: string) => s.toLowerCase().normalize('NFKD').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Every typed word must start a word of the name ("sup rec" finds "SuperRecord – Screen Recorder"), or the name starts with the query. */
function matches(name: string, query: string) {
  const q = words(query);
  if (!q.length) return true;
  if (name.toLowerCase().startsWith(query.trim().toLowerCase())) return true;
  const n = words(name);
  return q.every((w) => n.some((x) => x.startsWith(w)));
}

function ListingIcon({ item }: { item: TowerExtension }) {
  const [failed, setFailed] = useState(false);
  return item.icon && !failed
    ? <img className="pick-icon" src={item.icon} alt="" width={28} height={28} onError={() => setFailed(true)} />
    : <span className="pick-icon blank" aria-hidden="true">{item.name.trim()[0]?.toUpperCase() ?? '?'}</span>;
}

/** A combobox of the account's listings: type to filter by the start of words, arrows and Enter to pick. */
function ListingPicker({ options, current, title, busy, onPick }: {
  options: TowerExtension[]; current: string | null; title: string | null; busy: boolean; onPick: (id: string) => void;
}) {
  // The closest names to the console item come first.
  const sorted = useMemo(() => {
    const t = new Set(words(title ?? '').filter((w) => w.length > 2));
    const score = (e: TowerExtension) => words(e.name).filter((w) => t.has(w)).length;
    return [...options].sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name));
  }, [options, title]);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [chosen, setChosen] = useState<TowerExtension | null>(sorted.find((e) => e.id === current) ?? null);
  // Typing replaces the chosen row with the search field until a listing is picked.
  const [editing, setEditing] = useState(false);
  const shown = sorted.filter((e) => matches(e.name, query));
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => { listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' }); }, [active]);

  const pick = (e: TowerExtension) => { setChosen(e); setQuery(''); setOpen(false); setEditing(false); };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((i) => Math.min(i + 1, shown.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (open && shown[active]) pick(shown[active]); else if (chosen) onPick(chosen.id); }
    else if (e.key === 'Escape') { setOpen(false); if (chosen) setEditing(false); }
  };

  return (
    <div className="picker">
      <div className="pick-row">
        <div className={`pick-box ${open ? 'open' : ''}`}>
          {chosen && !editing
            ? (
              <button type="button" className="pick-chosen" onClick={() => { setOpen(true); setEditing(true); }} aria-label={`Chosen: ${chosen.name}. Change`}>
                <ListingIcon item={chosen} /><span className="pick-name">{chosen.name}</span>
                {!chosen.storeUrl && <span className="pick-tag">Unpublished</span>}
              </button>
            )
            : (
              <input value={query} autoFocus={editing} placeholder={`Search ${options.length} listing${options.length > 1 ? 's' : ''}…`}
                role="combobox" aria-expanded={open} aria-controls="cws-pick-list" aria-autocomplete="list"
                aria-activedescendant={shown[active] ? `cws-pick-${shown[active].id}` : undefined}
                onChange={(e) => { setQuery(e.target.value); setOpen(true); }} onClick={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={onKey} />
            )}
          {open && (
            <ul className="pick-list" id="cws-pick-list" role="listbox" ref={listRef}>
              {shown.length === 0 && <li className="pick-empty">No listing starts with “{query}”</li>}
              {shown.map((e, i) => (
                <li key={e.id} id={`cws-pick-${e.id}`} role="option" aria-selected={i === active}
                  className={`pick-item ${i === active ? 'active' : ''}`}
                  onMouseEnter={() => setActive(i)} onMouseDown={(ev) => { ev.preventDefault(); pick(e); }}>
                  <ListingIcon item={e} /><span className="pick-name">{e.name}</span>
                  {!e.storeUrl && <span className="pick-tag">Unpublished</span>}
                  {e.id === current && <Icon name="done" />}
                </li>
              ))}
            </ul>
          )}
        </div>
        <button className="btn" disabled={!chosen || busy || chosen.id === current} onClick={() => chosen && onPick(chosen.id)}>
          <Icon name="check" /><span>{busy ? 'Linking…' : 'Link'}</span>
        </button>
      </div>
    </div>
  );
}

function SettingsPanel(props: {
  pkg: Package | null; page: Page; opts: ListingOptions | null; setOpts: (o: ListingOptions) => void;
  connected: boolean; onDisconnect: () => void; hasHistory: boolean; onPanel: (p: PanelName) => void; onChoose?: () => void;
  onUnlink?: () => void; linkedName?: string;
}) {
  const { pkg, opts, setOpts } = props;
  const defaults = pkg ? listingDefaults(pkg) : null;
  const optRows: [keyof ListingOptions, string][] = [
    ['descriptions', 'Descriptions & localized videos'], ['localizedImages', 'Localized screenshots'],
    ['images', 'Icon, tiles & global screenshots'], ['details', 'Category, URLs, mature content'],
  ];
  return (
    <div className="more">
      {props.connected && (
        <div className="set-row">
          <span><b>ExtensionTower</b> <span className="muted">· Connected</span></span>
          <span className="links">
            <a href={TOWER_URL} target="_blank" rel="noreferrer">Open dashboard</a>
            <button className="link" onClick={props.onDisconnect}>Disconnect</button>
          </span>
        </div>
      )}
      {(props.onChoose || props.onUnlink) && (
        <div className="set-row">
          <span><b>Listing</b> {props.linkedName && <span className="muted">· {props.linkedName}</span>}</span>
          <span className="links">
            {props.onChoose && <button className="link" onClick={props.onChoose}>Change listing</button>}
            {props.onUnlink && <button className="link" onClick={props.onUnlink}>Unlink</button>}
          </span>
        </div>
      )}
      {pkg && opts && defaults && has(pkg, 'listing') && (
        <div>
          <div className="sec-title">Fill on Store listing</div>
          {optRows.filter(([k]) => defaults[k]).map(([k, label]) => (
            <label key={k} className="opt">
              <input type="checkbox" checked={opts[k]} onChange={(e) => setOpts({ ...opts, [k]: e.target.checked })} /> {label}
            </label>
          ))}
        </div>
      )}
      <div className="links">
        <button className="link" disabled={!props.page.itemId} onClick={() => props.onPanel('extract')}>Extract to ZIP</button>
        {props.hasHistory && <button className="link" onClick={() => props.onPanel('history')}>History</button>}
        {pkg && <button className="link" onClick={() => props.onPanel('info')}>Synced listing</button>}
      </div>
      <div className="muted">Never saves, submits, ticks certifications or changes visibility.</div>
    </div>
  );
}


// ---- Info: the loaded listing ---------------------------------------------------------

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
  const tabs = ORDER.filter((k) => has(pkg, k));
  return (
    <div className="more">
      <div>
        <div className="sec-title">{pkg.name}</div>
        <div className="chips">{chips.map((c) => <span key={c} className="chip">{c}</span>)}</div>
        {pkg.notes.map((n) => <div key={n} className="muted" style={{ marginTop: 4 }}>{n}</div>)}
      </div>
      {page.itemId && tabs.length > 0 && (
        <div className="links">
          {tabs.map((k) => <a key={k} href={tabUrl(k) ?? '#'}>{TAB_NAMES[k]}</a>)}
          {isTab(page.kind) && <button className="link" onClick={() => pageButton(SAVE_LABEL[page.kind as TabKind])?.click()}>{SAVE_LABEL[page.kind as TabKind]}</button>}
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

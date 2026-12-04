// Background side of the local bridge: the cwsagent CLI listens on 127.0.0.1,
// on the first free port of 47615–47618. Every request carries the item's
// pairing key; the CLI also sees this extension's chrome-extension:// Origin.
// Nothing is sent anywhere else.
import type { Found, Job, StoreName } from './agent';
import { adopt, installId, pairingFor, pairings } from './pairing';

export const PORTS = [47615, 47616, 47617, 47618];
const base = (port: number) => `http://127.0.0.1:${port}/v1`;

async function keyFor(store: StoreName, id: string) {
  const p = await pairingFor(store, id);
  if (!p) throw new Error('This item isn’t paired. Copy the prompt again.');
  return p.key;
}

const headers = (key: string, extra: Record<string, string> = {}) => ({ Authorization: `Bearer ${key}`, ...extra });

// ---- One page per job -----------------------------------------------------------
// The worker is the one place that decides which tab runs an item's push: the
// first tab to claim it owns it until it closes or leaves the item. Every claim
// goes through one queue (locked), so two tabs asking at once can't both win.

type Owner = { job: string; tab: number };
const ownerKey = (store: StoreName, id: string) => `${store}:${id.toLowerCase()}`;
let queue: Promise<unknown> = Promise.resolve();
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}
const readOwners = async () => ((await browser.storage.session.get('owners')).owners as Record<string, Owner> | undefined) ?? {};
const writeOwners = (owners: Record<string, Owner>) => browser.storage.session.set({ owners });

/** The tab running this item's job, if it still exists and still shows the item. */
async function liveOwner(store: StoreName, id: string): Promise<Owner | null> {
  const owners = await readOwners();
  const o = owners[ownerKey(store, id)];
  if (!o) return null;
  const tab = await browser.tabs.get(o.tab).catch(() => null);
  if (tab && (!tab.url || tab.url.toLowerCase().includes(id.toLowerCase()))) return o;
  delete owners[ownerKey(store, id)];
  await writeOwners(owners);
  return null;
}

/** Claims an item's job for a tab. false: another live tab runs it. */
export const own = (store: StoreName, id: string, job: string, tab?: number) => locked(async () => {
  if (tab === undefined) return { ok: true };
  const cur = await liveOwner(store, id);
  if (cur && cur.tab !== tab) return { ok: false };
  const owners = await readOwners();
  owners[ownerKey(store, id)] = { job, tab };
  await writeOwners(owners);
  return { ok: true };
});

/** Releases a tab's claim: the job ended there, the tab closed, or it left the item. */
export const release = (tab: number, store?: StoreName, id?: string) => locked(async () => {
  const owners = await readOwners();
  for (const [k, o] of Object.entries(owners)) if (o.tab === tab && (!store || !id || k === ownerKey(store, id))) delete owners[k];
  await writeOwners(owners);
  return {};
});

/** A tab's address changed: it keeps its claims only while it still shows that item. */
export const followTab = (tab: number, url: string) => locked(async () => {
  const owners = await readOwners();
  let changed = false;
  for (const [k, o] of Object.entries(owners)) {
    if (o.tab === tab && !url.toLowerCase().includes(k.split(':')[1]!)) { delete owners[k]; changed = true; }
  }
  if (changed) await writeOwners(owners);
});

const BUSY = 'Another push for this item is already running in the browser. Wait until it finishes, then push again.';

/** Ends a second job for an item that is already running: the CLI that sent it gets told why. */
async function refuse(store: StoreName, id: string, port: number, key: string, jobId: string) {
  await fetch(`${base(port)}/report`, {
    method: 'POST', credentials: 'omit', headers: headers(key, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ job: jobId, tab: null, records: [{ status: 'fail', text: BUSY }], done: true }),
  }).catch(() => {});
}

/**
 * Asks each bridge port for this item's job, for the asking tab. null: no CLI
 * is waiting, or (elsewhere) another tab runs this item's push. A job found while
 * another job for the item runs is refused, never run twice.
 */
export const findJob = (store: StoreName, id: string, publisherId?: string | null, tab?: number) => locked(async (): Promise<{ found: Found | null; paired: boolean; elsewhere?: boolean }> => {
  const p = await pairingFor(store, id, publisherId);
  if (!p) return { found: null, paired: false };
  const cur = await liveOwner(store, id);
  if (cur && tab !== undefined && cur.tab !== tab) return { found: null, paired: true, elsewhere: true };
  const install = await installId();
  for (const port of PORTS) {
    try {
      const res = await fetch(`${base(port)}/job`, {
        credentials: 'omit', cache: 'no-store',
        headers: headers(p.key, { 'X-CWSAgent-Item': id, 'X-CWSAgent-Install': install }),
        signal: AbortSignal.timeout(1500),
      });
      if (res.status === 200) {
        const { job } = await res.json() as { job: Job };
        if (job?.itemId === id && job.store === store) {
          // `cwsagent status` only asks the page for its facts: no claim, never refused.
          if (job.kind === 'status') return { found: { port, job }, paired: true };
          if (cur && cur.job !== job.id) { await refuse(store, id, port, p.key, job.id); continue; }
          // Through the publisher's key: remember the item, so files and reports find the key.
          if (store === 'chrome' && p.chrome?.itemId !== id && publisherId) {
            await adopt(p.key, { itemId: id, publisherId, consoleUrl: `https://chrome.google.com/webstore/devconsole/${publisherId}/${id}/edit`, storeUrl: `https://chromewebstore.google.com/detail/${id}`, name: null, languages: [] });
          }
          if (tab !== undefined) {
            const owners = await readOwners();
            owners[ownerKey(store, id)] = { job: job.id, tab };
            await writeOwners(owners);
          }
          return { found: { port, job }, paired: true };
        }
      }
      // 204: this CLI has no job for the item; 401: it belongs to another pairing.
    } catch { /* nothing listening on this port */ }
  }
  return { found: null, paired: true };
});

function base64(bytes: ArrayBuffer): string {
  let text = '';
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i += 0x8000) text += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(text);
}

async function checked(res: Response) {
  if (res.ok) return res;
  const body = await res.json().catch(() => null) as { error?: string } | null;
  throw new Error(body?.error || `The cwsagent CLI answered ${res.status}.`);
}

const failed = () => new Error('The cwsagent CLI stopped. Run the push again.');

export async function jobFile(store: StoreName, id: string, port: number, job: string, path: string) {
  const key = await keyFor(store, id);
  const res = await fetch(`${base(port)}/file?job=${encodeURIComponent(job)}&path=${encodeURIComponent(path)}`, { credentials: 'omit', headers: headers(key) })
    .catch(() => { throw failed(); });
  await checked(res);
  return { base64: base64(await res.arrayBuffer()), type: res.headers.get('content-type')?.split(';')[0] ?? 'application/octet-stream' };
}

export async function post(store: StoreName, id: string, port: number, path: string, body: unknown) {
  const key = await keyFor(store, id);
  const res = await fetch(`${base(port)}${path}`, {
    method: 'POST', credentials: 'omit', headers: headers(key, { 'Content-Type': 'application/json' }), body: JSON.stringify(body),
  }).catch(() => { throw failed(); });
  await checked(res);
  return {};
}

// A pulled ZIP arrives from the page in parts; it's sent once complete.
const pulls = new Map<string, Uint8Array[]>();
export async function pullPart(store: StoreName, id: string, port: number, job: string, part: number, data: string, last: boolean) {
  const parts = pulls.get(job) ?? [];
  parts[part] = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  pulls.set(job, parts);
  if (!last) return {};
  pulls.delete(job);
  const key = await keyFor(store, id);
  const res = await fetch(`${base(port)}/pull?job=${encodeURIComponent(job)}`, {
    method: 'POST', credentials: 'omit', headers: headers(key, { 'Content-Type': 'application/zip' }), body: new Blob(parts as BlobPart[], { type: 'application/zip' }),
  }).catch(() => { throw failed(); });
  await checked(res);
  return {};
}

/** The console asked to sign in: tell every CLI waiting on a Chrome item, so it stops with that reason. */
export async function reportLogin() {
  let waiting = false;
  for (const p of await pairings()) {
    if (!p.chrome) continue;
    const { found } = await findJob('chrome', p.chrome.itemId, p.chrome.publisherId);
    if (found) { waiting = true; await post('chrome', p.chrome.itemId, found.port, '/report', { job: found.job.id, tab: null, records: [], done: true, loginRequired: true }).catch(() => {}); }
  }
  // The one time CWS Agent needs the owner: a quiet "!" on the toolbar.
  if (waiting) await badge('!', 'sign in to the developer console', '#e37400');
  return {};
}

// ---- Reusing the open console ---------------------------------------------------

const CONSOLE_TABS = { chrome: 'https://chrome.google.com/webstore/devconsole/*', edge: 'https://partner.microsoft.com/*/dashboard/microsoftedge/*' } as const;

/** Jobs already brought to a tab (session storage survives the worker sleeping). */
async function firstTime(jobId: string) {
  const seen = ((await browser.storage.session.get('broughtJobs')).broughtJobs as string[] | undefined) ?? [];
  if (seen.includes(jobId)) return false;
  await browser.storage.session.set({ broughtJobs: [...seen, jobId].slice(-20) });
  return true;
}

/**
 * Asked every few seconds by each open console page: is a CLI waiting with a job
 * for any paired item? If so, the item's own tab takes it: an open tab of that
 * item is focused (whatever its sub-tab; the page moves to the job's tab itself),
 * otherwise one is opened next to the asking tab. So a push never opens a second
 * tab for an item that is already open.
 */
export async function watch(from?: { id?: number; windowId?: number }) {
  const all = await pairings();
  for (const key of new Set(all.map((p) => p.key))) {
    for (const port of PORTS) {
      let job: Pick<Job, 'id' | 'kind' | 'store' | 'itemId'> | undefined;
      try {
        const res = await fetch(`${base(port)}/job`, {
          credentials: 'omit', cache: 'no-store', headers: headers(key, { 'X-CWSAgent-Peek': '1' }), signal: AbortSignal.timeout(800),
        });
        if (res.status !== 200) continue;
        job = (await res.json() as { job: typeof job }).job;
      } catch { continue; }
      if (!job || !(await firstTime(job.id))) return {};
      if (job.kind === 'status') {
        // Only an open tab of the item answers a status question; nothing is focused or opened for it.
        const tabs = await browser.tabs.query({ url: CONSOLE_TABS[job.store] });
        const open = tabs.find((t) => (t.url ?? '').toLowerCase().includes(job!.itemId.toLowerCase()));
        if (open?.id !== undefined) await browser.tabs.sendMessage(open.id, { type: 'cwsagent:check' }).catch(() => {});
        return {};
      }
      // A second push for an item whose push is running: take it and refuse it.
      const cur = await liveOwner(job.store, job.itemId);
      if (cur && cur.job !== job.id) {
        const claim = await fetch(`${base(port)}/job`, {
          credentials: 'omit', cache: 'no-store', headers: headers(key, { 'X-CWSAgent-Item': job.itemId, 'X-CWSAgent-Install': await installId() }),
        }).catch(() => null);
        if (claim?.status === 200) await refuse(job.store, job.itemId, port, key, job.id);
        return { refused: job.id };
      }
      await bring(job, key, all, from);
      return { job: job.id };
    }
  }
  return {};
}

/** Asks a tab's page to take its job; a frozen or discarded tab (no answer) is reloaded, which wakes it. */
async function wake(tabId: number) {
  const answered = await browser.tabs.sendMessage(tabId, { type: 'cwsagent:check' }).then(() => true, () => false);
  if (!answered) await browser.tabs.reload(tabId).catch(() => {});
}

/**
 * Brings a job to a console tab, quietly: nothing is focused or activated. The
 * item's own tab takes it (woken, or reloaded if it doesn't answer). Without
 * one, a console tab nobody is looking at is moved to the item; otherwise the
 * item opens in a background tab of that window.
 */
async function bring(job: Pick<Job, 'store' | 'itemId'>, key: string, all: Awaited<ReturnType<typeof pairings>>, from?: { id?: number; windowId?: number }) {
  const id = job.itemId.toLowerCase();
  const tabs = (await browser.tabs.query({ url: CONSOLE_TABS[job.store] })).sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  const own = all.find((p) => (job.store === 'chrome' ? p.chrome?.itemId === job.itemId : p.edge?.productId === job.itemId));
  const publisher = own?.chrome?.publisherId ?? all.find((p) => p.key === key && p.chrome?.publisherId)?.chrome?.publisherId;
  const url = job.store === 'chrome'
    ? own?.chrome?.consoleUrl ?? (publisher ? `https://chrome.google.com/webstore/devconsole/${publisher}/${job.itemId}/edit` : null)
    : own?.edge?.consoleUrl ?? null;
  const item = tabs.find((t) => new RegExp(`/${id}(/|$|\\?|#)`).test((t.url ?? '').toLowerCase()));
  if (item?.id !== undefined) {
    if (item.discarded) await browser.tabs.reload(item.id).catch(() => {});
    else await wake(item.id);
    return;
  }
  if (!url) return;
  const windowId = tabs[0]?.windowId ?? from?.windowId;
  const created = await browser.tabs.create({ url, active: false, ...(windowId !== undefined ? { windowId } : {}) });
  if (created.id !== undefined) await markOpened(created.id);
}

// ---- Tabs CWS Agent opened -------------------------------------------------------------
// A tab CWS Agent opened for a job is closed again when the job only checked
// something. Once the owner switches to it, it is theirs and stays.

const openedTabs = async () => ((await browser.storage.session.get('openedTabs')).openedTabs as number[] | undefined) ?? [];
async function markOpened(tabId: number) { await browser.storage.session.set({ openedTabs: [...new Set([...(await openedTabs()), tabId])] }); }
export async function forgetOpened(tabId: number) {
  const all = await openedTabs();
  if (all.includes(tabId)) await browser.storage.session.set({ openedTabs: all.filter((t) => t !== tabId) });
}
/** Closes a tab CWS Agent opened, after a job that left the owner nothing to do. Never the owner's own tab. */
async function closeIfOpened(tabId: number) {
  if (!(await openedTabs()).includes(tabId)) return;
  await forgetOpened(tabId);
  await browser.tabs.remove(tabId).catch(() => {});
}

// ---- Quiet progress: the toolbar badge ----------------------------------------------

export async function badge(text: string, title: string, color = '#1a73e8') {
  await browser.action.setBadgeText({ text }).catch(() => {});
  await browser.action.setBadgeBackgroundColor({ color }).catch(() => {});
  await browser.action.setTitle({ title: title ? `CWS Agent: ${title}` : 'CWSAgent' }).catch(() => {});
}

/**
 * A page running a job holds a port to the worker: its tab is kept from being
 * discarded while the port is open, the badge shows "…", and the page's last
 * message sets ✓ or ✗. A page reload (the read-back) closes and reopens it.
 */
/** The parts of a runtime port this uses. */
interface JobPort {
  sender?: { tab?: { id?: number } };
  onMessage: { addListener(fn: (msg: any) => void): void };
  onDisconnect: { addListener(fn: () => void): void };
}

/** Job tabs and when their page last spoke over its port. */
const jobTabs = new Map<number, { last: number; reloads: number }>();

export function jobPort(port: JobPort) {
  const tabId = port.sender?.tab?.id;
  if (tabId !== undefined) {
    browser.tabs.update(tabId, { autoDiscardable: false }).catch(() => {});
    const cur = jobTabs.get(tabId);
    jobTabs.set(tabId, { last: Date.now(), reloads: cur?.reloads ?? 0 });
  }
  badge('…', 'working in the console tab');
  port.onMessage.addListener((msg: { type?: string; ok?: boolean; text?: string; end?: string }) => {
    if (tabId !== undefined) { const t = jobTabs.get(tabId); if (t) t.last = Date.now(); }
    if (msg?.type === 'progress' && msg.text) browser.action.setTitle({ title: `CWS Agent: ${msg.text}` }).catch(() => {});
    if (msg?.type === 'done') {
      badge(msg.ok ? '✓' : '✗', msg.text ?? '', msg.ok ? '#188038' : '#d93025');
      if (tabId !== undefined) {
        jobTabs.delete(tabId);
        // A check (pull, nothing changed): the tab CWS Agent opened for it goes away quietly.
        if ((msg as { end?: string }).end === 'close') setTimeout(() => closeIfOpened(tabId), 1000);
      }
    }
  });
  port.onDisconnect.addListener(() => {
    if (tabId !== undefined) browser.tabs.update(tabId, { autoDiscardable: true }).catch(() => {});
  });
}

/**
 * Chrome may freeze a background tab: its page then runs nothing, not even its
 * heartbeat, and a push stalled silently (4 Dec 2026). When a job's page has
 * been silent for 45 s and Chrome reports it frozen or discarded, the worker
 * reloads it in place (never activating it); the page resumes the job from its
 * saved state. After two reloads it gives up and the CLI's silence limit ends the run.
 */
async function wakeSilentJobs() {
  for (const [tabId, t] of jobTabs) {
    if (Date.now() - t.last < 45000) continue;
    const tab = await browser.tabs.get(tabId).catch(() => null);
    if (!tab) { jobTabs.delete(tabId); continue; }
    const stuck = (tab as { frozen?: boolean }).frozen || tab.discarded;
    if (!stuck) continue;
    if (t.reloads >= 2) { jobTabs.delete(tabId); badge('✗', 'the console tab stopped responding', '#d93025'); continue; }
    t.reloads++;
    t.last = Date.now();
    await browser.tabs.reload(tabId).catch(() => {});
  }
}

// ---- The worker watches by itself ------------------------------------------------------
// Pages in background tabs may be throttled, frozen or discarded and miss the
// CLI's check-in. While any console tab is open, the worker itself asks the
// bridge every 2 s (each fetch keeps it awake); an alarm every 30 s restarts the
// loop after the worker slept. It ends when the last console tab closes.

let watching = false;
const consoleTabs = async () => [
  ...(await browser.tabs.query({ url: CONSOLE_TABS.chrome })), ...(await browser.tabs.query({ url: CONSOLE_TABS.edge })),
];

export async function keepWatching() {
  if (watching) return;
  watching = true;
  try {
    if (!(await pairings()).length) return;
    // No console tab open: one look per alarm (30 s), so a push still finds the
    // browser and opens the item quietly in a background tab.
    if (!(await consoleTabs()).length) { await watch().catch(() => {}); return; }
    while ((await consoleTabs()).length && (await pairings()).length) {
      await watch().catch(() => {});
      await wakeSilentJobs().catch(() => {});
      await new Promise((r) => setTimeout(r, 2000));
    }
  } finally { watching = false; }
}

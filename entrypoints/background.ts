// Extension Tower connection. The API key lives here, in the extension's own
// IndexedDB, and every request goes from this worker: the key never reaches a
// store page. Extension Tower allows chrome-extension:// origins, so no host
// permission is needed. Without a key, nothing is ever sent.
//
// It also remembers what the store pages report: that the Chrome console ran
// CWSAgent at all (Chrome blocks it unless the publishing window allows it),
// the console's publisher ID per item, and which store item each extension
// is linked to. The popup's store buttons open a page and leave a pending
// update here; that page finds the item (or offers to create one), links it,
// syncs and autofills.
import { matchName } from '../lib/match';
import { store } from '../lib/store';
import type { Hello, Pending, Store, TowerAssigned, TowerExtension, TowerFile, TowerDetails, TowerMatch, TowerMessage, TowerState, TowerStatus } from '../lib/tower';

// Where Extension Tower is: every request first checks whether a local dev
// server is up (it must answer a tokenless request within a second) and uses
// it when it is; otherwise production. Only the check is timed: a local server
// may take longer than a second to answer the real request.
const LOCAL = 'http://localhost:3000';
const PRODUCTION = 'https://extensiontower.com';
const LOCAL_WAIT_MS = 1000;
let lastServer = PRODUCTION;
const KEY = 'towerKey';
const KEY_PATTERN = /^et_api_[a-f0-9]{32}\.[A-Za-z0-9_-]{43}$/;
const CONSOLE = 'https://chrome.google.com/webstore/devconsole';
const EDGE = 'https://partner.microsoft.com/en-us/dashboard/microsoftedge';

class TowerError extends Error {}
class TowerRejected extends TowerError {}

async function request(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Response> {
  const key = await store.get<string>(KEY);
  if (!key) throw new TowerError('Connect Extension Tower first.');
  const server = await localUp() ? LOCAL : PRODUCTION;
  lastServer = server;
  let res: Response;
  try {
    res = await fetch(`${server}${path}`, {
      method: init.method ?? 'GET', credentials: 'omit',
      headers: { Authorization: `Bearer ${key}`, ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch { throw new TowerError(`Couldn’t reach Extension Tower${where()}. Try again.`); }
  if (res.status === 401) throw new TowerRejected('Extension Tower rejected the API token. Connect again.');
  return res;
}

/** Whether the local dev server answers at all within a second (no token is sent). */
async function localUp(): Promise<boolean> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), LOCAL_WAIT_MS);
  try {
    await fetch(`${LOCAL}/api/v1/extensions`, { mode: 'no-cors', credentials: 'omit', signal: abort.signal });
    return true;
  } catch { return false; } finally { clearTimeout(timer); }
}

/** Names the server in messages while a local one is in use. */
const where = () => (lastServer === LOCAL ? ' (localhost)' : '');

async function failure(res: Response): Promise<never> {
  const body = await res.json().catch(() => null) as { error?: { message?: string } } | null;
  throw new TowerError(`${body?.error?.message || `Extension Tower answered ${res.status}.`}${where()}`);
}

function base64(bytes: ArrayBuffer): string {
  let text = '';
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i += 0x8000) text += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(text);
}

// ---- Extension Tower ---------------------------------------------------------

async function status(itemId: string): Promise<TowerStatus> {
  if (!(await store.get<string>(KEY))) return { connected: false };
  if (!itemId) return { connected: true };
  const res = await request(`/api/v1/extensions/${itemId}/publishing-access`);
  if (res.status === 404) return { connected: true, available: false };
  if (!res.ok) await failure(res);
  return { connected: true, available: true };
}

async function list(): Promise<TowerExtension[]> {
  const res = await request('/api/v1/extensions');
  if (!res.ok) await failure(res);
  const { extensions } = await res.json() as { extensions: TowerExtension[] };
  const slim = extensions.map(({ id, name, icon, storeUrl }) => ({ id, name, icon, storeUrl }));
  await store.set('towerExtensions', slim);
  return slim;
}

/**
 * One listing by its Extension Tower ID, read through the package route (the
 * only per-listing route that allows the extension's origin). null: the account
 * has no listing with that ID. A locked listing exists but its package is paid.
 */
async function single(id: string, title?: string | null): Promise<{ source: TowerExtension; locked: boolean } | null> {
  const towerId = Object.entries(await links('chrome')).find(([, item]) => item === id)?.[0] ?? id;
  const res = await request(`/api/v1/extensions/${towerId}/package`);
  if (res.status === 404) return null;
  const fallback = { id: towerId, name: title || 'This extension', icon: null };
  if (res.status === 403) return { source: fallback, locked: true };
  if (!res.ok) await failure(res);
  const { files } = await res.json() as { files: { path: string; text?: string }[] };
  const listing = JSON.parse(files.find((f) => f.path === 'listing.json')?.text ?? '{}') as { itemName?: string };
  return { source: { ...fallback, name: listing.itemName || fallback.name }, locked: false };
}

/** What a listing's package holds. Only for the card: unknown when it can't be read. */
async function packageDetails(id: string, withIcon = false): Promise<TowerDetails | 'locked' | undefined> {
  try {
    const res = await request(`/api/v1/extensions/${id}/package`);
    if (res.status === 403) return 'locked'; // one-click Sync is paid; a dropped ZIP or folder stays free
    if (!res.ok) return undefined;
    const { files } = await res.json() as { files: { path: string; text?: string; image?: string }[] };
    const paths = files.map((f) => f.path);
    let iconData: string | undefined;
    const icon = withIcon ? files.find((f) => f.path === 'images/icon')?.image : undefined;
    if (icon) {
      try {
        const img = await request(`/api/v1/extensions/${id}/package/image?src=${encodeURIComponent(icon)}`);
        if (img.ok) iconData = `data:${img.headers.get('content-type')?.split(';')[0] || 'image/png'};base64,${base64(await img.arrayBuffer())}`;
      } catch (e) { if (e instanceof TowerRejected) throw e; }
    }
    const listing = JSON.parse(files.find((f) => f.path === 'listing.json')?.text ?? '{}') as { category?: string; privacy?: object };
    return {
      languages: new Set(paths.flatMap((p) => p.match(/^languages\/([^/]+)\//)?.[1] ?? [])).size,
      screenshots: paths.filter((p) => p.startsWith('images/screenshots/')).length,
      localized: new Set(paths.flatMap((p) => p.match(/^languages\/([^/]+)\/screenshots\//)?.[1] ?? [])).size,
      iconData,
      icon: paths.includes('images/icon'),
      smallTile: paths.includes('images/small-tile'),
      marquee: paths.includes('images/marquee'),
      category: listing.category,
      privacy: !!listing.privacy,
    };
  } catch (e) {
    if (e instanceof TowerRejected) throw e;
    return undefined;
  }
}

/** Keeps the last match per console item: the card shows it at once on a reload while a fresh one loads. */
async function remember(itemId: string, match: TowerMatch): Promise<TowerMatch> {
  const m = { ...match, server: lastServer };
  const all = (await store.get<Record<string, TowerMatch>>('chromeMatches')) ?? {};
  await store.set('chromeMatches', { ...all, [itemId]: m });
  return m;
}
const cachedMatch = async (itemId: string) => ((await store.get<Record<string, TowerMatch>>('chromeMatches')) ?? {})[itemId] ?? null;

/** Finds the console item's listing: its link, its ID, its store URL, then a unique name among listings not tied to another item. */
async function match(itemId: string, title?: string | null): Promise<TowerMatch> {
  if (!(await store.get<string>(KEY))) return { connected: false };
  try {
    let extensions: TowerExtension[];
    try {
      extensions = await list();
    } catch (e) {
      // The account list can fail on its own (Extension Tower rejects some large
      // accounts' lists). The item's own listing may still load by its ID.
      if (e instanceof TowerRejected) throw e;
      const direct = await single(itemId, title).catch((err) => { if (err instanceof TowerRejected) throw err; return null; });
      if (!direct) throw e;
      if (direct.locked) return { connected: true, source: direct.source, locked: true };
      const details = await packageDetails(direct.source.id);
      return details === 'locked' ? { connected: true, source: direct.source, locked: true } : { connected: true, source: direct.source, details };
    }
    const map = await links('chrome');
    const byLink = extensions.find((e) => map[e.id] === itemId);
    const byStore = byLink ? undefined : extensions.find((e) => e.id === itemId) ?? extensions.find((e) => e.storeUrl?.includes(itemId));
    const free = extensions.filter((e) => !map[e.id] && !/[a-p]{32}/.test(e.storeUrl ?? ''));
    const byName = byLink || byStore || !title ? null : matchName(title, free, (e) => e.name);
    const source = byLink ?? byStore ?? byName;
    const via = byLink ? 'link' as const : byStore ? 'store' as const : byName ? 'name' as const : undefined;
    const options = extensions;
    if (!source) return remember(itemId, { connected: true, source: null, options });
    // A match found by name is kept as this browser's link, so it holds after a reload.
    if (via === 'name') await store.set('chromeLinks', { ...(await without('chrome', itemId, source.id)), [source.id]: itemId });
    const details = await packageDetails(source.id, !source.icon);
    return remember(itemId, details === 'locked' ? { connected: true, source, locked: true, options, via } : { connected: true, source, details, options, via });
  } catch (e) {
    if (e instanceof TowerRejected) return { connected: false, invalid: true };
    throw e;
  }
}

const IMAGE_WORKERS = 4;

/**
 * The listing's files with its images downloaded, a few at a time so a local
 * server isn't flooded. An image that fails twice is left out and named in
 * `missing`: the rest of the listing still syncs. A rejected token stops it all.
 */
async function listingPackage(itemId: string, progress: (done: number, total: number) => void = () => {}, images = true): Promise<{ files: TowerFile[]; missing: string[] }> {
  const res = await request(`/api/v1/extensions/${itemId}/package`);
  if (!res.ok) await failure(res);
  const { files } = await res.json() as { files: ({ path: string; text: string } | { path: string; image: string })[] };
  const out: (TowerFile | null)[] = files.map((f) => ('text' in f ? f : null));
  const queue = images ? files.flatMap((f, i) => ('image' in f ? [{ i, path: f.path, image: f.image }] : [])) : [];
  const missing: string[] = [];
  const total = queue.length;
  let done = 0;
  progress(0, total);
  const fetchImage = async (image: string) => {
    const img = await request(`/api/v1/extensions/${itemId}/package/image?src=${encodeURIComponent(image)}`);
    if (!img.ok) await failure(img);
    const type = img.headers.get('content-type')?.split(';')[0] === 'image/png' ? 'image/png' : 'image/jpeg';
    return { type, base64: base64(await img.arrayBuffer()) };
  };
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      let got: { type: string; base64: string } | null = null;
      for (let attempt = 0; attempt < 2 && !got; attempt++) {
        try { got = await fetchImage(job.image); } catch (e) { if (e instanceof TowerRejected) throw e; }
      }
      if (got) out[job.i] = { path: `${job.path}.${got.type === 'image/png' ? 'png' : 'jpg'}`, base64: got.base64, type: got.type };
      else missing.push(job.path);
      progress(++done, total);
    }
  };
  await Promise.all(Array.from({ length: IMAGE_WORKERS }, worker));
  return { files: out.filter((f): f is TowerFile => !!f), missing: missing.sort() };
}

// ---- Store pages ---------------------------------------------------------------

const FIND_MS = 10 * 60 * 1000;
const CREATE_MS = 30 * 60 * 1000; // time to upload a package for a new listing

const cached = async () => (await store.get<TowerExtension[]>('towerExtensions')) ?? [];
const known = async (id: string): Promise<TowerExtension> =>
  (await cached()).find((e) => e.id === id) ?? { id, name: 'This extension', icon: null };
const links = async (where: Store) => (await store.get<Record<string, string>>(`${where}Links`)) ?? {};

/** The store item an extension updates: its link, or on Chrome its own ID when it's published there. */
async function itemFor(where: Store, id: string): Promise<string | null> {
  const linked = (await links(where))[id];
  if (linked) return linked;
  const ext = (await cached()).find((e) => e.id === id);
  return where === 'chrome' && ext?.storeUrl?.includes(id) ? id : null;
}

async function pending(): Promise<Pending | null> {
  const p = await store.get<Pending>('pending');
  return p && Date.now() - p.at < (p.mode === 'create' ? CREATE_MS : FIND_MS) ? p : null;
}

async function hello(where: Store, itemId?: string | null, publisher?: string | null): Promise<Hello> {
  const connected = !!(await store.get<string>(KEY));
  if (where === 'chrome') {
    await store.set('chromeSeenAt', Date.now());
    if (itemId && publisher) {
      await store.set('chromePublishers', { ...(await store.get<Record<string, string>>('chromePublishers')), [itemId]: publisher });
    }
    if (publisher) await store.set('chromePublisher', publisher);
  }
  const p = await pending();
  let linked: TowerExtension | null = null;
  if (connected && itemId) {
    const map = await links(where);
    const id = Object.keys(map).find((k) => map[k] === itemId)
      ?? (await cached()).find((e) => where === 'chrome' && e.id === itemId && !map[e.id])?.id;
    if (id) linked = await known(id);
  }
  return { linked, pending: p?.store === where ? p : null };
}

async function link(where: Store, itemId: string): Promise<Hello> {
  const p = await pending();
  if (!p || p.store !== where) throw new TowerError('Choose the extension in the CWSAgent popup first.');
  const rest = Object.fromEntries(Object.entries(await links(where)).filter(([, v]) => v !== itemId));
  await store.set(`${where}Links`, { ...rest, [p.id]: itemId });
  await store.set('pending', { ...p, itemId } satisfies Pending);
  return hello(where, itemId);
}

const forget = async (itemId: string) => {
  const { [itemId]: _gone, ...rest } = (await store.get<Record<string, TowerMatch>>('chromeMatches')) ?? {};
  await store.set('chromeMatches', rest);
};

const without = async (where: Store, itemId: string, id?: string) =>
  Object.fromEntries(Object.entries(await links(where)).filter(([k, v]) => v !== itemId && k !== id));

/**
 * The user chose the listing for this store item. It's linked here at once.
 * On Chrome, an unpublished listing is also moved to this store ID on the
 * server (link-store), so every browser finds it by ID from then on. When the
 * server can't take it, the link here still works.
 */
async function assign(where: Store, itemId: string, id: string): Promise<TowerAssigned> {
  await store.set(`${where}Links`, { ...(await without(where, itemId, id)), [id]: itemId });
  await forget(itemId);
  const chosen = (await cached()).find((e) => e.id === id);
  if (where !== 'chrome' || id === itemId || chosen?.storeUrl) {
    return { saved: false, id, note: chosen?.storeUrl && !chosen.storeUrl.includes(itemId) ? 'That listing belongs to another store item; linked in this browser only.' : undefined };
  }
  try {
    const res = await request(`/api/v1/extensions/${id}/link-store`, {
      method: 'POST', body: { url: `https://chromewebstore.google.com/detail/${itemId}` },
      headers: { 'Idempotency-Key': `cwsagent_${id}_${itemId}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null) as { error?: { message?: string } } | null;
      return { saved: false, id, note: body?.error?.message };
    }
    // The listing now has the store item's ID: it's found by ID, no local link needed.
    await store.set(`${where}Links`, await without(where, itemId));
    await list().catch(() => []);
    return { saved: true, id: itemId };
  } catch (e) {
    if (e instanceof TowerRejected) throw e;
    return { saved: false, id };
  }
}

/** Forgets this browser's link for a store item. A listing moved to the store ID stays found by that ID. */
async function unlink(where: Store, itemId: string) {
  await store.set(`${where}Links`, await without(where, itemId));
  await forget(itemId);
  return {};
}

async function open(extension: TowerExtension, where: Store) {
  const itemId = await itemFor(where, extension.id);
  await store.set('pending', { id: extension.id, name: extension.name, store: where, at: Date.now(), mode: 'find', itemId } satisfies Pending);
  let url: string;
  if (where === 'chrome') {
    const publisher = (itemId && (await store.get<Record<string, string>>('chromePublishers'))?.[itemId]) || await store.get<string>('chromePublisher');
    url = itemId && publisher ? `${CONSOLE}/${publisher}/${itemId}/edit` : CONSOLE;
  } else {
    url = itemId ? `${EDGE}/${itemId}/listings` : `${EDGE}/overview`;
  }
  await browser.tabs.create({ url });
  return {};
}

async function setMode(mode: 'pick' | 'create', existing?: string[]) {
  const p = await pending();
  if (!p) throw new TowerError('Choose the extension in the CWSAgent popup first.');
  await store.set('pending', { ...p, mode, existing, itemId: null, at: Date.now() } satisfies Pending);
  return {};
}

async function state(): Promise<TowerState> {
  return {
    connected: !!(await store.get<string>(KEY)),
    chromeSeen: !!(await store.get<number>('chromeSeenAt')),
    links: { chrome: await links('chrome'), edge: await links('edge') },
  };
}

async function handle(msg: TowerMessage, tabId?: number): Promise<unknown> {
  switch (msg.type) {
    case 'tower:connect': {
      const key = msg.key.trim();
      if (!KEY_PATTERN.test(key)) throw new TowerError('That isn’t an Extension Tower API token.');
      await store.set(KEY, key);
      return { connected: true };
    }
    case 'tower:disconnect': await store.delete(KEY); await store.delete('towerExtensions'); await store.delete('chromeMatches'); return { connected: false };
    case 'tower:status': return status(msg.itemId);
    case 'tower:match': return match(msg.itemId, msg.title);
    case 'tower:package': return listingPackage(msg.itemId, (done, total) => {
      // Progress goes to the page that asked; a closed tab just misses it.
      if (tabId !== undefined) browser.tabs.sendMessage(tabId, { type: 'cwsagent:progress', done, total }).catch(() => {});
    }, msg.images !== false);
    case 'tower:cached': return { match: (await store.get<string>(KEY)) ? await cachedMatch(msg.itemId) : null };
    case 'tower:state': return state();
    case 'tower:list': return { extensions: await list() };
    case 'tower:open': return open(msg.extension, msg.store);
    case 'tower:hello': return hello(msg.store, msg.itemId, msg.publisher);
    case 'tower:link': return link(msg.store, msg.itemId);
    case 'tower:assign': return assign(msg.store, msg.itemId, msg.id);
    case 'tower:unlink': return unlink(msg.store, msg.itemId);
    case 'tower:mode': return setMode(msg.mode, msg.existing);
    case 'tower:done': await store.delete('pending'); return {};
  }
}

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((msg: TowerMessage, sender, reply) => {
    if (sender.id !== browser.runtime.id || !String(msg?.type).startsWith('tower:')) return;
    handle(msg, sender.tab?.id).then(reply, (e: Error) => reply({ error: e instanceof TowerError ? e.message : 'Couldn’t reach Extension Tower. Try again.' }));
    return true;
  });
});

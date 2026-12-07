// The job pipeline, run by the worker and nowhere else:
//   state → read → diff → (fill → save → reload → read → compare)
// push runs all of it, pull reads, status reports state. Pages only answer
// driver commands (lib/driver.ts, lib/edge-driver.ts); a reload or a frozen tab
// costs a retry of the current step, never the job's state.
import type { Job, StoreName } from './agent';
import { badge, claim, focusTab, itemTab, jobFile, peek, post, sendZip, type Ref } from './bridge';
import { PATHS, SAVE_BUTTON, type SubTab } from './console-fields';
import type { ConsoleState, FieldResult, ImageValues } from './driver';
import { listingOptions, selection, selectPackage } from './fields';
import { pairingFor, pairings, recordPush } from './pairing';
import { buildPackage, videosFromMeta } from './reader';
import type { Package, RunRecord } from './types';
import { zip } from './zip';

// ---- The current job's files, for pages that upload them (agent:blob) ---------------------------

let files = new Map<string, { buf: ArrayBuffer; type: string }>();
/** The job's paths start at the folder holding meta/; the package's are relative to meta/ itself. */
let root = '';
export const fileForPage = (path: string) => files.get(path) ?? files.get(root + path);
export const jobFiles = () => [...files];

// ---- Talking to the page ------------------------------------------------------------------------

class SignIn extends Error {}
class Interrupted extends Error {}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- Interruptions: the owner closes the working tab or takes it to another page ---------------------

/** The running job's tab; set while a job runs. */
let watched: { tabId: number; base: string; store: StoreName; stop: (reason: string) => void } | null = null;
/** Why the running job stopped, or null. Every driver call fails fast once it is set. */
let interrupted: string | null = null;
/** The last step said, for the interruption message. */
let lastStep = '';
let listening = false;
function listenForInterruptions() {
  if (listening) return;
  listening = true;
  const stop = (reason: string) => { if (watched && !interrupted) { interrupted = reason; watched.stop(reason); } };
  browser.tabs.onRemoved.addListener((id) => { if (watched?.tabId === id) stop('the console tab was closed'); });
  browser.tabs.onUpdated.addListener((id, change) => {
    if (watched?.tabId !== id || !change.url || watched.store !== 'chrome') return;
    if (change.url.startsWith(watched.base) || /accounts\.google\.com/.test(change.url)) return;
    stop('the console tab moved to another page');
  });
}

/** One driver command, with a fixed time limit. */
async function call<T>(tabId: number, msg: object, ms = 30000, again = true): Promise<T> {
  if (interrupted) throw new Interrupted(interrupted);
  const answer = await Promise.race([
    (browser.tabs.sendMessage(tabId, { type: 'cwsagent:driver', ...msg }) as Promise<{ result?: T; error?: string } | undefined>).catch((e: Error) => ({ error: e.message })),
    wait(ms).then(() => ({ error: `no answer within ${ms / 1000} s` })),
  ]);
  if (!answer || answer.error) {
    // The page was between loads (its driver not listening yet): once more, a moment later.
    if (again && /Receiving end does not exist|message port closed/i.test(answer?.error ?? '')) { await wait(1500); return call<T>(tabId, msg, ms, false); }
    throw new Error(answer?.error ?? 'the page did not answer');
  }
  return (answer as { result?: T }).result as T;
}

/** Waits for the page to show a sub-tab and be ready; reloads a tab Chrome froze or discarded. */
async function ready(tabId: number, page: SubTab | 'other', ms = 45000): Promise<ConsoleState> {
  const end = Date.now() + ms;
  let reloaded = false;
  let deaf = 0;
  while (Date.now() < end) {
    if (interrupted) throw new Interrupted(interrupted);
    const tab = await browser.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error('the console tab was closed');
    if (/accounts\.google\.com|login\.microsoftonline/.test(tab.url ?? '')) throw new SignIn('sign in to the console');
    if ((tab.discarded || (tab as { frozen?: boolean }).frozen) && !reloaded) { reloaded = true; await browser.tabs.reload(tabId).catch(() => {}); }
    // A reload or navigation in progress: the old page may still answer.
    if (tab.status !== 'complete') { await wait(300); continue; }
    const st = await call<ConsoleState>(tabId, { cmd: 'state' }, 4000).catch((e: Error) => {
      // A page loaded before CWS Agent was installed or updated has no driver: reload it once.
      if (/Receiving end does not exist/i.test(e.message)) deaf++;
      return null;
    });
    if (!st && deaf >= 2 && !reloaded) { reloaded = true; await browser.tabs.reload(tabId).catch(() => {}); await wait(1000); continue; }
    // Fields appear a moment before the form listens to them.
    if (st && (page === 'other' || st.page === page) && st.ready) { await wait(1000); return st; }
    await wait(700);
  }
  throw new Error(`the ${page} page didn't load within ${ms / 1000} s`);
}

/** Moves the tab to a sub-tab (no activation) and waits for it. */
async function goTo(tabId: number, itemBase: string, page: SubTab) {
  const tab = await browser.tabs.get(tabId);
  if (!(tab.url ?? '').startsWith(itemBase + PATHS[page]) || (page === 'listing' && /\/edit\/privacy/.test(tab.url ?? ''))) {
    await browser.tabs.update(tabId, { url: itemBase + PATHS[page] });
    await wait(500);
  }
  return ready(tabId, page);
}

/** Runs a step; if the page failed under it (reload, freeze), reloads once and runs it again. */
async function retrying<T>(tabId: number, page: SubTab, step: () => Promise<T>): Promise<T> {
  try { return await step(); } catch (e) {
    if (e instanceof SignIn) throw e;
    await browser.tabs.reload(tabId).catch(() => {});
    await ready(tabId, page);
    return step();
  }
}

// ---- Records ------------------------------------------------------------------------------------------

const same = (a: unknown, b: unknown) => {
  if (typeof b === 'boolean' || typeof a === 'boolean') return a === b;
  const n = (v: unknown) => String(v ?? '').replace(/\r\n/g, '\n').trim();
  return n(a) === n(b);
};
/** Dropdowns (category, official URL): the console's label vs meta/'s code or label. */
const sameOption = (a: unknown, b: unknown) => {
  const key = (v: unknown) => String(v ?? '').trim().toLowerCase().replace(/^category_(extensions_)?/, '').replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
  return key(a) === key(b);
};
type WrittenRecord = RunRecord & { written?: boolean };
const rec = (status: RunRecord['status'], text: string, group?: string, lang?: string, verify?: boolean): RunRecord => ({ status, text, group, lang, verify });
const fromResults = (results: FieldResult[], group: (field: string) => string, lang?: string) =>
  results.map((r) => ({ ...rec(r.ok ? 'ok' : /doesn't (request|ask)/.test(r.text) ? 'skip' : 'fail', lang ? `${lang}: ${r.text}` : r.text, group(r.field), lang), written: r.ok && r.changed !== false }));
/** Only fields the page actually changed count as written (they need a save and a read-back). */
const written = (r: FieldResult) => r.ok && r.changed !== false;

const groupOf = (field: string) => (field === 'promoVideo' ? 'videos' : field === 'screenshots' ? 'screenshots:global' : field === 'icon' ? 'icon' : field === 'smallTile' || field === 'marquee' ? 'tiles' : 'details');

// ---- Push: Chrome Web Store ----------------------------------------------------------------------------

/** readOnly: the item is pending review; compare with meta/ and report, write nothing. */
interface Ctx { ref: Ref; tabId: number; base: string; pkg: Package; say: (t: string) => void; readOnly?: boolean }

const DIFFERS = 'differs from meta/ (not written: pending review)';
/** Pending review: what a fill would have written, reported as differences. Images are compared in the page. */
async function compare(c: Ctx, values: Record<string, unknown>, images: ImageValues | undefined, local: boolean, group: (field: string) => string, lang?: string): Promise<RunRecord[]> {
  const pre = lang ? `${lang}: ` : '';
  const out: RunRecord[] = [];
  for (const [k, v] of Object.entries(values)) {
    if (k === 'permissions') for (const p of Object.keys(v as object)) out.push(rec('skip', `${pre}${p} justification: ${DIFFERS}`, group(k), lang));
    else out.push(rec('skip', `${pre}${k}: ${DIFFERS}`, group(k), lang));
  }
  if (images && Object.values(images).some((x) => x !== undefined)) {
    const results = await call<FieldResult[]>(c.tabId, { cmd: 'compareImages', images, local }, 300000);
    for (const r of results) {
      out.push(!r.ok ? rec('fail', `${pre}${r.text}`, group(r.field), lang)
        : r.changed === false ? rec('ok', `${pre}${r.text}`, group(r.field), lang)
        : rec('skip', `${pre}${r.field}: ${DIFFERS}`, group(r.field), lang));
    }
  }
  return out;
}

async function pushListing(c: Ctx, st: ConsoleState): Promise<{ records: RunRecord[]; wrote: Set<string> }> {
  const { pkg, tabId } = c;
  const sel = selection(c.ref.job);
  const o = listingOptions(sel.fields, sel.languages);
  const records: RunRecord[] = [];
  const wrote = new Set<string>();
  const live = await call<Record<string, any>>(tabId, { cmd: 'read', section: 'listing' });
  const values: Record<string, unknown> = {};
  const d = pkg.details as Record<string, unknown>;
  for (const k of ['category', 'officialUrl', 'homepageUrl', 'supportUrl', 'matureContent', 'promoVideo']) {
    const on = k === 'promoVideo' ? o.videos : o.details;
    if (!on) continue;
    if (d[k] === undefined) { records.push(rec('info', `${k}: nothing in meta/`, groupOf(k))); continue; }
    if ((k === 'category' || k === 'officialUrl' ? sameOption : same)(live[k] ?? '', d[k])) records.push(rec('ok', `${k}: unchanged`, groupOf(k)));
    else values[k] = d[k];
  }
  const images: ImageValues = {};
  if (o.icon && pkg.images.icon) images.icon = { path: pkg.images.icon };
  if (o.tiles && pkg.images.smallTile) images.smallTile = { path: pkg.images.smallTile };
  if (o.tiles && pkg.images.marquee) images.marquee = { path: pkg.images.marquee };
  if (o.globalScreenshots && pkg.images.screenshots.length) images.screenshots = pkg.images.screenshots.map((path) => ({ path }));
  else if (o.globalScreenshots && pkg.screenshotsExact && live.images?.screenshots) images.screenshots = null;
  if (c.readOnly) records.push(...(await compare(c, values, images, false, groupOf)));
  else if (Object.keys(values).length || Object.keys(images).length) {
    c.say('Store listing: details and images');
    const results = await retrying(tabId, 'listing', () => call<FieldResult[]>(tabId, { cmd: 'fill', section: 'listing', values, images }, 300000));
    records.push(...fromResults(results, groupOf));
    for (const r of results) if (written(r)) wrote.add(`${groupOf(r.field)}|`);
  }

  const groups = [o.descriptions, o.videos, o.localizedImages].some(Boolean);
  if (!groups) return { records, wrote };
  const offered = new Set(st.languages.map((l) => l.toLowerCase()));
  const codes = Object.keys(pkg.languages).sort((a, b) => (a === 'en' ? -1 : b === 'en' ? 1 : a.localeCompare(b)));
  for (const [i, code] of codes.entries()) {
    const data = pkg.languages[code]!;
    if (!offered.has(code.toLowerCase())) {
      records.push(rec('skip', `${code}: not offered by the console (the uploaded package lacks this locale)`, '*', code));
      continue;
    }
    c.say(`Store listing: ${i + 1}/${codes.length} languages · ${code}`);
    const step = async () => {
      const out: RunRecord[] = [];
      if (!(await call<{ ok: boolean }>(tabId, { cmd: 'selectLanguage', code }, 40000)).ok) return [rec('fail', `${code}: couldn't switch the editing language`, '*', code)];
      const now = await call<Record<string, any>>(tabId, { cmd: 'read', section: 'language' });
      const v: Record<string, unknown> = {};
      if (o.descriptions) {
        if (data.description === undefined) out.push(rec('info', `${code}: description: nothing in meta/`, 'descriptions', code));
        else if (same(now.description, data.description)) out.push(rec('ok', `${code}: description: unchanged`, 'descriptions', code));
        else v.description = data.description;
      }
      if (o.videos && data.promoVideo !== undefined) {
        if (same(now.promoVideo ?? '', data.promoVideo)) out.push(rec('ok', `${code}: video: unchanged`, 'videos', code));
        else v.promoVideo = data.promoVideo;
      }
      const img: ImageValues = {};
      if (o.localizedImages && data.screenshots?.length) img.screenshots = data.screenshots.map((path) => ({ path }));
      else if (o.localizedImages && pkg.screenshotsExact && now.screenshots) img.screenshots = null;
      const g = (f: string) => (f === 'description' ? 'descriptions' : f === 'promoVideo' ? 'videos' : 'screenshots:localized');
      if (c.readOnly) out.push(...(await compare(c, v, img, true, g, code)));
      else if (Object.keys(v).length || img.screenshots !== undefined) {
        const results = await call<FieldResult[]>(tabId, { cmd: 'fill', section: 'language', values: v, images: img }, 300000);
        out.push(...fromResults(results, g, code));
        for (const r of results) if (written(r)) wrote.add(`${g(r.field)}|${code}`);
      }
      return out;
    };
    records.push(...(await retrying(tabId, 'listing', step).catch((e: Error) => [rec('fail', `${code}: ${e.message}`, '*', code)])));
  }
  return { records, wrote };
}

async function pushPrivacy(c: Ctx): Promise<{ records: RunRecord[]; wrote: Set<string> }> {
  const p = c.pkg.privacy;
  const live = await call<Record<string, any>>(c.tabId, { cmd: 'read', section: 'privacy' });
  const values: Record<string, unknown> = {};
  const records: RunRecord[] = [];
  for (const k of ['singlePurpose', 'hostPermission', 'privacyPolicyUrl', 'remoteCodeJustification'] as const) {
    if (p[k] === undefined) continue;
    if (same(live[k], p[k])) records.push(rec('ok', `${k}: unchanged`, 'privacy')); else values[k] = p[k];
  }
  if (p.remoteCode !== undefined && live.remoteCodeAsked) { if (live.remoteCode === p.remoteCode) records.push(rec('ok', 'remote code: unchanged', 'privacy')); else values.remoteCode = p.remoteCode; }
  const perms: Record<string, string> = {};
  for (const [name, text] of Object.entries(p.permissions ?? {})) {
    if (!(name in live.permissions)) records.push(rec('skip', `${name}: the uploaded package doesn't request it`, 'privacy'));
    else if (same(live.permissions[name], text)) records.push(rec('ok', `${name} justification: unchanged`, 'privacy'));
    else perms[name] = text;
  }
  if (Object.keys(perms).length) values.permissions = perms;
  if (p.dataCollected) {
    if ([...p.dataCollected].sort().join() === [...live.dataCollected].sort().join()) records.push(rec('ok', 'data usage: unchanged', 'privacy'));
    else values.dataCollected = p.dataCollected;
  }
  const wrote = new Set<string>();
  if (c.readOnly) records.push(...(await compare(c, values, undefined, false, () => 'privacy')));
  else if (Object.keys(values).length) {
    c.say('Privacy');
    const results = await retrying(c.tabId, 'privacy', () => call<FieldResult[]>(c.tabId, { cmd: 'fill', section: 'privacy', values }, 120000));
    records.push(...fromResults(results, () => 'privacy'));
    if (results.some(written)) wrote.add('privacy|');
  }
  return { records, wrote };
}

/** Key-like strings (licence keys) in live text that the new value doesn't carry. */
const lostSecrets = (live: string, next: string) => (live.match(/[A-Za-z0-9_-]{24,}/g) ?? []).filter((t) => !next.includes(t));

async function pushTest(c: Ctx): Promise<{ records: RunRecord[]; wrote: Set<string> }> {
  const t = (c.pkg.test ?? {}) as Record<string, string | undefined>;
  const live = await call<Record<string, string>>(c.tabId, { cmd: 'read', section: 'test' });
  const values: Record<string, unknown> = {};
  const records: RunRecord[] = [];
  for (const k of ['username', 'password', 'instructions']) {
    if (t[k] === undefined) continue;
    if (same(live[k], t[k])) records.push(rec('ok', `${k}: unchanged`, 'test'));
    else if (lostSecrets(live[k] ?? '', String(t[k])).length) records.push(rec('skip', `${k}: kept the live text: it holds a key-like value meta/ lacks (use {{secret:name}})`, 'test'));
    else values[k] = t[k];
  }
  const wrote = new Set<string>();
  if (c.readOnly) records.push(...(await compare(c, values, undefined, false, () => 'test')));
  else if (Object.keys(values).length) {
    const results = await retrying(c.tabId, 'test', () => call<FieldResult[]>(c.tabId, { cmd: 'fill', section: 'test', values }, 60000));
    records.push(...fromResults(results, () => 'test'));
    if (results.some(written)) wrote.add('test|');
  }
  return { records, wrote };
}

/** After a save and a reload: reads back what was written and compares. */
async function verify(c: Ctx, page: SubTab, wrote: Set<string>): Promise<RunRecord[]> {
  const out: RunRecord[] = [];
  const check = (ok: boolean, text: string, group: string, lang?: string) => out.push(rec(ok ? 'ok' : 'fail', `${ok ? 'verified' : 'mismatch'}: ${text}`, group, lang, true));
  const { pkg } = c;
  if (page === 'privacy' || page === 'test') {
    const live = await call<Record<string, any>>(c.tabId, { cmd: 'read', section: page });
    const want = (page === 'privacy' ? pkg.privacy : pkg.test ?? {}) as Record<string, any>;
    for (const [k, v] of Object.entries(want)) {
      if (v === undefined || (k === 'remoteCode' && !live.remoteCodeAsked)) continue;
      if (k === 'permissions') for (const [name, text] of Object.entries(v as Record<string, string>)) { if (name in live.permissions) check(same(live.permissions[name], text), `${name} justification`, page); }
      else if (k === 'dataCollected') check([...v].sort().join() === [...live.dataCollected].sort().join(), `data usage ${(v as string[]).join(', ') || 'none'}`, page);
      else if (k in live) check(same(live[k], v), k, page);
    }
    return out;
  }
  const live = await call<Record<string, any>>(c.tabId, { cmd: 'read', section: 'listing' });
  const d = pkg.details as Record<string, unknown>;
  for (const k of ['category', 'officialUrl', 'homepageUrl', 'supportUrl', 'matureContent', 'promoVideo']) {
    if (wrote.has(`${groupOf(k)}|`) && d[k] !== undefined) check((k === 'category' || k === 'officialUrl' ? sameOption : same)(live[k] ?? '', d[k]), k, groupOf(k));
  }
  if (wrote.has('screenshots:global|')) check(live.images.screenshots === pkg.images.screenshots.length, `global screenshots ${live.images.screenshots}/${pkg.images.screenshots.length}`, 'screenshots:global');
  const langs = [...new Set([...wrote].map((k) => k.split('|')[1]).filter(Boolean))] as string[];
  for (const code of langs) {
    c.say(`Checking ${code}`);
    if (!(await call<{ ok: boolean }>(c.tabId, { cmd: 'selectLanguage', code }, 40000)).ok) { check(false, `${code}: couldn't open it to check`, '*', code); continue; }
    const now = await call<Record<string, any>>(c.tabId, { cmd: 'read', section: 'language' });
    const data = pkg.languages[code]!;
    if (wrote.has(`descriptions|${code}`)) check(same(now.description, data.description), `${code}: description`, 'descriptions', code);
    if (wrote.has(`videos|${code}`)) check(same(now.promoVideo ?? '', data.promoVideo), `${code}: video ${data.promoVideo || '(none)'}`, 'videos', code);
    if (wrote.has(`screenshots:localized|${code}`)) check(now.screenshots === (data.screenshots?.length ?? 0), `${code}: screenshots ${now.screenshots}`, 'screenshots:localized', code);
  }
  return out;
}

// ---- Jobs ---------------------------------------------------------------------------------------------

async function loadPackage(ref: Ref): Promise<Package> {
  files = new Map();
  for (const f of ref.job.files) files.set(f.path, await jobFile(ref, f.path));
  const manifest = [...files.keys()].find((p) => /(^|\/)store\/publish\.json$/.test(p));
  root = manifest ? manifest.replace(/store\/publish\.json$/, '') : ([...files.keys()].find((p) => /(^|\/)listing\.json$/.test(p))?.replace(/listing\.json$/, '') ?? '');
  const entries = [...files].map(([path, f]) => ({ path, blob: new Blob([f.buf], { type: f.type }) }));
  const sel = selection(ref.job);
  const built = await buildPackage(entries);
  return selectPackage(sel.fields.includes('videos') ? videosFromMeta(built) : built, sel.fields, sel.languages);
}

/** The item's console tab: the open one, else a new background tab. */
async function tabFor(job: Job, key: string): Promise<{ id: number; opened: boolean; base: string } | null> {
  // The item's own pairing, or (one key per publisher) another item's under the same key.
  const p = await pairingFor(job.store, job.itemId) ?? (await pairings()).find((x) => x.key === key && x.chrome?.publisherId);
  const consoleUrl = job.store === 'chrome'
    ? (p?.chrome?.itemId === job.itemId ? p.chrome.consoleUrl : p?.chrome?.publisherId ? `https://chrome.google.com/webstore/devconsole/${p.chrome.publisherId}/${job.itemId}/edit` : undefined)
    : p?.edge?.consoleUrl;
  const open = await itemTab(job.store, job.itemId);
  const fromUrl = (u: string) => (job.store === 'chrome'
    ? u.match(/^(https:\/\/chrome\.google\.com\/webstore\/devconsole\/[0-9a-f-]{36}\/[a-p]{32})/)?.[1]
    : u.match(/^(.*\/microsoftedge\/[0-9a-f-]{36})/i)?.[1]) ?? null;
  const base = fromUrl(open?.url ?? '') ?? fromUrl(consoleUrl ?? '');
  if (!base) return null;
  if (open?.id !== undefined) return { id: open.id, opened: false, base };
  if (job.kind === 'status') return null;
  const tab = await browser.tabs.create({ url: base + (job.store === 'chrome' ? PATHS.listing : '/listings'), active: false });
  return tab.id === undefined ? null : { id: tab.id, opened: true, base };
}

async function notify(tabId: number | undefined, msg: object) { if (tabId !== undefined) await browser.tabs.sendMessage(tabId, { type: 'cwsagent:job', ...msg }).catch(() => {}); }

async function runChrome(ref: Ref, tabId: number, base: string) {
  const { job } = ref;
  const say = (text: string) => { lastStep = text; post(ref, '/progress', { text }); badge('…', text); notify(tabId, { text }); };
  const all: RunRecord[] = [];
  let ownerActs = false;
  if (job.kind === 'status') {
    // status only asks an open tab what it shows: languages, version, lock.
    const st = await ready(tabId, 'other', 15000);
    await post(ref, '/progress', { text: st.locked ?? 'Console facts', facts: { languages: st.languages, live: st.languages.length > 0, version: st.version } });
    await post(ref, '/report', { tab: null, records: st.locked ? [rec('info', st.locked)] : [], done: true, item: facts(st, base) });
    return { all, ownerActs: false };
  }
  const tabs = job.tabs.filter((t): t is SubTab => t in PATHS);
  const mark = `unsaved:${tabId}`;
  if ((await browser.storage.local.get(mark))[mark]) {
    // Fills an earlier --no-save run left unsaved: start from what the console has saved.
    await browser.storage.local.remove(mark);
    await browser.tabs.reload(tabId).catch(() => {});
    await wait(1000);
  }
  const first = await goTo(tabId, base, tabs[0] ?? 'listing');
  post(ref, '/progress', { text: `Console: ${first.languages.length} languages`, facts: { languages: first.languages, live: first.languages.length > 0, version: first.version } });

  if (job.kind === 'pull') { await pull(ref, tabId, base, first); return { all, ownerActs }; }

  // Pending review (or a locked form): the console still shows everything, so compare and report; write nothing.
  const readOnly = !!first.locked;
  if (readOnly) say('Pending review: comparing with meta/ only');
  say('Reading meta/');
  const pkg = await loadPackage(ref);
  const c: Ctx = { ref, tabId, base, pkg, say, readOnly };
  for (const [i, tab] of tabs.entries()) {
    const st = await goTo(tabId, base, tab);
    say(`${tab}: reading`);
    const { records, wrote } = tab === 'listing' ? await pushListing(c, st) : tab === 'privacy' ? await pushPrivacy(c) : await pushTest(c);
    if (wrote.size && job.save) {
      say(`${tab}: saving`);
      const s = await call<{ ok: boolean; text: string }>(tabId, { cmd: 'save', tab }, 120000).catch((e: Error) => ({ ok: false, text: e.message }));
      records.push(rec(s.ok ? 'ok' : 'fail', s.text.startsWith(SAVE_BUTTON[tab]) ? s.text : `${SAVE_BUTTON[tab]}: ${s.text}`));
      if (!s.ok) for (const r of records) if ((r as WrittenRecord).written) { r.status = 'fail'; r.text += ' · not saved'; }
      if (s.ok) {
        await browser.tabs.reload(tabId);
        await ready(tabId, tab);
        say(`${tab}: checking what the console kept`);
        records.push(...(await verify(c, tab, wrote).catch((e: Error) => [rec('fail', `read-back: ${e.message}`)])));
      }
    }
    if (wrote.size) ownerActs = true;
    all.push(...records);
    await post(ref, '/report', { tab, records, done: false });
  }
  // After a saved sync: always press Save draft on the listing last, so "ready to submit" never
  // shows before it. Then: is Submit for review on? The console turns it on after a Save draft
  // and keeps it off while its checks fail (an unreachable URL, say); it says why.
  const end: RunRecord[] = [];
  let submitted = false;
  if (job.save && all.some((r) => (r as WrittenRecord).written)) {
    say('Saving the draft');
    try {
      const st = await goTo(tabId, base, 'listing');
      const draft = await call<{ ok: boolean; text: string }>(tabId, { cmd: 'save', tab: 'listing' }, 120000).catch((e: Error) => ({ ok: false, text: e.message }));
      if (!draft.ok) end.push(rec('fail', draft.text.startsWith(SAVE_BUTTON.listing) ? draft.text : `${SAVE_BUTTON.listing}: ${draft.text}`));
      say('Checking Submit for review');
      let sub = await call<{ enabled: boolean; reasons: string[] }>(tabId, { cmd: 'submitState' }, 20000);
      if (!sub.enabled && !sub.reasons.length) {
        await wait(2000);
        sub = await call<{ enabled: boolean; reasons: string[] }>(tabId, { cmd: 'submitState' }, 20000);
      }
      end.push(...(sub.enabled ? [rec('ok', 'Submit for review is on')]
        : sub.reasons.length ? sub.reasons.map((r) => rec('fail', `Submit for review is off: ${r}`)) : [rec('fail', 'Submit for review is off; the console gives no reason')]));
      // --submit: only after everything above went through.
      if (job.submit && sub.enabled && ![...all, ...end].some((r) => r.status === 'fail')) {
        say('Submitting for review');
        const s = await call<{ ok: boolean; text: string }>(tabId, { cmd: 'submit' }, 90000);
        end.push(rec(s.ok ? 'ok' : 'fail', s.text));
        submitted = s.ok;
      } else if (job.submit) end.push(rec('skip', 'Not submitted: the sync has problems or Submit for review is off'));
      all.push(...end);
      await post(ref, '/report', { tab: null, records: end, done: true, item: facts(st, base) });
    } catch (e) {
      const r = rec('fail', `Submit for review: couldn't check (${(e as Error).message})`);
      all.push(r);
      await post(ref, '/report', { tab: null, records: [r], done: true });
    }
  } else if (readOnly) {
    const diffs = all.filter((r) => r.text.endsWith(DIFFERS)).length;
    const r = diffs ? rec('fail', `${first.locked} ${diffs} field${diffs > 1 ? 's' : ''} differ from meta/.`, 'locked')
      : rec('ok', 'Pending review: the console already matches meta/. Nothing to write.');
    all.push(r);
    await post(ref, '/report', { tab: null, records: [r], done: true, item: facts(first, base) });
  } else await post(ref, '/report', { tab: null, records: [], done: true });
  if (all.some((r) => r.status === 'fail')) ownerActs = true;
  if (submitted && !all.some((r) => r.status === 'fail')) ownerActs = false;
  // --no-save leaves fills unsaved in the tab: the next job reloads it first, so it reads the console's saved state.
  if (!job.save && all.some((r) => (r as WrittenRecord).written)) await browser.storage.local.set({ [`unsaved:${tabId}`]: Date.now() });
  return { all, ownerActs };
}

const facts = (st: ConsoleState, base: string) => ({ itemId: st.itemId, publisherId: st.publisherId, consoleUrl: base + PATHS.listing, name: st.title, languages: st.languages });

/** pull: the live listing as the listing.json layout, zipped to the CLI. */
async function pull(ref: Ref, tabId: number, base: string, st: ConsoleState) {
  const entries = await readListing(tabId, base, st, (t) => post(ref, '/progress', { text: t }));
  await sendZip(ref, await zip(entries));
  await post(ref, '/report', { tab: null, records: [rec('ok', `pulled ${entries.length} files`)], done: true, item: facts(st, base) });
}

/** The live listing (Store listing, every language, Privacy, Test instructions) as files. */
export async function readListing(tabId: number, base: string, st: ConsoleState, say: (t: string) => void) {
  const out: { path: string; data: Blob | string }[] = [];
  const add = (path: string, f: { base64: string; type: string }) => out.push({ path: `${path}.${f.type === 'image/jpeg' ? 'jpg' : 'png'}`, data: new Blob([Uint8Array.from(atob(f.base64), (ch) => ch.charCodeAt(0))], { type: f.type }) });
  await goTo(tabId, base, 'listing');
  const L = await call<Record<string, any>>(tabId, { cmd: 'read', section: 'listing', images: true }, 120000);
  for (const slot of ['icon', 'smallTile', 'marquee'] as const) if (L.files[slot]?.[0]) add(`images/${slot === 'smallTile' ? 'small-tile' : slot}`, L.files[slot][0]);
  (L.files.screenshots ?? []).forEach((f: any, i: number) => add(`images/screenshots/${i + 1}`, f));
  const languages: Record<string, { promoVideo: string }> = {};
  for (const [i, code] of st.languages.entries()) {
    say(`Reading ${i + 1}/${st.languages.length} languages · ${code}`);
    if (!(await call<{ ok: boolean }>(tabId, { cmd: 'selectLanguage', code }, 40000)).ok) continue;
    const l = await call<Record<string, any>>(tabId, { cmd: 'read', section: 'language', images: true }, 120000);
    if (l.description) out.push({ path: `languages/${code}/description.txt`, data: `${String(l.description).trim()}\n` });
    if (l.promoVideo) languages[code] = { promoVideo: l.promoVideo };
    (l.files.screenshots ?? []).forEach((f: any, n: number) => add(`languages/${code}/screenshots/${n + 1}`, f));
  }
  await goTo(tabId, base, 'privacy');
  const P = await call<Record<string, any>>(tabId, { cmd: 'read', section: 'privacy' });
  await goTo(tabId, base, 'test');
  const T = await call<Record<string, string>>(tabId, { cmd: 'read', section: 'test' });
  const strip = (o: Record<string, any>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== '' && v !== undefined));
  out.unshift({ path: 'listing.json', data: JSON.stringify({
    itemId: st.itemId, itemName: st.title, ...strip({ category: L.category, officialUrl: L.officialUrl, homepageUrl: L.homepageUrl, supportUrl: L.supportUrl, matureContent: L.matureContent, promoVideo: L.promoVideo }),
    languages, privacy: strip({ singlePurpose: P.singlePurpose, permissions: P.permissions, hostPermission: P.hostPermission, remoteCode: P.remoteCode, remoteCodeJustification: P.remoteCodeJustification, dataCollected: P.dataCollected, privacyPolicyUrl: P.privacyPolicyUrl }),
    testInstructions: strip({ username: T.username, instructions: T.instructions }), extractedAt: new Date().toISOString(),
  }, null, 2) + '\n' });
  return out;
}

async function runEdge(ref: Ref, tabId: number, base: string) {
  const { job } = ref;
  const all: RunRecord[] = [];
  await loadPackage(ref);
  const tabs = job.tabs.filter((t) => ['properties', 'privacy', 'listing'].includes(t));
  for (const [i, tab] of tabs.entries()) {
    await browser.tabs.update(tabId, { url: `${base}/${tab === 'listing' ? 'listings' : tab}` });
    await wait(1500);
    const records = await call<RunRecord[]>(tabId, { cmd: 'edge:fill', tab, job: { fields: job.fields, languages: job.languages, save: job.save } }, 1800000)
      .catch((e: Error) => [rec('fail', `${tab}: ${e.message}`)]);
    all.push(...records);
    await post(ref, '/report', { tab, records, done: i === tabs.length - 1 });
  }
  return { all, ownerActs: true };
}

// ---- Extract to ZIP (the card's own button, no CLI) ------------------------------------------------------

const REPORT_PATHS = { installs: '/analytics/installs', impressions: '/analytics/impressions', users: '/analytics/users', ratings: '/ratings', support: '/support' } as const;
export type ReportKind = keyof typeof REPORT_PATHS;

/** Reads the listing (and chosen reports) in a tab and returns the ZIP's files. */
export async function extract(tabId: number, opts: { listing: boolean; reports: ReportKind[]; range: string }) {
  const tab = await browser.tabs.get(tabId);
  const base = tab.url?.match(/^(https:\/\/chrome\.google\.com\/webstore\/devconsole\/[0-9a-f-]{36}\/[a-p]{32})/)?.[1];
  if (!base) throw new Error('open an item in the console first');
  const say = (text: string) => notify(tabId, { text });
  const st = await goTo(tabId, base, 'listing');
  const out = opts.listing ? await readListing(tabId, base, st, say) : [];
  const summary: Record<string, unknown> = {};
  for (const kind of opts.reports) {
    say(`Reading ${kind}`);
    await browser.tabs.update(tabId, { url: base + REPORT_PATHS[kind] });
    await wait(800);
    await ready(tabId, 'other');
    const r = await call<any>(tabId, { cmd: 'report', kind, range: opts.range }, 180000).catch(() => null);
    if (!r) continue;
    if (kind === 'support') {
      out.push({ path: 'support/issues.json', data: JSON.stringify(r.issues, null, 2) + '\n' });
      summary.support = { issues: r.issues.length };
    } else {
      if (r.csv) out.push({ path: `analytics/${kind}.csv`, data: r.csv });
      summary[kind] = r.summary;
    }
  }
  if (Object.keys(summary).length) out.push({ path: 'analytics/summary.json', data: JSON.stringify(summary, null, 2) + '\n' });
  await goTo(tabId, base, 'listing').catch(() => {});
  return { blob: await zip(out), name: `${(st.title ?? 'listing').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60)}-listing-${new Date().toISOString().slice(0, 10)}.zip`, count: out.length };
}

// ---- The queue -------------------------------------------------------------------------------------------

let running: string | null = null;
let heartbeat: ReturnType<typeof setInterval> | undefined;

/** Called by the watch loop: takes one waiting job and runs it to the end. */
export async function lookForJob() {
  if (running) return;
  const offer = await peek();
  if (!offer) return;
  const job = await claim(offer.port, offer.key, offer.job.itemId);
  if (!job) return;
  running = job.id;
  const ref: Ref = { port: offer.port, key: offer.key, job };
  let tab: Awaited<ReturnType<typeof tabFor>> = null;
  try {
    tab = await tabFor(job, offer.key);
    if (!tab) {
      await post(ref, '/report', { tab: null, records: [rec('fail', job.kind === 'status' ? 'no console tab is open for this item' : 'no console address for this item: copy the prompt again')], done: true });
      return;
    }
    badge('…', 'working in the console tab');
    // A closed or redirected tab stops the job at once with a clear report, instead of waiting on a page that is gone.
    listenForInterruptions();
    interrupted = null;
    lastStep = '';
    const stopped = new Promise<never>((_, reject) => { watched = { tabId: tab!.id, base: tab!.base, store: job.store, stop: (r) => reject(new Interrupted(r)) }; });
    // Heartbeat: the CLI hears from the worker every 20 s, so a worker that died is noticed within two minutes.
    heartbeat = setInterval(() => post(ref, '/progress', {}), 20000);
    const work = job.store === 'chrome' ? runChrome(ref, tab.id, tab.base) : runEdge(ref, tab.id, tab.base);
    work.catch(() => {});
    const { all, ownerActs } = await Promise.race([work, stopped]);
    clearInterval(heartbeat);
    const problems = all.filter((r) => r.status === 'fail').map((r) => r.text);
    const changed = all.some((r) => r.status === 'ok' && !r.verify && !/unchanged|nothing|^Save/i.test(r.text));
    badge(problems.length ? '✗' : '✓', problems.length ? `${problems.length} problems` : changed ? 'synced' : 'nothing to change', problems.length ? '#d93025' : '#188038');
    await recordPush(job.store, job.itemId, { at: Date.now(), ok: all.filter((r) => r.status === 'ok').length, failed: problems.length, skipped: all.filter((r) => r.status === 'skip').length, tabs: job.tabs });
    await notify(tab.id, { done: true, ok: !problems.length, records: all });
    // The end: focus only when the owner has something to do; else close a tab this job opened.
    if (job.kind === 'push' && ownerActs) {
      if (job.store === 'chrome') await goTo(tab.id, tab.base, 'listing').catch(() => {});
      await focusTab(tab.id);
      // A locked item (in review) synced nothing: say so instead of "Synced with 1 problem".
      const lock = all.find((r) => r.group === 'locked');
      await call(tab.id, { cmd: job.store === 'chrome' ? 'focusSubmit' : 'edge:focusSubmit', problems, text: lock ? 'Not synced: the item is pending review' : job.save || problems.length ? undefined : 'Filled: press Save draft on each tab' }, 5000).catch(() => {});
    } else if (tab.opened) await browser.tabs.remove(tab.id).catch(() => {});
  } catch (e) {
    clearInterval(heartbeat);
    if (e instanceof Interrupted) {
      const text = `Interrupted: ${e.message}${lastStep ? ` during "${lastStep}"` : ''}. Steps after that didn't run; what was saved before stays. Open the console and run the push again: it writes only what still differs.`;
      await post(ref, '/report', { tab: null, records: [rec('fail', text)], done: true });
      badge('✗', 'interrupted: the console tab was closed or left', '#d93025');
      return;
    }
    const signIn = e instanceof SignIn;
    await post(ref, '/report', { tab: null, records: signIn ? [] : [rec('fail', (e as Error).message)], done: true, loginRequired: signIn });
    badge(signIn ? '!' : '✗', signIn ? 'sign in to the console' : (e as Error).message, signIn ? '#e37400' : '#d93025');
    if (tab && signIn) await focusTab(tab.id);
    else if (tab) await notify(tab.id, { done: true, ok: false, records: [rec('fail', (e as Error).message)] });
  } finally {
    clearInterval(heartbeat);
    watched = null;
    running = null;
    files = new Map();
  }
}

export type { StoreName };

// The worker's plumbing: HTTP to the cwsagent CLI on 127.0.0.1, the console
// tabs, and the toolbar badge. lib/job.ts runs the jobs; this file never
// decides anything about a job.
import type { Job, StoreName } from './agent';
import { installId, pairings } from './pairing';

export const PORTS = [47615, 47616, 47617, 47618];
const base = (port: number) => `http://127.0.0.1:${port}/v1`;

/** Where a job's answers go: the CLI's port, the pairing key, the job. */
export interface Ref { port: number; key: string; job: Job }

const auth = (key: string, extra: Record<string, string> = {}) => ({ Authorization: `Bearer ${key}`, ...extra });

/** A job a CLI is offering for any paired item, without taking it. */
export async function peek(): Promise<{ port: number; key: string; job: Pick<Job, 'id' | 'kind' | 'store' | 'itemId'> } | null> {
  for (const key of new Set((await pairings()).map((p) => p.key))) {
    for (const port of PORTS) {
      try {
        const res = await fetch(`${base(port)}/job`, { credentials: 'omit', cache: 'no-store', headers: auth(key, { 'X-CWSAgent-Peek': '1' }), signal: AbortSignal.timeout(800) });
        if (res.status === 200) return { port, key, job: (await res.json() as { job: Job }).job };
      } catch { /* nothing listening */ }
    }
  }
  return null;
}

/** Takes the job for an item: the CLI hands it out once. */
export async function claim(port: number, key: string, itemId: string): Promise<Job | null> {
  const res = await fetch(`${base(port)}/job`, { credentials: 'omit', cache: 'no-store', headers: auth(key, { 'X-CWSAgent-Item': itemId, 'X-CWSAgent-Install': await installId() }) }).catch(() => null);
  return res?.status === 200 ? (await res.json() as { job: Job }).job : null;
}

export async function jobFile(ref: Ref, path: string) {
  const res = await fetch(`${base(ref.port)}/file?job=${encodeURIComponent(ref.job.id)}&path=${encodeURIComponent(path)}`, { credentials: 'omit', headers: auth(ref.key) });
  if (!res.ok) throw new Error(`the CLI didn't send ${path}`);
  return { buf: await res.arrayBuffer(), type: res.headers.get('content-type')?.split(';')[0] ?? 'application/octet-stream' };
}

export const post = (ref: Ref, path: string, body: unknown) => fetch(`${base(ref.port)}${path}`, {
  method: 'POST', credentials: 'omit', headers: auth(ref.key, { 'Content-Type': 'application/json' }), body: JSON.stringify({ job: ref.job.id, ...(body as object) }),
}).then(() => undefined, () => undefined);

export async function sendZip(ref: Ref, zip: Blob) {
  const res = await fetch(`${base(ref.port)}/pull?job=${encodeURIComponent(ref.job.id)}`, {
    method: 'POST', credentials: 'omit', headers: auth(ref.key, { 'Content-Type': 'application/zip' }), body: zip,
  }).catch((e: Error) => { throw new Error(`couldn't send the listing to the CLI (${(zip.size / 1048576).toFixed(1)} MB): ${e.message}`); });
  if (!res.ok) throw new Error(`the CLI refused the listing (${res.status}): ${(await res.text().catch(() => '')).slice(0, 200)}`);
}

// ---- Tabs --------------------------------------------------------------------------------

export const CONSOLE_TABS: Record<StoreName, string> = { chrome: 'https://chrome.google.com/webstore/devconsole/*', edge: 'https://partner.microsoft.com/*/dashboard/microsoftedge/*' };

/** The open console tab of an item, if any (matched on its ID in the address). */
export async function itemTab(store: StoreName, itemId: string) {
  const id = itemId.toLowerCase();
  const tabs = await browser.tabs.query({ url: CONSOLE_TABS[store] });
  return tabs.find((t) => new RegExp(`/${id}(/|$|\\?|#)`).test((t.url ?? '').toLowerCase())) ?? null;
}

export const consoleTabs = async () => [...(await browser.tabs.query({ url: CONSOLE_TABS.chrome })), ...(await browser.tabs.query({ url: CONSOLE_TABS.edge }))];

/** The one focus CWS Agent ever makes: when the owner has something to do. */
export async function focusTab(tabId: number) {
  const tab = await browser.tabs.update(tabId, { active: true }).catch(() => null);
  if (tab?.windowId !== undefined) await browser.windows.update(tab.windowId, { focused: true }).catch(() => {});
}

export async function badge(text: string, title: string, color = '#1a73e8') {
  await browser.action.setBadgeText({ text }).catch(() => {});
  await browser.action.setBadgeBackgroundColor({ color }).catch(() => {});
  await browser.action.setTitle({ title: title ? `CWS Agent: ${title}` : 'CWSAgent' }).catch(() => {});
}

// ---- Watching for jobs ---------------------------------------------------------------------
// While any console tab is open the worker asks the bridge every 2 s (each fetch
// keeps it awake); otherwise once per 30 s alarm. A found job is handed to run().

let watching = false;
export async function keepWatching(run: () => Promise<void>) {
  if (watching) return;
  watching = true;
  try {
    if (!(await pairings()).length) return;
    do {
      await run().catch(() => {});
      if (!(await consoleTabs()).length) break;
      await new Promise((r) => setTimeout(r, 2000));
    } while ((await pairings()).length);
  } finally { watching = false; }
}

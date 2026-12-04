// Store-page side of the local bridge. The background worker holds the pairing
// keys and talks to the cwsagent CLI on 127.0.0.1; pages only ask it. This file
// also builds the prompt the user gives their AI, with the item's and the
// browser's facts.
import type { FileEntry, RunRecord } from './types';

export type StoreName = 'chrome' | 'edge';

/** The Chrome Web Store item, as cwsagent.json's "chrome". languages: the console's offered _locales codes. */
export interface ChromeFacts {
  itemId: string; publisherId: string | null; consoleUrl: string; storeUrl: string; name: string | null; languages: string[];
}
/** The Partner Center product, as cwsagent.json's "edge". */
export interface EdgeFacts { productId: string; consoleUrl: string }

export interface Pairing {
  key: string;
  createdAt: number;
  chrome?: ChromeFacts;
  edge?: EdgeFacts;
  lastPush?: { at: number; ok: number; failed: number; skipped: number; tabs: string[] };
}

export interface BrowserFacts {
  brand: 'chrome' | 'edge' | 'brave' | 'chromium' | 'arc';
  name: string;
  version: string;
  os: 'mac' | 'win' | 'linux';
  installId: string;
  extensionId: string;
}
export interface Launch { app: string; userDataDir: string | null; profileDirectory: string | null; args: string[] }

export interface JobFile { path: string; size: number; type: string }
/** A job from the CLI. tabs: Chrome listing/privacy/test, Edge properties/privacy/listing. */
export interface Job {
  id: string; kind: 'push' | 'pull' | 'status'; store: StoreName; itemId: string; tabs: string[]; save: boolean; files: JobFile[];
  /** Field groups to fill (lib/fields.ts); never empty. Absent from pre-selection CLIs: everything. */
  fields?: string[];
  /** _locales codes the per-language groups are limited to; null: all. */
  languages?: string[] | null;
}
export interface Found { port: number; job: Job }

export type AgentMessage =
  | { type: 'agent:pairing'; store: StoreName; id: string; publisherId?: string | null }
  | { type: 'agent:pairings' }
  | { type: 'agent:pair'; store: StoreName; facts: ChromeFacts | EdgeFacts; join?: string }
  | { type: 'agent:revoke'; store: StoreName; id: string; publisherId?: string | null }
  | { type: 'agent:job'; store: StoreName; id: string; publisherId?: string | null }
  | { type: 'agent:file'; store: StoreName; id: string; port: number; job: string; path: string }
  | { type: 'agent:progress'; store: StoreName; id: string; port: number; job: string; text: string; facts?: ConsoleFacts }
  | { type: 'agent:report'; store: StoreName; id: string; port: number; job: string; tab: string | null; records: RunRecord[]; done: boolean; browser?: BrowserFacts; loginRequired?: boolean; item?: ItemFacts }
  | { type: 'agent:pull'; store: StoreName; id: string; port: number; job: string; part: number; data: string; last: boolean }
  | { type: 'agent:login' }
  | { type: 'agent:pushed'; store: StoreName; id: string; summary: Pairing['lastPush'] }
  | { type: 'agent:seen' }
  | { type: 'agent:state' }
  /** A timer for a hidden page (lib/dashboard.ts sleep). */
  | { type: 'agent:sleep'; ms: number }
  /** An open console page asks the background to bring any waiting job to its item's tab. */
  | { type: 'agent:watch' }
  /** One tab per job: claim an item's running job for this tab, or give it back. */
  | { type: 'agent:own'; store: StoreName; id: string; job: string }
  | { type: 'agent:release'; store: StoreName; id: string }
  /** A whole push finished: bring this tab and its window to the front, once. */
  | { type: 'agent:finished' };

/** False outside the extension (the mock console runs the bundle as a plain page). */
export const agentReady = () => !!(globalThis as any).chrome?.runtime?.id;

async function ask<T>(msg: AgentMessage): Promise<T> {
  const res = await (globalThis as any).chrome.runtime.sendMessage(msg) as (T & { error?: string }) | undefined;
  if (!res) throw new Error('CWS Agent was updated. Reload this page.');
  if (res.error) throw new Error(res.error);
  return res;
}

export const getPairing = (store: StoreName, id: string, publisherId?: string | null) => ask<{ pairing: Pairing | null; installId: string }>({ type: 'agent:pairing', store, id, publisherId });
export const listPairings = () => ask<{ pairings: Pairing[] }>({ type: 'agent:pairings' });
export const pair = (store: StoreName, facts: ChromeFacts | EdgeFacts, join?: string) =>
  ask<{ pairing: Pairing; installId: string }>({ type: 'agent:pair', store, facts, join });
export const revokePairing = (store: StoreName, id: string, publisherId?: string | null) => ask<unknown>({ type: 'agent:revoke', store, id, publisherId });
/** The CLI's job for this item, if a push or pull is waiting. */
/** elsewhere: another tab runs this item's push. */
export const checkJob = (store: StoreName, id: string, publisherId?: string | null) => ask<{ found: Found | null; paired: boolean; elsewhere?: boolean }>({ type: 'agent:job', store, id, publisherId });
export const ownJob = (store: StoreName, id: string, job: string) => ask<{ ok: boolean }>({ type: 'agent:own', store, id, job });
export const releaseJob = (store: StoreName, id: string) => ask<unknown>({ type: 'agent:release', store, id }).catch(() => {});
export const agentState = () => ask<{ chromeSeen: boolean; pairings: Pairing[] }>({ type: 'agent:state' });
export const markSeen = () => ask<unknown>({ type: 'agent:seen' });
export const reportLogin = () => ask<unknown>({ type: 'agent:login' });
export const watchJobs = () => ask<{ job?: string }>({ type: 'agent:watch' });
/** The one focus: at the very end of a push (never for pull or status). */
export const focusFinished = () => ask<unknown>({ type: 'agent:finished' }).catch(() => {});

/** A port to the worker for the time a job runs here: keeps the tab from being discarded, drives the toolbar badge. */
export function openJobPort() {
  let port: any = null;
  try { port = (globalThis as any).chrome.runtime.connect({ name: 'cwsagent-job' }); } catch { /* the worker restarts it on the next look */ }
  const post = (m: unknown) => { try { port?.postMessage(m); } catch { /* closed */ } };
  return {
    progress: (text: string) => post({ type: 'progress', text }),
    /** end 'close': the job only checked; a tab CWS Agent opened for it is closed. */
    done: (ok: boolean, text: string, end?: 'close') => post({ type: 'done', ok, text, end }),
    close: () => { try { port?.disconnect(); } catch { /* closed */ } },
  };
}
/** How often an open console page asks (lib/bridge.ts watch). */
export const WATCH_MS = 2500;
export const recordPushed = (store: StoreName, id: string, summary: Pairing['lastPush']) => ask<unknown>({ type: 'agent:pushed', store, id, summary });

/** Where a job's answers go: the CLI's port and the job ID. */
export interface JobRef { port: number; job: string }
export const refOf = (f: Found): JobRef => ({ port: f.port, job: f.job.id });

/** What the console shows at job start: its languages (live: read from the picker now) and the item's version. */
export interface ConsoleFacts { languages: string[]; live: boolean; version: string | null }

export const sendProgress = (store: StoreName, id: string, ref: JobRef, text: string, facts?: ConsoleFacts) =>
  ask<unknown>({ type: 'agent:progress', store, id, ...ref, text, facts }).catch(() => {});
/** The console's facts for the item, sent with the last report so the CLI keeps cwsagent.json right (the real publisher ID). */
export interface ItemFacts { itemId: string; publisherId: string | null; consoleUrl: string | null; name: string | null; languages: string[] }

export const sendReport = (store: StoreName, id: string, ref: JobRef, r: { tab: string | null; records: RunRecord[]; done: boolean; browser?: BrowserFacts; item?: ItemFacts }) =>
  ask<unknown>({ type: 'agent:report', store, id, ...ref, ...r, records: r.records.map(({ status, text, group, lang, verify }) => ({ status, text, group, lang, verify })) });

const toBlob = (base64: string, type: string) => new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type });

/** Downloads the job's files from the CLI, a few at a time. */
export async function jobFiles(store: StoreName, id: string, f: Found, progress: (done: number, total: number) => void): Promise<FileEntry[]> {
  const queue = [...f.job.files];
  const out: FileEntry[] = [];
  let done = 0;
  const worker = async () => {
    for (let file = queue.shift(); file; file = queue.shift()) {
      const { base64, type } = await ask<{ base64: string; type: string }>({ type: 'agent:file', store, id, port: f.port, job: f.job.id, path: file.path });
      out.push({ path: file.path, blob: toBlob(base64, type || file.type) });
      progress(++done, f.job.files.length);
    }
  };
  progress(0, f.job.files.length);
  await Promise.all(Array.from({ length: 4 }, worker));
  return out;
}

const CHUNK = 4 * 1024 * 1024;
async function base64Of(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** Sends a pulled listing ZIP to the CLI, in parts (messages have a size limit). */
export async function sendPull(store: StoreName, id: string, port: number, job: string, zip: Blob) {
  const parts = Math.max(1, Math.ceil(zip.size / CHUNK));
  for (let part = 0; part < parts; part++) {
    const data = await base64Of(zip.slice(part * CHUNK, (part + 1) * CHUNK));
    await ask<unknown>({ type: 'agent:pull', store, id, port, job, part, data, last: part === parts - 1 });
  }
}

// ---- Browser facts -------------------------------------------------------------------

const NAMES: Record<BrowserFacts['brand'], string> = { chrome: 'Google Chrome', edge: 'Microsoft Edge', brave: 'Brave', chromium: 'Chromium', arc: 'Arc' };
const APPS: Record<BrowserFacts['os'], Partial<Record<BrowserFacts['brand'], string>>> = {
  mac: { chrome: 'Google Chrome', edge: 'Microsoft Edge', brave: 'Brave Browser', chromium: 'Chromium', arc: 'Arc' },
  win: {
    chrome: '%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe', edge: '%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe',
    brave: '%ProgramFiles%\\BraveSoftware\\Brave-Browser\\Application\\brave.exe', chromium: 'chromium.exe',
  },
  linux: { chrome: 'google-chrome', edge: 'microsoft-edge', brave: 'brave-browser', chromium: 'chromium' },
};
// The publishing window the popup recommends: CWS Agent only runs on the Chrome
// Web Store console in a browser started this way.
export const PUBLISHING_DIR: Record<BrowserFacts['os'], string> = {
  mac: '$HOME/Chrome Publishing', win: '%USERPROFILE%\\Chrome Publishing', linux: '$HOME/.chrome-publishing',
};
export const GALLERY_FLAG = '--apps-gallery-url=https://webstore.invalid/';

export async function browserFacts(installId: string): Promise<BrowserFacts> {
  const uad = (navigator as any).userAgentData;
  let list: { brand: string; version: string }[] = uad?.brands ?? [];
  let platform: string = uad?.platform ?? navigator.platform ?? '';
  try {
    const high = await uad?.getHighEntropyValues(['fullVersionList', 'platform']);
    if (high?.fullVersionList?.length) list = high.fullVersionList;
    if (high?.platform) platform = high.platform;
  } catch { /* low-entropy values are enough */ }
  const find = (re: RegExp) => list.find((b) => re.test(b.brand));
  let brand: BrowserFacts['brand'] = find(/Edge/) ? 'edge' : find(/Brave/) ? 'brave' : find(/Google Chrome/) ? 'chrome' : 'chromium';
  if ((navigator as any).brave) brand = 'brave';
  // Arc reports itself as Chrome; its pages get its palette as CSS variables.
  if (brand === 'chrome' && getComputedStyle(document.documentElement).getPropertyValue('--arc-palette-title')) brand = 'arc';
  const version = (find(/Edge/) ?? find(/Brave/) ?? find(/Google Chrome/) ?? find(/Chromium/))?.version
    ?? navigator.userAgent.match(/Chrome\/([\d.]+)/)?.[1] ?? '';
  const os: BrowserFacts['os'] = /mac/i.test(platform) ? 'mac' : /win/i.test(platform) ? 'win' : 'linux';
  return { brand, name: NAMES[brand], version, os, installId, extensionId: (globalThis as any).chrome?.runtime?.id ?? '' };
}

/** How the CLI starts this browser. On the Chrome console it's the publishing window; on Partner Center the normal browser. */
export function launchFor(b: BrowserFacts, store: StoreName): Launch {
  const app = APPS[b.os][b.brand] ?? APPS[b.os].chrome!;
  return store === 'chrome'
    ? { app, userDataDir: PUBLISHING_DIR[b.os], profileDirectory: null, args: [GALLERY_FLAG] }
    : { app, userDataDir: null, profileDirectory: null, args: [] };
}

// ---- The prompt -------------------------------------------------------------------

export const GUIDE_URL = 'https://extensiontower.com/instructions/cws-agent';

export function configJson(store: StoreName, pairing: Pairing, b: BrowserFacts) {
  return {
    version: 1,
    chrome: pairing.chrome ?? null,
    edge: pairing.edge ?? { productId: null, consoleUrl: null },
    browser: { ...b, launch: launchFor(b, pairing.chrome ? 'chrome' : store) },
    pairingKey: pairing.key,
    pairedAt: new Date(pairing.createdAt).toISOString(),
    lastPush: null,
    lastPull: null,
  };
}

export function promptText(store: StoreName, pairing: Pairing, b: BrowserFacts) {
  const json = JSON.stringify(configJson(store, pairing, b), null, 2);
  const target = store === 'chrome' ? 'Chrome Web Store' : 'Microsoft Edge Add-ons';
  const run = store === 'chrome' ? 'npx -y cwsagent push meta' : 'npx -y cwsagent push meta --store edge';
  return `Update this extension's ${target} listing with CWS Agent.
Guide: ${GUIDE_URL}
First save this to meta/cwsagent.json and add that file to meta/.gitignore:
${json}
Then bring meta/ up to date per the guide and run: ${run}
Keep the pairing key private.`;
}

/** "3 min ago", "yesterday 14:05", … for "last push". */
export function ago(at: number) {
  const s = Math.round((Date.now() - at) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

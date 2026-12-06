// Messages between the store pages / popup and the worker, the pairing types,
// and the prompt the user gives their AI (item and browser facts). Jobs never
// run here: the worker owns them (lib/job.ts).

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
  /** push --submit: press Submit for review after a clean, saved, verified sync. Only when the owner asked. */
  submit?: boolean;
}

export type AgentMessage =
  | { type: 'agent:pairing'; store: StoreName; id: string; publisherId?: string | null }
  | { type: 'agent:pairings' }
  | { type: 'agent:pair'; store: StoreName; facts: ChromeFacts | EdgeFacts; join?: string }
  | { type: 'agent:revoke'; store: StoreName; id: string; publisherId?: string | null }
  | { type: 'agent:state' }
  | { type: 'agent:seen' }
  /** A timer for a hidden page (lib/dom.ts sleep). */
  | { type: 'agent:sleep'; ms: number }
  /** A file of the running job, for a page that uploads it. */
  | { type: 'agent:blob'; path: string }
  | { type: 'agent:files' }
  /** The card's Extract to ZIP, run by the worker in the asking tab. */
  | { type: 'agent:extract'; listing: boolean; reports: string[]; range: string }
  /** A page loaded: the worker looks for a waiting job now. */
  | { type: 'agent:watch' }
  /** Unpacked (development) installs only: reload from disk after a rebuild. */
  | { type: 'agent:devReload' }
  | { type: 'agent:isDev' };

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
export const pair = (store: StoreName, facts: ChromeFacts | EdgeFacts, join?: string) => ask<{ pairing: Pairing; installId: string }>({ type: 'agent:pair', store, facts, join });
export const revokePairing = (store: StoreName, id: string, publisherId?: string | null) => ask<unknown>({ type: 'agent:revoke', store, id, publisherId });
export const agentState = () => ask<{ chromeSeen: boolean; pairings: Pairing[] }>({ type: 'agent:state' });
export const markSeen = () => ask<unknown>({ type: 'agent:seen' }).catch(() => {});
export const nudgeWorker = () => ask<unknown>({ type: 'agent:watch' }).catch(() => {});
export const extractZip = (listing: boolean, reports: string[], range: string) => ask<{ base64: string; name: string; count: number }>({ type: 'agent:extract', listing, reports, range });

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
// cwsagent isn't on npm: npx fetches the CLI from GitHub (Node 18+, no global install).
export const CLI = 'npx -y github:Vadagon/cwsagent';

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
  const run = store === 'chrome' ? `${CLI} push meta` : `${CLI} push meta --store edge`;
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

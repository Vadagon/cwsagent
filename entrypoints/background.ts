// The worker owns every job (lib/job.ts): it finds the CLI's job, picks the
// console tab, drives the page through driver commands, saves, reads back,
// reports, and decides whether to focus or close the tab. Pages and the popup
// only ask it for pairings and files.
import type { AgentMessage } from '../lib/agent';
import { keepWatching } from '../lib/bridge';
import { extract, fileForPage, jobFiles, lookForJob, type ReportKind } from '../lib/job';
import { installId, pair, pairingFor, pairings, revoke } from '../lib/pairing';

function base64(buf: ArrayBuffer) {
  const v = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < v.length; i += 0x8000) s += String.fromCharCode(...v.subarray(i, i + 0x8000));
  return btoa(s);
}

async function handle(msg: AgentMessage, tab?: { id?: number }): Promise<unknown> {
  switch (msg.type) {
    case 'agent:pairing': return { pairing: await pairingFor(msg.store, msg.id, msg.publisherId), installId: await installId() };
    case 'agent:pairings': return { pairings: await pairings() };
    case 'agent:pair': { const r = { pairing: await pair(msg.store, msg.facts, msg.join), installId: await installId() }; watch(); return r; }
    case 'agent:revoke': await revoke(msg.store, msg.id, msg.publisherId); return {};
    case 'agent:seen': await browser.storage.local.set({ chromeSeenAt: Date.now() }); return {};
    case 'agent:state': return { chromeSeen: !!(await browser.storage.local.get('chromeSeenAt')).chromeSeenAt, pairings: await pairings() };
    case 'agent:sleep': await new Promise((r) => setTimeout(r, Math.min(Math.max(msg.ms, 0), 30000))); return {};
    case 'agent:blob': { const f = fileForPage(msg.path); return f ? { base64: base64(f.buf), type: f.type } : { error: `${msg.path} isn't part of the running job` }; }
    case 'agent:files': return { files: jobFiles().map(([path, f]) => ({ path, base64: base64(f.buf), type: f.type })) };
    case 'agent:extract': {
      if (tab?.id === undefined) throw new Error('no tab');
      const r = await extract(tab.id, { listing: msg.listing, reports: msg.reports as ReportKind[], range: msg.range });
      return { base64: base64(await r.blob.arrayBuffer()), name: r.name, count: r.count };
    }
    case 'agent:watch': watch(); return {};
    case 'agent:isDev': return { dev: (await browser.management.getSelf()).installType === 'development' };
    case 'agent:devReload': {
      const self = await browser.management.getSelf();
      if (self.installType !== 'development') return { error: 'not an unpacked build' };
      setTimeout(() => browser.runtime.reload(), 100);
      return {};
    }
  }
}

const watch = () => keepWatching(lookForJob);

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((msg: AgentMessage, sender, reply) => {
    if (sender.id !== browser.runtime.id || !String(msg?.type).startsWith('agent:')) return;
    handle(msg, sender.tab).then(reply, (e: Error) => reply({ error: e.message || 'CWS Agent failed. Try again.' }));
    return true;
  });
  // Look for jobs: when a console tab loads, every 30 s (alarm), at startup.
  browser.tabs.onUpdated.addListener((_id, change) => { if (change.status === 'complete') watch(); });
  browser.alarms.create('cwsagent-watch', { periodInMinutes: 0.5 });
  browser.alarms.onAlarm.addListener((a) => { if (a.name === 'cwsagent-watch') watch(); });
  browser.runtime.onStartup.addListener(watch);
  // 0.x kept an Extension Tower API key in this worker's IndexedDB: removed.
  browser.runtime.onInstalled.addListener(() => { indexedDB.deleteDatabase('cwsagent'); });
  watch();
});

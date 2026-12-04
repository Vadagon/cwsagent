// Background worker: keeps the pairings (lib/pairing.ts) and is the only part
// that talks to the cwsagent CLI on 127.0.0.1 (lib/bridge.ts). Store pages ask
// it through messages; the pairing keys never leave it except into the prompt
// the user copies. It also remembers that the Chrome console ran CWS Agent at
// all (Chrome blocks it unless the publishing window allows it), for the popup.
import type { AgentMessage } from '../lib/agent';
import { findJob, followTab, forgetOpened, jobFile, jobPort, keepWatching, own, post, pullPart, release, reportLogin } from '../lib/bridge';
import { installId, pair, pairingFor, pairings, recordPush, revoke } from '../lib/pairing';

async function handle(msg: AgentMessage, tab?: { id?: number; windowId?: number }): Promise<unknown> {
  switch (msg.type) {
    case 'agent:pairing': return { pairing: await pairingFor(msg.store, msg.id, msg.publisherId), installId: await installId() };
    case 'agent:pairings': return { pairings: await pairings() };
    case 'agent:pair': return { pairing: await pair(msg.store, msg.facts, msg.join), installId: await installId() };
    case 'agent:revoke': await revoke(msg.store, msg.id, msg.publisherId); return {};
    case 'agent:job': return findJob(msg.store, msg.id, msg.publisherId, tab?.id);
    case 'agent:own': return own(msg.store, msg.id, msg.job, tab?.id);
    case 'agent:release': return tab?.id !== undefined ? release(tab.id, msg.store, msg.id) : {};
    case 'agent:file': return jobFile(msg.store, msg.id, msg.port, msg.job, msg.path);
    case 'agent:progress': return post(msg.store, msg.id, msg.port, '/progress', { job: msg.job, text: msg.text, facts: msg.facts });
    case 'agent:report': return post(msg.store, msg.id, msg.port, '/report', {
      job: msg.job, tab: msg.tab, records: msg.records, done: msg.done, browser: msg.browser, loginRequired: msg.loginRequired, item: msg.item,
    });
    case 'agent:pull': return pullPart(msg.store, msg.id, msg.port, msg.job, msg.part, msg.data, msg.last);
    case 'agent:login': return reportLogin();
    case 'agent:pushed': await recordPush(msg.store, msg.id, msg.summary); return {};
    case 'agent:seen': await browser.storage.local.set({ chromeSeenAt: Date.now() }); return {};
    // A page nudges the worker's own watch loop (it may have slept); the worker answers the CLI.
    // The one focus: a whole push is finished (filled, saved, read back, reported).
    case 'agent:finished':
      if (tab?.id !== undefined) await browser.tabs.update(tab.id, { active: true }).catch(() => {});
      if (tab?.windowId !== undefined) await browser.windows.update(tab.windowId, { focused: true }).catch(() => {});
      return {};
    case 'agent:watch': keepWatching(); return {};
    case 'agent:sleep': await new Promise((r) => setTimeout(r, Math.min(Math.max(msg.ms, 0), 30000))); return {};
    case 'agent:state': return { chromeSeen: !!(await browser.storage.local.get('chromeSeenAt')).chromeSeenAt, pairings: await pairings() };
  }
}

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((msg: AgentMessage, sender, reply) => {
    if (sender.id !== browser.runtime.id || !String(msg?.type).startsWith('agent:')) return;
    handle(msg, sender.tab).then(reply, (e: Error) => reply({ error: e.message || 'CWS Agent failed. Try again.' }));
    return true;
  });
  // 0.x kept an Extension Tower API key in this worker's IndexedDB. 1.0 never
  // talks to Extension Tower, so the key and its cached listings are deleted.
  browser.runtime.onConnect.addListener((port) => { if (port.name === 'cwsagent-job' && port.sender?.id === browser.runtime.id) jobPort(port); });
  // A job's tab closed or left the item: another tab may take the job over.
  browser.tabs.onRemoved.addListener((tabId) => { release(tabId); forgetOpened(tabId); });
  // The owner switched to a tab CWS Agent opened: it's theirs now and won't be closed.
  browser.tabs.onActivated.addListener(({ tabId }) => { forgetOpened(tabId); });
  browser.tabs.onUpdated.addListener((tabId, change) => {
    if (change.url) followTab(tabId, change.url);
    if (change.status === 'complete') keepWatching(); // a console tab opened or loaded: watch for CLI jobs
  });
  // The worker sleeps when idle; this wakes it every 30 s to resume watching while a console tab is open.
  browser.alarms.create('cwsagent-watch', { periodInMinutes: 0.5 });
  browser.alarms.onAlarm.addListener((a) => { if (a.name === 'cwsagent-watch') keepWatching(); });
  browser.runtime.onStartup.addListener(() => { keepWatching(); });
  keepWatching();
  browser.runtime.onInstalled.addListener(() => { indexedDB.deleteDatabase('cwsagent'); });
});

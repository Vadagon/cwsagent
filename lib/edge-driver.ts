// Edge Partner Center driver: the worker's commands for a Partner Center page.
// The fill itself is the existing lib/edge.ts (per-language pages, shadow roots);
// Edge has no read-back yet, so a push there fills and saves without a diff.
import { edgePage, fillAllLanguages, fillPrivacy, fillProperties, pageButtonEdge, savePage, SAVE_LABEL } from './edge';
import { selection, selectPackage } from './fields';
import { showFinished } from './finish';
import { buildPackage, videosFromMeta } from './reader';
import { waitFor } from './dom';
import type { RunContext, RunRecord } from './types';

export type EdgeCommand =
  | { cmd: 'edge:fill'; tab: 'properties' | 'privacy' | 'listing'; job: { fields?: string[]; languages?: string[] | null; save: boolean } }
  | { cmd: 'edge:focusSubmit'; problems: string[]; text?: string };

function context(): RunContext {
  const records: RunRecord[] = [];
  const push = (status: RunRecord['status']) => (text: string) => { records.push({ status, text }); };
  return { records, ok: push('ok'), fail: push('fail'), skip: push('skip'), info: push('info'), progress: () => {}, check: () => {} };
}

export async function runEdgeCommand(c: EdgeCommand): Promise<unknown> {
  if (c.cmd === 'edge:focusSubmit') {
    showFinished(c.problems.length || c.text ? null : pageButtonEdge(/^Publish$/i) ?? null, c.problems, c.text);
    return {};
  }
  const r = await (globalThis as any).chrome.runtime.sendMessage({ type: 'agent:files' }) as { files: { path: string; base64: string; type: string }[] };
  const files = r.files.map((f) => ({ path: f.path, blob: new Blob([Uint8Array.from(atob(f.base64), (ch) => ch.charCodeAt(0))], { type: f.type }) }));
  const sel = selection(c.job);
  const built = await buildPackage(files);
  const pkg = selectPackage(sel.fields.includes('videos') ? videosFromMeta(built) : built, sel.fields, sel.languages);
  await waitFor(() => document.querySelector('input, textarea, table, v6_he-button'), { timeout: 20000 });
  const ctx = context();
  const group = c.tab === 'listing' ? 'descriptions' : c.tab === 'properties' ? 'details' : 'privacy';
  if (c.tab === 'properties') await fillProperties(ctx, pkg);
  else if (c.tab === 'privacy') await fillPrivacy(ctx, pkg);
  else await fillAllLanguages(ctx, pkg, edgePage().productId!); // saves each language as a draft
  if (c.job.save && c.tab !== 'listing') await savePage(ctx, SAVE_LABEL[c.tab]);
  return ctx.records.map((rec) => ({ ...rec, group }));
}

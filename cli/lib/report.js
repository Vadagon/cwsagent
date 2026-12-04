// The push report: a summary first, then one line per language (each group's
// outcome) and every other field line: changed, unchanged or failed with why.
import { FIELDS } from './fields.js';

const MARK = { ok: '✓', fail: '✗', skip: '–', info: '·' };
const PER_LANGUAGE = ['descriptions', 'videos', 'screenshots:localized'];
const SHORT = { descriptions: 'description', videos: 'video', 'screenshots:localized': 'screenshots' };
const TAB = { listing: 'Store listing', privacy: 'Privacy', test: 'Test instructions', properties: 'Properties' };

function languageLines(records) {
  const rows = new Map();
  for (const r of records) {
    if (!r.lang) continue;
    for (const g of r.group === '*' ? PER_LANGUAGE : [r.group]) {
      if (!PER_LANGUAGE.includes(g)) continue;
      const row = rows.get(r.lang) ?? new Map();
      const cur = row.get(g);
      row.set(g, r.verify ? { ...(cur ?? r), check: r.status } : { ...r, check: cur?.check });
      rows.set(r.lang, row);
    }
  }
  return [...rows.keys()].sort().map((lang) => {
    const row = rows.get(lang);
    const cells = PER_LANGUAGE.filter((g) => row.has(g)).map((g) => {
      const r = row.get(g);
      const what = r.text.replace(new RegExp(`^${lang}: `), '').replace(new RegExp(`^${SHORT[g]}:? ?`), '') || r.status;
      return `${SHORT[g]} ${MARK[r.status]} ${what}${r.check === 'ok' ? ' (verified)' : r.check === 'fail' ? ' ✗ not kept' : ''}`;
    });
    return `  ${lang.padEnd(6)} ${cells.join(' · ')}`;
  });
}

export function printPushReport(say, { cfg, job, state, fields, languages }) {
  const all = state.reports.flatMap((r) => r.records);
  const n = (s) => all.filter((r) => r.status === s).length;
  const checked = all.filter((r) => r.verify);
  const changed = all.filter((r) => r.status === 'ok' && !r.verify && r.group && !/unchanged|nothing/i.test(r.text)).length;
  const live = state.facts;
  say('');
  say('── Summary ──────────────────────────────────────────');
  say(`Item:      ${cfg.chrome?.name ?? cfg.edge?.productId ?? job.itemId} (${job.itemId})`);
  say(`Console:   ${live?.version ? `version ${live.version} · ` : ''}${live?.languages?.length ? `${live.languages.length} languages` : 'languages unknown'}`);
  say(`Groups:    ${fields.length === FIELDS.length ? 'everything' : fields.join(', ')}${languages ? ` (${languages.join(', ')})` : ''}`);
  say(`Changed:   ${changed} · unchanged ${all.filter((r) => /unchanged/.test(r.text)).length} · failed ${n('fail')} · skipped ${n('skip')}`);
  say(`Saved:     ${job.save ? (all.some((r) => /^Save (draft|changes): .*saved/i.test(r.text)) ? 'yes' : changed ? 'no' : 'nothing to save') : 'no (--no-save)'}`);
  if (checked.length) say(`Verified:  ${checked.filter((r) => r.status === 'ok').length}/${checked.length}`);
  say('─────────────────────────────────────────────────────');
  const lines = languageLines(all);
  if (lines.length) { say('Languages:'); lines.forEach((l) => say(l)); }
  for (const rep of state.reports) {
    const other = rep.records.filter((r) => !r.lang);
    if (!other.length) continue;
    say(`${rep.tab ? (TAB[rep.tab] ?? rep.tab) : 'Console'}:`);
    for (const r of other) say(`  ${MARK[r.status] ?? '·'} ${r.text}`);
  }
  return { fails: n('fail') };
}

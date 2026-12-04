// The push report: a summary block first (item, console version, languages,
// groups, saved, verified, the rerun command), then one line per language with
// each group's outcome, then the other lines of each tab.
import { FIELDS } from './fields.js';

const MARK = { ok: '✓', fail: '✗', skip: '–', info: '·' };
const PER_LANGUAGE = ['descriptions', 'videos', 'screenshots:localized'];
const SHORT = { descriptions: 'description', videos: 'video', 'screenshots:localized': 'screenshots' };

/**
 * What's left after a run: the groups and languages whose step failed to run
 * (timeout, language switch, upload). Read-back mismatches are not here: a
 * value that was written and saved but not kept won't be fixed by a rerun.
 */
export function leftover(records) {
  // A locked form (item in review) isn't fixed by running again now.
  const fails = records.filter((r) => r.status === 'fail' && !r.verify && r.group !== 'locked');
  if (!fails.length) return null;
  const groups = new Set();
  const langs = new Set();
  let whole = false;
  for (const r of fails) {
    if (!r.group) { whole = true; continue; }
    if (r.group === '*') PER_LANGUAGE.forEach((g) => groups.add(g)); else groups.add(r.group);
    if (r.lang) langs.add(r.lang);
  }
  // A failure on a whole-tab or global group means that group again for every language it covers.
  const globalFail = fails.some((r) => r.group && r.group !== '*' && !r.lang);
  return { whole, groups: FIELDS.filter((f) => groups.has(f)), langs: globalFail ? [] : [...langs].sort() };
}

/** The one command that redoes exactly what's left. */
export function rerunCommand(metaArg, left, { save, store }) {
  if (!left) return null;
  const parts = ['npx -y cwsagent push', metaArg || 'meta'];
  if (store === 'edge') parts.push('--store edge');
  if (!save) parts.push('--no-save');
  if (!left.whole && left.groups.length) parts.push('--only', left.groups.join(','));
  if (!left.whole && left.langs.length) parts.push('--languages', left.langs.join(','));
  return parts.join(' ');
}

/** One line per language: each selected per-language group's last outcome (a retry's or read-back's wins). */
function languageLines(records) {
  const byLang = new Map();
  for (const r of records) {
    if (!r.lang) continue;
    const groups = r.group === '*' ? PER_LANGUAGE : [r.group];
    for (const g of groups) {
      if (!PER_LANGUAGE.includes(g)) continue;
      const row = byLang.get(r.lang) ?? new Map();
      const cur = row.get(g);
      // Keep the most telling outcome: a failure beats an earlier ✓; a read-back adds "verified".
      if (r.verify) row.set(g, { ...(cur ?? r), verified: r.status === 'ok', mismatch: r.status === 'fail' ? r.text : cur?.mismatch });
      else row.set(g, { ...r, verified: cur?.verified, mismatch: cur?.mismatch });
      byLang.set(r.lang, row);
    }
  }
  const out = [];
  for (const lang of [...byLang.keys()].sort()) {
    const row = byLang.get(lang);
    const cells = PER_LANGUAGE.filter((g) => row.has(g)).map((g) => {
      const r = row.get(g);
      const what = r.text.replace(/^retry: /, '').replace(new RegExp(`^${lang}: `), '').replace(new RegExp(`^${SHORT[g]}:? ?`), '') || r.status;
      const v = r.mismatch ? ` ✗ mismatch` : r.verified ? ' (verified)' : '';
      return `${SHORT[g]} ${MARK[r.status] ?? '·'} ${what}${v}`;
    });
    out.push(`  ${lang.padEnd(6)} ${cells.join(' · ')}`);
  }
  return out;
}

const SAVED = /^(Save draft|Save changes): .*\bsaved\b/i;

/** Read-back mismatches on tabs the console confirmed saved: saved but not kept. */
export function notKept(reports) {
  return reports.flatMap((rep) => (rep.records.some((r) => r.status === 'ok' && SAVED.test(r.text)) ? rep.records.filter((r) => r.verify && r.status === 'fail') : []));
}

export function printPushReport(say, { cfg, metaArg, job, state, fields, languages }) {
  const all = state.reports.flatMap((r) => r.records);
  const checked = all.filter((r) => r.verify);
  const verified = checked.filter((r) => r.status === 'ok').length;
  const fails = all.filter((r) => r.status === 'fail');
  const live = state.facts;
  const rerun = rerunCommand(metaArg, leftover(all), { save: job.save, store: job.store });
  const offered = live?.languages ?? [];
  const pushedLangs = new Set(all.filter((r) => r.lang && r.status !== 'skip').map((r) => r.lang));
  const waiting = [...new Set(all.filter((r) => r.status === 'skip' && r.lang).map((r) => r.lang))].sort();

  say('');
  say('── Summary ──────────────────────────────────────────');
  say(`Item:      ${cfg.chrome?.name ?? cfg.edge?.productId ?? job.itemId} (${job.itemId})`);
  say(`Console:   version ${live?.version ?? 'not shown on this tab'} · ${offered.length ? `${offered.length} languages${live?.live ? ' (live)' : ' (last seen)'}` : 'languages unknown'}`);
  say(`Languages: ${pushedLangs.size} pushed${waiting.length ? ` · ${waiting.length} waiting for the package: ${waiting.join(' ')}` : ''}`);
  say(`Groups:    ${fields.length === FIELDS.length ? 'everything' : fields.join(', ')}${languages ? ` (${languages.join(', ')})` : ''}`);
  say(`Saved:     ${job.save ? 'yes' : 'no (--no-save: press Save draft on each tab yourself)'}`);
  say(`Verified:  ${job.save ? `${verified}/${checked.length}${checked.length && verified === checked.length ? ' ✓' : ''}` : 'not checked (nothing saved)'}`);
  say(`Result:    ✓ ${all.filter((r) => r.status === 'ok').length} · ✗ ${fails.length} · – ${all.filter((r) => r.status === 'skip').length} skipped`);
  if (rerun) say(`Rerun:     ${rerun}`);
  const lost = notKept(state.reports);
  if (lost.length) say(`Not kept:  ${lost.length} saved field${lost.length > 1 ? 's' : ''} read back differently (see below)`);
  say('─────────────────────────────────────────────────────');

  const lines = languageLines(all);
  if (lines.length) { say('Languages:'); lines.forEach((l) => say(l)); }
  for (const rep of state.reports) {
    const other = rep.records.filter((r) => !r.lang || !PER_LANGUAGE.includes(r.group === '*' ? 'descriptions' : r.group));
    if (!other.length) continue;
    say(`${rep.tab ? ({ listing: 'Store listing', privacy: 'Privacy', test: 'Test instructions', properties: 'Properties' })[rep.tab] ?? rep.tab : 'Result'}:`);
    for (const r of other) say(`  ${MARK[r.status] ?? '·'} ${r.text}`);
  }
  return { rerun, verified, checked: checked.length, fails: fails.length, lost: lost.map((r) => r.text.replace(/^mismatch: /, '')) };
}

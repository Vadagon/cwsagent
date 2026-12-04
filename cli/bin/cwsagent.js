#!/usr/bin/env node
// cwsagent: syncs meta/ with the store listing through the CWS Agent extension.
// The CLI checks meta/, offers one job on a local bridge, prints the extension's
// progress and its report. The extension's worker does the rest: the tab, the
// diff, the fill, the save and the read-back. Guide below.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CliError, CONFIG, ignoredHint, readConfig, trackedByGit, untrackCommand, writeConfig } from '../lib/config.js';
import { collect } from '../lib/files.js';
import { FIELDS, label, resolveFields, tabsFor, untouched } from '../lib/fields.js';
import { openBrowser, profileRunning } from '../lib/browser.js';
import { startBridge } from '../lib/server.js';
import { extractTo } from '../lib/unzip.js';
import { claimCheck, localeGap, printGap, publishJson, staleness } from '../lib/checks.js';
import { pack, packHint, writeLocales } from '../lib/pack.js';
import { mapProjects, pairMap } from '../lib/map.js';
import { iconPadding, makeStoreIcon, paddingNote, PADDED, STORE_ICON } from '../lib/icon.js';
import { fillSecrets } from '../lib/secrets.js';
import { printPushReport } from '../lib/report.js';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const say = (s = '') => process.stdout.write(`${s}\n`);
// Fixed limits: how long CWS Agent may stay silent, and a whole run (seconds).
// The extension sends a heartbeat every 20 s while it works: two minutes of silence means it stopped.
const SILENCE = 120;
const RUN = 45 * 60;

const USAGE = `cwsagent ${VERSION}: sync meta/ with the store listing through the CWS Agent extension

  cwsagent pack   [meta] [--zip <release.zip>] [--store-icon] [--write-locales] [--allow-claims]
  cwsagent push   [meta] [--only <groups> | --except <groups>] [--languages <codes>] [--no-save] [--submit] [--store edge]
  cwsagent pull   [meta]
  cwsagent status [meta] [--map <extensions.json>]
  cwsagent pair   --map <extensions.json> [--from meta/cwsagent.json] [--root <folder>]

Groups: descriptions, videos, screenshots, ${FIELDS.slice(2).join(', ')}.
Guide: https://extensiontower.com/instructions/cws-agent`;

function parse(argv) {
  const out = { _: [], save: true, store: null, only: null, except: null, languages: null, zip: null, storeIcon: false, writeLocales: false, allowClaims: false, map: null, from: null, root: null };
  const list = (v) => v.split(',').map((t) => t.trim()).filter(Boolean);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[++i];
      if (v === undefined) throw new CliError(`${a} needs a value`);
      return v;
    };
    if (a === '--save') out.save = true;
    else if (a === '--no-save') out.save = false;
    else if (a === '--submit') out.submit = true;
    else if (a.startsWith('--only')) out.only = list(value());
    else if (a.startsWith('--except')) out.except = list(value());
    else if (a.startsWith('--languages')) out.languages = list(value());
    else if (a === '--store-icon') out.storeIcon = true;
    else if (a.startsWith('--store')) out.store = value();
    else if (a.startsWith('--zip')) out.zip = value();
    else if (a === '--write-locales') out.writeLocales = true;
    else if (a === '--allow-claims') out.allowClaims = true;
    else if (a.startsWith('--map')) out.map = value();
    else if (a.startsWith('--from')) out.from = value();
    else if (a.startsWith('--root')) out.root = value();
    else if (a === '-h' || a === '--help') out.help = true;
    else if (a === '-v' || a === '--version') out.version = true;
    else if (a.startsWith('-')) throw new CliError(`Unknown option ${a}\n\n${USAGE}`);
    else out._.push(a);
  }
  return out;
}

function load(metaArg) {
  const meta = resolve(metaArg ?? 'meta');
  const cfg = readConfig(meta);
  if (trackedByGit(meta)) throw new CliError(`${join(metaArg ?? 'meta', CONFIG)} is tracked by git, and it holds the pairing key. Untrack it and add it to meta/.gitignore:\n\n  ${untrackCommand(meta)}`);
  return { meta, cfg };
}

function pickStore(cfg, flag) {
  const store = flag ?? (cfg.chrome?.itemId ? 'chrome' : 'edge');
  if (store !== 'chrome' && store !== 'edge') throw new CliError('--store is chrome or edge');
  const itemId = store === 'chrome' ? cfg.chrome?.itemId : cfg.edge?.productId;
  if (!itemId) throw new CliError(`cwsagent.json has no ${store === 'chrome' ? 'chrome.itemId' : 'edge.productId'}. Copy the prompt from the CWS Agent card on that store's page.`);
  return { store, itemId };
}

const newJob = (fields) => ({ id: randomBytes(9).toString('base64url'), save: false, files: [], tabs: [], ...fields });

/**
 * Offers one job and follows it to its report. The extension's worker takes it
 * (it looks every few seconds while the browser runs); the browser is started,
 * in the background, only when nothing answers.
 */
async function runJob({ cfg, meta, job, files = [], onPull, quiet = false }) {
  const state = { reports: [], facts: null, item: null, claimed: false, answered: false, pulled: false, last: '' };
  let settle;
  const finished = new Promise((r) => { settle = r; });
  let silence;
  const heard = () => {
    clearTimeout(silence);
    silence = setTimeout(() => settle({ error: `CWS Agent stopped answering for ${SILENCE / 60} minutes${state.last ? ` (last: ${state.last})` : ''}: the browser, the extension or the console tab may have closed. Steps after that didn't run. Open the console and run the push again: it writes only what still differs.` }), SILENCE * 1000);
  };
  const bridge = await startBridge({
    key: cfg.pairingKey, job, files: new Map(files.map((f) => [f.path, f.abs])),
    onEvent(e) {
      if (e.type === 'peek' || e.type === 'poll') state.answered = true;
      else if (e.type === 'job') { state.claimed = true; heard(); }
      else if (e.type === 'progress') {
        heard();
        if (e.facts) state.facts = e.facts;
        if (e.text && e.text !== state.last && !quiet) say(`  ${e.text}`);
        state.last = e.text || state.last;
      } else if (e.type === 'pull') {
        try { say(`Saved ${onPull(e.zip)} files to ${join(meta, 'live')}`); state.pulled = true; } catch (err) { settle({ error: `Couldn't save the pulled listing: ${err.message}` }); }
      } else if (e.type === 'report') {
        heard();
        if (e.item) state.item = e.item;
        if (e.loginRequired) { settle({ error: `The console asks to sign in. Sign in to ${job.store === 'chrome' ? 'the Chrome Web Store developer console' : 'Partner Center'}, then run this again.` }); return; }
        if (e.tab || e.records.length) state.reports.push(e);
        if (e.done) settle({ done: true });
      }
    },
  });

  const timers = [setTimeout(() => settle({ error: `Stopped after ${RUN / 60} minutes${state.last ? ` (last: ${state.last})` : ''}.` }), RUN * 1000)];
  if (job.kind === 'status') {
    // Status never opens anything: no answer within a few seconds means no console tab.
    const give = (ms, more) => setTimeout(() => { if (!state.claimed) { if (more && state.answered) timers.push(give(more)); else settle({ error: 'no console tab answered' }); } }, ms);
    timers.push(give(6000, 10000));
  } else {
    const url = job.store === 'chrome' ? cfg.chrome?.consoleUrl : cfg.edge?.consoleUrl;
    timers.push(setTimeout(async () => {
      if (state.answered || state.claimed || !url) return;
      try { say(`No answer from CWS Agent: starting ${await openBrowser(cfg.browser, url)} in the background…`); } catch (e) { say(`${e.message} Open ${url} yourself.`); }
    }, profileRunning(cfg.browser) ? 40000 : 1000));
    timers.push(setTimeout(() => { if (!state.claimed) settle({ error: `CWS Agent didn't take the job. Check that it is installed and paired in ${cfg.browser?.name ?? 'the browser'}, and that the console is signed in.` }); }, 150000));
  }
  const stop = () => settle({ error: 'Stopped.' });
  process.once('SIGINT', stop);
  const outcome = await finished;
  [silence, ...timers].forEach(clearTimeout);
  process.off('SIGINT', stop);
  await bridge.close();
  if (job.kind === 'pull' && outcome.done && !state.pulled) outcome.error = 'CWS Agent finished without sending the listing.';
  return { outcome, state };
}

/** Keeps what the console said: its languages and the item's own facts. */
function remember(meta, cfg, state, extra = {}) {
  if (state.facts?.live && state.facts.languages?.length && cfg.chrome) cfg.chrome.languages = state.facts.languages;
  if (state.item?.publisherId && cfg.chrome?.itemId === state.item.itemId) {
    Object.assign(cfg.chrome, Object.fromEntries(Object.entries(state.item).filter(([k, v]) => v && ['publisherId', 'consoleUrl', 'name'].includes(k))));
  }
  Object.assign(cfg, extra);
  writeConfig(meta, cfg);
}

async function push(opts) {
  const { meta, cfg } = load(opts._[1]);
  const { store, itemId } = pickStore(cfg, opts.store);
  const fields = resolveFields(opts.only, opts.except);
  const tabs = tabsFor(store, fields);
  if (!tabs.length) throw new CliError(`Nothing to push to ${store} for ${label(fields, null)}.`);
  const languages = opts.languages ?? null;
  if (opts.submit && (!opts.save || store !== 'chrome')) throw new CliError('--submit needs a saving Chrome push (not --no-save or --store edge).');
  if (languages && !languages.length) throw new CliError('--languages needs at least one _locales code');
  if (!ignoredHint(meta)) say(`Note: add ${CONFIG} to meta/.gitignore; it holds the pairing key.`);
  const stale = staleness(meta);
  if (stale) throw new CliError(`store/publish.json is out of date (${stale}). Run this, then push again:\n\n  ${packHint(meta)}`);
  // Only the copy this push sends is checked: descriptions, and the strings drawn on images.
  const scope = { descriptions: fields.includes('descriptions'), strings: fields.some((f) => ['tiles', 'screenshots:global', 'screenshots:localized'].includes(f)) };
  const claims = scope.descriptions || scope.strings ? claimCheck(meta, { allowClaims: opts.allowClaims, scope }) : { errors: [], warnings: [] };
  for (const w of claims.warnings) say(`! ${w}`);
  if (claims.errors.length) throw new CliError(`The copy claims what the privacy answers contradict. Fix the copy or the answers, or record the owner's approval:\n${claims.errors.map((e) => `  ✗ ${e}`).join('\n')}${claims.hint ? `\n${claims.hint}` : ''}`);

  // Off Store listing, no listing files are needed (Edge Properties takes only the category).
  const sent = tabs.includes('listing') ? fields : fields.filter((f) => ['details', 'privacy', 'test'].includes(f));
  const found = collect(meta, { fields: sent, only: languages, store, languages: [] });
  if (languages) {
    const norm = (c) => { const v = String(c).replace(/-/g, '_').toLowerCase(); return v === 'iw' ? 'he' : v; };
    const known = new Set([...found.metaLanguages, ...(cfg.chrome?.languages ?? [])].map(norm));
    const bad = languages.filter((l) => !known.has(norm(l)));
    if (bad.length) found.errors.push(`Unknown language${bad.length > 1 ? 's' : ''} for --languages: ${bad.join(', ')}. meta/ has ${found.metaLanguages.sort().join(', ') || 'none'}`);
  }
  const secretCopy = fillSecrets(meta, found);
  for (const w of found.warnings) say(`! ${w}`);
  if (found.errors.length) throw new CliError(`Not pushed. Fix these in meta/ first:\n${found.errors.map((e) => `  ✗ ${e}`).join('\n')}`);
  if (store === 'chrome') printGap(localeGap(meta, cfg), say);
  say(`Pushing ${label(fields, languages)} to ${(store === 'chrome' ? cfg.chrome?.name : null) ?? itemId}${opts.save ? '' : ' (fill only, no save)'}…`);

  const job = newJob({ kind: 'push', store, itemId, tabs, save: opts.save, submit: !!opts.submit, fields, languages, files: found.files.map(({ path, size, type }) => ({ path, size, type })) });
  const { outcome, state } = await runJob({ cfg, meta, job, files: found.files })
    .finally(() => { if (secretCopy) rmSync(secretCopy, { force: true }); });
  const { fails } = printPushReport(say, { cfg, job, state, fields, languages });
  const all = state.reports.flatMap((r) => r.records);
  const n = (s) => all.filter((r) => r.status === s).length;
  const result = outcome.error ? { status: 'error', error: outcome.error } : { status: fails ? 'failed' : 'ok', fields, languages, ok: n('ok'), failed: n('fail'), skipped: n('skip'), saved: opts.save };
  remember(meta, cfg, state, { lastPush: { at: new Date().toISOString(), store, result } });
  const left = untouched(fields, languages);
  if (left) say(`Not selected, left as they are: ${left}.`);
  if (outcome.error) { say(`✗ ${outcome.error}`); process.exitCode = 1; return; }
  const submitted = state.reports.flatMap((r) => r.records).some((r) => r.status === 'ok' && /^Submitted for review/.test(r.text));
  say(submitted ? 'Submitted for review.' : 'Nothing was submitted for review.');
  if (fails) process.exitCode = 1;
}

async function pull(opts) {
  const { meta, cfg } = load(opts._[1]);
  const { itemId } = pickStore(cfg, 'chrome');
  const job = newJob({ kind: 'pull', store: 'chrome', itemId, tabs: ['listing', 'privacy', 'test'] });
  const { outcome, state } = await runJob({ cfg, meta, job, onPull: (zip) => extractTo(zip, join(meta, 'live')) });
  remember(meta, cfg, state, outcome.error ? {} : { lastPull: { at: new Date().toISOString() } });
  for (const r of state.reports.flatMap((x) => x.records)) if (r.status === 'fail') say(`✗ ${r.text}`);
  if (outcome.error) { say(`✗ ${outcome.error}`); process.exitCode = 1; return; }
  say('meta/live/ holds the console listing as it is now.');
}

async function status(opts) {
  if (opts.map) return statusMap(opts);
  const { meta, cfg } = load(opts._[1]);
  say(`Pairing: key ${cfg.pairingKey.slice(0, 9)}… · ${cfg.chrome?.itemId ? `${cfg.chrome.name ?? ''} ${cfg.chrome.itemId}`.trim() : 'no Chrome item'} · ${cfg.edge?.productId ? `Edge ${cfg.edge.productId}` : 'no edge.productId'}`);
  if (cfg.chrome?.itemId) {
    const { outcome, state } = await runJob({ cfg, meta, job: newJob({ kind: 'status', store: 'chrome', itemId: cfg.chrome.itemId }), quiet: true });
    const notes = state.reports.flatMap((r) => r.records).map((r) => r.text);
    if (state.facts?.languages?.length) {
      say(`Console: ${state.facts.languages.length} languages${state.facts.version ? ` · version ${state.facts.version}` : ''}${notes.length ? ` · ${notes.join(' · ')}` : ''}`);
      remember(meta, cfg, state);
    } else say(`Console: ${notes[0] ?? outcome.error ?? 'no answer'}; languages below are from the last push.`);
  }
  printGap(localeGap(meta, cfg), say);
  const stale = staleness(meta);
  if (stale) say(`store/publish.json is out of date (${stale}): ${packHint(meta)}`);
  const r = cfg.lastPush?.result;
  say(cfg.lastPush?.at ? `Last push: ${cfg.lastPush.at} · ${r?.status ?? ''}${r?.ok !== undefined ? ` · ✓ ${r.ok} ✗ ${r.failed} – ${r.skipped}` : ''}${r?.error ? ` · ${r.error}` : ''}` : 'Last push: never');
  if (cfg.lastPull?.at) say(`Last pull: ${cfg.lastPull.at}`);
}

function statusMap(opts) {
  const noEdge = [];
  for (const e of mapProjects(resolve(opts.map), opts.root)) {
    if (!e.project) { say(`– ${e.slug} (${e.itemId}): no project with meta/`); continue; }
    const meta = join(e.project, 'meta');
    let cfg = null;
    try { cfg = readConfig(meta); } catch { /* not paired */ }
    const gap = localeGap(meta, cfg);
    say(`${cfg ? '✓' : '–'} ${e.slug} (${e.itemId}) · ${cfg ? 'paired' : 'not paired'} · ${gap.pushed.length} languages${gap.waitPackage.length ? `, ${gap.waitPackage.length} wait for the package (${gap.waitPackage.join(' ')})` : ''}${staleness(meta) ? ' · publish.json out of date' : ''}`);
    if (!cfg?.edge?.productId) noEdge.push(e.slug);
  }
  if (noEdge.length) say(`No edge.productId: ${noEdge.join(', ')}`);
}

function packCommand(opts) {
  const meta = resolve(opts._[1] ?? 'meta');
  if (opts.writeLocales) {
    const { target, written } = writeLocales(meta);
    say(written.length ? `Added to ${target}: ${written.join(' ')}. Build and upload a new package; the store offers them after that.` : `No locale missing from ${target}.`);
  }
  if (opts.storeIcon) say(makeStoreIcon(meta, opts.zip ? resolve(opts.zip) : undefined).note);
  const problems = pack(meta, { zip: opts.zip });
  // The store shows the icon as uploaded: a padded one (the 96 + 16 px package rule) looks small.
  const packed = publishJson(meta);
  if (packed?.images?.icon) {
    const px = existsSync(join(meta, packed.images.icon)) ? iconPadding(readFileSync(join(meta, packed.images.icon))) : null;
    if (px !== null && px >= PADDED) say(`! ${paddingNote(packed.images.icon, px)}`);
  } else say(`No ${STORE_ICON}: the console's icon stays (--store-icon makes one).`);
  const claims = claimCheck(meta, { allowClaims: opts.allowClaims });
  for (const w of claims.warnings) say(`! ${w}`);
  let cfg = null;
  try { cfg = readConfig(meta); } catch { /* not paired yet */ }
  printGap(localeGap(meta, cfg), say);
  if (claims.approved.length) say(`Approved claims (meta/listing.json claimsApproved): ${claims.approved.map((p) => `“${p}”`).join(', ')}`);
  if (claims.hint) say(claims.hint);
  // The same file checks push runs (privacy answers over 1,000 characters, image sizes, missing files).
  const errors = [...new Set([...problems, ...collect(meta).errors, ...claims.errors])];
  if (errors.length) { say('Fix these before pushing:'); errors.forEach((e) => say(`  ✗ ${e}`)); process.exitCode = 1; } else say('store/publish.json is valid.');
}

function pairCommand(opts) {
  if (!opts.map) throw new CliError('pair needs --map <extensions.json>');
  for (const line of pairMap(resolve(opts.map), resolve(opts.from ?? join(opts._[1] ?? 'meta', CONFIG)), opts.root)) say(line);
}

try {
  const opts = parse(process.argv.slice(2));
  const command = opts._[0];
  if (opts.version) say(VERSION);
  else if (opts.help || !command || command === 'help') say(USAGE);
  else if (command === 'push') await push(opts);
  else if (command === 'pull') await pull(opts);
  else if (command === 'status') await status(opts);
  else if (command === 'pack') packCommand(opts);
  else if (command === 'pair') pairCommand(opts);
  else throw new CliError(`Unknown command "${command}"\n\n${USAGE}`);
} catch (e) {
  process.stderr.write(`✗ ${e instanceof CliError ? e.message : e.stack ?? e}\n`);
  process.exitCode = 1;
}

#!/usr/bin/env node
// cwsagent: pushes a meta/ listing folder into the store console that is open
// in the user's browser, through the CWS Agent extension, and pulls the live
// listing back. Guide: https://extensiontower.com/instructions/cws-agent
import { createHash, randomBytes } from 'node:crypto';
import { connect } from 'node:net';
import { join, resolve } from 'node:path';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { CliError, CONFIG, ignoredHint, readConfig, trackedByGit, untrackCommand, writeConfig } from '../lib/config.js';
import { collect } from '../lib/files.js';
import { FIELDS, label, resolveFields, tabsFor, untouched } from '../lib/fields.js';
import { openBrowser, profileRunning, profilesWith, userDataDir } from '../lib/browser.js';
import { PORTS, startBridge } from '../lib/server.js';
import { extractTo } from '../lib/unzip.js';
import { claimCheck, localeGap, printGap, staleness } from '../lib/checks.js';
import { pack, packHint, writeLocales } from '../lib/pack.js';
import { mapProjects, pairMap } from '../lib/map.js';
import { iconPadding, makeStoreIcon, paddingNote, PADDED, STORE_ICON } from '../lib/icon.js';
import { existsSync } from 'node:fs';
import { publishJson } from '../lib/checks.js';
import { printPushReport } from '../lib/report.js';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const GUIDE = 'https://extensiontower.com/instructions/cws-agent';
const TABS = { chrome: ['listing', 'privacy', 'test'], edge: ['properties', 'privacy', 'listing'] };
// How long to wait for CWS Agent (its worker watches while any console tab is open) before launching the browser.
const OPEN_WAIT_MS = 10000;
const TAB_NAMES = { listing: 'Store listing', privacy: 'Privacy', test: 'Test instructions', properties: 'Properties' };

const USAGE = `cwsagent ${VERSION}: update a store listing from meta/ through the CWS Agent extension

  cwsagent push [meta] [--only <groups> | --except <groups>] [--languages <codes>] [--no-save]
                [--tabs listing,privacy,test] [--store chrome|edge] [--no-open] [--timeout 300]
  cwsagent pull [meta] [--no-open] [--timeout 300]
  cwsagent status [meta] [--map <extensions.json>]
  cwsagent pack [meta] [--zip <release.zip>] [--write-locales] [--store-icon] [--allow-claims]
  cwsagent pair --map <extensions.json> [--from meta/cwsagent.json] [--root <folder>]

push    Fills the console from meta/, saves each tab and reads it back. --no-save only fills:
        CWS Agent fills one tab and waits for you to save and open the next.
        --timeout is how long CWS Agent may stay silent (seconds), not the whole run.
        --only / --except take field groups, comma-separated: ${['descriptions', 'videos', 'screenshots', ...FIELDS.slice(2)].join(', ')}.
        --languages limits descriptions, localized screenshots and videos to these _locales codes.
pull    Saves the live console listing into meta/live/ (listing.json, images/, languages/).
status  Shows the pairing in meta/cwsagent.json, the browser profile, and which languages
        will be pushed or wait for the package. With --map: every mapped project.
pack    Writes meta/store/publish.json from meta/ and the release ZIP (read in place), checks it
        against the schema and the copy against the privacy answers. --write-locales copies
        meta/locales/<code>/messages.json into the project's _locales for missing codes only.
        --store-icon makes a full-bleed meta/store/icon-128.png from the largest package icon.
pair    Writes meta/cwsagent.json into every project in the map from one paired cwsagent.json:
        one key covers all items of that publisher.
--allow-claims turns "no tracking"-style claims that the privacy answers contradict into warnings.

Guide: ${GUIDE}`;

// ---- Arguments ---------------------------------------------------------------------

function parse(argv) {
  const out = { _: [], maxMinutes: 30, save: true, open: true, timeout: 300, tabs: null, store: null, only: null, except: null, languages: null, zip: null, writeLocales: false, allowClaims: false, map: null, from: null, root: null };
  const list = (v) => v.split(',').map((t) => t.trim()).filter(Boolean);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[++i];
      if (v === undefined) throw new CliError(`${a} needs a value`);
      return v;
    };
    if (a === '--save') out.save = true; // the default; kept so older commands still work
    else if (a === '--no-save') out.save = false;
    else if (a === '--no-open') out.open = false;
    else if (a.startsWith('--timeout')) out.timeout = Number(value());
    else if (a.startsWith('--max-minutes')) out.maxMinutes = Number(value());
    else if (a.startsWith('--tabs')) out.tabs = list(value());
    else if (a.startsWith('--only')) out.only = list(value());
    else if (a.startsWith('--except')) out.except = list(value());
    else if (a.startsWith('--languages')) out.languages = list(value());
    else if (a.startsWith('--store')) out.store = value();
    else if (a.startsWith('--zip')) out.zip = value();
    else if (a === '--write-locales') out.writeLocales = true;
    else if (a === '--store-icon') out.storeIcon = true;
    else if (a === '--allow-claims') out.allowClaims = true;
    else if (a === '--force') out.force = true;
    else if (a.startsWith('--map')) out.map = value();
    else if (a.startsWith('--from')) out.from = value();
    else if (a.startsWith('--root')) out.root = value();
    else if (a === '-h' || a === '--help') out.help = true;
    else if (a === '-v' || a === '--version') out.version = true;
    else if (a.startsWith('-')) throw new CliError(`Unknown option ${a}\n\n${USAGE}`);
    else out._.push(a);
  }
  if (!Number.isFinite(out.timeout) || out.timeout <= 0) throw new CliError('--timeout takes a number of seconds');
  return out;
}

// ---- Shared ---------------------------------------------------------------------------

const say = (s = '') => process.stdout.write(`${s}\n`);
const mark = { ok: '✓', fail: '✗', skip: '–', info: '·' };

function load(metaArg) {
  const meta = resolve(metaArg ?? 'meta');
  const cfg = readConfig(meta);
  if (trackedByGit(meta)) {
    throw new CliError(`${join(metaArg ?? 'meta', CONFIG)} is tracked by git, and it holds the pairing key. Untrack it, add it to meta/.gitignore, then run this again:\n\n  ${untrackCommand(meta)}`);
  }
  return { meta, cfg };
}

function pickStore(cfg, flag) {
  const store = flag ?? (cfg.chrome?.itemId ? 'chrome' : 'edge');
  if (store !== 'chrome' && store !== 'edge') throw new CliError('--store is chrome or edge');
  const itemId = store === 'chrome' ? cfg.chrome?.itemId : cfg.edge?.productId;
  if (!itemId) throw new CliError(`cwsagent.json has no ${store === 'chrome' ? 'chrome.itemId' : 'edge.productId'}. Copy the prompt from the CWS Agent card on that store's page.`);
  return { store, itemId };
}

/** The console URL for a store tab, from the saved item URL. */
function tabUrl(cfg, store, tab) {
  if (store === 'edge') {
    const base = cfg.edge?.consoleUrl?.replace(/\/(packages|properties|privacy|listings|availability)(\/.*)?$/, '');
    if (!base) return null;
    return `${base}/${tab === 'listing' ? 'listings' : tab}`;
  }
  const base = cfg.chrome?.consoleUrl?.replace(/\/(edit|testcredentials|analytics|ratings|support)(\/.*)?$/, '')
    ?? (cfg.chrome?.publisherId && `https://chrome.google.com/webstore/devconsole/${cfg.chrome.publisherId}/${cfg.chrome.itemId}`);
  if (!base) return null;
  return { listing: `${base}/edit`, privacy: `${base}/edit/privacy`, test: `${base}/testcredentials` }[tab];
}

/** Fills browser.launch.profileDirectory when exactly where CWS Agent lives can be found. */
function findProfile(cfg) {
  const b = cfg.browser;
  if (!b?.extensionId || b.launch?.profileDirectory) return null;
  const found = profilesWith(userDataDir(b), b.extensionId);
  return found.length === 1 ? found[0] : null;
}

/**
 * The prompt prefills the recommended publishing folder, but the user may run
 * the browser's own folder with --apps-gallery-url instead. When CWS Agent isn't
 * in the saved folder and is in the browser's own one, use that (and say so).
 */
function fixLaunch(cfg) {
  const b = cfg.browser;
  if (!b?.extensionId || !b.launch?.userDataDir) return;
  if (profilesWith(userDataDir(b), b.extensionId).length) return;
  const own = userDataDir({ ...b, launch: { ...b.launch, userDataDir: null } });
  const found = profilesWith(own, b.extensionId);
  if (!found.length) return;
  say(`CWS Agent isn't in ${b.launch.userDataDir} but is in ${own} (${found.join(', ')}): using that.`);
  b.launch.userDataDir = null;
  if (found.length === 1) b.launch.profileDirectory = found[0];
}

function browserName(cfg) {
  const b = cfg.browser ?? {};
  return `${b.name || b.launch?.app || 'the browser'}${b.launch?.userDataDir ? ` (${b.launch.userDataDir})` : ''}`;
}

/** Runs a job through the bridge until CWS Agent reports done, or the time runs out. */
async function runJob({ cfg, meta, job, files, open, timeout, onPull, maxRun = 1800 }) {
  const fileMap = new Map(files.map((f) => [f.path, f.abs]));
  let settle;
  const finished = new Promise((r) => { settle = r; });
  let heard = () => {};
  // Any open console tab with CWS Agent checks the bridge every ~2 s; when one does,
  // the extension uses the item's tab in the background (or opens it there) and nothing is launched.
  let present = () => {};
  const answered = new Promise((r) => { present = () => r(true); });
  const state = { polled: false, otherItem: null, connected: false, lastProgress: '', files: 0, reports: [], browser: null, extensionId: null, install: null, pulled: false };

  const bridge = await startBridge({
    key: cfg.pairingKey, job, files: fileMap,
    onEvent(e) {
      if (e.type !== 'poll') heard();
      if (e.type === 'peek' || e.type === 'poll') present();
      if (e.type === 'poll') {
        state.polled = true;
        if (e.item !== job.itemId) state.otherItem = e.item;
      } else if (e.type === 'job') {
        if (!state.connected) say(`Connected to CWS Agent${e.extensionId ? ` (${e.extensionId})` : ''}.`);
        state.connected = true;
        state.install = e.install || state.install;
        state.extensionId = e.extensionId || state.extensionId;
      } else if (e.type === 'file') {
        state.files++;
      } else if (e.type === 'progress') {
        if (e.facts) {
          state.facts = e.facts;
          if (Array.isArray(e.facts.languages) && e.facts.languages.length) state.liveLanguages = e.facts.languages;
        }
        if (e.text && e.text !== state.lastProgress) { say(`  ${e.text}`); state.movedAt = Date.now(); state.stallSaid = false; }
        state.lastProgress = e.text;
      } else if (e.type === 'pull') {
        try {
          const n = onPull(e.zip);
          state.pulled = true;
          say(`Saved ${n} files to ${join(meta, 'live')}`);
        } catch (err) { settle({ error: `Couldn't save the pulled listing: ${err.message}` }); }
      } else if (e.type === 'report') {
        if (e.browser) state.browser = e.browser;
        if (e.item) state.item = e.item;
        state.extensionId = e.extensionId || state.extensionId;
        if (e.loginRequired) {
          settle({ error: `The console isn't signed in. Sign in to ${job.store === 'chrome' ? 'the Chrome Web Store developer console' : 'Partner Center'} in ${browserName(cfg)}, then run this again.` });
          return;
        }
        if (e.tab || e.records.length) {
          state.reports.push(e);
          if (job.kind === 'push') {
            const c = (s) => e.records.filter((r) => r.status === s).length;
            say(`  ${TAB_NAMES[e.tab] ?? 'Result'} done: ✓ ${c('ok')}${c('fail') ? ` · ✗ ${c('fail')}` : ''}${c('skip') ? ` · – ${c('skip')}` : ''} (details in the summary)`);
          } else printReport(e);
          if (!e.done && !job.save && job.kind === 'push') {
            const next = job.tabs[job.tabs.indexOf(e.tab) + 1];
            if (next) say(`  Press ${e.tab === 'test' ? 'Save changes' : e.tab === 'properties' || (e.tab === 'privacy' && job.store === 'edge') ? 'Save & Continue' : 'Save draft'} in the browser, then open ${TAB_NAMES[next]}. (without --no-save CWS Agent does this for you.)`);
          }
        }
        if (e.done) settle({ done: true });
      }
    },
  });

  say(`Bridge on 127.0.0.1:${bridge.port}. ${job.kind === 'pull' ? 'Pulling' : 'Pushing'} ${job.store === 'chrome' ? cfg.chrome?.name || job.itemId : cfg.edge?.name || job.itemId} (${job.tabs.map((t) => TAB_NAMES[t]).join(', ')}).`);
  const url = tabUrl(cfg, job.store, job.tabs[0]);
  fixLaunch(cfg);
  // A running browser has CWS Agent's worker, which looks at least every 30 s and opens the item
  // itself in a background tab: wait for it rather than launching anything.
  const running = profileRunning(cfg.browser);
  const inBrowser = await Promise.race([answered, new Promise((r) => setTimeout(() => r(false), running ? 40000 : OPEN_WAIT_MS))]);
  if (inBrowser) say('CWS Agent has a console tab open: it reuses it (the item’s tab, or that tab moved to the item). Nothing new is opened.');
  else if (open && url) {
    try { say(`Opening ${url} in ${await openBrowser(cfg.browser, url)} (in the background)…`); } catch (e) { say(`${e.message} Open ${url} yourself.`); }
  } else say(`Open ${url ?? 'the item in the console'} in ${browserName(cfg)}; CWS Agent picks the job up when the page loads.`);

  // The timeout counts silence, not the whole run: a 55-language push with screenshots takes minutes.
  let timer = setTimeout(() => settle({ timeout: true }), timeout * 1000);
  // A hard limit for the whole run, so a slow but chattering page can't keep it going for hours.
  const cap = setTimeout(() => settle({ error: `Stopped after ${Math.round(maxRun / 60)} minutes${state.lastProgress ? ` (last: ${state.lastProgress})` : ''}. Pass --max-minutes for a longer run.` }), maxRun * 1000);
  // No new step for a minute: say so once (a background console tab can be slowed down by Chrome).
  state.movedAt = Date.now();
  const watch = setInterval(() => {
    if (state.stallSaid || !state.connected || Date.now() - state.movedAt < 60000) return;
    state.stallSaid = true;
    say(/^Waiting for you/.test(state.lastProgress ?? '')
      ? `  ${state.lastProgress}`
      : `  No new step for a minute (last: ${state.lastProgress || 'start'}). Chrome may be slowing the background console tab; CWS Agent keeps going.`);
  }, 10000);
  heard = () => { clearTimeout(timer); timer = setTimeout(() => settle({ timeout: true }), timeout * 1000); };
  const onSignal = () => settle({ error: 'Stopped.' });
  process.once('SIGINT', onSignal);
  const outcome = await finished;
  clearTimeout(timer);
  clearTimeout(cap);
  clearInterval(watch);
  process.off('SIGINT', onSignal);
  await bridge.close();

  if (outcome.timeout) {
    if (!state.polled) {
      const found = cfg.browser?.extensionId ? profilesWith(userDataDir(cfg.browser), cfg.browser.extensionId) : null;
      const where = found && !found.length ? ` CWS Agent (${cfg.browser.extensionId}) wasn't found in ${userDataDir(cfg.browser)}.` : '';
      outcome.error = `No answer from CWS Agent within ${timeout}s.${where} Check that ${browserName(cfg)} is open on ${url ?? 'the item'}, that CWS Agent is installed in that profile, and that the console is signed in.`;
    } else if (!state.connected) {
      outcome.error = state.otherItem
        ? `CWS Agent is running, but the open console page is item ${state.otherItem}, not ${job.itemId}. Open ${url}.`
        : `CWS Agent answered but didn't take the job within ${timeout}s. Reload ${url}.`;
    } else {
      outcome.error = /^Waiting for you/.test(state.lastProgress ?? '') ? `Stopped: ${state.lastProgress} (it was waiting for you).` : `CWS Agent went quiet for ${timeout}s${state.lastProgress ? ` (last: ${state.lastProgress})` : ''}.${!job.save && job.kind === 'push' ? ' With --no-save it waits for you to save each tab and open the next; drop --no-save or use a longer --timeout.' : ''}`;
    }
  }
  if (job.kind === 'pull' && outcome.done && !state.pulled) outcome.error = 'CWS Agent finished without sending the listing.';
  return { outcome, state };
}

function printReport(e) {
  const count = (s) => e.records.filter((r) => r.status === s).length;
  const title = e.tab ? TAB_NAMES[e.tab] ?? e.tab : 'Result';
  say(`${title}: ✓ ${count('ok')}${count('fail') ? ` · ✗ ${count('fail')}` : ''}${count('skip') ? ` · – ${count('skip')} skipped` : ''}`);
  for (const r of e.records) if (r.status === 'fail' || r.status === 'skip') say(`  ${mark[r.status] ?? '·'} ${r.text}`);
}

/** Saves what the run learned: the browser facts that worked, the profile, and the result. */
function remember(meta, cfg, state, extra) {
  const b = (cfg.browser ??= {});
  if (state.browser) Object.assign(b, Object.fromEntries(Object.entries(state.browser).filter(([k, v]) => v !== undefined && v !== null && k !== 'launch')));
  if (state.install) b.installId = state.install;
  if (state.extensionId) b.extensionId = state.extensionId;
  // The languages the console offered at job start replace the ones copied with the prompt.
  if (state.facts?.live && state.facts.languages?.length && cfg.chrome) cfg.chrome.languages = state.facts.languages;
  // The console's own facts for the item (the publisher in its URL is the real one).
  if (state.item?.publisherId && cfg.chrome?.itemId === state.item.itemId) {
    if (cfg.chrome.publisherId !== state.item.publisherId) say(`publisherId: ${cfg.chrome.publisherId ?? 'none'} → ${state.item.publisherId} (from the console)`);
    Object.assign(cfg.chrome, Object.fromEntries(Object.entries(state.item).filter(([k, v]) => v && ['publisherId', 'consoleUrl', 'name'].includes(k))));
    if (Array.isArray(state.item.languages) && state.item.languages.length) cfg.chrome.languages = state.item.languages;
  }
  const profile = findProfile(cfg);
  if (profile) (b.launch ??= {}).profileDirectory = profile;
  Object.assign(cfg, extra);
  writeConfig(meta, cfg);
}

// ---- Secrets -------------------------------------------------------------------------------

/** Fills {{secret:name}} in store/publish.json from meta/secrets.json into a temporary copy. Returns its path. */
function fillSecrets(meta, found) {
  const entry = found.files.find((f) => f.path.endsWith('/store/publish.json'));
  if (!entry) return null;
  const text = readFileSync(entry.abs, 'utf8');
  if (!/\{\{secret:[\w.-]+\}\}/.test(text)) return null;
  const file = join(meta, 'secrets.json');
  if (!existsSync(file)) { found.errors.push('store/publish.json uses {{secret:…}} but meta/secrets.json is missing'); return null; }
  try { execFileSync('git', ['ls-files', '--error-unmatch', 'secrets.json'], { cwd: meta, stdio: 'ignore' }); found.errors.push('meta/secrets.json is tracked by git: run git rm --cached meta/secrets.json and add it to meta/.gitignore'); return null; } catch { /* not tracked: good */ }
  let secrets;
  try { secrets = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { found.errors.push(`meta/secrets.json isn't valid JSON: ${e.message}`); return null; }
  const missing = [];
  // JSON-escape each value: it is placed inside a JSON string.
  const filled = text.replace(/\{\{secret:([\w.-]+)\}\}/g, (m, name) => {
    if (typeof secrets[name] !== 'string') { missing.push(name); return m; }
    return JSON.stringify(secrets[name]).slice(1, -1);
  });
  if (missing.length) { found.errors.push(`meta/secrets.json has no ${missing.join(', ')}`); return null; }
  const copy = join(tmpdir(), `cwsagent-publish-${process.pid}-${Date.now()}.json`);
  writeFileSync(copy, filled, { mode: 0o600 });
  entry.abs = copy;
  entry.size = Buffer.byteLength(filled);
  return copy;
}

// ---- Saved-but-not-kept guard -------------------------------------------------------------

const job0Key = (itemId, fields, languages) => `${itemId}|${fields.join(',')}|${(languages ?? []).join(',')}`;

/** The push (item, groups, languages) and the state of meta/ it pushed (publish.json or listing.json bytes). */
function pushFingerprint(meta, key) {
  const h = createHash('sha256');
  for (const f of ['store/publish.json', 'listing.json']) {
    try { h.update(readFileSync(join(meta, f))); } catch { /* absent */ }
  }
  return { key, meta: h.digest('hex').slice(0, 16) };
}

function recordMismatch(meta, cfg, job, fp) {
  const prev = cfg.lastPush?.mismatch;
  const count = prev && prev.key === fp.key && prev.meta === fp.meta ? prev.count + 1 : 1;
  cfg.lastPush = { ...(cfg.lastPush ?? {}), mismatch: { ...fp, count, at: new Date().toISOString() } };
  writeConfig(meta, cfg);
}

function clearMismatch(meta, cfg) {
  if (!cfg.lastPush?.mismatch) return;
  delete cfg.lastPush.mismatch;
  writeConfig(meta, cfg);
}

// ---- Commands ----------------------------------------------------------------------------

async function push(opts) {
  const { meta, cfg } = load(opts._[1]);
  const { store, itemId } = pickStore(cfg, opts.store);
  const fields = resolveFields(opts.only, opts.except);
  if (opts.tabs) {
    const bad = opts.tabs.filter((t) => !TABS[store].includes(t));
    if (bad.length || !opts.tabs.length) throw new CliError(`--tabs for ${store}: ${TABS[store].join(', ')}`);
  }
  // The groups decide the tabs; --tabs narrows them further.
  const tabs = tabsFor(store, fields).filter((t) => !opts.tabs || opts.tabs.includes(t));
  if (!tabs.length) throw new CliError(`Nothing to push: ${label(fields, null)} needs ${tabsFor(store, fields).map((t) => TAB_NAMES[t]).join(', ') || 'no tab'}${opts.tabs ? `, and --tabs allows only ${opts.tabs.join(', ')}` : ''}.`);
  if (opts.languages && !opts.languages.length) throw new CliError('--languages needs at least one _locales code');
  if (!ignoredHint(meta)) say(`Note: add ${CONFIG} to ${join(opts._[1] ?? 'meta', '.gitignore')}; it holds the pairing key.`);
  const stale = staleness(meta);
  if (stale) {
    say(`Not pushed: store/publish.json is out of date (${stale}). Run this, then push again:\n\n  ${packHint(meta)}`);
    process.exitCode = 1;
    return;
  }
  // Only the copy this push sends is checked: descriptions, and the strings drawn on images.
  const scope = { descriptions: fields.includes('descriptions'), strings: fields.some((f) => ['tiles', 'screenshots:global', 'screenshots:localized'].includes(f)) };
  const claims = scope.descriptions || scope.strings ? claimCheck(meta, { allowClaims: opts.allowClaims, scope }) : { errors: [], warnings: [] };
  for (const w of claims.warnings) say(`! ${w}`);
  if (claims.errors.length) {
    say('Not pushed: the copy claims what the privacy answers contradict. Fix the copy or the answers, or record the owner\'s approval:');
    for (const e of claims.errors) say(`  ✗ ${e}`);
    if (claims.hint) say(claims.hint);
    process.exitCode = 1;
    return;
  }
  if (store === 'chrome') {
    const gap = localeGap(meta, cfg);
    say(`Languages in meta/: ${gap.pushed.length + gap.waitConsole.length + gap.waitPackage.length}${gap.waitPackage.length ? ` · waiting for the package: ${gap.waitPackage.join(' ')}` : ''}. CWS Agent reads the console's own list when it starts; the summary says which were pushed.`);
  }

  // Two read-back mismatches for the same push and unchanged meta/: a third run would only repeat them.
  const fingerprint = pushFingerprint(meta, job0Key(itemId, fields, opts.languages ?? null));
  const prev = cfg.lastPush?.mismatch;
  if (prev && prev.key === fingerprint.key && prev.meta === fingerprint.meta && prev.count >= 2 && !opts.force) {
    say(`Not pushed: this push for ${itemId} (${label(fields, opts.languages ?? null)}) was saved but not kept twice, with meta/ unchanged since. Tell the owner (likely a CWS Agent bug), or change meta/, or pass --force.`);
    process.exitCode = 2;
    return;
  }

  const listed = tabs.includes('listing');
  // Off Store listing, no listing-tab files are needed (Edge Properties takes only the category).
  const sent = listed ? fields : fields.filter((f) => ['details', 'privacy', 'test'].includes(f));
  const languages = opts.languages ?? null;
  const consoleLanguages = store === 'chrome' ? cfg.chrome?.languages ?? [] : [];
  // Which languages the console offers is decided live by CWS Agent at job start, not from a saved list.
  const found = collect(meta, { fields: sent, only: languages, store, languages: [] });
  if (languages) {
    const norm = (c) => { const v = String(c).replace(/-/g, '_').toLowerCase(); return v === 'iw' ? 'he' : v; };
    const known = new Set([...found.metaLanguages, ...consoleLanguages].map(norm));
    const bad = languages.filter((l) => !/^[A-Za-z]{2,3}([_-][A-Za-z0-9]{2,4})?$/.test(l) || !known.has(norm(l)));
    if (bad.length) found.errors.push(`Unknown language${bad.length > 1 ? 's' : ''} for --languages: ${bad.join(', ')}. meta/ has ${found.metaLanguages.sort().join(', ') || 'none'}`);
  }
  // {{secret:name}} in publish.json (test instructions with a licence key, say) comes from the
  // gitignored meta/secrets.json; the push sends a filled copy, the committed file stays as it is.
  const secretCopy = fillSecrets(meta, found);
  for (const w of found.warnings) say(`! ${w}`);
  if (found.errors.length) {
    say(`Not pushed. Fix these in ${opts._[1] ?? 'meta'}/ first:`);
    for (const e of found.errors) say(`  ✗ ${e}`);
    process.exitCode = 1;
    return;
  }
  const mb = found.files.reduce((n, f) => n + f.size, 0) / 1048576;
  say(`${found.files.length} files (${mb.toFixed(1)} MB), ${found.languages} description${found.languages === 1 ? '' : 's'}. Updating: ${label(fields, languages)}.`);
  const left = untouched(fields, languages);
  if (left) say(`Left as they are: ${left}.`);

  const job = {
    id: randomBytes(9).toString('base64url'), kind: 'push', store, itemId, tabs, save: opts.save,
    files: found.files.map(({ path, size, type }) => ({ path, size, type })), fields, languages,
  };
  const { outcome, state } = await runJob({ cfg, meta, job, files: found.files, open: opts.open, timeout: opts.timeout, maxRun: opts.maxMinutes * 60 })
    .finally(() => { if (secretCopy) rmSync(secretCopy, { force: true }); });

  const all = state.reports.flatMap((r) => r.records);
  const n = (s) => all.filter((r) => r.status === s).length;
  const result = outcome.error
    ? { status: 'error', error: outcome.error, store, tabs: state.reports.map((r) => r.tab).filter(Boolean), ok: n('ok'), failed: n('fail'), skipped: n('skip') }
    : { status: n('fail') ? 'failed' : 'ok', store, tabs: state.reports.map((r) => r.tab).filter(Boolean), fields, languages, ok: n('ok'), failed: n('fail'), skipped: n('skip'), saved: job.save };
  // Keep an earlier mismatch record: recordMismatch counts repeats from it.
  remember(meta, cfg, state, { lastPush: { at: new Date().toISOString(), result, ...(cfg.lastPush?.mismatch ? { mismatch: cfg.lastPush.mismatch } : {}) } });

  const report = printPushReport(say, { cfg, metaArg: opts._[1], job, state, fields, languages });
  if (outcome.error) { say(`✗ ${outcome.error}`); process.exitCode = 1; return; }
  say(`Nothing was submitted for review.${left ? ` Not selected, left as they are: ${left}.` : ''}`);
  if (report.lost.length) {
    // Written and saved, yet read back differently: pushing again repeats the same steps.
    say(`Saved but not kept: ${report.lost.join('; ')}. Don't re-push; tell the owner (likely a CWS Agent bug).`);
    recordMismatch(meta, cfg, job, fingerprint);
    process.exitCode = 2;
    return;
  }
  clearMismatch(meta, cfg);
  if (report.rerun) say(`Run only this, once, to finish: ${report.rerun}`);
  else if (job.save && store === 'chrome') say('Everything is saved and verified. Don\'t push again or pull to check.');
  // Done means saved and read back (with --save); without it, nothing failed.
  if (report.fails) process.exitCode = 1;
}

async function pull(opts) {
  const { meta, cfg } = load(opts._[1]);
  const { store, itemId } = pickStore(cfg, opts.store);
  if (store !== 'chrome') throw new CliError('pull reads the Chrome Web Store console only.');
  const tabs = opts.tabs ?? TABS.chrome;
  const job = { id: randomBytes(9).toString('base64url'), kind: 'pull', store, itemId, tabs, save: false, files: [] };
  const { outcome, state } = await runJob({ cfg, meta, job, files: [], open: opts.open, timeout: opts.timeout, onPull: (zip) => extractTo(zip, join(meta, 'live')) });
  remember(meta, cfg, state, outcome.error ? {} : { lastPull: { at: new Date().toISOString() } });
  if (outcome.error) { say(`✗ ${outcome.error}`); process.exitCode = 1; return; }
  say('Done. meta/live/ holds the console listing as it is now; compare it with meta/ before pushing.');
}

const portBusy = (port) => new Promise((r) => {
  const s = connect({ port, host: '127.0.0.1' });
  s.once('connect', () => { s.destroy(); r(true); });
  s.once('error', () => r(false));
  s.setTimeout(500, () => { s.destroy(); r(false); });
});

async function status(opts) {
  if (opts.map) return statusMap(opts);
  const { meta, cfg } = load(opts._[1]);
  const b = cfg.browser ?? {};
  say(`Pairing: ${join(opts._[1] ?? 'meta', CONFIG)} · key ${cfg.pairingKey.slice(0, 9)}… · paired ${cfg.pairedAt ?? 'unknown'}`);
  if (cfg.chrome?.itemId) say(`Chrome:  ${cfg.chrome.name ?? ''} ${cfg.chrome.itemId}\n         ${cfg.chrome.consoleUrl ?? '(no console URL)'}${cfg.chrome.languages?.length ? `\n         ${cfg.chrome.languages.length} languages offered` : ''}`);
  if (cfg.edge?.productId) say(`Edge:    ${cfg.edge.productId}\n         ${cfg.edge.consoleUrl ?? '(no console URL)'}`);
  say(`Browser: ${b.name ?? b.brand ?? 'unknown'} ${b.version ?? ''} on ${b.os ?? 'unknown'}${b.launch?.userDataDir ? ` · ${b.launch.userDataDir}` : ''}${b.launch?.profileDirectory ? ` · ${b.launch.profileDirectory}` : ''}`);
  if (b.extensionId) {
    const dir = userDataDir(b);
    const found = profilesWith(dir, b.extensionId);
    say(found.length ? `CWS Agent: installed in ${found.join(', ')} of ${dir}` : `CWS Agent: ${b.extensionId} not found in ${dir ?? 'the browser data folder'} (fine for a profile in another place)`);
  }
  say(`Git: ${ignoredHint(meta) ? `${CONFIG} is in .gitignore` : `add ${CONFIG} to meta/.gitignore`}`);
  const live = await liveFacts(cfg);
  if (live?.languages?.length) {
    say(`Console: ${live.languages.length} languages${live.live ? ' (live)' : ' (last seen by CWS Agent)'}${live.version ? ` · version ${live.version}` : ''}`);
    if (live.live && cfg.chrome) { cfg.chrome.languages = live.languages; writeConfig(meta, cfg); }
  } else say('Console: not open for this item; languages below are from the last push or the prompt.');
  printGap(localeGap(meta, cfg), say);
  const stale = staleness(meta);
  if (stale) say(`store/publish.json is out of date (${stale}): ${packHint(meta)}`);
  if (!cfg.edge?.productId) say('Edge: no edge.productId yet (copy the prompt on the Partner Center product to add it).');
  const busy = [];
  for (const port of PORTS) if (await portBusy(port)) busy.push(port);
  if (busy.length) say(`Bridge ports in use: ${busy.join(', ')} (a push or pull may be running)`);
  if (cfg.lastPush?.at) {
    const r = cfg.lastPush.result ?? {};
    say(`Last push: ${cfg.lastPush.at} · ${r.status ?? ''}${r.ok !== undefined ? ` · ✓ ${r.ok} ✗ ${r.failed} – ${r.skipped}` : ''}${r.error ? ` · ${r.error}` : ''}`);
  } else say('Last push: never');
  if (cfg.lastPull?.at) say(`Last pull: ${cfg.lastPull.at}`);
}

function packCommand(opts) {
  const meta = resolve(opts._[1] ?? 'meta');
  if (opts.writeLocales) {
    const { target, written } = writeLocales(meta);
    say(written.length
      ? `Added ${written.length} locale${written.length > 1 ? 's' : ''} to ${target}: ${written.join(' ')}. Build and upload a new package; the store offers them after that.`
      : `No locale missing from ${target}.`);
  }
  if (opts.storeIcon) say(makeStoreIcon(meta, opts.zip ? resolve(opts.zip) : undefined).note);
  const problems = pack(meta, { zip: opts.zip });
  // The store shows the icon as uploaded: a padded one (Chrome's 96 + 16 px packaging rule) looks small.
  const packed = publishJson(meta);
  if (packed?.images?.icon) {
    const px = existsSync(join(meta, packed.images.icon)) ? iconPadding(readFileSync(join(meta, packed.images.icon))) : null;
    if (px !== null && px >= PADDED) say(`! ${paddingNote(packed.images.icon, px)}`);
  } else say(`No store icon in meta/ (${STORE_ICON}): a push leaves the console's icon as it is. \`--store-icon\` makes a full-bleed one from the package icon.`);
  const claims = claimCheck(meta, { allowClaims: opts.allowClaims });
  for (const w of claims.warnings) say(`! ${w}`);
  let cfg = null;
  try { cfg = readConfig(meta); } catch { /* not paired yet */ }
  printGap(localeGap(meta, cfg), say);
  if (claims.approved.length) say(`Approved claims (meta/listing.json claimsApproved): ${claims.approved.map((p) => `“${p}”`).join(', ')}`);
  const errors = [...problems, ...claims.errors];
  if (claims.hint) say(claims.hint);
  if (errors.length) {
    say('Fix these before pushing:');
    for (const e of errors) say(`  ✗ ${e}`);
    process.exitCode = 1;
  } else say('store/publish.json is valid.');
}

function pairCommand(opts) {
  if (!opts.map) throw new CliError('pair needs --map <extensions.json>');
  const from = resolve(opts.from ?? join(opts._[1] ?? 'meta', CONFIG));
  for (const line of pairMap(resolve(opts.map), from, opts.root)) say(line);
}

/**
 * Asks an open console tab of the item for its languages and version (a "status"
 * job: nothing is filled, focused or opened). null when no console page answers.
 */
async function liveFacts(cfg) {
  if (!cfg.chrome?.itemId) return null;
  const job = { id: randomBytes(9).toString('base64url'), kind: 'status', store: 'chrome', itemId: cfg.chrome.itemId, tabs: [], save: false, files: [] };
  let facts = null;
  let seen = false;
  let settle;
  const done = new Promise((r) => { settle = r; });
  let bridge;
  try {
    bridge = await startBridge({
      key: cfg.pairingKey, job, files: new Map(),
      onEvent(e) {
        if (e.type === 'peek' || e.type === 'poll') seen = true;
        if (e.type === 'progress' && e.facts) facts = e.facts;
        if (e.type === 'report') settle();
      },
    });
  } catch { return null; }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await Promise.race([done, wait(4000)]);
  if (!facts && seen) await Promise.race([done, wait(8000)]);
  await bridge.close();
  return facts;
}

async function statusMap(opts) {
  const noEdge = [];
  for (const e of mapProjects(resolve(opts.map), opts.root)) {
    if (!e.project) { say(`– ${e.slug} (${e.itemId}): no project with meta/`); continue; }
    const meta = join(e.project, 'meta');
    let cfg = null;
    try { cfg = readConfig(meta); } catch { /* not paired */ }
    const gap = localeGap(meta, cfg);
    const stale = staleness(meta);
    say(`${cfg ? '✓' : '–'} ${e.slug} (${e.itemId}) · ${cfg ? `paired, publisher ${cfg.chrome?.publisherId}` : 'not paired'} · ${gap.pushed.length} languages${gap.waitPackage.length ? `, ${gap.waitPackage.length} wait for the package (${gap.waitPackage.join(' ')})` : ''}${stale ? ' · publish.json out of date' : ''}`);
    if (!cfg?.edge?.productId) noEdge.push(e.slug);
  }
  if (noEdge.length) say(`No edge.productId: ${noEdge.join(', ')}`);
}

// ---- Main ----------------------------------------------------------------------------------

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

// Checks before a push: is store/publish.json current (pack), which languages
// will be pushed and which wait for the package, and claims in the copy that
// the privacy answers contradict.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { entries } from './unzip.js';

export const STORE_LOCALES = new Set(['am', 'ar', 'bg', 'bn', 'ca', 'cs', 'da', 'de', 'el', 'en', 'en_AU', 'en_GB', 'en_US', 'es', 'es_419', 'et', 'fa', 'fi', 'fil', 'fr', 'gu', 'he', 'hi', 'hr', 'hu', 'id', 'it', 'ja', 'kn', 'ko', 'lt', 'lv', 'ml', 'mr', 'ms', 'nl', 'no', 'pl', 'pt_BR', 'pt_PT', 'ro', 'ru', 'sk', 'sl', 'sr', 'sv', 'sw', 'ta', 'te', 'th', 'tr', 'uk', 'vi', 'zh_CN', 'zh_TW']);

const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
export const publishJson = (meta) => readJson(join(meta, 'store', 'publish.json'));
const norm = (c) => { const v = String(c).replace(/-/g, '_').toLowerCase(); return v === 'iw' ? 'he' : v; };

/** "1.2.10" > "1.2.9"; plain numbers ("117") compare the same way. */
export function newer(a, b) {
  const x = String(a ?? '').split('.').map(Number), y = String(b ?? '').split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

/** The version in a release ZIP's manifest.json, or undefined. */
export function zipVersion(file) {
  try {
    const [m] = entries(readFileSync(file), (n) => n === 'manifest.json');
    return m ? JSON.parse(m.data.toString('utf8')).version : undefined;
  } catch { return undefined; }
}

function newest(dir, base, skip = /(^|\/)(\.DS_Store|node_modules)$/) {
  let best = null;
  const walk = (p) => {
    const rel = relative(base, p);
    if (skip.test(rel)) return;
    const st = statSync(p);
    if (st.isDirectory()) { for (const n of readdirSync(p)) walk(join(p, n)); return; }
    if (!best || st.mtimeMs > best.t) best = { t: st.mtimeMs, rel };
  };
  if (existsSync(dir)) walk(dir);
  return best;
}

// What `pack` reads; a change to any of them means publish.json is out of date.
const INPUTS = ['listing.json', 'descriptions', 'locales', 'screenshots', 'promo', 'edge', 'data/keywords.json', 'data/dashboard.json'];

/** Release ZIPs of this extension: the packed one's siblings (same name before the version) and meta/../release. */
function releaseZips(meta, m) {
  const out = new Set();
  const source = m.package?.source ? resolve(meta, m.package.source) : null;
  const prefix = source ? basename(source).replace(/v?[\d.]+\.zip$/i, '') : null;
  const roots = new Set([join(meta, '..', 'release')]);
  if (source) {
    out.add(source);
    // The release folder holding it: ../release/v108/x.zip → ../release.
    let dir = dirname(source);
    for (let i = 0; i < 3 && dir !== dirname(dir); i++, dir = dirname(dir)) if (/^releases?$/i.test(basename(dir))) { roots.add(dir); break; }
    roots.add(dirname(source));
  }
  if (existsSync(join(meta, 'store', 'package.zip'))) out.add(join(meta, 'store', 'package.zip'));
  const walk = (dir, depth) => {
    if (!existsSync(dir) || depth > 3) return;
    for (const n of readdirSync(dir)) {
      const p = join(dir, n);
      if (statSync(p).isDirectory()) walk(p, depth + 1);
      else if (/\.zip$/i.test(n) && (!prefix || n.startsWith(prefix))) out.add(p);
    }
  };
  for (const r of roots) walk(r, 0);
  return [...out];
}

/** Why store/publish.json is out of date, or null. Only for the publish.json layout. */
export function staleness(meta) {
  const file = join(meta, 'store', 'publish.json');
  if (!existsSync(file)) return null;
  const packed = statSync(file).mtimeMs;
  const m = publishJson(meta);
  if (!m) return null;
  for (const input of INPUTS) {
    const hit = newest(join(meta, input), meta);
    if (hit && hit.t > packed + 1000) return `meta/${hit.rel} changed after store/publish.json was written`;
  }
  if (m.package?.version) {
    for (const zip of releaseZips(meta, m)) {
      const v = zipVersion(zip);
      if (v && newer(v, m.package.version)) return `${relative(process.cwd(), zip)} is version ${v}, but store/publish.json was packed from ${m.package.version}`;
    }
  }
  return null;
}

/** Languages a push fills, and those that wait: for the package (not in _locales) or the console. */
export function localeGap(meta, cfg) {
  const offered = (cfg?.chrome?.languages ?? []).map(norm);
  const pushed = [];
  const waitPackage = [];
  const waitConsole = [];
  const m = publishJson(meta);
  const codes = m?.languages
    ? Object.entries(m.languages).map(([c, l]) => ({ c, inPackage: l?.inPackage !== false }))
    : (existsSync(join(meta, 'languages')) ? readdirSync(join(meta, 'languages')) : []).filter((c) => STORE_LOCALES.has(c)).map((c) => ({ c, inPackage: true }));
  for (const { c, inPackage } of codes) {
    if (!inPackage) waitPackage.push(c);
    else if (offered.length && !offered.includes(norm(c))) waitConsole.push(c);
    else pushed.push(c);
  }
  return { pushed: pushed.sort(), waitPackage: waitPackage.sort(), waitConsole: waitConsole.sort() };
}

export function printGap(gap, say) {
  say(`Languages pushed: ${gap.pushed.length}${gap.pushed.length ? ` (${gap.pushed.join(' ')})` : ''}`);
  if (gap.waitPackage.length) say(`Waiting for the package (in meta/, not in the uploaded _locales): ${gap.waitPackage.join(' ')}. Add them with \`cwsagent pack meta --write-locales\`, build and upload.`);
  if (gap.waitConsole.length) say(`Not offered by the console yet (upload the package that has them): ${gap.waitConsole.join(' ')}`);
}

// ---- Claims the privacy answers contradict ------------------------------------------

const COLLECTS = /\b(telemetry|analytics|error reports?|crash reports?|licen[cs]e (check|key|verification|server)|usage (stats|statistics|data))\b/gi;
const NEGATED = /\b(no|not|never|without|zero|nor)\b[^.]{0,25}$/i;
const LOCAL_CLAIMS = /\b(no tracking|no analytics|zero tracking|no telemetry|fully local|100\s?% local|100\s?% private|completely local|nothing (ever )?leaves your|never leaves your|stays (entirely |100% )?on your (device|computer)|no data (is |ever )?(collected|sent|shared))\b/gi;
const ONE_CLICK = /\b(1|one)[\s-]click\b/gi;

/** Whether the privacy answers say data is collected (store boxes, or telemetry/analytics/license checks in the answers). */
function collectsData(meta) {
  const m = publishJson(meta);
  const listing = readJson(join(meta, 'listing.json')) ?? {};
  const p = m?.privacy ?? listing.privacy ?? {};
  if (Array.isArray(p.dataCollected) && p.dataCollected.length) return `data usage: ${p.dataCollected.join(', ')}`;
  const prose = [p.singlePurpose, ...Object.values(p.permissions ?? {}), p.hostPermission, JSON.stringify(listing.privacy ?? {}), JSON.stringify(readJson(join(meta, 'data', 'dashboard.json')) ?? {})].filter(Boolean).join('\n');
  for (const hit of prose.matchAll(COLLECTS)) {
    if (!NEGATED.test(prose.slice(Math.max(0, hit.index - 40), hit.index))) return `the privacy answers mention ${hit[0]}`;
  }
  return null;
}

/** Copy files a store user reads: descriptions, and the strings drawn on screenshots and tiles. */
function copyFiles(meta, scope = { descriptions: true, strings: true }) {
  const m = publishJson(meta);
  const files = new Set();
  if (!scope.descriptions) return scope.strings ? stringFiles(meta) : [];
  for (const l of Object.values(m?.languages ?? {})) if (typeof l?.description === 'string') files.add(join(meta, l.description));
  for (const dir of ['descriptions', 'languages']) {
    const walk = (p) => { if (!existsSync(p)) return; for (const n of readdirSync(p)) { const f = join(p, n); if (statSync(f).isDirectory()) walk(f); else if (/\.txt$/.test(n)) files.add(f); } };
    walk(join(meta, dir));
  }
  if (scope.strings) for (const f of stringFiles(meta)) files.add(f);
  return [...files];
}

/** The strings drawn on screenshots and tiles. */
function stringFiles(meta) {
  const files = [];
  const walk = (p) => { if (!existsSync(p)) return; for (const n of readdirSync(p)) { const f = join(p, n); if (statSync(f).isDirectory()) walk(f); else if (/strings.*\.(json|js)$|\.json$/i.test(n) && /strings|tile/i.test(f)) files.push(f); } };
  walk(join(meta, 'visuals'));
  walk(join(meta, 'promo'));
  return files;
}

/**
 * Errors: "no tracking"-style claims while the privacy answers declare data
 * collection, each with file:line. A phrase the owner approved in
 * meta/listing.json "claimsApproved": [{ "phrase", "reason" }] is accepted (a new
 * or reworded phrase is still flagged); allowClaims turns errors into warnings.
 * Warnings: "one click".
 */
export function claimCheck(meta, { allowClaims = false, scope } = {}) {
  const errors = [];
  const warnings = [];
  const approvedUsed = new Set();
  const why = collectsData(meta);
  const listing = readJson(join(meta, 'listing.json')) ?? {};
  const approved = new Map((Array.isArray(listing.claimsApproved) ? listing.claimsApproved : [])
    .filter((a) => a && typeof a.phrase === 'string').map((a) => [a.phrase.trim().toLowerCase(), a.reason ?? '']));
  const oneClick = [];
  for (const file of copyFiles(meta, scope)) {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { continue; }
    const rel = relative(meta, file);
    const at = (i) => `${rel}:${text.slice(0, i).split('\n').length}`;
    if (why) for (const hit of text.matchAll(LOCAL_CLAIMS)) {
      const phrase = hit[0].toLowerCase();
      if (approved.has(phrase)) { approvedUsed.add(phrase); continue; }
      (allowClaims ? warnings : errors).push(`${at(hit.index)}: “${hit[0]}”, but ${why}`);
    }
    for (const hit of text.matchAll(ONE_CLICK)) oneClick.push(`${at(hit.index)} (“${hit[0]}”)`);
  }
  if (oneClick.length) warnings.push(`“One click” claims (check they're true): ${oneClick.slice(0, 8).join(', ')}${oneClick.length > 8 ? ` and ${oneClick.length - 8} more` : ''}`);
  if (errors.length > 15) errors.splice(15, errors.length - 15, `…and ${errors.length - 15} more`);
  const hint = errors.length
    ? 'If the owner confirms a phrase is true, record it once in meta/listing.json: "claimsApproved": [{ "phrase": "no tracking", "reason": "…" }]'
    : null;
  return { errors, warnings, approved: [...approvedUsed], hint };
}

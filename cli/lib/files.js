// Which files of meta/ a push sends, and whether they're fit for the store. The
// extension reads both layouts (FORMAT.md): store/publish.json and the files it
// names, or listing.json with languages/ and images/. Paths in a job are
// relative to the folder that holds meta/ ("meta/store/publish.json").
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { imageSize } from './images.js';
import { FIELDS } from './fields.js';
import { iconPadding, paddingNote, PADDED } from './icon.js';

const IMAGE_EXT = /\.(png|jpe?g)$/i;
const SIZES = {
  icon: [[128, 128]],
  smallTile: [[440, 280]],
  marquee: [[1400, 560]],
  edgeLogo: [[300, 300]],
  screenshot: [[1280, 800], [640, 400]],
};
const MAX_SHOTS = 5;
const MAX_DESCRIPTION = 16000;
const EDGE_DESCRIPTION = 10000;

const typeOf = (path) => ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.json': 'application/json' }[extname(path).toLowerCase()] ?? 'text/plain');
const sameLocale = (a, b) => {
  const n = (c) => { const v = String(c).replace(/-/g, '_').toLowerCase(); return v === 'iw' ? 'he' : v; };
  return n(a) === n(b);
};

/**
 * Collects a push's files: only those the selected field groups need, for the
 * selected languages (only: null means all). languages: the console's offered
 * _locales codes, to warn about descriptions it will skip. Returns files
 * (path, abs, size, type), errors (stop the push), warnings and every
 * language code meta/ has (to check --languages).
 */
export function collect(meta, { fields = FIELDS, only = null, store = 'chrome', languages = [] } = {}) {
  const want = (g) => fields.includes(g);
  const pick = (code) => !only || only.some((l) => sameLocale(l, code));
  const metaLanguages = new Set();
  const base = basename(meta);
  const files = [];
  const errors = [];
  const warnings = [];
  const seen = new Set();
  const add = (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const abs = join(meta, rel);
    files.push({ path: `${base}/${rel}`, abs, size: statSync(abs).size, type: typeOf(rel) });
  };
  const exists = (rel) => typeof rel === 'string' && rel && !rel.split('/').includes('..') && existsSync(join(meta, rel)) && statSync(join(meta, rel)).isFile();

  const checkImage = (rel, slot, label) => {
    if (!IMAGE_EXT.test(rel)) { errors.push(`${label}: ${rel} must be PNG or JPEG`); return; }
    const size = imageSize(readFileSync(join(meta, rel)));
    if (!size) { errors.push(`${label}: ${rel} isn't a readable PNG or JPEG`); return; }
    const ok = SIZES[slot].some(([w, h]) => size.width === w && size.height === h);
    if (slot === 'icon' && size.type === 'png') {
      const px = iconPadding(readFileSync(join(meta, rel)));
      if (px !== null && px >= PADDED) warnings.push(paddingNote(rel, px));
    }
    if (!ok) errors.push(`${label}: ${rel} is ${size.width}×${size.height}; the store takes ${SIZES[slot].map(([w, h]) => `${w}×${h}`).join(' or ')}`);
  };
  const checkText = (rel, label) => {
    const text = readFileSync(join(meta, rel), 'utf8').trim();
    if (!text) warnings.push(`${label}: ${rel} is empty and will be skipped`);
    if (text.length > MAX_DESCRIPTION) errors.push(`${label}: ${rel} has ${text.length.toLocaleString('en')} characters; the limit is 16,000`);
    else if (store === 'edge' && text.length > EDGE_DESCRIPTION) warnings.push(`${label}: ${rel} has ${text.length.toLocaleString('en')} characters; Edge takes 10,000`);
  };
  const described = [];

  if (exists('store/publish.json')) {
    let m;
    try { m = JSON.parse(readFileSync(join(meta, 'store/publish.json'), 'utf8')); } catch (e) { return { files, errors: [`store/publish.json isn't valid JSON: ${e.message}`], warnings }; }
    if (m.format !== 1) errors.push(`store/publish.json: format ${m.format ?? 'missing'}; CWS Agent reads format 1`);
    add('store/publish.json');
    const need = (rel, label) => {
      if (exists(rel)) return true;
      errors.push(`${label}: store/publish.json names ${rel}, which isn't in ${base}/`);
      return false;
    };
    // The console takes at most 1,000 characters per privacy answer: a longer one can't be saved.
    const pv = m.privacy ?? {};
    for (const [name, text] of [['single purpose', pv.singlePurpose], ['host permission justification', pv.hostPermission], ['remote code justification', pv.remoteCodeJustification],
      ...Object.entries(pv.permissions ?? {}).map(([k, v]) => [`${k} justification`, v])]) {
      if (typeof text === 'string' && text.length > 1000) errors.push(`privacy ${name}: ${text.length.toLocaleString('en')} characters; the console takes 1,000`);
    }
    const img = m.images ?? {};
    for (const [slot, group] of [['icon', 'icon'], ['edgeLogo', 'icon'], ['smallTile', 'tiles'], ['marquee', 'tiles']]) {
      if (want(group) && img[slot] && need(img[slot], slot)) { checkImage(img[slot], slot, slot); add(img[slot]); }
    }
    if (want('screenshots:global')) {
      const shots = Array.isArray(img.screenshots) ? img.screenshots : [];
      if (shots.length > MAX_SHOTS) errors.push(`Global screenshots: ${shots.length}; the store takes ${MAX_SHOTS}`);
      shots.forEach((rel, i) => { if (need(rel, `Screenshot ${i + 1}`)) { checkImage(rel, 'screenshot', `Screenshot ${i + 1}`); add(rel); } });
    }
    for (const [code, l] of Object.entries(m.languages ?? {})) {
      metaLanguages.add(code);
      if (!l || l.inPackage === false || !pick(code)) continue;
      if (want('descriptions') && l.description && need(l.description, code)) { checkText(l.description, code); add(l.description); described.push(code); }
      const shots = Array.isArray(l.screenshots) ? l.screenshots : [];
      if (want('screenshots:localized')) {
        if (shots.length > MAX_SHOTS) errors.push(`${code} screenshots: ${shots.length}; the store takes ${MAX_SHOTS}`);
        shots.forEach((rel, i) => { if (need(rel, `${code} screenshot ${i + 1}`)) { checkImage(rel, 'screenshot', `${code} screenshot ${i + 1}`); add(rel); } });
      }
    }
  } else {
    if (exists('listing.json')) {
      try { JSON.parse(readFileSync(join(meta, 'listing.json'), 'utf8')); add('listing.json'); } catch (e) { errors.push(`listing.json isn't valid JSON: ${e.message}`); }
    }
    const dir = (rel) => (existsSync(join(meta, rel)) && statSync(join(meta, rel)).isDirectory() ? readdirSync(join(meta, rel)) : []);
    const numbered = (rel) => dir(rel).filter((f) => /^\d+\.(png|jpe?g)$/i.test(f)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
    for (const code of dir('languages')) {
      if (!/^[A-Za-z0-9_-]+$/.test(code)) continue;
      metaLanguages.add(code);
      if (!pick(code)) continue;
      const desc = `languages/${code}/description.txt`;
      if (want('descriptions') && exists(desc)) { checkText(desc, code); add(desc); described.push(code); }
      const shots = numbered(`languages/${code}/screenshots`);
      if (want('screenshots:localized') && shots.length) {
        if (shots.length > MAX_SHOTS) errors.push(`${code} screenshots: ${shots.length}; the store takes ${MAX_SHOTS}`);
        for (const f of shots) { const rel = `languages/${code}/screenshots/${f}`; checkImage(rel, 'screenshot', `${code} screenshot ${f}`); add(rel); }
      }
    }
    for (const [slot, name, group] of [['icon', 'icon', 'icon'], ['smallTile', 'small-tile', 'tiles'], ['marquee', 'marquee', 'tiles']]) {
      const f = want(group) && dir('images').find((x) => new RegExp(`^${name}\\.(png|jpe?g)$`, 'i').test(x));
      if (f) { checkImage(`images/${f}`, slot, slot); add(`images/${f}`); }
    }
    if (want('screenshots:global')) {
      const shots = numbered('images/screenshots');
      if (shots.length > MAX_SHOTS) errors.push(`Global screenshots: ${shots.length}; the store takes ${MAX_SHOTS}`);
      for (const f of shots) { const rel = `images/screenshots/${f}`; checkImage(rel, 'screenshot', `Screenshot ${f}`); add(rel); }
    }
    if (!files.length && !errors.length) {
      errors.push(`Nothing to push in ${base}/: expected store/publish.json, or listing.json, languages/ and images/ (see the guide)`);
    }
  }

  if (languages.length) {
    const absent = described.filter((code) => !languages.some((l) => sameLocale(l, code)));
    if (absent.length) warnings.push(`Not offered by the console (not in the uploaded extension's _locales), so skipped: ${absent.sort().join(', ')}`);
  }
  return { files, errors, warnings, languages: described.length, metaLanguages: [...metaLanguages] };
}

// One pairing per publisher: the key a CWS Agent card copies works for every
// item of that publisher, so `cwsagent pair --map extensions.json` writes
// meta/cwsagent.json into each mapped project from one paired cwsagent.json.
// The map is read, never changed: { publisherId, extensions: [{ slug, itemId, publisherId? }] }.
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { CliError, CONFIG, trackedByGit } from './config.js';

const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

/** The Chrome item ID a project's meta/ is for, from what it already has. */
function itemOf(meta) {
  const pub = readJson(join(meta, 'store', 'publish.json'));
  const listing = readJson(join(meta, 'listing.json'));
  const paired = readJson(join(meta, CONFIG));
  return pub?.stores?.chrome?.itemId ?? listing?.itemId ?? listing?.id ?? listing?.stores?.chrome?.itemId ?? paired?.chrome?.itemId ?? null;
}

/**
 * The map's entries with the project folder (holding meta/) for each item ID.
 * root: where the projects are; by default the repository the map sits in
 * (<repo>/scripts/publishing/extensions.json → <repo>).
 */
export function mapProjects(mapFile, root) {
  const map = readJson(mapFile);
  if (!map || !Array.isArray(map.extensions)) throw new CliError(`${mapFile} has no "extensions" list.`);
  const base = resolve(root ?? join(dirname(resolve(mapFile)), '..', '..'));
  const found = new Map();
  const look = (dir, depth) => {
    if (depth > 2 || !existsSync(dir)) return;
    for (const n of readdirSync(dir)) {
      if (n.startsWith('.') || n === 'node_modules') continue;
      const p = join(dir, n);
      if (!statSync(p).isDirectory()) continue;
      if (existsSync(join(p, 'meta')) && statSync(join(p, 'meta')).isDirectory()) {
        const id = itemOf(join(p, 'meta'));
        if (id && !found.has(id)) found.set(id, p);
      } else look(p, depth + 1);
    }
  };
  look(base, 0);
  return map.extensions.map((e) => ({
    slug: e.slug, itemId: e.itemId, publisherId: e.publisherId ?? map.publisherId ?? null, project: found.get(e.itemId) ?? null,
  }));
}

function ignore(meta) {
  const file = join(meta, '.gitignore');
  const has = existsSync(file) && readFileSync(file, 'utf8').split(/\r?\n/).some((l) => l.trim().replace(/^\//, '') === CONFIG);
  if (!has) appendFileSync(file, `${existsSync(file) && !readFileSync(file, 'utf8').endsWith('\n') ? '\n' : ''}${CONFIG}\n`);
}

/** Writes each mapped project's meta/cwsagent.json from one paired config. Returns lines to print. */
export function pairMap(mapFile, source, root) {
  const src = readJson(source);
  if (!src?.pairingKey || !src.chrome?.publisherId) throw new CliError(`${source} needs a pairingKey and chrome.publisherId: copy the prompt on one of the publisher's items first and save it there.`);
  const lines = [];
  for (const e of mapProjects(mapFile, root)) {
    const label = `${e.slug} (${e.itemId})`;
    if (!e.project) { lines.push(`– ${label}: no project with meta/ for this item ID`); continue; }
    if (e.publisherId && e.publisherId !== src.chrome.publisherId) {
      lines.push(`– ${label}: publisher ${e.publisherId}, not ${src.chrome.publisherId}; copy the prompt on one of that publisher's items`);
      continue;
    }
    const meta = join(e.project, 'meta');
    const old = readJson(join(meta, CONFIG));
    const pub = readJson(join(meta, 'store', 'publish.json'));
    const publisherId = src.chrome.publisherId;
    const cfg = {
      ...src,
      chrome: {
        itemId: e.itemId,
        publisherId,
        consoleUrl: `https://chrome.google.com/webstore/devconsole/${publisherId}/${e.itemId}/edit`,
        storeUrl: `https://chromewebstore.google.com/detail/${e.itemId}`,
        name: old?.chrome?.name ?? pub?.extension ?? null,
        languages: old?.chrome?.itemId === e.itemId ? old.chrome.languages ?? [] : [],
      },
      edge: old?.edge?.productId ? old.edge : { productId: pub?.stores?.edge?.productId ?? null, consoleUrl: pub?.stores?.edge?.listingsUrl ?? null },
      lastPush: old?.chrome?.itemId === e.itemId ? old.lastPush ?? null : null,
      lastPull: old?.chrome?.itemId === e.itemId ? old.lastPull ?? null : null,
    };
    if (resolve(join(meta, CONFIG)) !== resolve(source)) writeFileSync(join(meta, CONFIG), JSON.stringify(cfg, null, 2) + '\n');
    ignore(meta);
    const tracked = trackedByGit(meta) ? ' · tracked by git: run git rm --cached on it' : '';
    lines.push(`✓ ${label}: ${relative(process.cwd(), meta)}/${CONFIG}${old && old.pairingKey !== src.pairingKey ? ' (replaced an older key)' : ''}${tracked}`);
  }
  return lines;
}


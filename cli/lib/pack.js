// `cwsagent pack`: writes meta/store/publish.json from the META.md layout
// (publish-manifest.mjs), reading the release ZIP where it is, then checks it
// against publish.schema.json and the copy against the privacy answers.
import { spawnSync } from 'node:child_process';
import { constants, copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CliError } from './config.js';
import { publishJson, STORE_LOCALES } from './checks.js';
import { publishSchema, validate } from './schema.js';

/** The project's _locales folder: next to meta/, or under public/ or src/ (WXT, Vite). */
export function localesDir(meta) {
  const root = resolve(meta, '..');
  return ['_locales', 'public/_locales', 'src/_locales', 'src/public/_locales'].map((d) => join(root, d)).find(existsSync) ?? null;
}

/**
 * Copies meta/locales/<code>/messages.json into the project's _locales for codes
 * it doesn't have yet. Never overwrites. Returns the codes written.
 */
export function writeLocales(meta) {
  const target = localesDir(meta);
  if (!target) throw new CliError(`No _locales folder next to ${relative(process.cwd(), meta) || 'meta'} (looked in _locales, public/_locales, src/_locales).`);
  const source = join(meta, 'locales');
  if (!existsSync(source)) throw new CliError('meta/locales/ is missing: nothing to copy.');
  const written = [];
  for (const code of readdirSync(source).sort()) {
    const from = join(source, code, 'messages.json');
    if (!STORE_LOCALES.has(code) || !existsSync(from) || existsSync(join(target, code))) continue;
    mkdirSync(join(target, code), { recursive: true });
    copyFileSync(from, join(target, code, 'messages.json'), constants.COPYFILE_EXCL);
    written.push(code);
  }
  return { target, written };
}

/** Runs the manifest writer and returns schema problems (empty: valid). */
export function pack(meta, { zip } = {}) {
  const script = fileURLToPath(new URL('./publish-manifest.mjs', import.meta.url));
  const args = [script, meta, '--no-copy', ...(zip ? ['--zip', resolve(zip)] : [])];
  const run = spawnSync(process.execPath, args, { stdio: 'inherit' });
  if (run.status !== 0) throw new CliError('Writing store/publish.json failed (see above).');
  const m = publishJson(meta);
  if (!m) throw new CliError('store/publish.json was not written.');
  return validate(m, publishSchema()).map((p) => `store/publish.json ${p}`);
}

export const packHint = (meta) => `cwsagent pack ${relative(process.cwd(), meta) || 'meta'} --zip <release.zip>`;

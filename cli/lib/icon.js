// The store icon. Chrome's packaging rule puts a 128 icon's art in 96×96 with 16 px of
// transparent padding (for the toolbar); the Web Store shows the uploaded image as is,
// so a padded icon looks small next to full-bleed ones. The store icon is its own file:
// meta/store/icon-128.png, full-bleed 128×128. `pack --store-icon` can make it from the
// largest package icon, cropped to its art; it never upscales.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { CliError } from './config.js';
import { alphaBox, decode, downscale, encode, padding } from './png.js';
import { entries } from './unzip.js';

export const STORE_ICON = 'store/icon-128.png';
/** Margin (px of 128) from which the store visibly shows an icon smaller than full-bleed ones. */
export const PADDED = 8;

/** Transparent margin of a PNG at 128 scale, or null when it can't be read. */
export function iconPadding(buf) {
  const img = decode(buf);
  return img ? Math.round((padding(img) * 128) / img.width) : null;
}

export const paddingNote = (rel, px) => `${rel} has ${px} px of transparent padding; the store shows it smaller than a full-bleed icon. Use a full-bleed 128×128 ${STORE_ICON}${rel === STORE_ICON ? '' : ', or run `cwsagent pack meta --store-icon`'}.`;

/** Square PNG icons: the release ZIP's manifest icons and the project's icon files. Largest first. */
function sources(meta, zipPath) {
  const out = [];
  const add = (label, buf) => {
    const img = decode(buf);
    if (img && img.width === img.height) out.push({ label, img });
  };
  if (zipPath && existsSync(zipPath)) {
    try {
      const zip = readFileSync(zipPath);
      const [man] = entries(zip, (n) => n === 'manifest.json');
      const icons = Object.values(JSON.parse(man?.data.toString('utf8') ?? '{}').icons ?? {}).map(String);
      for (const e of entries(zip, (n) => icons.includes(n) && /\.png$/i.test(n))) add(`${relative(process.cwd(), zipPath)}:${e.name}`, e.data);
    } catch { /* not readable: project files only */ }
  }
  const root = resolve(meta, '..');
  const walk = (dir, depth) => {
    if (depth > 3 || !existsSync(dir)) return;
    for (const n of readdirSync(dir)) {
      if (/^(node_modules|dist|release|releases|meta|\.[^.].*|\.output|archive)$/.test(n)) continue;
      const p = join(dir, n);
      if (statSync(p).isDirectory()) walk(p, depth + 1);
      else if (/\.png$/i.test(n) && (/icon/i.test(n) || /icons?$/i.test(dir))) add(relative(process.cwd(), p), readFileSync(p));
    }
  };
  walk(root, 0);
  return out.sort((a, b) => b.img.width - a.img.width);
}

/**
 * Writes meta/store/icon-128.png from the largest package icon, cropped to its art
 * (square, centred) and scaled down to 128. Never overwrites, never upscales.
 */
export function makeStoreIcon(meta, zipPath) {
  const target = join(meta, STORE_ICON);
  if (existsSync(target)) return { note: `${STORE_ICON} exists; left as it is.` };
  const found = sources(meta, zipPath);
  if (!found.length) throw new CliError('No square PNG icon found in the release ZIP or the project to make a store icon from.');
  for (const { label, img } of found) {
    const box = alphaBox(img);
    if (!box) continue;
    const side = Math.max(box.w, box.h);
    if (side < 128) {
      throw new CliError(`The largest icon (${label}, ${img.width}×${img.height}) has only ${side} px of art: making a 128 store icon from it would blur it. Add a larger source icon or a full-bleed 128×128 meta/${STORE_ICON}.`);
    }
    const out = downscale(img, box.x - (side - box.w) / 2, box.y - (side - box.h) / 2, side, 128);
    mkdirSync(join(meta, 'store'), { recursive: true });
    writeFileSync(target, encode(out));
    return { note: `Wrote ${STORE_ICON} from ${label} (${side} px of art scaled to 128, full-bleed).` };
  }
  throw new CliError('Every icon found is fully transparent.');
}

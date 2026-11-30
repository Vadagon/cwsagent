// Drives the developer console's own form controls: labels, roles and the
// console's upload widgets, as seen on the live console on 2026-10-19. Never
// presses Submit/Publish, never ticks the data-use certifications, never
// touches distribution. Save draft is pressed only by saveTab, for a push run
// with --save.
import { DATA_TYPES } from './reader';
import type { DataTypeKey, ListingOptions, Package, Page, PlanStep, RunContext } from './types';

const timer = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/**
 * Chrome throttles a hidden tab's timers to once a minute after a few minutes
 * (intensive throttling), which stalls a long push in a background window. While
 * the tab is hidden, waits go through the background worker, whose timers aren't
 * throttled; a message reply wakes the page at once.
 */
export const sleep = (ms: number): Promise<void> => {
  const runtime = (globalThis as any).chrome?.runtime;
  if (!document.hidden || !runtime?.id) return timer(ms);
  return runtime.sendMessage({ type: 'agent:sleep', ms }).then(() => undefined, () => timer(ms));
};

// Checks are cheap DOM reads, so poll often: every wait ends within ~50 ms of the page being ready.
export class Stopped extends Error {}

// Stop pressed during a run: every wait in progress ends at once with Stopped,
// so a long upload wait doesn't keep the run going for a minute.
let stopping = false;
export const requestStop = () => { stopping = true; };
export const clearStop = () => { stopping = false; };

export async function waitFor<T>(test: () => T, { timeout = 15000, every = 50 } = {}): Promise<T | null> {
  const end = Date.now() + timeout;
  for (;;) {
    if (stopping) throw new Stopped('Stopped');
    const v = test();
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(every);
  }
}

/** The same run, with each progress line led by a count such as "3/42 languages". */
export function withCount(ctx: RunContext, count: string): RunContext {
  const show = (t: string) => ctx.progress(`${count} · ${t}`);
  return { ...ctx, ok: (t) => { ctx.ok(t); show(t); }, info: (t) => { ctx.info(t); show(t); }, progress: show };
}

// ---- Page detection --------------------------------------------------------

export function pageKind(path = location.pathname): Page {
  const m = path.match(/\/devconsole\/[^/]+\/([a-p]{32})(\/.*)?$/);
  if (!m) return { kind: 'other' };
  const rest = m[2] || '';
  const itemId = m[1];
  if (/^\/edit\/?$|^\/edit\/listing\/?$/.test(rest)) return { kind: 'listing', itemId };
  if (/^\/edit\/privacy/.test(rest)) return { kind: 'privacy', itemId };
  if (/^\/edit\/distribution/.test(rest)) return { kind: 'distribution', itemId };
  if (/^\/testcredentials/.test(rest)) return { kind: 'test', itemId };
  const a = rest.match(/^\/analytics\/(installs|impressions|users)\/?$/);
  if (a) return { kind: a[1] as Page['kind'], itemId };
  if (/^\/ratings\/?$/.test(rest)) return { kind: 'ratings', itemId };
  if (/^\/support\/?$/.test(rest)) return { kind: 'support', itemId };
  return { kind: 'item', itemId };
}

export type TabKind = 'listing' | 'privacy' | 'test';
export type ReportKind = 'installs' | 'impressions' | 'users' | 'ratings' | 'support';

export function tabUrl(kind: TabKind | ReportKind): string | null {
  const m = location.pathname.match(/^(.*\/devconsole\/[^/]+\/[a-p]{32})/);
  if (!m) return null;
  const base = m[1];
  return {
    listing: `${base}/edit`, privacy: `${base}/edit/privacy`, test: `${base}/testcredentials`,
    installs: `${base}/analytics/installs`, impressions: `${base}/analytics/impressions`, users: `${base}/analytics/users`,
    ratings: `${base}/ratings`, support: `${base}/support`,
  }[kind];
}

export const clean = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').replace(/\*/g, '').trim();

export const itemTitle = () => clean(document.querySelector('h1')?.textContent) || null;

// ---- Finding controls by their visible label -------------------------------

export const main = (): HTMLElement => document.querySelector('main') || document.body;

export function labelOf(el: Element): string {
  const ids = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
  const text = ids.map((id) => (document.getElementById(id) as HTMLElement | null)?.innerText || '').join(' ');
  return clean(text || el.getAttribute('aria-label') || (el as HTMLInputElement).labels?.[0]?.innerText || '');
}

const visible = (el: Element) => !!((el as HTMLElement).offsetWidth || (el as HTMLElement).offsetHeight || el.getClientRects().length);

export function byLabel<T extends Element = HTMLInputElement>(selector: string, match: string | RegExp): T | null {
  // The console can label a field with the same text several times over
  // ("storage justification storage justification …"): that still matches.
  const exact = (l: string) => {
    const label = l.toLowerCase(), want = match.toString().toLowerCase();
    return label === want || (!!want && label.split(want).every((rest) => !rest.trim()));
  };
  const test = typeof match === 'string' ? exact : (l: string) => match.test(l);
  return ([...main().querySelectorAll(selector)].find((el) => visible(el) && test(labelOf(el))) as T) || null;
}

export function allByLabel<T extends Element = HTMLTextAreaElement>(selector: string, match: RegExp): T[] {
  return [...main().querySelectorAll(selector)].filter((el) => visible(el) && match.test(labelOf(el))) as T[];
}

// ---- Setting values the way a user would, then reading them back ----------

type TextField = HTMLInputElement | HTMLTextAreaElement;

function setText(el: TextField, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  el.focus();
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.blur();
}

/** Writes a text field and reports whether the page kept the exact value. */
async function writeText(ctx: RunContext, find: () => TextField | null, value: string, name: string) {
  const el = find();
  if (!el) return ctx.fail(`${name}: field not found`, value);
  if (el.value === value) return ctx.ok(`${name} (unchanged)`); // nothing to type: saves a round of events
  setText(el, value);
  await sleep(40);
  if (find()?.value === value) ctx.ok(name);
  else ctx.fail(`${name}: the page didn't keep the value`, value);
}

async function selectOption(listLabel: string, predicate: (li: HTMLElement) => boolean): Promise<HTMLElement | null> {
  const list = document.querySelector(`ul[role="listbox"][aria-label="${listLabel}"]`);
  if (!list) return null;
  // Group headers (e.g. the "Productivity" category group) are disabled options.
  const option = [...list.querySelectorAll<HTMLElement>('li[role="option"]:not([aria-disabled="true"])')].find(predicate);
  if (!option) return null;
  const combo = byLabel<HTMLElement>('[role="combobox"]', new RegExp(`^${listLabel}\\b`, 'i'));
  const want = clean(option.innerText).toLowerCase();
  const shown = () => !!combo && clean(combo.innerText).toLowerCase().includes(want);
  if (shown()) return option;
  combo?.click();
  // Wait for the menu to open (the option gets a size), not a fixed delay.
  await waitFor(() => option.getClientRects().length > 0, { timeout: 600, every: 25 });
  option.click();
  if (!combo) { await sleep(150); return option; }
  return (await waitFor(shown, { timeout: 1500, every: 25 })) ? option : null;
}

const optionLabels = (listLabel: string) => [...document.querySelectorAll<HTMLElement>(
  `ul[role="listbox"][aria-label="${listLabel}"] li[role="option"]:not([aria-disabled="true"])`)]
  .map((li) => clean(li.innerText)).filter((t) => t && !/^select/i.test(t));

export function selectValue(comboLabel: string): string | null {
  const combo = byLabel<HTMLElement>('[role="combobox"]', new RegExp(`^${comboLabel}\\b`, 'i'));
  return combo ? clean(combo.innerText).replace(new RegExp(`^${comboLabel}\\s*`, 'i'), '') : null;
}

// ---- Image uploads ---------------------------------------------------------

type UploadType = 'icon' | 'screenshot' | 'smallTile' | 'marquee';
// The console draws these as <div role="button">, older versions as <button>.
const REMOVE_IMAGE = 'button[aria-label^="Remove image"], [role="button"][aria-label^="Remove image"]';

/** Google's jsaction controls listen for mousedown/mouseup as well as click. */
function press(el: HTMLElement) {
  for (const type of ['mousedown', 'mouseup']) el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
  el.click();
}
const UPLOAD: Record<UploadType, string> = { icon: '5', screenshot: '4', smallTile: '1', marquee: '3' };

export function uploadBox(type: UploadType, global?: boolean): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>(`[data-image-upload-type="${UPLOAD[type]}"]`)].find((el) =>
    type !== 'screenshot' ? true : (el.getAttribute('data-is-global') === 'true') === global) || null;
}

/** Smallest ancestor of the upload box that also holds its remove buttons. */
function uploadScope(box: HTMLElement): HTMLElement {
  let scope = box;
  for (let i = 0; i < 6 && scope.parentElement; i++) {
    const parent = scope.parentElement;
    if (parent.querySelectorAll('[data-image-upload-type]').length > 1) break;
    scope = parent;
    if (scope.querySelector(REMOVE_IMAGE)) break;
  }
  return scope;
}

export const imageCount = (box: HTMLElement) => uploadScope(box).querySelectorAll('[data-image-key]').length
  || box.querySelectorAll('img').length;

export function boxImages(box: HTMLElement | null): HTMLImageElement[] {
  if (!box) return [];
  const keyed = uploadScope(box).querySelectorAll<HTMLImageElement>('[data-image-key] img');
  return [...(keyed.length ? keyed : box.querySelectorAll<HTMLImageElement>('img'))];
}

function pngColorType(bytes: Uint8Array): number | null {
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  return isPng ? bytes[25] ?? null : null;
}

/**
 * The store rejects screenshots and promo tiles that are PNGs with alpha:
 * re-encode those as JPEG. The icon keeps its PNG and transparency.
 */
async function prepareImage(blob: Blob, name: string, keepAlpha = false) {
  const colorType = pngColorType(new Uint8Array(await blob.slice(0, 32).arrayBuffer()));
  const bitmap = await createImageBitmap(blob);
  const { width, height } = bitmap;
  if (keepAlpha || (colorType !== 4 && colorType !== 6)) {
    bitmap.close();
    return { file: new File([blob], name, { type: colorType !== null ? 'image/png' : 'image/jpeg' }), width, height, converted: false };
  }
  const canvas = new OffscreenCanvas(width, height);
  const ctx2d = canvas.getContext('2d')!;
  ctx2d.fillStyle = '#fff';
  ctx2d.fillRect(0, 0, width, height);
  ctx2d.drawImage(bitmap, 0, 0);
  bitmap.close();
  const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
  return { file: new File([jpeg], name.replace(/\.png$/i, '.jpg'), { type: 'image/jpeg' }), width, height, converted: true };
}

const SIZES: Record<UploadType, [number, number][]> = {
  icon: [[128, 128]],
  screenshot: [[1280, 800], [640, 400]],
  smallTile: [[440, 280]],
  marquee: [[1400, 560]],
};

function sizeWarning(type: UploadType, width: number, height: number) {
  const ok = SIZES[type].some(([w, h]) => w === width && h === height);
  return ok ? null : `${width}×${height}, expected ${SIZES[type].map(([w, h]) => `${w}×${h}`).join(' or ')}`;
}

function uploadError(scope: HTMLElement) {
  const m = clean(scope.innerText).match(/(Image (?:must|should|is)[^.]*\.|[^.]*(?:error|failed|invalid)[^.]*\.)/i);
  return m ? m[0] : null;
}

async function uploadImage(ctx: RunContext, box: HTMLElement, blob: Blob, name: string, type: UploadType) {
  const input = box.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error('upload control not found');
  const img = await prepareImage(blob, name, type === 'icon');
  const warn = sizeWarning(type, img.width, img.height);
  if (warn) ctx.info(`⚠︎ ${name}: ${warn}`);
  if (img.converted) ctx.info(`${name} has transparency: uploading it as JPEG`);

  const before = imageCount(box);
  const srcs = () => [...box.querySelectorAll('img')].map((i) => i.src).join('|');
  const srcBefore = srcs();
  const dt = new DataTransfer();
  dt.items.add(img.file);
  input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));

  const done = await waitFor(() => (type === 'screenshot' ? imageCount(box) > before : srcs() !== srcBefore), { timeout: 60000, every: 300 });
  if (!done) throw new Error(uploadError(uploadScope(box)) || 'upload did not finish within 60 s');
}

async function confirmDialogIfAny() {
  const dialog = await waitFor(() => [...document.querySelectorAll<HTMLElement>('[role="dialog"],[role="alertdialog"]')]
    .find((d) => visible(d) && /remove|delete/i.test(d.innerText)), { timeout: 700 });
  const btn = dialog && [...dialog.querySelectorAll<HTMLElement>('button, [role="button"]')].find((b) => /^(remove|delete|ok|confirm|yes)$/i.test(clean(b.innerText)));
  if (btn) press(btn);
}

async function clearScreenshots(box: HTMLElement) {
  const scope = uploadScope(box);
  for (let guard = 0; guard < 10; guard++) {
    const btn = scope.querySelector<HTMLElement>(REMOVE_IMAGE);
    if (!btn) return;
    const before = imageCount(box);
    let removed = false;
    // The console sometimes ignores the first press (seen once in 55 languages): press again once.
    for (let attempt = 0; attempt < 2 && !removed; attempt++) {
      const now = attempt ? scope.querySelector<HTMLElement>(REMOVE_IMAGE) : btn;
      if (!now) { removed = imageCount(box) < before; break; }
      press(now);
      await confirmDialogIfAny();
      removed = !!(await waitFor(() => imageCount(box) < before, { timeout: attempt ? 8000 : 5000 }));
    }
    if (!removed) throw new Error('could not remove an existing screenshot');
  }
}

async function replaceScreenshots(ctx: RunContext, box: HTMLElement, paths: string[], blobs: Record<string, Blob>, label: string) {
  await clearScreenshots(box);
  for (const path of paths) {
    ctx.check();
    const blob = blobs[path];
    if (!blob) { ctx.fail(`${label}: ${path} missing from the package`); continue; }
    await uploadImage(ctx, box, blob, path.split('/').pop()!, 'screenshot');
    await sleep(300);
  }
  const count = imageCount(box);
  if (count === paths.length) ctx.ok(`${label}: ${count} screenshots`);
  else ctx.fail(`${label}: ${count} of ${paths.length} screenshots on the page`);
}

// ---- Languages ---------------------------------------------------------------

/** Console language value (pt-BR, iw) ↔ Chrome _locales code (pt_BR, he). */
export const normLocale = (code: string) => {
  const c = String(code).replace(/_/g, '-').toLowerCase();
  return c === 'he' ? 'iw' : c;
};
export const toLocalesCode = (value: string) => (value === 'iw' ? 'he' : String(value).replace(/-/g, '_'));

export function languageOptions(): string[] {
  const list = document.querySelector('ul[role="listbox"][aria-label="Language"]');
  return list ? [...list.querySelectorAll('li[role="option"]')].map((li) => li.getAttribute('data-value')).filter((v): v is string => !!v) : [];
}

export function currentLanguage(): string | null {
  const combo = byLabel<HTMLElement>('[role="combobox"]', /^Language/);
  const m = combo && clean(combo.innerText).match(/[–-]\s*([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,4})?)\b/);
  return m?.[1] ?? null;
}

// The picker's value and its label can differ: Hebrew is value "iw", label "Hebrew – he".
const isCurrent = (value: string) => normLocale(currentLanguage() ?? '') === normLocale(value);

export async function switchLanguage(value: string): Promise<boolean> {
  if (isCurrent(value)) return true;
  // The localized fields re-render after the switch: wait until they change and
  // then hold still, instead of a fixed pause (keeps a language near one second).
  const snapshot = () => {
    const d = byLabel<HTMLTextAreaElement>('textarea', /^Description/);
    const v = byLabel<HTMLInputElement>('input', /^Localized promo video/);
    return { d, text: `${d?.value ?? ''}\u0000${v?.value ?? ''}` };
  };
  const before = snapshot();
  const option = await selectOption('Language', (li) => li.getAttribute('data-value') === value);
  if (!option) return false;
  const ok = await waitFor(() => isCurrent(value), { timeout: 8000, every: 30 });
  if (!ok) return false;
  await waitFor(() => { const now = snapshot(); return now.d !== before.d || now.text !== before.text; }, { timeout: 500, every: 25 });
  let last = snapshot().text;
  await sleep(60);
  await waitFor(() => { const now = snapshot().text; const still = now === last; last = now; return still; }, { timeout: 600, every: 60 });
  return true;
}

/** Whether a language is in the push's --languages (all when none were given). */
const inLanguages = (opts: ListingOptions, code: string) => !opts.languages || opts.languages.some((l) => normLocale(l) === normLocale(code));

const languageValue = (code: string) => languageOptions().find((v) => normLocale(v) === normLocale(code)) || null;

// ---- Plans: what a fill will do, used to ask before replacing anything ----------

const CATEGORY_NORM = (s: string) => String(s).toLowerCase().replace(/^category_(extensions_)?/, '').replace(/&/g, 'and').replace(/[^a-z]/g, '');

export function planListing(pkg: Package, opts: ListingOptions): PlanStep[] {
  const steps: PlanStep[] = [];
  const d = pkg.details;
  if (opts.details) {
    if (d.category) steps.push({ text: `Category → ${d.category}` });
    if (d.officialUrl) steps.push({ text: `Official URL → ${d.officialUrl}` });
    if (d.homepageUrl !== undefined) steps.push({ text: `Homepage URL → ${d.homepageUrl}` });
    if (d.supportUrl !== undefined) steps.push({ text: `Support URL → ${d.supportUrl}` });
    if (d.matureContent !== undefined) steps.push({ text: `Mature content → ${d.matureContent ? 'on' : 'off'}` });
  }
  if (opts.videos && d.promoVideo !== undefined) steps.push({ text: d.promoVideo ? 'Global promo video' : 'Global promo video: clear' });
  for (const [k, t, on] of [['icon', 'Store icon', opts.icon], ['smallTile', 'Small promo tile', opts.tiles], ['marquee', 'Marquee promo tile', opts.tiles]] as const) {
    if (on && pkg.images[k]) steps.push({ text: `${t}: replace` });
  }
  if (opts.globalScreenshots && pkg.images.screenshots.length) {
    const box = uploadBox('screenshot', true);
    const now = box ? imageCount(box) : 0;
    steps.push({ text: `Global screenshots: remove ${now}, upload ${pkg.images.screenshots.length}`, destructive: now > 0 });
  }
  const available = languageOptions();
  const langs = Object.entries(pkg.languages).filter(([c]) => inLanguages(opts, c));
  const texts = langs.filter(([, l]) => (opts.descriptions && l.description) || (opts.videos && l.promoVideo !== undefined));
  const shots = langs.filter(([, l]) => opts.localizedImages && l.screenshots?.length);
  const missing = new Set<string>();
  for (const [code] of [...texts, ...shots]) {
    if (!available.some((v) => normLocale(v) === normLocale(code))) missing.add(code);
  }
  if (texts.length) steps.push({ text: `Descriptions: ${texts.filter(([c]) => !missing.has(c)).map(([c]) => c).join(', ')}` });
  const shotLangs = shots.filter(([c]) => !missing.has(c)).map(([c]) => c);
  if (shotLangs.length) steps.push({ text: `Localized screenshots (existing ones removed): ${shotLangs.join(', ')}`, destructive: true });
  if (missing.size) steps.push({ text: `Not in this item's languages, skipped: ${[...missing].join(', ')}`, warn: true });
  return steps;
}

export function planPrivacy(pkg: Package): PlanStep[] {
  const p = pkg.privacy;
  const steps: PlanStep[] = [];
  if (p.singlePurpose) steps.push({ text: 'Single purpose' });
  const perms = Object.keys(p.permissions ?? {});
  if (perms.length) steps.push({ text: `Justifications: ${perms.join(', ')}` });
  if (p.hostPermission) steps.push({ text: 'Host permission justification' });
  if (p.remoteCode !== undefined) steps.push({ text: `Remote code → ${p.remoteCode ? 'yes' : 'no'}` });
  if (p.dataCollected) steps.push({ text: `Data collected → ${p.dataCollected.length ? p.dataCollected.map((k) => DATA_TYPES[k]).join(', ') : 'none'}` });
  if (p.privacyPolicyUrl) steps.push({ text: `Privacy policy URL → ${p.privacyPolicyUrl}` });
  steps.push({ text: 'The three certifications are highlighted for you to tick', warn: true });
  return steps;
}

export function planTest(pkg: Package): PlanStep[] {
  const labels = { username: 'Username', password: 'Password', instructions: 'Additional instructions' } as const;
  return (Object.keys(labels) as (keyof typeof labels)[]).filter((k) => pkg.test?.[k] !== undefined).map((k) => ({ text: labels[k] }));
}

/** Package languages with a description that this item's uploaded extension doesn't offer. */
export function absentLanguages(pkg: Package): string[] {
  const available = languageOptions().map(normLocale);
  if (!available.length) return [];
  return Object.entries(pkg.languages).filter(([c, l]) => l.description && !available.includes(normLocale(c))).map(([c]) => c).sort();
}

/** Number of languages in the package that this item can show. */
export function readyLanguageCount(pkg: Package): number {
  const available = languageOptions().map(normLocale);
  return Object.entries(pkg.languages).filter(([c, l]) => l.description && (!available.length || available.includes(normLocale(c)))).length;
}

// ---- Fill: Store listing ----------------------------------------------------

async function fillDetails(ctx: RunContext, pkg: Package, opts: ListingOptions) {
  const d = { ...pkg.details };
  if (!opts.details) for (const k of ['category', 'officialUrl', 'homepageUrl', 'supportUrl', 'matureContent'] as const) delete d[k];
  if (!opts.videos) delete d.promoVideo;
  if (d.category) {
    const want = CATEGORY_NORM(d.category);
    const ok = await selectOption('Category', (li) =>
      CATEGORY_NORM(li.getAttribute('data-value') || '') === want || CATEGORY_NORM(li.innerText) === want);
    if (ok) ctx.ok(`Category → ${clean(ok.innerText)}`);
    else ctx.fail(`Category "${d.category}" can't be selected. Choose one of: ${optionLabels('Category').join(', ')}`);
  }
  if (d.officialUrl) {
    const norm = (s: string) => String(s).replace(/^https?:\/\//, '').replace(/\/$/, '').toLowerCase();
    const ok = await selectOption('Official URL', (li) => norm(clean(li.innerText)) === norm(d.officialUrl!));
    if (ok) ctx.ok(`Official URL → ${clean(ok.innerText)}`);
    else ctx.fail(`Official URL "${d.officialUrl}" is not one of your verified sites`);
  }
  const fields = [['homepageUrl', /^Homepage URL/, 'Homepage URL'], ['supportUrl', /^Support URL/, 'Support URL'], ['promoVideo', /^Global promo video/, 'Global promo video']] as const;
  for (const [key, label, name] of fields) {
    ctx.check();
    if (d[key] === undefined) continue;
    const value = String(d[key]);
    if (!value && !byLabel<HTMLInputElement>('input', label)?.value) continue; // already empty
    await writeText(ctx, () => byLabel('input', label), value, value ? name : `${name} cleared`);
  }
  if (d.matureContent !== undefined) {
    const sw = byLabel<HTMLElement>('[role="switch"]', /^Mature content/);
    if (!sw) ctx.fail('Mature content switch not found');
    else {
      if ((sw.getAttribute('aria-checked') === 'true') !== d.matureContent) sw.click();
      await sleep(100);
      if ((sw.getAttribute('aria-checked') === 'true') === d.matureContent) ctx.ok(`Mature content → ${d.matureContent ? 'on' : 'off'}`);
      else ctx.fail('Mature content switch did not change');
    }
  }
}

async function fillGlobalImages(ctx: RunContext, pkg: Package, opts: ListingOptions) {
  const { images, blobs } = pkg;
  for (const [type, title, on] of [['icon', 'Store icon', opts.icon], ['smallTile', 'Small promo tile', opts.tiles], ['marquee', 'Marquee promo tile', opts.tiles]] as const) {
    const path = images[type];
    if (!path || !on) continue;
    ctx.check();
    const box = uploadBox(type);
    if (!box) { ctx.fail(`${title}: upload not found`); continue; }
    const blob = blobs[path];
    if (!blob) { ctx.fail(`${title}: ${path} missing from the package`); continue; }
    try { await uploadImage(ctx, box, blob, path.split('/').pop()!, type); ctx.ok(`${title} uploaded`); } catch (e) { ctx.fail(`${title}: ${(e as Error).message}`); }
  }
  if (opts.globalScreenshots && images.screenshots.length) {
    ctx.check();
    const box = uploadBox('screenshot', true);
    if (!box) ctx.fail('Global screenshots: upload not found');
    else {
      try { await replaceScreenshots(ctx, box, images.screenshots, blobs, 'Global'); } catch (e) {
        if (e instanceof Stopped) throw e;
        ctx.fail(`Global screenshots: ${(e as Error).message}`);
      }
    }
  }
}

async function fillLanguage(ctx: RunContext, pkg: Package, code: string, data: Package['languages'][string]) {
  if (data.description !== undefined) {
    if (data.description.length > 16000) ctx.fail(`${code}: description is ${data.description.length} chars (max 16,000)`, data.description);
    else await writeText(ctx, () => byLabel('textarea', /^Description/), data.description, `${code}: description`);
  }
  if (data.promoVideo !== undefined && (data.promoVideo || byLabel<HTMLInputElement>('input', /^Localized promo video/)?.value)) {
    await writeText(ctx, () => byLabel('input', /^Localized promo video/), data.promoVideo, `${code}: promo video${data.promoVideo ? '' : ' cleared'}`);
  }
  if (data.screenshots?.length) {
    ctx.check();
    const box = uploadBox('screenshot', false);
    if (!box) ctx.fail(`${code}: localized screenshots upload not found`);
    else {
      try { await replaceScreenshots(ctx, box, data.screenshots, pkg.blobs, code); } catch (e) {
        if (e instanceof Stopped) throw e;
        ctx.fail(`${code} screenshots: ${(e as Error).message}`);
      }
    }
  }
}

export async function fillListing(ctx: RunContext, pkg: Package, opts: ListingOptions) {
  const start = currentLanguage();
  try {
    if (opts.details || opts.videos) await fillDetails(ctx, pkg, opts);
    if (opts.icon || opts.tiles || opts.globalScreenshots) await fillGlobalImages(ctx, pkg, opts);

    const codes = Object.keys(pkg.languages).filter((c) => inLanguages(opts, c))
      .sort((a, b) => (a === 'en' ? -1 : b === 'en' ? 1 : a.localeCompare(b)));
    const work = codes.map((code) => {
      const data = { ...pkg.languages[code] };
      if (!opts.descriptions) delete data.description;
      if (!opts.videos) delete data.promoVideo;
      if (!opts.localizedImages) delete data.screenshots;
      return { code, data };
    }).filter(({ data }) => data.description !== undefined || data.promoVideo !== undefined || data.screenshots?.length);
    const todo = work.filter(({ code }) => languageValue(code));
    for (const { code } of work) if (!languageValue(code)) ctx.skip(`${code}: not one of this item's languages`);
    for (const [i, { code, data }] of todo.entries()) {
      ctx.check();
      const lctx = withCount(ctx, `${i + 1}/${todo.length} languages`);
      lctx.info(`Language: ${code}`);
      if (!(await switchLanguage(languageValue(code)!))) { ctx.fail(`${code}: could not switch language`, data.description); continue; }
      await fillLanguage(lctx, pkg, code, data);
    }
  } finally {
    if (start) await switchLanguage(start);
  }
}

// ---- Fill: Privacy -----------------------------------------------------------

export const certificationBoxes = () =>
  [...main().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].filter((b) => /^I do not (sell|use)/.test(labelOf(b)));

export async function fillPrivacy(ctx: RunContext, pkg: Package) {
  const p = pkg.privacy;
  const text = (label: string | RegExp, value: string, name: string) =>
    writeText(ctx, () => byLabel<TextField>('textarea, input', label), value, name);

  if (p.singlePurpose) await text(/^Single purpose description/, p.singlePurpose, 'Single purpose');
  for (const [perm, why] of Object.entries(p.permissions ?? {})) {
    ctx.check();
    if (byLabel('textarea', `${perm} justification`)) await text(`${perm} justification`, why, `${perm} justification`);
    else ctx.skip(`${perm}: the uploaded package doesn't request it`);
  }
  if (p.hostPermission) {
    if (byLabel('textarea', /^Host permission justification/)) await text(/^Host permission justification/, p.hostPermission, 'Host permission justification');
    else ctx.skip('Host permission: the uploaded package requests none');
  }

  if (p.remoteCode !== undefined) {
    const radio = byLabel('input[type="radio"]', p.remoteCode ? /^Yes, I am using remote code/ : /^No, I am not using remote code/);
    // Some items' Privacy has no remote-code question at all (seen on an MV3 item, 30 Nov 2026).
    if (!radio) {
      if (/remote code/i.test(main().innerText)) ctx.fail('Remote code options not found');
      else ctx.skip('Remote code: this item’s Privacy tab doesn’t ask');
    }
    else {
      if (!radio.checked) radio.click();
      await sleep(200);
      if (radio.checked) ctx.ok(`Remote code → ${p.remoteCode ? 'yes' : 'no'}`); else ctx.fail('Remote code choice did not change');
    }
    if (p.remoteCode && p.remoteCodeJustification) await text(/^Justification$/, p.remoteCodeJustification, 'Remote code justification');
  }

  if (p.dataCollected) {
    const want = new Set<DataTypeKey>(p.dataCollected);
    let wrong = 0;
    for (const [key, label] of Object.entries(DATA_TYPES) as [DataTypeKey, string][]) {
      const box = byLabel('input[type="checkbox"]', label);
      if (!box) { wrong++; continue; }
      if (box.checked !== want.has(key)) box.click();
      if (box.checked !== want.has(key)) wrong++;
    }
    if (wrong) ctx.fail(`Data usage: ${wrong} checkbox(es) not set`);
    else ctx.ok(`Data collected → ${p.dataCollected.length ? p.dataCollected.map((k) => DATA_TYPES[k]).join(', ') : 'none'}`);
  }
  if (p.privacyPolicyUrl) await text(/^Privacy policy URL/, p.privacyPolicyUrl, 'Privacy policy URL');

  const certs = certificationBoxes();
  for (const b of certs) {
    const row = b.closest<HTMLElement>('label, li, div');
    if (row) Object.assign(row.style, { outline: '2px solid #f9ab00', outlineOffset: '4px', borderRadius: '6px' });
  }
  const unticked = certs.filter((b) => !b.checked);
  if (unticked[0]) {
    unticked[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
    ctx.info(`Tick the ${unticked.length} highlighted certification(s) yourself.`);
  }
}

// ---- Fill: Test instructions ---------------------------------------------------

export async function fillTest(ctx: RunContext, pkg: Package) {
  const t = pkg.test ?? {};
  const fields = [['username', 'input', 'Username'], ['password', 'input', 'Password'], ['instructions', 'textarea', 'Additional instructions']] as const;
  for (const [key, sel, label] of fields) {
    const value = t[key];
    if (value === undefined) continue;
    ctx.check();
    await writeText(ctx, () => byLabel<TextField>(sel, label), String(value), label);
  }
}

// ---- Page buttons ---------------------------------------------------------------

export const pageButton = (text: string) =>
  [...document.querySelectorAll('button')].find((b) => visible(b) && clean(b.innerText) === text) || null;

const SAVED = /\b(item|draft|changes?) saved\b/i;
const NOT_SAVED = /\b(couldn.t|could not|can.t|unable to|failed to) save\b|\berror\b/i;
const liveText = () => [...document.querySelectorAll('[aria-live], [role="alert"], [role="status"]')]
  .map((e) => clean((e as HTMLElement).innerText)).filter((t) => t && t.length < 300);

/**
 * Presses a tab's Save draft / Save changes and waits for the console to finish.
 * It shows "Saving item..." then "Item saved." in a live region it already has,
 * and the button turns disabled once the form is clean; either means saved.
 * Used only by a push with --save.
 */
export async function saveTab(ctx: RunContext, label: string): Promise<boolean> {
  const button = pageButton(label) as HTMLButtonElement | null;
  if (!button) { ctx.fail(`${label}: button not found; press it yourself`); return false; }
  if (button.disabled) { ctx.ok(`${label}: nothing changed, nothing to save`); return true; }
  const before = new Set(liveText().filter((t) => SAVED.test(t)));
  button.click();
  const result = await waitFor(() => {
    const live = liveText();
    const bad = live.find((t) => NOT_SAVED.test(t));
    if (bad) return { ok: false, text: bad };
    const said = live.find((t) => SAVED.test(t) && !before.has(t));
    if (said) return { ok: true, text: said };
    const now = pageButton(label) as HTMLButtonElement | null;
    if (now?.disabled && !live.some((t) => /\bsaving\b/i.test(t))) return { ok: true, text: 'saved' };
    return null;
  }, { timeout: 60000, every: 150 });
  if (!result) { ctx.fail(`${label}: the console didn't confirm the save within 60 s; check the page`); return false; }
  if (!result.ok) { ctx.fail(`${label}: ${result.text}`); return false; }
  ctx.ok(`${label}: ${result.text}`);
  await sleep(500); // let the console settle before leaving the tab
  return true;
}

// ---- Where the inline card goes ------------------------------------------------

/**
 * The element the card sits right after: the tab's heading, or the short header
 * row that holds it. inset is how far the heading's text starts into their
 * parent, so the card can line up with it.
 */
export function cardAnchor(title: string): { after: HTMLElement; inset: number } | null {
  const heading = [...document.querySelectorAll<HTMLElement>('h1, h2, h3, [role="heading"]')]
    .find((h) => visible(h) && clean(h.textContent) === title);
  if (!heading) return null;
  let spot = heading;
  for (let p = spot.parentElement; p && p !== document.body; p = spot.parentElement) {
    const style = getComputedStyle(p);
    if (!(style.display.includes('flex') && style.flexDirection.startsWith('row') && p.getBoundingClientRect().height < 120)) break;
    spot = p;
  }
  const text = document.createRange();
  text.selectNodeContents(heading);
  const from = spot.parentElement?.getBoundingClientRect().left ?? 0;
  return { after: spot, inset: Math.max(0, text.getBoundingClientRect().left - from) };
}

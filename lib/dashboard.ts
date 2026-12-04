// Drives the developer console's own form controls: labels, roles and the
// console's upload widgets, as seen on the live console on 2026-10-19. Never
// presses Submit/Publish, never ticks the data-use certifications, never
// touches distribution. Save draft is pressed only by saveTab, for a push run
// with --save.
import { DATA_TYPES } from './reader';
import type { DataTypeKey, ListingOptions, Package, Page, PlanStep, RunContext, RunRecord } from './types';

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

/** Resolves at the next change to the page (or never): lets a wait react to the console at once. */
function nextMutation(): { done: Promise<void>; stop: () => void } {
  let stop = () => {};
  const done = new Promise<void>((resolve) => {
    const o = new MutationObserver(() => { o.disconnect(); resolve(); });
    o.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
    stop = () => o.disconnect();
  });
  return { done, stop };
}

/**
 * Waits until test() is truthy: checks again on every change to the page and at
 * least every `every` ms. The timer is the worker's while the tab is in the
 * background (sleep), so a background tab isn't slowed to Chrome's throttled pace.
 */
export async function waitFor<T>(test: () => T, { timeout = 15000, every = 50 } = {}): Promise<T | null> {
  const end = Date.now() + timeout;
  for (;;) {
    if (stopping) throw new Stopped('Stopped');
    const v = test();
    if (v) return v;
    if (Date.now() > end) return null;
    const change = nextMutation();
    await Promise.race([sleep(every), change.done]);
    change.stop();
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

/** Writes a text field and reports whether the page kept the exact value; tries twice more if it didn't. */
async function writeText(ctx: RunContext, find: () => TextField | null, value: string, name: string, done = name) {
  if (!find()) await waitFor(find, { timeout: 3000 });
  const el = find();
  if (!el) return ctx.fail(`${name}: field not found`, value);
  if (el.disabled || el.readOnly) return ctx.fail(`${name}: locked by the console (is the item in review?)`, value);
  const limit = fieldLimit(el);
  if (limit && value.length > limit) return ctx.fail(`${name}: ${value.length.toLocaleString('en')} characters; the console takes ${limit.toLocaleString('en')}`, value);
  if (el.value === value) return ctx.ok(`${name}: unchanged`); // nothing to type: saves a round of events
  for (let attempt = 0; attempt < 3; attempt++) {
    const now = find();
    if (now) setText(now, value);
    if (await waitFor(() => find()?.value === value, { timeout: attempt ? 1500 : 400 })) return ctx.ok(done);
  }
  ctx.fail(`${name}: the page didn't keep the value`, value);
}

/** The console's character limit for a field: maxlength, or its "123/1,000" counter. */
function fieldLimit(el: TextField): number | null {
  if (el.maxLength > 0) return el.maxLength;
  const box = el.closest('[class*="field"], label, div');
  const m = clean((box?.parentElement ?? box)?.textContent).match(/\d[\d,]*\s*\/\s*(\d[\d,]*)\b/);
  return m ? Number(m[1]!.replace(/,/g, '')) : null;
}

/** The console locks the whole form while an item is in review: fields and Save draft are disabled. */
export function formLocked(): string | null {
  if (/Status:\s*Pending review/i.test(document.body.innerText)) return 'the item is Pending review, so the console locks the form. Cancel the review in the console, or push when it ends.';
  const fields = [...main().querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('textarea, input[type="text"], input:not([type])')].filter(visible);
  if (fields.length && fields.every((f) => f.disabled)) return 'the console has locked every field on this tab.';
  return null;
}

/** Tags the records a step adds with its push group and language (the report and reruns use them). */
async function tagged(ctx: RunContext, group: string, lang: string | null, fn: () => Promise<unknown>) {
  const n = ctx.records.length;
  try { await fn(); } finally {
    for (const r of ctx.records.slice(n)) { r.group ??= group; if (lang) r.lang ??= lang; }
  }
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

/** Replaces a screenshot set; on an error (an upload that never finished, a remove that didn't take) tries once more. */
async function replaceScreenshots(ctx: RunContext, box: HTMLElement, paths: string[], blobs: Record<string, Blob>, label: string) {
  try { await replaceOnce(ctx, box, paths, blobs, label); } catch (e) {
    if (e instanceof Stopped) throw e;
    ctx.info(`${label}: ${(e as Error).message}; trying once more`);
    await replaceOnce(ctx, box, paths, blobs, label);
  }
}

async function replaceOnce(ctx: RunContext, box: HTMLElement, paths: string[], blobs: Record<string, Blob>, label: string) {
  await clearScreenshots(box);
  for (const path of paths) {
    ctx.check();
    const blob = blobs[path];
    if (!blob) { ctx.fail(`${label}: ${path} missing from the package`); continue; }
    await uploadImage(ctx, box, blob, path.split('/').pop()!, 'screenshot');
    await sleep(300);
  }
  const count = imageCount(box);
  if (count === paths.length) ctx.ok(`${label}: ${count} screenshot${count > 1 ? 's' : ''} replaced`);
  else throw new Error(`${count} of ${paths.length} screenshots on the page`);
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

/** Switches the editing language, re-opening the picker up to twice more when a switch doesn't take. */
export async function switchLanguage(value: string): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await switchOnce(value)) return true;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); // close a stuck menu
    await sleep(400);
  }
  return false;
}

async function switchOnce(value: string): Promise<boolean> {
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
  if (opts.globalScreenshots && want('screenshots:global', null) && pkg.images.screenshots.length) {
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

async function fillDetails(ctx: RunContext, pkg: Package) {
  const d = pkg.details;
  if (d.category) {
    const want = CATEGORY_NORM(d.category);
    const ok = await selectOption('Category', (li) =>
      CATEGORY_NORM(li.getAttribute('data-value') || '') === want || CATEGORY_NORM(li.innerText) === want);
    if (ok) ctx.ok(`Category → ${clean(ok.innerText)}`);
    else ctx.fail(`Category "${d.category}" can't be selected. Choose one of: ${optionLabels('Category').join(', ')}`);
  } else ctx.info('Category: nothing in meta/');
  if (d.officialUrl) {
    const norm = (s: string) => String(s).replace(/^https?:\/\//, '').replace(/\/$/, '').toLowerCase();
    const ok = await selectOption('Official URL', (li) => norm(clean(li.innerText)) === norm(d.officialUrl!));
    if (ok) ctx.ok(`Official URL → ${clean(ok.innerText)}`);
    else ctx.fail(`Official URL "${d.officialUrl}" is not one of your verified sites`);
  }
  for (const [key, label, name] of [['homepageUrl', /^Homepage URL/, 'Homepage URL'], ['supportUrl', /^Support URL/, 'Support URL']] as const) {
    ctx.check();
    if (d[key] === undefined) { ctx.info(`${name}: nothing in meta/`); continue; }
    await writeText(ctx, () => byLabel('input', label), String(d[key]), name);
  }
  if (d.matureContent !== undefined) {
    const sw = byLabel<HTMLElement>('[role="switch"]', /^Mature content/);
    if (!sw) ctx.fail('Mature content switch not found');
    else {
      if ((sw.getAttribute('aria-checked') === 'true') !== d.matureContent) sw.click();
      const ok = await waitFor(() => (sw.getAttribute('aria-checked') === 'true') === d.matureContent, { timeout: 2000 });
      if (ok) ctx.ok(`Mature content → ${d.matureContent ? 'on' : 'off'}`);
      else ctx.fail('Mature content switch did not change');
    }
  }
}

/** A promo video field: set, cleared or unchanged, one line each. */
async function writeVideo(ctx: RunContext, field: () => HTMLInputElement | null, value: string | undefined, name: string) {
  if (value === undefined) return ctx.info(`${name}: nothing in meta/`);
  if (!field()) await waitFor(field, { timeout: 3000 });
  if (!value && !field()?.value) return ctx.ok(`${name}: none (unchanged)`);
  await writeText(ctx, field, value, name, `${name} ${value ? 'set' : 'cleared'}`);
}

async function fillGlobalImages(ctx: RunContext, pkg: Package, opts: ListingOptions) {
  const { images, blobs } = pkg;
  for (const [type, title, group, on] of [['icon', 'Store icon', 'icon', opts.icon], ['smallTile', 'Small promo tile', 'tiles', opts.tiles], ['marquee', 'Marquee promo tile', 'tiles', opts.tiles]] as const) {
    if (!on) continue;
    await tagged(ctx, group, null, async () => {
      const path = images[type];
      if (!path) return ctx.info(`${title}: nothing in meta/, the console's stays`);
      ctx.check();
      const box = uploadBox(type);
      if (!box) return ctx.fail(`${title}: upload not found`);
      const blob = blobs[path];
      if (!blob) return ctx.fail(`${title}: ${path} missing from the package`);
      for (let attempt = 0; attempt < 2; attempt++) {
        try { await uploadImage(ctx, box, blob, path.split('/').pop()!, type); return ctx.ok(`${title} uploaded`); } catch (e) {
          if (e instanceof Stopped) throw e;
          if (attempt) return ctx.fail(`${title}: ${(e as Error).message}`);
          ctx.info(`${title}: ${(e as Error).message}; trying once more`);
        }
      }
    });
  }
  if (opts.globalScreenshots) {
    await tagged(ctx, 'screenshots:global', null, async () => {
      if (!images.screenshots.length) {
        const box = pkg.screenshotsExact ? uploadBox('screenshot', true) : null;
        const n = box ? imageCount(box) : 0;
        if (!box || !n) return ctx.info('Global screenshots: none in meta/, the console\'s stay');
        await clearScreenshots(box);
        return ctx.ok(`Global screenshots: removed ${n} not in meta/`);
      }
      ctx.check();
      const box = uploadBox('screenshot', true);
      if (!box) return ctx.fail('Global screenshots: upload not found');
      try { await replaceScreenshots(ctx, box, images.screenshots, blobs, 'Global screenshots'); } catch (e) {
        if (e instanceof Stopped) throw e;
        ctx.fail(`Global screenshots: ${(e as Error).message}`);
      }
    });
  }
}

const videoField = () => byLabel<HTMLInputElement>('input', /^Localized promo video/);
const globalVideoField = () => byLabel<HTMLInputElement>('input', /^Global promo video/);
const descriptionField = () => byLabel<HTMLTextAreaElement>('textarea', /^Description/);

/** One language: a line for each selected group, "nothing in meta/" included. */
async function fillLanguage(ctx: RunContext, pkg: Package, code: string, data: Package['languages'][string], opts: ListingOptions) {
  if (opts.descriptions) {
    await tagged(ctx, 'descriptions', code, async () => {
      if (data.description === undefined) return ctx.info(`${code}: description: nothing in meta/, left as it is`);
      if (data.description.length > 16000) return ctx.fail(`${code}: description is ${data.description.length} chars (max 16,000)`, data.description);
      await writeText(ctx, descriptionField, data.description, `${code}: description`, `${code}: description written`);
    });
  }
  if (opts.videos) await tagged(ctx, 'videos', code, () => writeVideo(ctx, videoField, data.promoVideo, `${code}: video`));
  if (opts.localizedImages) {
    await tagged(ctx, 'screenshots:localized', code, async () => {
      if (!data.screenshots?.length) {
        const box = pkg.screenshotsExact ? uploadBox('screenshot', false) : null;
        const n = box ? imageCount(box) : 0;
        if (!box || !n) return ctx.info(`${code}: screenshots: none in meta/${pkg.screenshotsExact ? ' and none in the console' : ', the console\'s stay'}`);
        await clearScreenshots(box); // screenshotsExact: the set is exactly meta's, here none
        return ctx.ok(`${code}: screenshots: removed ${n} not in meta/`);
      }
      ctx.check();
      const box = uploadBox('screenshot', false);
      if (!box) return ctx.fail(`${code}: localized screenshots upload not found`);
      try { await replaceScreenshots(ctx, box, data.screenshots, pkg.blobs, `${code}: screenshots`); } catch (e) {
        if (e instanceof Stopped) throw e;
        ctx.fail(`${code}: screenshots: ${(e as Error).message}`);
      }
    });
  }
  await sleep(150); // let the console take the last edit before the language changes
}

/** The per-language groups a ListingOptions selects. */
const languageGroups = (o: ListingOptions) => [o.descriptions && 'descriptions', o.videos && 'videos', o.localizedImages && 'screenshots:localized'].filter(Boolean) as string[];

export async function fillListing(ctx: RunContext, pkg: Package, opts: ListingOptions) {
  const start = currentLanguage();
  try {
    if (opts.details) await tagged(ctx, 'details', null, () => fillDetails(ctx, pkg));
    if (opts.videos && opts.globalVideo !== false) await tagged(ctx, 'videos', null, () => writeVideo(ctx, globalVideoField, pkg.details.promoVideo, 'Global video'));
    if (opts.icon || opts.tiles || opts.globalScreenshots) await fillGlobalImages(ctx, pkg, opts);

    const groups = languageGroups(opts);
    if (!groups.length) return;
    const codes = Object.keys(pkg.languages).filter((c) => inLanguages(opts, c))
      .sort((a, b) => (a === 'en' ? -1 : b === 'en' ? 1 : a.localeCompare(b)));
    const todo = codes.filter((code) => languageValue(code));
    for (const code of codes.filter((c) => !languageValue(c))) {
      for (const g of groups) ctx.records.push({ status: 'skip', text: `${code}: not offered by the console (the uploaded package lacks this locale)`, group: g, lang: code });
    }
    for (const [i, code] of todo.entries()) {
      ctx.check();
      const lctx = withCount(ctx, `${i + 1}/${todo.length} languages`);
      lctx.progress(`Language: ${code}`);
      if (!(await switchLanguage(languageValue(code)!))) {
        ctx.records.push({ status: 'fail', text: `${code}: couldn't switch the editing language to it (tried 3 times)`, group: '*', lang: code });
        continue;
      }
      await fillLanguage(lctx, pkg, code, pkg.languages[code]!, opts);
    }
  } finally {
    if (start) await switchLanguage(start).catch(() => false);
  }
}

/** A context of its own for a retry pass, reporting progress through the run's. */
function subCtx(ctx: RunContext): RunContext {
  const records: RunRecord[] = [];
  const push = (status: RunRecord['status']) => (text: string, copy?: string) => { records.push({ status, text, copy }); if (status !== 'fail') ctx.progress(text); };
  return { records, ok: push('ok'), fail: push('fail'), skip: push('skip'), info: push('info'), progress: ctx.progress, check: ctx.check };
}
const keyOf = (r: RunRecord) => `${r.group ?? ''}|${r.lang ?? ''}`;

/**
 * Runs the failed groups and languages of a Store listing fill once more, in
 * the same run. A retried item's failure is replaced by the retry's result.
 */
export async function retryListing(ctx: RunContext, pkg: Package, opts: ListingOptions) {
  const fails = ctx.records.filter((r) => r.status === 'fail' && r.group && !r.verify);
  if (!fails.length) return;
  const g = new Set(fails.map((r) => r.group!));
  const every = g.has('*');
  const langs = [...new Set(fails.map((r) => r.lang).filter(Boolean) as string[])];
  const again: ListingOptions = {
    descriptions: opts.descriptions && (every || g.has('descriptions')),
    videos: opts.videos && (every || g.has('videos')),
    localizedImages: opts.localizedImages && (every || g.has('screenshots:localized')),
    globalScreenshots: opts.globalScreenshots && g.has('screenshots:global'),
    icon: opts.icon && g.has('icon'), tiles: opts.tiles && g.has('tiles'), details: opts.details && g.has('details'),
    languages: langs, globalVideo: fails.some((r) => r.group === 'videos' && !r.lang),
  };
  ctx.info(`Trying ${fails.length} failed item${fails.length > 1 ? 's' : ''} again`);
  const sub = subCtx(ctx);
  await fillListing(sub, pkg, again);
  const retried = new Set(sub.records.map(keyOf));
  const retriedLangs = new Set(sub.records.map((r) => r.lang).filter(Boolean));
  const kept = ctx.records.filter((r) => !(r.status === 'fail' && (retried.has(keyOf(r)) || (r.group === '*' && retriedLangs.has(r.lang)))));
  ctx.records.splice(0, ctx.records.length, ...kept, ...sub.records.map((r) => ({ ...r, text: `retry: ${r.text}` })));
}

/** Privacy or Test instructions once more when anything failed; the retry's lines replace the first pass's. */
export async function retryTab(ctx: RunContext, fill: (ctx: RunContext) => Promise<void>) {
  if (!ctx.records.some((r) => r.status === 'fail')) return;
  const sub = subCtx(ctx);
  ctx.info('Trying the failed fields again');
  await fill(sub);
  if (sub.records.filter((r) => r.status === 'fail').length <= ctx.records.filter((r) => r.status === 'fail').length) {
    ctx.records.splice(0, ctx.records.length, ...sub.records.map((r) => ({ ...r, text: `retry: ${r.text}` })));
  }
}

// ---- Verify: read back what the console saved (after Save draft and a reload) ------------

const same = (a: unknown, b: unknown) => String(a ?? '').replace(/\r\n/g, '\n').trim() === String(b ?? '').replace(/\r\n/g, '\n').trim();
function verdict(ctx: RunContext, ok: boolean, group: string, lang: string | null, text: string) {
  if (ok) ctx.ok(`verified: ${text}`); else ctx.fail(`mismatch: ${text}`);
  const r = ctx.records[ctx.records.length - 1]!;
  r.group = group; if (lang) r.lang = lang; r.verify = true;
}

/**
 * Reads back what the console kept. only: the group|lang items this push wrote;
 * everything it found unchanged was equal already, so it isn't checked again.
 */
export async function verifyListing(ctx: RunContext, pkg: Package, opts: ListingOptions, only?: Set<string>) {
  const d = pkg.details;
  const want = (group: string, lang: string | null) => !only || only.has(`${group}|${lang ?? ''}`);
  if (opts.details && want('details', null)) {
    if (d.category) verdict(ctx, CATEGORY_NORM(selectValue('Category') ?? '') === CATEGORY_NORM(d.category), 'details', null, `category ${d.category}`);
    for (const [key, label, name] of [['homepageUrl', /^Homepage URL/, 'homepage URL'], ['supportUrl', /^Support URL/, 'support URL']] as const) {
      if (d[key] !== undefined) verdict(ctx, same(byLabel<HTMLInputElement>('input', label)?.value, d[key]), 'details', null, name);
    }
    if (d.matureContent !== undefined) verdict(ctx, (byLabel<HTMLElement>('[role="switch"]', /^Mature content/)?.getAttribute('aria-checked') === 'true') === d.matureContent, 'details', null, 'mature content');
  }
  if (opts.videos && want('videos', null) && opts.globalVideo !== false && d.promoVideo !== undefined) verdict(ctx, same(globalVideoField()?.value, d.promoVideo), 'videos', null, `global video ${d.promoVideo || '(none)'}`);
  for (const [type, title, group, on] of [['icon', 'store icon', 'icon', opts.icon], ['smallTile', 'small tile', 'tiles', opts.tiles], ['marquee', 'marquee', 'tiles', opts.tiles]] as const) {
    if (on && want(group, null) && pkg.images[type]) verdict(ctx, !!uploadBox(type)?.querySelector('img'), group, null, `${title} present`);
  }
  if (opts.globalScreenshots && pkg.images.screenshots.length) {
    const box = uploadBox('screenshot', true);
    const n = box ? imageCount(box) : 0;
    verdict(ctx, n === pkg.images.screenshots.length, 'screenshots:global', null, `global screenshots ${n}/${pkg.images.screenshots.length}`);
  }
  const groups = languageGroups(opts);
  if (!groups.length) return;
  const start = currentLanguage();
  try {
    const codes = Object.keys(pkg.languages).filter((c) => inLanguages(opts, c) && languageValue(c)).sort();
    for (const [i, code] of codes.entries()) {
      ctx.check();
      const data = pkg.languages[code]!;
      const d1 = opts.descriptions && data.description !== undefined && want('descriptions', code);
      const v1 = opts.videos && data.promoVideo !== undefined && want('videos', code);
      const s1 = opts.localizedImages && !!data.screenshots?.length && want('screenshots:localized', code);
      if (!d1 && !v1 && !s1) continue;
      ctx.progress(`Checking ${i + 1}/${codes.length} languages · ${code}`);
      if (!(await switchLanguage(languageValue(code)!))) { verdict(ctx, false, '*', code, `${code}: couldn't open it to check`); continue; }
      if (d1) verdict(ctx, same(descriptionField()?.value, data.description), 'descriptions', code, `${code}: description`);
      if (v1) verdict(ctx, same(videoField()?.value, data.promoVideo), 'videos', code, `${code}: video ${data.promoVideo || '(none)'}`);
      if (s1) {
        const box = uploadBox('screenshot', false);
        const n = box ? imageCount(box) : 0;
        verdict(ctx, n === data.screenshots.length, 'screenshots:localized', code, `${code}: screenshots ${n}/${data.screenshots.length}`);
      }
    }
  } finally {
    if (start) await switchLanguage(start).catch(() => false);
  }
}

export function verifyPrivacy(ctx: RunContext, pkg: Package) {
  const p = pkg.privacy;
  const field = (label: string | RegExp) => byLabel<TextField>('textarea, input', label);
  if (p.singlePurpose) verdict(ctx, same(field(/^Single purpose description/)?.value, p.singlePurpose), 'privacy', null, 'single purpose');
  for (const [perm, why] of Object.entries(p.permissions ?? {})) {
    const f = byLabel<HTMLTextAreaElement>('textarea', `${perm} justification`);
    if (f) verdict(ctx, same(f.value, why), 'privacy', null, `${perm} justification`);
  }
  const host = byLabel<HTMLTextAreaElement>('textarea', /^Host permission justification/);
  if (p.hostPermission && host) verdict(ctx, same(host.value, p.hostPermission), 'privacy', null, 'host permission justification');
  if (p.remoteCode !== undefined) {
    const radio = byLabel('input[type="radio"]', p.remoteCode ? /^Yes, I am using remote code/ : /^No, I am not using remote code/);
    if (radio) verdict(ctx, radio.checked, 'privacy', null, `remote code ${p.remoteCode ? 'yes' : 'no'}`);
  }
  if (p.dataCollected) {
    const now = checkedDataTypes().sort().join(', ');
    const want = [...p.dataCollected].sort().join(', ');
    verdict(ctx, now === want, 'privacy', null, `data types ${want || 'none'}${now === want ? '' : ` (console: ${now || 'none'})`}`);
  }
  if (p.privacyPolicyUrl) verdict(ctx, same(field(/^Privacy policy URL/)?.value, p.privacyPolicyUrl), 'privacy', null, 'privacy policy URL');
}

export function verifyTest(ctx: RunContext, pkg: Package) {
  const t = pkg.test ?? {};
  for (const [key, sel, label] of [['username', 'input', 'Username'], ['password', 'input', 'Password'], ['instructions', 'textarea', 'Additional instructions']] as const) {
    if (t[key] !== undefined) verdict(ctx, same(byLabel<TextField>(sel, label)?.value, t[key]), 'test', null, label.toLowerCase());
  }
}

// ---- Fill: Privacy -----------------------------------------------------------

export const certificationBoxes = () =>
  [...main().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].filter((b) => /^I do not (sell|use)/.test(labelOf(b)));

/**
 * A data-usage checkbox by its type's name. The console's label also carries an
 * example line ("For example: name, address, …"), so it is matched on how the
 * label starts, not on the whole text.
 */
const escapeRe = (t: string) => t.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
const dataBox = (label: string) => byLabel('input[type="checkbox"]', new RegExp('^' + escapeRe(label), 'i'));

/** The data types the console has ticked now. */
export const checkedDataTypes = () => (Object.entries(DATA_TYPES) as [DataTypeKey, string][]).filter(([, label]) => dataBox(label)?.checked).map(([k]) => k);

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
      const box = dataBox(label);
      if (!box) { wrong++; continue; }
      if (box.disabled) { if (box.checked !== want.has(key)) wrong++; continue; }
      if (box.checked !== want.has(key)) box.click();
      if (box.checked !== want.has(key)) wrong++;
    }
    if (wrong) ctx.fail(`Data usage: ${wrong} checkbox(es) not set${main().querySelector('input[type="checkbox"]:disabled') ? ' (locked by the console)' : ''}`);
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

/** Key-like strings (licence keys, tokens) in a live field that the new value doesn't carry. */
const lostSecrets = (live: string, next: string) => (live.match(/[A-Za-z0-9_-]{24,}/g) ?? []).filter((t) => !next.includes(t));

export async function fillTest(ctx: RunContext, pkg: Package) {
  const t = pkg.test ?? {};
  const fields = [['username', 'input', 'Username'], ['password', 'input', 'Password'], ['instructions', 'textarea', 'Additional instructions']] as const;
  for (const [key, sel, label] of fields) {
    const value = t[key];
    if (value === undefined) continue;
    ctx.check();
    // The live text holds a key meta/ doesn't (secrets stay out of committed files): keep it.
    const live = byLabel<TextField>(sel, label)?.value ?? '';
    if (lostSecrets(live, String(value)).length) {
      ctx.skip(`${label}: kept the live text: it holds a key-like value meta/ lacks. Put it in meta/secrets.json and write {{secret:name}} in publish.json.`);
      continue;
    }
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
 * Presses a tab's Save draft / Save changes and waits for the console to say so:
 * "Saving item..." then "Item saved." in a live region it already has. Only that
 * message counts. The button turning disabled does not: it disables while the
 * save request is still in flight, and leaving the page then (the read-back
 * reload) cancelled the save, so cleared videos came back (seen 4 Dec 2026).
 * Not confirmed within 45 s: pressed once more. Used only by a push with --save.
 */
export async function saveTab(ctx: RunContext, label: string, wrote = false): Promise<boolean> {
  const button = pageButton(label) as HTMLButtonElement | null;
  if (!button) { ctx.fail(`${label}: button not found; press it yourself`); return false; }
  if (button.disabled) {
    // A disabled Save after CWS Agent changed fields means the form didn't take the edits.
    if (wrote) { ctx.fail(`${label}: disabled although fields were changed, so the console didn't register them; not saved`); return false; }
    ctx.ok(`${label}: nothing changed, nothing to save`);
    return true;
  }
  const press = async (b: HTMLButtonElement) => {
    const before = new Set(liveText().filter((t) => SAVED.test(t)));
    b.click();
    return waitFor(() => {
      const live = liveText();
      const bad = live.find((t) => NOT_SAVED.test(t));
      if (bad) return { ok: false, text: bad };
      const said = live.find((t) => SAVED.test(t) && !before.has(t));
      return said ? { ok: true, text: said } : null;
    }, { timeout: 45000, every: 150 });
  };
  let result = await press(button);
  if (!result) {
    const again = pageButton(label) as HTMLButtonElement | null;
    if (again && !again.disabled) {
      ctx.info(`${label}: not confirmed; pressing it again`);
      result = await press(again);
    }
  }
  if (!result) { ctx.fail(`${label}: the console didn't confirm the save ("Item saved."); check the page`); return false; }
  if (!result.ok) { ctx.fail(`${label}: ${result.text}`); return false; }
  // Let the request settle fully before anything leaves the page.
  await waitFor(() => !liveText().some((t) => /\bsaving\b/i.test(t)), { timeout: 15000 });
  await sleep(800);
  ctx.ok(`${label}: ${result.text}`);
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

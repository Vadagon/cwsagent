// DOM primitives for the store consoles, carried over from the code proven on
// the live Chrome Web Store console: finding controls by their visible label,
// typing the way a user does, select menus, the language picker, image upload
// boxes. No job state lives here.

const timer = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/**
 * A hidden tab's timers are throttled to once a minute: while hidden, waits use
 * the worker's timer (a message reply wakes the page at once).
 */
export const sleep = (ms: number): Promise<void> => {
  const runtime = (globalThis as any).chrome?.runtime;
  if (!document.hidden || !runtime?.id) return timer(ms);
  return runtime.sendMessage({ type: 'agent:sleep', ms }).then(() => undefined, () => timer(ms));
};

export class Stopped extends Error {}

/** Waits until test() is truthy, checking on every page change and at least every `every` ms. */
export async function waitFor<T>(test: () => T, { timeout = 15000, every = 50 } = {}): Promise<T | null> {
  const end = Date.now() + timeout;
  for (;;) {
    const v = test();
    if (v) return v;
    if (Date.now() > end) return null;
    let stop = () => {};
    const change = new Promise<void>((resolve) => {
      const o = new MutationObserver(() => { o.disconnect(); resolve(); });
      o.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
      stop = () => o.disconnect();
    });
    await Promise.race([sleep(every), change]);
    stop();
  }
}

export const clean = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').replace(/\*/g, '').trim();
export const main = (): HTMLElement => document.querySelector('main') || document.body;
export const visible = (el: Element) => !!((el as HTMLElement).offsetWidth || (el as HTMLElement).offsetHeight || el.getClientRects().length);
export const escapeRe = (t: string) => t.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');

export function labelOf(el: Element): string {
  const ids = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
  const text = ids.map((id) => (document.getElementById(id) as HTMLElement | null)?.innerText || '').join(' ');
  return clean(text || el.getAttribute('aria-label') || (el as HTMLInputElement).labels?.[0]?.innerText || '');
}

/** A control by its label. The console repeats labels ("storage justification storage justification …"): that still matches. */
export function byLabel<T extends Element = HTMLInputElement>(selector: string, match: string | RegExp): T | null {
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

export type TextField = HTMLInputElement | HTMLTextAreaElement;

/** Types a value with the native setter and the events the console listens for. */
export function setText(el: TextField, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const fire = (e: Event) => el.dispatchEvent(e);
  el.focus();
  fire(new FocusEvent('focus')); fire(new FocusEvent('focusin', { bubbles: true }));
  // A real edit first: execCommand sends trusted beforeinput/input events the form listens to.
  el.select();
  const typed = document.execCommand('insertText', false, value) && el.value === value;
  if (!typed) {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    fire(new KeyboardEvent('keydown', { bubbles: true, key: 'Unidentified' }));
    fire(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    fire(new KeyboardEvent('keyup', { bubbles: true, key: 'Unidentified' }));
  }
  fire(new Event('change', { bubbles: true }));
  el.blur();
  fire(new FocusEvent('blur')); fire(new FocusEvent('focusout', { bubbles: true }));
}

/** The console's character limit: maxlength, or its "123/1,000" counter. */
export function fieldLimit(el: TextField): number | null {
  if (el.maxLength > 0) return el.maxLength;
  const box = el.closest('[class*="field"], label, div');
  const m = clean((box?.parentElement ?? box)?.textContent).match(/\d[\d,]*\s*\/\s*(\d[\d,]*)\b/);
  return m ? Number(m[1]!.replace(/,/g, '')) : null;
}

/** Google's jsaction controls listen for mousedown/mouseup as well as click. */
export function press(el: HTMLElement) {
  for (const type of ['mousedown', 'mouseup']) el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
  el.click();
}

// ---- Select menus (Category, Official URL, Language) ---------------------------

/** The selected option's label: the listbox's aria-selected option, else the combobox text without icon names. */
export function selectValue(comboLabel: string): string | null {
  const picked = document.querySelector<HTMLElement>(`ul[role="listbox"][aria-label="${comboLabel}"] li[role="option"][aria-selected="true"]`);
  if (picked) return clean(picked.innerText) || null;
  const combo = byLabel<HTMLElement>('[role="combobox"]', new RegExp(`^${comboLabel}\\b`, 'i'));
  return combo ? clean(combo.innerText.replace(/\b[a-z]+(_[a-z]+)+\b/g, '')).replace(new RegExp(`^${comboLabel}\\s*`, 'i'), '') || null : null;
}

export async function selectOption(listLabel: string, predicate: (li: HTMLElement) => boolean): Promise<HTMLElement | null> {
  const list = document.querySelector(`ul[role="listbox"][aria-label="${listLabel}"]`);
  if (!list) return null;
  const option = [...list.querySelectorAll<HTMLElement>('li[role="option"]:not([aria-disabled="true"])')].find(predicate);
  if (!option) return null;
  const combo = byLabel<HTMLElement>('[role="combobox"]', new RegExp(`^${listLabel}\\b`, 'i'));
  const want = clean(option.innerText).toLowerCase();
  const shown = () => !!combo && clean(combo.innerText).toLowerCase().includes(want);
  if (shown()) return option;
  combo?.click();
  await waitFor(() => option.getClientRects().length > 0, { timeout: 600, every: 25 });
  option.click();
  if (!combo) { await sleep(150); return option; }
  return (await waitFor(shown, { timeout: 1500, every: 25 })) ? option : null;
}

export const optionLabels = (listLabel: string) => [...document.querySelectorAll<HTMLElement>(
  `ul[role="listbox"][aria-label="${listLabel}"] li[role="option"]:not([aria-disabled="true"])`)]
  .map((li) => clean(li.innerText)).filter((t) => t && !/^select/i.test(t));

// ---- Languages -------------------------------------------------------------------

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
export const languageValue = (code: string) => languageOptions().find((v) => normLocale(v) === normLocale(code)) || null;

export function currentLanguage(): string | null {
  const combo = byLabel<HTMLElement>('[role="combobox"]', /^Language/);
  const m = combo && clean(combo.innerText).match(/[–-]\s*([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,4})?)\b/);
  return m?.[1] ?? null;
}

/** Switches the editing language (picker re-opened up to twice), then waits for the localized fields to settle. */
export async function switchLanguage(code: string): Promise<boolean> {
  const value = languageValue(code);
  if (!value) return false;
  const isCurrent = () => normLocale(currentLanguage() ?? '') === normLocale(value);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (isCurrent()) return true;
    const desc = () => byLabel<HTMLTextAreaElement>('textarea', /^Description/);
    const before = desc();
    if (await selectOption('Language', (li) => li.getAttribute('data-value') === value) && await waitFor(isCurrent, { timeout: 8000, every: 30 })) {
      await waitFor(() => desc() !== before, { timeout: 500, every: 25 });
      await sleep(150);
      return true;
    }
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(400);
  }
  return false;
}

// ---- Image upload boxes --------------------------------------------------------------

export type UploadType = 'icon' | 'screenshot' | 'smallTile' | 'marquee';
const REMOVE_IMAGE = 'button[aria-label^="Remove image"], [role="button"][aria-label^="Remove image"]';
const UPLOAD: Record<UploadType, string> = { icon: '5', screenshot: '4', smallTile: '1', marquee: '3' };

export function uploadBox(type: UploadType, global?: boolean): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>(`[data-image-upload-type="${UPLOAD[type]}"]`)].find((el) =>
    type !== 'screenshot' ? true : (el.getAttribute('data-is-global') === 'true') === global) || null;
}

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

export const imageCount = (box: HTMLElement | null) => (box ? uploadScope(box).querySelectorAll('[data-image-key]').length || box.querySelectorAll('img').length : 0);
export function boxImages(box: HTMLElement | null): HTMLImageElement[] {
  if (!box) return [];
  const keyed = uploadScope(box).querySelectorAll<HTMLImageElement>('[data-image-key] img');
  return [...(keyed.length ? keyed : box.querySelectorAll<HTMLImageElement>('img'))];
}

/** The store rejects screenshots and tiles that are PNGs with alpha: those become JPEG. The icon keeps its PNG. */
async function prepareImage(blob: Blob, name: string, keepAlpha: boolean) {
  const head = new Uint8Array(await blob.slice(0, 32).arrayBuffer());
  const colorType = head[0] === 0x89 && head[1] === 0x50 ? head[25] ?? null : null;
  if (keepAlpha || (colorType !== 4 && colorType !== 6)) return new File([blob], name, { type: colorType !== null ? 'image/png' : 'image/jpeg' });
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, bitmap.width, bitmap.height);
  g.drawImage(bitmap, 0, 0);
  bitmap.close();
  return new File([await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.95 })], name.replace(/\.png$/i, '.jpg'), { type: 'image/jpeg' });
}

/** Uploads one image into a box and waits up to 60 s for the console to show it. */
export async function uploadImage(box: HTMLElement, blob: Blob, name: string, type: UploadType) {
  const input = box.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error('upload control not found');
  const file = await prepareImage(blob, name, type === 'icon');
  const before = imageCount(box);
  const srcs = () => [...box.querySelectorAll('img')].map((i) => i.src).join('|');
  const srcBefore = srcs();
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  if (!(await waitFor(() => (type === 'screenshot' ? imageCount(box) > before : srcs() !== srcBefore), { timeout: 60000, every: 300 }))) {
    const m = clean(uploadScope(box).innerText).match(/(Image (?:must|should|is)[^.]*\.|[^.]*(?:error|failed|invalid)[^.]*\.)/i);
    throw new Error(m ? m[0] : 'upload did not finish within 60 s');
  }
}

/** Removes every image in a screenshot box. */
export async function clearImages(box: HTMLElement) {
  const scope = uploadScope(box);
  for (let guard = 0; guard < 10; guard++) {
    const btn = scope.querySelector<HTMLElement>(REMOVE_IMAGE);
    if (!btn) return;
    const before = imageCount(box);
    press(btn);
    const dialog = await waitFor(() => [...document.querySelectorAll<HTMLElement>('[role="dialog"],[role="alertdialog"]')]
      .find((d) => visible(d) && /remove|delete/i.test(d.innerText)), { timeout: 700 });
    const ok = dialog && [...dialog.querySelectorAll<HTMLElement>('button, [role="button"]')].find((b) => /^(remove|delete|ok|confirm|yes)$/i.test(clean(b.innerText)));
    if (ok) press(ok);
    if (!(await waitFor(() => imageCount(box) < before, { timeout: 8000 }))) throw new Error('could not remove an existing screenshot');
  }
}

/** Kept for lib/edge.ts: a run's progress lines led by a count. */
export function withCount<C extends { ok(t: string): void; info(t: string): void; progress(t: string): void }>(ctx: C, count: string): C {
  const show = (t: string) => ctx.progress(`${count} · ${t}`);
  return { ...ctx, ok: (t: string) => { ctx.ok(t); show(t); }, info: (t: string) => { ctx.info(t); show(t); }, progress: show };
}

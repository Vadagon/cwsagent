// The Chrome Web Store console driver: stateless commands the worker sends to
// the console page, each returning plain data. No job state, no navigation
// (the worker moves the tab), no retries (the worker decides).
import {
  allByLabel, byLabel, clean, clearImages, currentLanguage, escapeRe, fieldLimit, imageCount, boxImages, labelOf, languageOptions, main, normLocale,
  optionLabels, press, selectOption, selectValue, setText, switchLanguage, toLocalesCode, uploadBox, uploadImage, visible, waitFor, type TextField,
} from './dom';
import {
  DATA_TYPES, LANGUAGE, LISTING, PERMISSION_LABEL, PRIVACY, REMOTE_CODE, SAVE_BUTTON, TEST, permissionField, type Field, type SubTab,
} from './console-fields';
import { chooseRange, flatten, metricCsv, pageBlocks, ratingsHeadline, summarize, type RangeChoice } from './analytics';
import { readSupport } from './support';
import { showFinished } from './finish';
import type { DataTypeKey, RunContext } from './types';

export type Section = 'listing' | 'language' | 'privacy' | 'test';
/** changed: false when the page already showed the value (nothing written). */
export interface FieldResult { field: string; ok: boolean; text: string; changed?: boolean }
export type ImageRef = { path: string };
/** Images to put: a slot's file, a screenshot set (null: remove the set). */
export interface ImageValues { icon?: ImageRef; smallTile?: ImageRef; marquee?: ImageRef; screenshots?: ImageRef[] | null }

export type DriverCommand =
  | { cmd: 'state' }
  | { cmd: 'read'; section: Section; images?: boolean }
  | { cmd: 'fill'; section: Section; values: Record<string, unknown>; images?: ImageValues }
  | { cmd: 'compareImages'; images: ImageValues; local: boolean }
  | { cmd: 'selectLanguage'; code: string }
  | { cmd: 'save'; tab: SubTab }
  | { cmd: 'focusSubmit'; problems: string[]; text?: string }
  | { cmd: 'submitState' }
  | { cmd: 'submit' }
  | { cmd: 'report'; kind: 'installs' | 'impressions' | 'users' | 'ratings' | 'support'; range: RangeChoice };

export interface ConsoleState {
  page: SubTab | 'other';
  itemId: string | null;
  publisherId: string | null;
  /** Why nothing can be changed now (in review, form locked), or null. */
  locked: string | null;
  ready: boolean;
  saveEnabled: boolean;
  languages: string[];
  currentLanguage: string | null;
  title: string | null;
  version: string | null;
}

const pageButton = (text: string) => [...document.querySelectorAll('button')].find((b) => visible(b) && clean(b.innerText) === text) as HTMLButtonElement | undefined;

function state(): ConsoleState {
  const m = location.pathname.match(/\/devconsole\/([0-9a-f-]{36})\/([a-p]{32})(\/.*)?$/);
  const rest = m?.[3] ?? '';
  const page: ConsoleState['page'] = !m ? 'other' : /^\/edit\/?$|^\/edit\/listing/.test(rest) ? 'listing' : /^\/edit\/privacy/.test(rest) ? 'privacy' : /^\/testcredentials/.test(rest) ? 'test' : 'other';
  const text = document.body.innerText;
  const fields = [...main().querySelectorAll<TextField>('textarea, input[type="text"], input:not([type])')].filter(visible);
  // Saved test instructions show read-only with an Edit button: that is not a lock.
  const locked = /Status:\s*(Pending review|In review)/i.test(text) ? 'Item is pending review, so the console is read-only: nothing was changed. Wait for the review to end, or cancel it in the console (⋮ menu → Cancel review), then push again.'
    : fields.length && fields.every((f) => f.disabled) && !pageButton('Edit') ? 'The console has locked this item\'s form.' : null;
  return {
    page, itemId: m?.[2] ?? null, publisherId: m?.[1] ?? null, locked,
    ready: page === 'other' ? true : fields.length > 0 && (page !== 'listing' || languageOptions().length > 0),
    saveEnabled: page !== 'other' && !!pageButton(SAVE_BUTTON[page]) && !pageButton(SAVE_BUTTON[page])!.disabled,
    languages: languageOptions().map(toLocalesCode),
    currentLanguage: currentLanguage(),
    title: clean(document.querySelector('h1')?.textContent) || null,
    version: text.match(/\bVersion:?\s*v?(\d+(?:\.\d+)*)/i)?.[1] ?? null,
  };
}

// ---- Fields -----------------------------------------------------------------------------

const findText = (f: Field) => (f.kind === 'text' ? byLabel<TextField>(f.sel, f.label) : null);

function readField(f: Field): string | boolean | null {
  if (f.kind === 'text') return findText(f)?.value ?? null;
  if (f.kind === 'select') { const v = selectValue(f.list); return v && !/^select|^none$/i.test(v) ? v : null; }
  const sw = byLabel<HTMLElement>('[role="switch"]', f.label);
  return sw ? sw.getAttribute('aria-checked') === 'true' : null;
}

const norm = (s: string) => String(s).toLowerCase().replace(/^category_(extensions_)?/, '').replace(/^https?:\/\//, '').replace(/\/$/, '').replace(/&/g, 'and').replace(/[^a-z0-9.]/g, '');

async function writeField(name: string, f: Field, value: unknown): Promise<FieldResult> {
  if (f.kind === 'select') {
    const now = readField(f);
    if (typeof now === 'string' && norm(now) === norm(String(value))) return { field: name, ok: true, changed: false, text: `${name}: unchanged` };
    const ok = await selectOption(f.list, (li) => norm(li.getAttribute('data-value') || '') === norm(String(value)) || norm(li.innerText) === norm(String(value)));
    return ok ? { field: name, ok: true, text: `${name} → ${clean(ok.innerText)}` }
      : { field: name, ok: false, text: `${name} "${value}" isn't an option here (${optionLabels(f.list).slice(0, 12).join(', ')})` };
  }
  if (f.kind === 'switch') {
    const sw = byLabel<HTMLElement>('[role="switch"]', f.label);
    if (!sw) return { field: name, ok: false, text: `${name}: switch not found` };
    if ((sw.getAttribute('aria-checked') === 'true') === value) return { field: name, ok: true, changed: false, text: `${name}: unchanged` };
    if ((sw.getAttribute('aria-checked') === 'true') !== value) sw.click();
    const ok = await waitFor(() => (sw.getAttribute('aria-checked') === 'true') === value, { timeout: 2000 });
    return { field: name, ok: !!ok, text: ok ? `${name} → ${value ? 'on' : 'off'}` : `${name}: the switch didn't change` };
  }
  if (!findText(f)) await waitFor(() => findText(f), { timeout: 3000 });
  const el = findText(f);
  const text = String(value);
  if (!el) return { field: name, ok: false, text: `${name}: field not found` };
  if (el.disabled || el.readOnly) return { field: name, ok: false, text: `${name}: locked by the console` };
  if (el.value === text) return { field: name, ok: true, changed: false, text: `${name}: unchanged` };
  const limit = fieldLimit(el);
  if (limit && text.length > limit) return { field: name, ok: false, text: `${name}: ${text.length.toLocaleString('en')} characters; the console takes ${limit.toLocaleString('en')}` };
  for (let attempt = 0; attempt < 3; attempt++) {
    const now = findText(f);
    if (now) setText(now, text);
    if (await waitFor(() => findText(f)?.value === text, { timeout: attempt ? 1500 : 400 })) return { field: name, ok: true, text: `${name}: ${text ? 'set' : 'cleared'}` };
  }
  return { field: name, ok: false, text: `${name}: the page didn't keep the value` };
}

const dataBox = (label: string) => byLabel('input[type="checkbox"]', new RegExp('^' + escapeRe(label), 'i'));
const permissionName = (label: string) => label.match(/^(.+?) justification\b/i)?.[1] ?? label.replace(PERMISSION_LABEL, '');

function read(section: Section) {
  const pick = (table: Record<string, Field>) => Object.fromEntries(Object.entries(table).map(([k, f]) => [k, readField(f)]));
  if (section === 'listing') {
    return {
      ...pick(LISTING),
      images: { icon: !!uploadBox('icon')?.querySelector('img'), smallTile: !!uploadBox('smallTile')?.querySelector('img'), marquee: !!uploadBox('marquee')?.querySelector('img'), screenshots: imageCount(uploadBox('screenshot', true)) },
    };
  }
  if (section === 'language') return { language: currentLanguage(), ...pick(LANGUAGE), screenshots: imageCount(uploadBox('screenshot', false)) };
  if (section === 'test') return pick(TEST);
  const permissions: Record<string, string> = {};
  for (const ta of allByLabel('textarea', PERMISSION_LABEL)) {
    const label = labelOf(ta);
    if (!/^Host permission/i.test(label)) permissions[permissionName(label)] = ta.value;
  }
  const yes = byLabel('input[type="radio"]', REMOTE_CODE.yes);
  const no = byLabel('input[type="radio"]', REMOTE_CODE.no);
  return {
    ...pick(PRIVACY),
    permissions,
    remoteCode: yes?.checked ? true : no?.checked ? false : null,
    remoteCodeAsked: !!(yes || no),
    dataCollected: (Object.entries(DATA_TYPES) as [DataTypeKey, string][]).filter(([, l]) => dataBox(l)?.checked).map(([k]) => k),
  };
}

/** Fetches a job file from the worker (it holds the files the CLI sent). */
async function blobOf(ref: ImageRef): Promise<Blob> {
  const r = await (globalThis as any).chrome.runtime.sendMessage({ type: 'agent:blob', path: ref.path }) as { base64?: string; type?: string; error?: string };
  if (!r?.base64) throw new Error(r?.error ?? `${ref.path} not available`);
  return new Blob([Uint8Array.from(atob(r.base64), (c) => c.charCodeAt(0))], { type: r.type });
}

/** The console's full-size image behind a thumbnail. */
const original = (src: string) => { try { return /googleusercontent\.com$/.test(new URL(src, location.href).hostname) ? src.replace(/=[^/]*$/, '') + '=s0' : src; } catch { return src; } };

/** A 16×16 colour print of an image on white, and its size: recompression barely moves it, a new picture does. */
async function print(blob: Blob) {
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(16, 16);
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 16, 16);
  g.drawImage(bitmap, 0, 0, 16, 16);
  const size = [bitmap.width, bitmap.height];
  bitmap.close();
  return { size, px: g.getImageData(0, 0, 16, 16).data };
}

/** True when the console already shows this picture (same size, same look). Any doubt: false, so it uploads. */
async function sameImage(local: Blob, img: HTMLImageElement | undefined): Promise<boolean> {
  if (!img?.src) return false;
  try {
    const [a, b] = await Promise.all([print(local), fetch(original(img.src), { credentials: 'omit' }).then((r) => r.blob()).then(print)]);
    if (a.size[0] !== b.size[0] || a.size[1] !== b.size[1]) return false;
    let diff = 0;
    for (let i = 0; i < a.px.length; i += 4) diff += Math.abs(a.px[i]! - b.px[i]!) + Math.abs(a.px[i + 1]! - b.px[i + 1]!) + Math.abs(a.px[i + 2]! - b.px[i + 2]!);
    return diff / (256 * 3) < 6;
  } catch { return false; }
}

/** check: compare only (pending review), never upload; a difference comes back as changed. */
async function putImages(images: ImageValues, local: boolean, check = false): Promise<FieldResult[]> {
  const out: FieldResult[] = [];
  for (const slot of ['icon', 'smallTile', 'marquee'] as const) {
    const ref = images[slot];
    if (!ref) continue;
    const box = uploadBox(slot);
    try {
      if (!box) throw new Error('upload not found');
      const blob = await blobOf(ref);
      if (await sameImage(blob, boxImages(box)[0])) { out.push({ field: slot, ok: true, changed: false, text: `${slot}: unchanged` }); continue; }
      if (check) { out.push({ field: slot, ok: true, text: `${slot}: differs` }); continue; }
      await uploadImage(box, blob, ref.path.split('/').pop()!, slot);
      out.push({ field: slot, ok: true, text: `${slot}: uploaded` });
    } catch (e) { out.push({ field: slot, ok: false, text: `${slot}: ${(e as Error).message}` }); }
  }
  if (images.screenshots !== undefined) {
    const box = uploadBox('screenshot', !local);
    try {
      if (!box) throw new Error('upload not found');
      const refs = images.screenshots ?? [];
      const shown = boxImages(box);
      const blobs = await Promise.all(refs.map(blobOf));
      if (shown.length === refs.length && (await Promise.all(blobs.map((b, i) => sameImage(b, shown[i])))).every(Boolean)) {
        out.push({ field: 'screenshots', ok: true, changed: false, text: refs.length ? 'screenshots: unchanged' : 'screenshots: none, unchanged' });
        return out;
      }
      if (check) { out.push({ field: 'screenshots', ok: true, text: 'screenshots: differ' }); return out; }
      await clearImages(box);
      for (const [i, ref] of refs.entries()) await uploadImage(box, blobs[i]!, ref.path.split('/').pop()!, 'screenshot');
      const n = imageCount(box), want = refs.length;
      out.push({ field: 'screenshots', ok: n === want, text: want ? `screenshots: ${n}/${want} uploaded` : `screenshots: removed` });
    } catch (e) { out.push({ field: 'screenshots', ok: false, text: `screenshots: ${(e as Error).message}` }); }
  }
  return out;
}

async function fill(section: Section, values: Record<string, unknown>, images?: ImageValues): Promise<FieldResult[]> {
  const out: FieldResult[] = [];
  const table = section === 'listing' ? LISTING : section === 'language' ? LANGUAGE : section === 'test' ? TEST : PRIVACY;
  const saveLabel = SAVE_BUTTON[section === 'language' ? 'listing' : section];
  // Saved test instructions open read-only: Edit turns the form on.
  if (section === 'test' && !pageButton(saveLabel) && pageButton('Edit')) {
    pageButton('Edit')!.click();
    await waitFor(() => pageButton(saveLabel) && main().querySelector('textarea:not([disabled])'), { timeout: 8000 });
  }
  const cleanBefore = !!pageButton(saveLabel)?.disabled;
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) continue;
    if (section === 'privacy' && name === 'permissions') {
      for (const [perm, text] of Object.entries(value as Record<string, string>)) {
        out.push(byLabel('textarea', `${perm} justification`)
          ? { ...(await writeField(`${perm} justification`, permissionField(perm), text)), field: `permissions.${perm}` }
          : { field: `permissions.${perm}`, ok: false, text: `${perm}: the uploaded package doesn't request it` });
      }
    } else if (section === 'privacy' && name === 'remoteCode') {
      const radio = byLabel('input[type="radio"]', value ? REMOTE_CODE.yes : REMOTE_CODE.no);
      if (!radio) out.push({ field: name, ok: false, text: 'remote code: this item\'s Privacy tab doesn\'t ask' });
      else {
        if (!radio.checked) radio.click();
        out.push({ field: name, ok: !!(await waitFor(() => radio.checked, { timeout: 2000 })), text: `remote code → ${value ? 'yes' : 'no'}` });
      }
    } else if (section === 'privacy' && name === 'dataCollected') {
      const want = new Set(value as DataTypeKey[]);
      const bad: string[] = [];
      for (const [key, label] of Object.entries(DATA_TYPES) as [DataTypeKey, string][]) {
        const box = dataBox(label);
        if (!box) { bad.push(`${label} (not found)`); continue; }
        if (box.checked === want.has(key)) continue;
        if (box.disabled) { bad.push(`${label} (locked)`); continue; }
        press(box);
        if (!(await waitFor(() => box.checked === want.has(key), { timeout: 2000 }))) bad.push(label);
      }
      out.push({ field: name, ok: !bad.length, text: bad.length ? `data usage: not set: ${bad.join(', ')}` : `data usage → ${[...want].join(', ') || 'none'}` });
    } else if (table[name]) out.push(await writeField(name, table[name]!, value));
  }
  if (images) out.push(...(await putImages(images, section === 'language')));
  // The form must take the edit: a Save button that was off turns on. If it stays off, nothing registered.
  const wrote = out.filter((r) => r.ok && r.changed !== false);
  const saveOn = () => waitFor(() => pageButton(saveLabel)?.disabled === false, { timeout: 2500 });
  // A form that wasn't listening yet (just loaded) misses the first edit: type the text fields again.
  for (let round = 0; cleanBefore && wrote.length && round < 3 && !(await saveOn()); round++) {
    for (const r of wrote) {
      const f = table[r.field];
      const el = f?.kind === 'text' ? findText(f) : null;
      const want = values[r.field];
      if (el && typeof want === 'string') { setText(el, ''); setText(el, want); }
    }
  }
  if (cleanBefore && wrote.length && !(await saveOn())) {
    const why = `focus ${document.hasFocus() ? 'yes' : 'no'}, ${document.visibilityState}`;
    for (const r of wrote) { r.ok = false; r.text = `${r.text.replace(/: (set|cleared)$/, '')}: the console didn't register the change (${saveLabel} stayed off; ${why})`; }
  }
  return out;
}

/** Presses Save draft / Save changes; resolves only on the console's own "Item saved." (or an error). */
async function save(tab: SubTab): Promise<{ ok: boolean; text: string }> {
  const label = SAVE_BUTTON[tab];
  const live = () => [...document.querySelectorAll('[aria-live], [role="alert"], [role="status"]')].map((e) => clean((e as HTMLElement).innerText)).filter((t) => t && t.length < 300);
  for (let attempt = 0; attempt < 2; attempt++) {
    const button = pageButton(label);
    if (!button) return { ok: false, text: `${label}: button not found` };
    // Uploads still processing keep the button off for a while.
    if (button.disabled) await waitFor(() => pageButton(label)?.disabled === false, { timeout: 60000, every: 300 });
    if (pageButton(label)?.disabled) return { ok: false, text: `${label} is disabled: the console didn't take the changes (a field may be over its limit or locked)` };
    // A message counts when it is new, or when the console writes it again (the same "Item saved." twice).
    const before = new Set(live());
    let rewritten = false;
    const savedText = /\b(item|draft|changes?) saved\b/i;
    const watch = new MutationObserver((list) => {
      for (const m of list) {
        const region = (m.target instanceof Element ? m.target : m.target.parentElement)?.closest<HTMLElement>('[aria-live], [role="alert"], [role="status"]');
        if (region && savedText.test(region.innerText)) rewritten = true;
      }
    });
    watch.observe(document.body, { subtree: true, childList: true, characterData: true });
    pageButton(label)!.click();
    const r = await waitFor(() => {
      const now = live();
      const bad = now.find((t) => /\b(couldn.t|could not|can.t|unable to|failed to) save\b|\berror\b/i.test(t));
      if (bad) return { ok: false, text: bad };
      const said = now.find((t) => savedText.test(t) && (!before.has(t) || rewritten));
      if (said) return { ok: true, text: said };
      // Test instructions confirm by turning read-only (Edit shows, Save goes).
      if (tab === 'test' && !pageButton(label) && pageButton('Edit')) return { ok: true, text: 'saved (the form turned read-only)' };
      return null;
    }, { timeout: 45000, every: 150 }).finally(() => watch.disconnect());
    if (r) {
      await waitFor(() => !live().some((t) => /\bsaving\b/i.test(t)), { timeout: 15000 });
      return r;
    }
  }
  return { ok: false, text: `${label}: the console didn't confirm the save` };
}

/** Whether Submit for review is on; if not, the console's own reasons ("Why can't I submit?"). Never submits. */
async function submitState(): Promise<{ enabled: boolean; reasons: string[] }> {
  const submit = () => pageButton('Submit for review');
  await waitFor(submit, { timeout: 8000 });
  if (!submit()) return { enabled: false, reasons: ['Submit for review isn\'t on the page'] };
  if (!submit()!.disabled) return { enabled: true, reasons: [] };
  const why = [...document.querySelectorAll<HTMLElement>('a, button, span')].find((e) => /^Why can.t I submit\?$/.test(clean(e.innerText)));
  if (!why) return { enabled: false, reasons: [] };
  why.click();
  const dialog = await waitFor(() => [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')].find((d) => /Unable to publish/i.test(d.innerText)), { timeout: 5000 });
  if (!dialog) return { enabled: false, reasons: [] };
  const reasons = dialog.innerText.split('\n').map(clean)
    .filter((t) => t && !/^(Unable to publish|OK|Close)$/i.test(t) && !/^Address the issues below/i.test(t));
  [...dialog.querySelectorAll('button')].find((b) => /^(OK|Close)$/i.test(clean(b.innerText)))?.click();
  return { enabled: false, reasons };
}

/** push --submit only: Submit for review, then the dialog's own Submit, options left as they are. Confirmed by "Pending review". */
async function submit(): Promise<{ ok: boolean; text: string }> {
  const button = pageButton('Submit for review');
  if (!button || button.disabled) return { ok: false, text: 'Submit for review is off' };
  button.click();
  const confirm = await waitFor(() => [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')]
    .flatMap((d) => [...d.querySelectorAll<HTMLButtonElement>('button')]).find((b) => visible(b) && /^Submit( for review)?$/i.test(clean(b.innerText))), { timeout: 8000 });
  if (!confirm) return { ok: false, text: 'the submit dialog didn\'t open' };
  if (confirm.disabled) return { ok: false, text: 'the submit dialog\'s button is off' };
  confirm.click();
  const done = await waitFor(() => (/Status:\s*Pending review/i.test(document.body.innerText) ? true : null), { timeout: 60000, every: 500 });
  return done ? { ok: true, text: 'Submitted for review (status: Pending review)' } : { ok: false, text: 'pressed Submit, but the status didn\'t turn to Pending review within 60 s: check the console' };
}

async function report(kind: 'installs' | 'impressions' | 'users' | 'ratings' | 'support', range: RangeChoice) {
  const itemId = state().itemId ?? '';
  if (kind === 'support') {
    const records: string[] = [];
    const ctx = { records: [], ok: () => {}, fail: (t: string) => records.push(t), skip: () => {}, info: () => {}, progress: () => {}, check: () => {} } as unknown as RunContext;
    return { issues: await readSupport(ctx), problems: records };
  }
  await waitFor(() => main().querySelector('table, [role="grid"], svg'), { timeout: 15000 });
  const ranged = await chooseRange(range);
  const rows = ranged?.blocks ? flatten(ranged.blocks, itemId) : flatten(pageBlocks(), itemId);
  return { csv: rows.length ? metricCsv(rows) : null, summary: { range: ranged?.label ?? 'page default', ...summarize(rows), ...(kind === 'ratings' ? { page: ratingsHeadline() } : {}) } };
}

/** Full-size originals of the images a section shows, for pull/Extract. */
async function readImages(section: 'listing' | 'language') {
  const grab = async (src: string) => {
    const res = await fetch(original(src), { credentials: 'omit' });
    let blob = await res.blob();
    if (!/image\/(png|jpeg)/.test(blob.type)) {
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
      blob = await canvas.convertToBlob({ type: 'image/png' });
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { base64: btoa(s), type: blob.type };
  };
  const out: Record<string, { base64: string; type: string }[]> = {};
  const slots: [string, HTMLElement | null][] = section === 'listing'
    ? [['icon', uploadBox('icon')], ['smallTile', uploadBox('smallTile')], ['marquee', uploadBox('marquee')], ['screenshots', uploadBox('screenshot', true)]]
    : [['screenshots', uploadBox('screenshot', false)]];
  for (const [name, box] of slots) {
    const srcs = boxImages(box).map((i) => i.src).filter(Boolean);
    out[name] = [];
    for (const src of srcs) { try { out[name]!.push(await grab(src)); } catch { /* left out */ } }
  }
  return out;
}

export async function runCommand(c: DriverCommand): Promise<unknown> {
  switch (c.cmd) {
    case 'state': return state();
    case 'read': return c.images && (c.section === 'listing' || c.section === 'language') ? { ...read(c.section), files: await readImages(c.section) } : read(c.section);
    case 'fill': return fill(c.section, c.values, c.images);
    case 'compareImages': return putImages(c.images, c.local, true);
    case 'selectLanguage': return { ok: await switchLanguage(c.code) };
    case 'save': return save(c.tab);
    case 'submitState': return submitState();
    case 'submit': return submit();
    case 'focusSubmit':
      // "Ready to submit" only when the console has Submit on.
      showFinished(c.problems.length || c.text ? null : pageButton('Submit for review') ?? null, c.problems,
        c.text ?? (!c.problems.length && pageButton('Submit for review')?.disabled ? 'Synced. Submit for review is off: check "Why can\'t I submit?"' : undefined));
      return {};
    case 'report': return report(c.kind, c.range);
  }
}

export { normLocale };

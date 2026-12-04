// The one moment CWS Agent asks for attention: when a whole push is finished,
// the console tab is brought to the front (by the worker) and the store's own
// submit button is pointed out. It is never clicked. Any click on the page, or
// 90 s, takes the highlight away.

const STYLE_ID = 'cwsagent-finish-style';
const LABEL_ID = 'cwsagent-finish-label';

function style() {
  if (document.getElementById(STYLE_ID)) return;
  const el = document.createElement('style');
  el.id = STYLE_ID;
  el.textContent = `
@keyframes cwsagent-pulse { 0%,100% { box-shadow: 0 0 0 3px #188038, 0 0 0 6px rgba(24,128,56,.35) } 50% { box-shadow: 0 0 0 3px #188038, 0 0 0 12px rgba(24,128,56,0) } }
.cwsagent-finish-target { animation: cwsagent-pulse 1.4s ease-in-out infinite !important; border-radius: 20px !important; }
#${LABEL_ID} { position: fixed; z-index: 2147483647; padding: 6px 10px; border-radius: 8px; font: 500 13px/18px "Google Sans", Roboto, system-ui, sans-serif;
  color: #fff; box-shadow: 0 2px 8px rgba(0,0,0,.25); pointer-events: none; white-space: nowrap; }`;
  document.head.append(el);
}

/**
 * The end of a sync, for the owner to act: "Everything is synced and ready to
 * submit" with the submit button pulsing, or "Synced with N problems" listing
 * them (no highlight), or any other message (sign in). Never clicks anything.
 */
export function showFinished(button: HTMLElement | null, problems: string[] | number, text?: string) {
  style();
  document.getElementById(LABEL_ID)?.remove();
  const list = Array.isArray(problems) ? problems : [];
  const n = Array.isArray(problems) ? problems.length : problems;
  const label = document.createElement('div');
  label.id = LABEL_ID;
  label.textContent = text ?? (n ? `Synced with ${n} problem${n > 1 ? 's' : ''}` : 'Everything is synced and ready to submit');
  for (const p of list.slice(0, 6)) {
    const line = document.createElement('div');
    line.textContent = `✗ ${p}`;
    line.style.cssText = 'font-weight:400;font-size:12px;white-space:normal;max-width:420px';
    label.append(line);
  }
  if (list.length > 6) { const more = document.createElement('div'); more.textContent = `…and ${list.length - 6} more (see the CLI report)`; label.append(more); }
  label.style.background = n || text ? (n ? '#d93025' : '#e37400') : '#188038';
  document.body.append(label);
  // Anchored under the store's own Submit/Publish button (highlighted or not), never over the buttons.
  const anchor = button ?? [...document.querySelectorAll<HTMLElement>('button')].find((b) => /^(Submit for review|Publish)$/.test((b.innerText || '').trim())) ?? null;
  const place = () => {
    const r = anchor?.getBoundingClientRect();
    if (r && r.width) {
      // Below the button, so it never covers Save draft beside it.
      label.style.top = `${r.bottom + 10}px`;
      label.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
    } else { label.style.top = '140px'; label.style.right = '16px'; }
  };
  place();
  const highlight = !!button && !n && !text;
  if (highlight) { button!.scrollIntoView({ block: 'nearest' }); button!.classList.add('cwsagent-finish-target'); }
  const clear = () => {
    button?.classList.remove('cwsagent-finish-target');
    label.remove();
    removeEventListener('pointerdown', clear, true);
    removeEventListener('resize', place);
    clearTimeout(timer);
  };
  const timer = window.setTimeout(clear, 90000);
  addEventListener('pointerdown', clear, true);
  addEventListener('resize', place);
}

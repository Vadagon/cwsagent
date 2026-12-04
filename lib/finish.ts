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
 * Points out the submit button: green pulse and "Sync is completed" when all went
 * well; with problems, only a label ("Sync finished with N problems") and no
 * highlight on the button.
 */
export function showFinished(button: HTMLElement | null, problems: number) {
  style();
  document.getElementById(LABEL_ID)?.remove();
  const label = document.createElement('div');
  label.id = LABEL_ID;
  label.textContent = problems ? `Sync finished with ${problems} problem${problems > 1 ? 's' : ''}` : 'Sync is completed';
  label.style.background = problems ? '#d93025' : '#188038';
  document.body.append(label);
  const place = () => {
    const r = button?.getBoundingClientRect();
    if (r && r.width) {
      label.style.top = `${Math.max(8, r.top + r.height / 2 - 15)}px`;
      label.style.left = '';
      label.style.right = `${Math.max(8, window.innerWidth - r.left + 12)}px`;
    } else { label.style.top = '16px'; label.style.right = '16px'; }
  };
  place();
  if (button && !problems) { button.scrollIntoView({ block: 'nearest' }); button.classList.add('cwsagent-finish-target'); }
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

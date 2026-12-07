// Follows the host page's light or dark look. The Web Store console and Partner
// Center paint their own background (the console has its own theme switch), so
// the page's computed background decides, not only the system setting. The
// shadow-root CSS reads `data-theme` on the host.

function isDark(): boolean {
  for (const el of [document.querySelector('main'), document.body, document.documentElement]) {
    if (!el) continue;
    const m = getComputedStyle(el).backgroundColor.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/);
    if (!m || (m[4] !== undefined && Number(m[4]) === 0)) continue; // transparent: look further up
    const [r = 0, g = 0, b = 0] = [m[1], m[2], m[3]].map(Number);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
  }
  return matchMedia('(prefers-color-scheme: dark)').matches;
}

/** Keeps host[data-theme] in step with the page. Returns a stop function. */
export function followTheme(host: HTMLElement): () => void {
  const apply = () => {
    const theme = isDark() ? 'dark' : 'light';
    if (host.dataset.theme !== theme) host.dataset.theme = theme;
  };
  apply();
  // Theme switches change classes or styles on the page's top elements; the
  // console also re-renders main on navigation.
  const observer = new MutationObserver(apply);
  for (const el of [document.documentElement, document.body]) observer.observe(el, { attributes: true, attributeFilter: ['class', 'style'] });
  const media = matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', apply);
  const timer = window.setInterval(apply, 2000);
  return () => { observer.disconnect(); media.removeEventListener('change', apply); clearInterval(timer); };
}

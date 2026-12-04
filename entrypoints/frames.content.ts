// Chrome runs no animation frames in a hidden tab, and the console re-renders
// (Save buttons turning on, upload previews) on animation frames. While the tab
// is hidden, frame callbacks run on a timer instead, so a background job sees
// the same page a visible tab would. A visible tab uses the browser's own frames.
export default defineContentScript({
  matches: ['https://chrome.google.com/webstore/devconsole/*'],
  world: 'MAIN',
  runAt: 'document_start',
  main() {
    const nativeRequest = window.requestAnimationFrame.bind(window);
    const nativeCancel = window.cancelAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb: FrameRequestCallback) =>
      (document.visibilityState === 'hidden' ? -window.setTimeout(() => cb(performance.now()), 16) : nativeRequest(cb));
    window.cancelAnimationFrame = (id: number) => (id < 0 ? window.clearTimeout(-id) : nativeCancel(id));
  },
});

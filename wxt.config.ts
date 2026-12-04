import { defineConfig } from 'wxt';

// Build: dist/ (load unpacked). Release: `npm run release` moves the ZIPs that
// `wxt zip` writes next to the build into release/.
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  outDir: 'dist',
  outDirTemplate: '',
  zip: {
    artifactTemplate: '{{name}}-{{version}}-{{browser}}.zip',
    sourcesTemplate: '{{name}}-{{version}}-sources.zip',
  },
  manifest: {
    name: '__MSG_extName__',
    default_locale: 'en',
    short_name: 'CWSAgent',
    description: '__MSG_extDescription__',
    minimum_chrome_version: '116',
    icons: { 16: 'icons/16.png', 32: 'icons/32.png', 48: 'icons/48.png', 128: 'icons/128.png' },
    action: { default_title: 'CWSAgent', default_icon: { 16: 'icons/16.png', 32: 'icons/32.png' } },
    // storage: pairings. 127.0.0.1: the cwsagent CLI's local bridge (lib/bridge.ts), nothing else.
    // alarms: wakes the worker to keep watching for CLI jobs while a console tab is open (no warning shown).
    // The two consoles (the content scripts' own sites, so no new warning): the worker finds and reuses
    // the item's open console tab; without them it sees no console tabs and opens a new one each time.
    permissions: ['storage', 'alarms'],
    host_permissions: ['http://127.0.0.1/*', 'https://chrome.google.com/webstore/devconsole/*', 'https://partner.microsoft.com/*/dashboard/microsoftedge/*'],
  },
});

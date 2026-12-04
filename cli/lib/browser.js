// Opening the saved browser and profile at a console URL, and finding which
// profile has CWS Agent installed.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const currentOs = () => (process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux');

/** $HOME, ${VAR}, %VAR% and a leading ~ in a saved path. */
export function expand(path) {
  if (!path) return path;
  return String(path)
    .replace(/^~(?=$|[\\/])/, homedir())
    .replace(/\$\{(\w+)\}|\$(\w+)/g, (m, a, b) => { const name = a ?? b; return process.env[name] ?? (name === 'HOME' ? homedir() : m); })
    .replace(/%(\w+(?:\(x86\))?)%/g, (m, name) => process.env[name] ?? m);
}

// Where each browser keeps its profiles when no --user-data-dir is given.
const DEFAULT_DATA = {
  mac: {
    chrome: 'Library/Application Support/Google/Chrome', edge: 'Library/Application Support/Microsoft Edge',
    brave: 'Library/Application Support/BraveSoftware/Brave-Browser', chromium: 'Library/Application Support/Chromium',
    arc: 'Library/Application Support/Arc/User Data',
  },
  win: {
    chrome: 'Google/Chrome/User Data', edge: 'Microsoft/Edge/User Data', brave: 'BraveSoftware/Brave-Browser/User Data', chromium: 'Chromium/User Data',
  },
  linux: { chrome: '.config/google-chrome', edge: '.config/microsoft-edge', brave: '.config/BraveSoftware/Brave-Browser', chromium: '.config/chromium' },
};

const APPS = {
  mac: { chrome: 'Google Chrome', edge: 'Microsoft Edge', brave: 'Brave Browser', chromium: 'Chromium', arc: 'Arc' },
  win: {
    chrome: '%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe', edge: '%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe',
    brave: '%ProgramFiles%\\BraveSoftware\\Brave-Browser\\Application\\brave.exe', chromium: 'chromium.exe',
  },
  linux: { chrome: 'google-chrome', edge: 'microsoft-edge', brave: 'brave-browser', chromium: 'chromium' },
};

export function userDataDir(browser) {
  const os = browser?.os ?? currentOs();
  const saved = expand(browser?.launch?.userDataDir);
  if (saved) return saved;
  const rel = DEFAULT_DATA[os]?.[browser?.brand ?? 'chrome'];
  if (!rel) return null;
  return os === 'win' ? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), rel) : join(homedir(), rel);
}

const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

/** Profile folders (Default, Profile 2, …) in a user-data dir that have the extension installed or loaded unpacked. */
export function profilesWith(dataDir, extensionId) {
  if (!dataDir || !extensionId || !existsSync(dataDir)) return [];
  let names = [];
  try { names = readdirSync(dataDir); } catch { return []; }
  return names.filter((name) => {
    if (!(name === 'Default' || /^Profile \d+$/.test(name))) return false;
    const dir = join(dataDir, name);
    if (existsSync(join(dir, 'Extensions', extensionId))) return true;
    return ['Secure Preferences', 'Preferences'].some((f) => !!readJson(join(dir, f))?.extensions?.settings?.[extensionId]);
  });
}

/**
 * Whether the saved browser profile is running now (macOS and Linux, from the
 * process list): its main process, with the same --user-data-dir (or none).
 */
export function profileRunning(browser) {
  const os = currentOs();
  if (os === 'win') return null;
  const launch = browser?.launch ?? {};
  const app = launch.app || APPS[os]?.[browser?.brand ?? 'chrome'] || APPS[os].chrome;
  let lines = [];
  try { lines = execFileSync('ps', ['-axo', 'command'], { encoding: 'utf8' }).split('\n'); } catch { return null; }
  const bin = os === 'mac' ? `/${app}.app/Contents/MacOS/` : `/${app}`;
  const dir = launch.userDataDir ? expand(launch.userDataDir) : null;
  return lines.some((l) => l.includes(bin) && !l.includes('--type=')
    && (dir ? l.includes(`--user-data-dir=${dir}`) : !l.includes('--user-data-dir=')));
}

/**
 * Opens url in the saved browser and profile without bringing it to the front:
 * macOS `open -g` (background). A running default profile gets the URL as a
 * document (no new instance); a running separate profile gets it through its
 * own binary; a profile that isn't running is started with its flags.
 */
export function openBrowser(browser, url) {
  const os = currentOs();
  const launch = browser?.launch ?? {};
  const brand = browser?.brand ?? 'chrome';
  const app = launch.app || APPS[os]?.[brand] || APPS[os].chrome;
  const args = [];
  if (launch.userDataDir) args.push(`--user-data-dir=${expand(launch.userDataDir)}`);
  if (launch.profileDirectory) args.push(`--profile-directory=${launch.profileDirectory}`);
  for (const a of Array.isArray(launch.args) ? launch.args : []) args.push(String(a));
  args.push(url);
  let cmd;
  let argv;
  if (os === 'mac') {
    const running = profileRunning(browser);
    if (running && !launch.userDataDir) [cmd, argv] = ['open', ['-g', '-a', app, url]];
    else if (running) [cmd, argv] = [`/Applications/${app}.app/Contents/MacOS/${app}`, args];
    else [cmd, argv] = ['open', ['-g', '-n', '-a', app, '--args', ...args]];
  } else [cmd, argv] = [expand(app), args];
  const name = `${app}${launch.profileDirectory ? ` (${launch.profileDirectory})` : ''}`;
  return new Promise((resolve, reject) => {
    const viaOpen = cmd === 'open';
    const child = spawn(cmd, argv, { detached: !viaOpen, stdio: 'ignore', windowsHide: true });
    child.once('error', (e) => reject(new Error(`Couldn't start ${app}: ${e.message}`)));
    // macOS: `open` returns at once and says whether the app exists.
    if (viaOpen) child.once('exit', (code) => (code === 0 ? resolve(name) : reject(new Error(`macOS couldn't open "${app}". Set browser.launch.app in cwsagent.json to the browser's app name.`))));
    else child.once('spawn', () => { child.unref(); resolve(name); });
  });
}

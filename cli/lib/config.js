// meta/cwsagent.json: the pairing with one CWS Agent install, written by the AI
// from the prompt the extension copies. It holds a key, so it must stay out of git.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

export const CONFIG = 'cwsagent.json';
const KEY = /^cwsa_[A-Za-z0-9_-]{32,}$/;

export class CliError extends Error {}

export function readConfig(meta) {
  const file = join(meta, CONFIG);
  if (!existsSync(meta)) throw new CliError(`No folder at ${meta}. Run this in the extension's project, or pass the meta folder: cwsagent push path/to/meta`);
  if (!existsSync(file)) throw new CliError(`${file} is missing. Open the item in the store console, press Copy prompt on the CWS Agent card and give that prompt to your AI.`);
  let cfg;
  try { cfg = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new CliError(`${file} isn't valid JSON: ${e.message}`); }
  if (cfg.version !== 1) throw new CliError(`${file}: version ${cfg.version ?? 'missing'}; this cwsagent reads version 1.`);
  if (typeof cfg.pairingKey !== 'string' || !KEY.test(cfg.pairingKey)) throw new CliError(`${file}: pairingKey is missing or malformed. Copy the prompt from the CWS Agent card again.`);
  if (!cfg.chrome?.itemId && !cfg.edge?.productId) throw new CliError(`${file}: neither chrome.itemId nor edge.productId is set.`);
  return cfg;
}

export function writeConfig(meta, cfg) {
  writeFileSync(join(meta, CONFIG), JSON.stringify(cfg, null, 2) + '\n');
}

/** True when git tracks meta/cwsagent.json (the key would be committed). False outside a repo or without git. */
export function trackedByGit(meta) {
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', CONFIG], { cwd: meta, stdio: 'ignore' });
    return true;
  } catch { return false; }
}

/** Whether meta/.gitignore names cwsagent.json (a hint only; git decides). */
export function ignoredHint(meta) {
  const file = join(meta, '.gitignore');
  return existsSync(file) && readFileSync(file, 'utf8').split(/\r?\n/).some((l) => l.trim().replace(/^\//, '') === CONFIG);
}

/** The command that stops git tracking the file, from where the user is. */
export const untrackCommand = (meta) => `git rm --cached ${relative(process.cwd(), join(meta, CONFIG)) || CONFIG}`;

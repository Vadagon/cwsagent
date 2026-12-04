// {{secret:name}} in store/publish.json (a reviewer licence in test instructions)
// is filled from the gitignored meta/secrets.json; the push sends a temporary
// filled copy and the committed file stays as it is.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Swaps the publish.json entry of `found` for a filled copy. Returns the copy's path, or null. */
export function fillSecrets(meta, found) {
  const entry = found.files.find((f) => f.path.endsWith('/store/publish.json'));
  if (!entry) return null;
  const text = readFileSync(entry.abs, 'utf8');
  if (!/\{\{secret:[\w.-]+\}\}/.test(text)) return null;
  const file = join(meta, 'secrets.json');
  if (!existsSync(file)) { found.errors.push('store/publish.json uses {{secret:…}} but meta/secrets.json is missing'); return null; }
  try { execFileSync('git', ['ls-files', '--error-unmatch', 'secrets.json'], { cwd: meta, stdio: 'ignore' }); found.errors.push('meta/secrets.json is tracked by git: git rm --cached it and add it to meta/.gitignore'); return null; } catch { /* not tracked */ }
  let secrets;
  try { secrets = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { found.errors.push(`meta/secrets.json isn't valid JSON: ${e.message}`); return null; }
  const missing = [];
  const filled = text.replace(/\{\{secret:([\w.-]+)\}\}/g, (m, name) => {
    if (typeof secrets[name] !== 'string') { missing.push(name); return m; }
    return JSON.stringify(secrets[name]).slice(1, -1);
  });
  if (missing.length) { found.errors.push(`meta/secrets.json has no ${missing.join(', ')}`); return null; }
  const copy = join(tmpdir(), `cwsagent-publish-${process.pid}-${Date.now()}.json`);
  writeFileSync(copy, filled, { mode: 0o600 });
  entry.abs = copy;
  entry.size = Buffer.byteLength(filled);
  return copy;
}

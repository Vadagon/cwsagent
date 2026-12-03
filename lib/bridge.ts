// Background side of the local bridge: the cwsagent CLI listens on 127.0.0.1,
// on the first free port of 47615–47618. Every request carries the item's
// pairing key; the CLI also sees this extension's chrome-extension:// Origin.
// Nothing is sent anywhere else.
import type { Found, Job, StoreName } from './agent';
import { adopt, installId, pairingFor, pairings } from './pairing';

export const PORTS = [47615, 47616, 47617, 47618];
const base = (port: number) => `http://127.0.0.1:${port}/v1`;

async function keyFor(store: StoreName, id: string) {
  const p = await pairingFor(store, id);
  if (!p) throw new Error('This item isn’t paired. Copy the prompt again.');
  return p.key;
}

const headers = (key: string, extra: Record<string, string> = {}) => ({ Authorization: `Bearer ${key}`, ...extra });

/** Asks each bridge port for this item's job. null: no CLI is waiting for it. publisherId: the page's, for a publisher-wide key. */
export async function findJob(store: StoreName, id: string, publisherId?: string | null): Promise<{ found: Found | null; paired: boolean }> {
  const p = await pairingFor(store, id, publisherId);
  if (!p) return { found: null, paired: false };
  const install = await installId();
  for (const port of PORTS) {
    try {
      const res = await fetch(`${base(port)}/job`, {
        credentials: 'omit', cache: 'no-store',
        headers: headers(p.key, { 'X-CWSAgent-Item': id, 'X-CWSAgent-Install': install }),
        signal: AbortSignal.timeout(1500),
      });
      if (res.status === 200) {
        const { job } = await res.json() as { job: Job };
        if (job?.itemId === id && job.store === store) {
          // Through the publisher's key: remember the item, so files and reports find the key.
          if (store === 'chrome' && p.chrome?.itemId !== id && publisherId) {
            await adopt(p.key, { itemId: id, publisherId, consoleUrl: `https://chrome.google.com/webstore/devconsole/${publisherId}/${id}/edit`, storeUrl: `https://chromewebstore.google.com/detail/${id}`, name: null, languages: [] });
          }
          return { found: { port, job }, paired: true };
        }
      }
      // 204: this CLI has no job for the item; 401: it belongs to another pairing.
    } catch { /* nothing listening on this port */ }
  }
  return { found: null, paired: true };
}

function base64(bytes: ArrayBuffer): string {
  let text = '';
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i += 0x8000) text += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(text);
}

async function checked(res: Response) {
  if (res.ok) return res;
  const body = await res.json().catch(() => null) as { error?: string } | null;
  throw new Error(body?.error || `The cwsagent CLI answered ${res.status}.`);
}

const failed = () => new Error('The cwsagent CLI stopped. Run the push again.');

export async function jobFile(store: StoreName, id: string, port: number, job: string, path: string) {
  const key = await keyFor(store, id);
  const res = await fetch(`${base(port)}/file?job=${encodeURIComponent(job)}&path=${encodeURIComponent(path)}`, { credentials: 'omit', headers: headers(key) })
    .catch(() => { throw failed(); });
  await checked(res);
  return { base64: base64(await res.arrayBuffer()), type: res.headers.get('content-type')?.split(';')[0] ?? 'application/octet-stream' };
}

export async function post(store: StoreName, id: string, port: number, path: string, body: unknown) {
  const key = await keyFor(store, id);
  const res = await fetch(`${base(port)}${path}`, {
    method: 'POST', credentials: 'omit', headers: headers(key, { 'Content-Type': 'application/json' }), body: JSON.stringify(body),
  }).catch(() => { throw failed(); });
  await checked(res);
  return {};
}

// A pulled ZIP arrives from the page in parts; it's sent once complete.
const pulls = new Map<string, Uint8Array[]>();
export async function pullPart(store: StoreName, id: string, port: number, job: string, part: number, data: string, last: boolean) {
  const parts = pulls.get(job) ?? [];
  parts[part] = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  pulls.set(job, parts);
  if (!last) return {};
  pulls.delete(job);
  const key = await keyFor(store, id);
  const res = await fetch(`${base(port)}/pull?job=${encodeURIComponent(job)}`, {
    method: 'POST', credentials: 'omit', headers: headers(key, { 'Content-Type': 'application/zip' }), body: new Blob(parts as BlobPart[], { type: 'application/zip' }),
  }).catch(() => { throw failed(); });
  await checked(res);
  return {};
}

/** The console asked to sign in: tell every CLI waiting on a Chrome item, so it stops with that reason. */
export async function reportLogin() {
  for (const p of await pairings()) {
    if (!p.chrome) continue;
    const { found } = await findJob('chrome', p.chrome.itemId, p.chrome.publisherId);
    if (found) await post('chrome', p.chrome.itemId, found.port, '/report', { job: found.job.id, tab: null, records: [], done: true, loginRequired: true }).catch(() => {});
  }
  return {};
}

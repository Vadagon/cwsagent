// Pairings between store items and an extension project's meta/ folder, kept
// in chrome.storage.local (background worker only). Each pairing has one key
// that the AI saves to meta/cwsagent.json; the local bridge (the cwsagent CLI)
// must present it. installId tells the CLI it reached this browser profile.
import type { ChromeFacts, EdgeFacts, Pairing, StoreName } from './agent';

const PAIRINGS = 'pairings';
const INSTALL = 'installId';

const local = () => browser.storage.local;

function randomId(bytes: number) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A random ID made once per browser profile. */
export async function installId(): Promise<string> {
  const saved = (await local().get(INSTALL))[INSTALL] as string | undefined;
  if (saved) return saved;
  const id = randomId(12);
  await local().set({ [INSTALL]: id });
  return id;
}

export async function pairings(): Promise<Pairing[]> {
  return ((await local().get(PAIRINGS))[PAIRINGS] as Pairing[] | undefined) ?? [];
}
const save = (all: Pairing[]) => local().set({ [PAIRINGS]: all });

const idOf = (p: Pairing, store: StoreName) => (store === 'chrome' ? p.chrome?.itemId : p.edge?.productId);

export async function pairingFor(store: StoreName, id: string): Promise<Pairing | null> {
  return (await pairings()).find((p) => idOf(p, store) === id) ?? null;
}

/**
 * The pairing for a store item, made when there is none. Copying the prompt
 * again keeps the key, so a meta/ folder that has it keeps working. join: the
 * key of another pairing this item should share (an Edge product joining its
 * Chrome item's meta/ folder).
 */
export async function pair(store: StoreName, facts: ChromeFacts | EdgeFacts, join?: string): Promise<Pairing> {
  const all = await pairings();
  const id = store === 'chrome' ? (facts as ChromeFacts).itemId : (facts as EdgeFacts).productId;
  let p = all.find((x) => idOf(x, store) === id) ?? (join ? all.find((x) => x.key === join) : undefined);
  if (!p) {
    p = { key: `cwsa_${randomId(24)}`, createdAt: Date.now() };
    all.push(p);
  }
  if (store === 'chrome') p.chrome = facts as ChromeFacts; else p.edge = facts as EdgeFacts;
  await save(all);
  return p;
}

/** Forgets an item's pairing. The key stops working for every store in it. */
export async function revoke(store: StoreName, id: string) {
  await save((await pairings()).filter((p) => idOf(p, store) !== id));
}

export async function recordPush(store: StoreName, id: string, summary: Pairing['lastPush']) {
  const all = await pairings();
  const p = all.find((x) => idOf(x, store) === id);
  if (!p) return;
  p.lastPush = summary;
  await save(all);
}

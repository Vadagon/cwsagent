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

/**
 * The pairing for a store item. One key covers every Chrome item of a publisher:
 * with publisherId, an item without its own pairing falls back to that
 * publisher's (`cwsagent pair --map` writes the same key into each project).
 */
export async function pairingFor(store: StoreName, id: string, publisherId?: string | null): Promise<Pairing | null> {
  const all = await pairings();
  return all.find((p) => idOf(p, store) === id)
    ?? (store === 'chrome' && publisherId ? all.find((p) => p.chrome?.publisherId === publisherId) ?? null : null);
}

/** Records an item under its publisher's key (its first push through that key). */
export async function adopt(publisherKey: string, facts: ChromeFacts) {
  const all = await pairings();
  const from = all.find((p) => p.key === publisherKey);
  if (!from || all.some((p) => p.chrome?.itemId === facts.itemId)) return;
  all.push({ key: from.key, createdAt: from.createdAt, chrome: facts });
  await save(all);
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
  // A Chrome item of a publisher that already has a key gets that key, so one
  // meta/cwsagent.json pattern covers all the publisher's items.
  const publisher = store === 'chrome' && !p ? all.find((x) => x.chrome?.publisherId && x.chrome.publisherId === (facts as ChromeFacts).publisherId) : undefined;
  if (!p) {
    p = publisher ? { key: publisher.key, createdAt: publisher.createdAt } : { key: `cwsa_${randomId(24)}`, createdAt: Date.now() };
    all.push(p);
  }
  if (store === 'chrome') p.chrome = facts as ChromeFacts; else p.edge = facts as EdgeFacts;
  await save(all);
  return p;
}

/** Revokes an item's key: it stops working for every item and store that shares it. */
export async function revoke(store: StoreName, id: string, publisherId?: string | null) {
  const all = await pairings();
  const key = (await pairingFor(store, id, publisherId))?.key;
  await save(all.filter((p) => idOf(p, store) !== id && (!key || p.key !== key)));
}

export async function recordPush(store: StoreName, id: string, summary: Pairing['lastPush']) {
  const all = await pairings();
  const p = all.find((x) => idOf(x, store) === id);
  if (!p) return;
  p.lastPush = summary;
  await save(all);
}

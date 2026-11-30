// Selective pushes: --only / --except field groups and --languages. The job
// carries the resolved `fields` (never empty) and `languages` (null: all).
import { CliError } from './config.js';

export const FIELDS = ['descriptions', 'videos', 'screenshots:global', 'screenshots:localized', 'icon', 'tiles', 'details', 'privacy', 'test'];
const NAMES = [...FIELDS.slice(0, 2), 'screenshots', ...FIELDS.slice(2)];

const expand = (list) => list.flatMap((g) => (g === 'screenshots' ? ['screenshots:global', 'screenshots:localized'] : [g]));

/** The groups a push fills, from --only or --except (neither: all). */
export function resolveFields(only, except) {
  if (only && except) throw new CliError('--only and --except can\'t be combined');
  const given = only ?? except;
  if (given) {
    const bad = given.filter((g) => !NAMES.includes(g));
    if (bad.length) throw new CliError(`Unknown field group${bad.length > 1 ? 's' : ''}: ${bad.join(', ')}. Groups: ${NAMES.join(', ')}`);
    if (!given.length) throw new CliError(`${only ? '--only' : '--except'} needs at least one group: ${NAMES.join(', ')}`);
  }
  const fields = only ? FIELDS.filter((f) => expand(only).includes(f)) : except ? FIELDS.filter((f) => !expand(except).includes(f)) : [...FIELDS];
  if (!fields.length) throw new CliError('--except leaves nothing to push');
  return fields;
}

/** Store tabs the groups need, in the store's order. */
export function tabsFor(store, fields) {
  const has = (...g) => g.some((x) => fields.includes(x));
  const listing = has('descriptions', 'videos', 'screenshots:global', 'screenshots:localized', 'icon', 'tiles') || (store === 'chrome' && has('details'));
  if (store === 'edge') return [has('details') && 'properties', has('privacy') && 'privacy', listing && 'listing'].filter(Boolean);
  return [listing && 'listing', has('privacy') && 'privacy', has('test') && 'test'].filter(Boolean);
}

/** "videos", "descriptions, icon (de, fr)" for messages. */
export const label = (fields, languages) =>
  `${fields.length === FIELDS.length ? 'everything' : fields.join(', ')}${languages ? ` (${languages.join(', ')})` : ''}`;

/** What the selection leaves untouched, or null. */
export function untouched(fields, languages) {
  const left = FIELDS.filter((f) => !fields.includes(f));
  const parts = [left.length ? left.join(', ') : '', languages ? `languages other than ${languages.join(', ')}` : ''].filter(Boolean);
  return parts.length ? parts.join('; ') : null;
}

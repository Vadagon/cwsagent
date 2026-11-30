// Selective pushes: `cwsagent push --only videos`, `--except screenshots`,
// `--languages de,fr`. The CLI resolves the selection into the job's `fields`
// (never empty) and `languages` (null: all). Here it becomes ListingOptions for
// the Chrome Store listing fill, and a package trimmed to the selection for
// everything else (Privacy, Test, Edge), so every fill leaves the rest alone.
import { normLocale } from './dashboard';
import type { ListingOptions, Package } from './types';

export const FIELDS = [
  'descriptions', 'videos', 'screenshots:global', 'screenshots:localized', 'icon', 'tiles', 'details', 'privacy', 'test',
] as const;
export type Field = (typeof FIELDS)[number];

/** A job's selection; old CLIs send neither key, which means everything. */
export function selection(job: { fields?: string[]; languages?: string[] | null }) {
  const fields = (job.fields?.length ? job.fields.filter((f): f is Field => (FIELDS as readonly string[]).includes(f)) : [...FIELDS]);
  return { fields, languages: job.languages?.length ? job.languages : null };
}

export const isAll = (fields: Field[], languages: string[] | null) => !languages && FIELDS.every((f) => fields.includes(f));

/** "videos", "descriptions, icon (de, fr)" for the card's Done state. */
export const selectionLabel = (fields: Field[], languages: string[] | null) =>
  isAll(fields, languages) ? 'everything' : `${fields.join(', ')}${languages ? ` (${languages.join(', ')})` : ''}`;

/** What the selection leaves untouched, for the report. */
export function untouched(fields: Field[], languages: string[] | null): string | null {
  const left = FIELDS.filter((f) => !fields.includes(f));
  const parts = [left.length ? left.join(', ') : '', languages ? `languages other than ${languages.join(', ')}` : ''].filter(Boolean);
  return parts.length ? `Not selected, left as they are: ${parts.join('; ')}` : null;
}

export function listingOptions(fields: Field[], languages: string[] | null): ListingOptions {
  return {
    descriptions: fields.includes('descriptions'), videos: fields.includes('videos'),
    globalScreenshots: fields.includes('screenshots:global'), localizedImages: fields.includes('screenshots:localized'),
    icon: fields.includes('icon'), tiles: fields.includes('tiles'), details: fields.includes('details'), languages,
  };
}

/** Both choices must allow a group: the push's selection and the user's fill options in Settings. */
export const bothOptions = (a: ListingOptions, b: ListingOptions): ListingOptions => ({
  descriptions: a.descriptions && b.descriptions, videos: a.videos && b.videos, globalScreenshots: a.globalScreenshots && b.globalScreenshots,
  localizedImages: a.localizedImages && b.localizedImages, icon: a.icon && b.icon, tiles: a.tiles && b.tiles, details: a.details && b.details,
  languages: a.languages ?? b.languages ?? null,
});

/** The package with only the selected groups and languages; unselected data is removed so no fill touches it. */
export function selectPackage(pkg: Package, fields: Field[], languages: string[] | null): Package {
  const has = (f: Field) => fields.includes(f);
  const inLanguages = (code: string) => !languages || languages.some((l) => normLocale(l) === normLocale(code));
  const details = { ...pkg.details };
  if (!has('details')) for (const k of ['category', 'officialUrl', 'homepageUrl', 'supportUrl', 'matureContent', 'edgeCategory'] as const) delete details[k];
  if (!has('videos')) delete details.promoVideo;
  const images = { ...pkg.images, screenshots: has('screenshots:global') ? pkg.images.screenshots : [] };
  if (!has('icon')) { delete images.icon; delete images.edgeLogo; }
  if (!has('tiles')) { delete images.smallTile; delete images.marquee; }
  const langs: Package['languages'] = {};
  for (const [code, l] of Object.entries(pkg.languages)) {
    if (!inLanguages(code)) continue;
    const lang = { ...l };
    if (!has('descriptions')) { delete lang.description; delete lang.searchTerms; }
    if (!has('videos')) delete lang.promoVideo;
    if (!has('screenshots:localized')) delete lang.screenshots;
    langs[code] = lang;
  }
  return {
    ...pkg, details, images, languages: langs,
    privacy: has('privacy') ? pkg.privacy : {},
    test: has('test') ? pkg.test : null,
  };
}

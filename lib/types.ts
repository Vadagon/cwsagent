export type DataTypeKey =
  | 'pii' | 'health' | 'financial' | 'authentication' | 'communications'
  | 'location' | 'webHistory' | 'userActivity' | 'websiteContent';

export interface Details {
  category?: string;
  officialUrl?: string;
  homepageUrl?: string;
  supportUrl?: string;
  matureContent?: boolean;
  promoVideo?: string;
  /** Partner Center category, when it differs from the Chrome one. */
  edgeCategory?: string;
}

export interface Language {
  description?: string;
  promoVideo?: string;
  /** Partner Center's name for this language ("Portuguese (Brazil)"). */
  edgeName?: string;
  /** Edge search terms: up to 7, each ≤ 30 characters. */
  searchTerms?: string[];
  /** Keys into Package.blobs, in display order. */
  screenshots?: string[];
}

export interface Images {
  icon?: string;
  smallTile?: string;
  marquee?: string;
  screenshots: string[];
  /** Edge store logo, 300×300. Edge falls back to the icon without it. */
  edgeLogo?: string;
}

/** Store ids and the release package from a meta/store/publish.json drop. */
export interface Publish {
  chromeItemId?: string;
  edgeProductId?: string;
  /** Key into Package.blobs. */
  packageZip?: string;
  version?: string;
  manual: { store: 'chrome' | 'edge'; step: string }[];
}

export interface Privacy {
  singlePurpose?: string;
  permissions?: Record<string, string>;
  hostPermission?: string;
  remoteCode?: boolean;
  remoteCodeJustification?: string;
  dataCollected?: DataTypeKey[];
  privacyPolicyUrl?: string;
}

export interface TestInstructions {
  username?: string;
  password?: string;
  instructions?: string;
}

/** Everything one dropped listing package holds. */
export interface Package {
  name: string;
  itemId: string | null;
  loadedAt: number;
  details: Details;
  languages: Record<string, Language>;
  images: Images;
  privacy: Privacy;
  test: TestInstructions | null;
  notes: string[];
  blobs: Record<string, Blob>;
  publish?: Publish;
  /** publish.json screenshotsExact: a screenshot set meta/ doesn't list is removed, not kept. */
  screenshotsExact?: boolean;
}

export interface FileEntry {
  path: string;
  blob: Blob;
}

export type PageKind = 'listing' | 'privacy' | 'distribution' | 'test'
  | 'installs' | 'impressions' | 'users' | 'ratings' | 'support' | 'item' | 'other';

export interface Page {
  kind: PageKind;
  itemId?: string;
}

export type RecordStatus = 'ok' | 'fail' | 'skip' | 'info';

export interface RunRecord {
  status: RecordStatus;
  text: string;
  /** Offered with a Copy button when a value could not be written. */
  copy?: string;
  /** Push field group (lib/fields.ts) and _locales code, for the per-language report and the rerun command. "*": every group of that language. */
  group?: string;
  lang?: string;
  /** A read-back after Save draft: ok is verified, fail is a mismatch. */
  verify?: boolean;
}

/**
 * How every apply/extract step reports. ok means the value was read back from
 * the page as written; check() throws Stopped once the user pressed Stop.
 */
export interface RunContext {
  records: RunRecord[];
  ok(text: string): void;
  fail(text: string, copy?: string): void;
  skip(text: string): void;
  info(text: string): void;
  progress(text: string): void;
  check(): void;
}

export interface PlanStep {
  text: string;
  destructive?: boolean;
  warn?: boolean;
}

/** What a Store listing fill touches. Each maps to a push field group (lib/fields.ts). */
export interface ListingOptions {
  descriptions: boolean;
  /** Global and per-language promo videos. */
  videos: boolean;
  localizedImages: boolean;
  globalScreenshots: boolean;
  icon: boolean;
  /** Small promo tile and marquee. */
  tiles: boolean;
  /** Category, official/homepage/support URLs, mature content. */
  details: boolean;
  /** Per-language groups only for these _locales codes; null: all. */
  languages?: string[] | null;
  /** The global promo video too (default yes with videos; a retry sets it only when it failed). */
  globalVideo?: boolean;
}

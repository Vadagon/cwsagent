// Every field CWS Agent reads or writes on the Chrome Web Store console, by
// sub-tab, in one table. Labels are the console's visible labels (live console,
// Oct–Dec 2026). The driver (lib/driver.ts) is the only user.
import type { DataTypeKey } from './types';

export type SubTab = 'listing' | 'privacy' | 'test';

/** Sub-tab paths after /devconsole/<publisher>/<item>. */
export const PATHS: Record<SubTab, string> = { listing: '/edit', privacy: '/edit/privacy', test: '/testcredentials' };
export const SAVE_BUTTON: Record<SubTab, string> = { listing: 'Save draft', privacy: 'Save draft', test: 'Save changes' };

type Text = { kind: 'text'; sel: 'input' | 'textarea' | 'textarea, input'; label: RegExp | string };
type Select = { kind: 'select'; list: string };
type Switch = { kind: 'switch'; label: RegExp };
export type Field = Text | Select | Switch;

/** Store listing, the same in every language. */
export const LISTING: Record<string, Field> = {
  category: { kind: 'select', list: 'Category' },
  officialUrl: { kind: 'select', list: 'Official URL' },
  homepageUrl: { kind: 'text', sel: 'input', label: /^Homepage URL/ },
  supportUrl: { kind: 'text', sel: 'input', label: /^Support URL/ },
  matureContent: { kind: 'switch', label: /^Mature content/ },
  promoVideo: { kind: 'text', sel: 'input', label: /^Global promo video/ },
};

/** Store listing, per editing language (switched with the Language picker). */
export const LANGUAGE: Record<string, Field> = {
  description: { kind: 'text', sel: 'textarea', label: /^Description/ },
  promoVideo: { kind: 'text', sel: 'input', label: /^Localized promo video/ },
};

/** Privacy. Permission justifications are found by "<permission> justification". */
export const PRIVACY: Record<string, Field> = {
  singlePurpose: { kind: 'text', sel: 'textarea, input', label: /^Single purpose description/ },
  hostPermission: { kind: 'text', sel: 'textarea', label: /^Host permission justification/ },
  remoteCodeJustification: { kind: 'text', sel: 'textarea, input', label: /^Justification$/ },
  privacyPolicyUrl: { kind: 'text', sel: 'textarea, input', label: /^Privacy policy URL/ },
};
export const permissionField = (name: string): Field => ({ kind: 'text', sel: 'textarea', label: `${name} justification` });
export const PERMISSION_LABEL = / justification$/i;
export const REMOTE_CODE = { yes: /^Yes, I am using remote code/, no: /^No, I am not using remote code/ };

/** Data-usage checkboxes, matched on how their label starts (it carries an example line too). */
export const DATA_TYPES: Record<DataTypeKey, string> = {
  pii: 'Personally identifiable information',
  health: 'Health information',
  financial: 'Financial and payment information',
  authentication: 'Authentication information',
  communications: 'Personal communications',
  location: 'Location',
  webHistory: 'Web history',
  userActivity: 'User activity',
  websiteContent: 'Website content',
};
/** Certifications: never ticked by CWS Agent. */
export const CERTIFICATION = /^I do not (sell|use)/;

/** Test instructions. */
export const TEST: Record<string, Field> = {
  username: { kind: 'text', sel: 'input', label: 'Username' },
  password: { kind: 'text', sel: 'input', label: 'Password' },
  instructions: { kind: 'text', sel: 'textarea', label: 'Additional instructions' },
};

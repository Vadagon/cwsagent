# meta/ format

CWS Agent syncs the extension project's `meta/` folder with its store listing (`push` fills and saves; you submit). It reads
`store/publish.json` when present, else the `listing.json` layout. `pull` writes the `listing.json`
layout to `meta/live/`.

```text
meta/
  cwsagent.json          pairing (written from the Copy prompt; gitignored)
  store/publish.json     manifest written by `cwsagent pack`; paths relative to meta/
  listing.json           details, privacy, test instructions
  descriptions/ screenshots/ promo/ edge/ store/icon-128.png   files publish.json names
```

Everything is optional. Whatever `meta/` leaves out stays as it is in the console, except promo
videos: one `meta/` doesn't have is cleared.

## store/publish.json

[publish.schema.json](publish.schema.json). Written by `cwsagent pack meta --zip <release.zip>`.

| Key | Holds |
|---|---|
| `details` | `category`, `edgeCategory`, `officialUrl`, `homepageUrl`, `supportUrl`, `matureContent`, `promoVideo` |
| `privacy` | `singlePurpose`, `permissions.<name>`, `hostPermission`, `remoteCode`, `remoteCodeJustification`, `dataCollected`, `privacyPolicyUrl` |
| `testInstructions` | `username`, `password`, `instructions` (≤ 500 characters) |
| `images` | `icon`, `smallTile`, `marquee`, `edgeLogo`, `screenshots[]` |
| `languages.<code>` | `description` (text file), `screenshots[]`, `promoVideo`, `searchTerms` (Edge), `inPackage` |
| `package` | `version`, `locales`, `source` (the release ZIP; never uploaded) |
| `stores` | `chrome.itemId`, `publisherId`; `edge.productId` |

`screenshotsExact: true` makes each screenshot set exactly what `meta/` lists: a set it doesn't list
is removed. `{{secret:name}}` anywhere in publish.json (a reviewer licence in test instructions) is
filled from the gitignored `meta/secrets.json` (`{ "name": "…" }`) when pushing. Privacy answers
take at most 1,000 characters each.

`pack` takes per-language videos from `listing.json` `languages.<code>.promoVideo` (or
`promoVideoByLanguage`). A URL or video left out is left as it is in the console; `""` clears it.
Owner-approved claims go in `listing.json` as
`"claimsApproved": [{ "phrase", "reason" }]`.

## listing.json layout

```text
meta/
  listing.json
  images/icon.png  images/small-tile.png  images/marquee.png  images/screenshots/1.png … 5.png
  languages/<code>/description.txt
  languages/<code>/screenshots/1.png … 5.png
```

```json
{
  "category": "Developer Tools",
  "homepageUrl": "https://example.com",
  "promoVideo": "https://www.youtube.com/watch?v=XXXXXXXXXXX",
  "languages": { "de": { "promoVideo": "https://www.youtube.com/watch?v=YYYYYYYYYYY" } },
  "privacy": {
    "singlePurpose": "The one job, in user terms.",
    "permissions": { "storage": "Saves the user's settings." },
    "hostPermission": "Why it needs these sites.",
    "remoteCode": false,
    "dataCollected": ["websiteContent"],
    "privacyPolicyUrl": "https://example.com/privacy"
  },
  "testInstructions": { "instructions": "Steps for the reviewer." }
}
```

`dataCollected` keys: `pii`, `health`, `financial`, `authentication`, `communications`,
`location`, `webHistory`, `userActivity`, `websiteContent`. An empty list unticks them all.

## Limits

| Item | Size / limit |
|---|---|
| Store icon | 128×128 PNG, full-bleed (not the padded package icon); `pack --store-icon` makes one |
| Small tile | 440×280 |
| Marquee | 1400×560 |
| Screenshots | 1280×800 or 640×400, up to 5 per set; a set replaces that language's (or the global) set |
| Edge logo | 300×300 |
| Description | plain text, ≤ 16,000 characters (Edge: 10,000) |

PNG or JPEG. Screenshots and tiles with alpha are sent as JPEG.

## Languages

Codes are Chrome `_locales` codes (`en`, `pt_BR`, `es_419`, `he`). The console offers only the
languages in the uploaded package; others wait for a package that has them. Name and short
description come from the package (`_locales/<code>/messages.json`), not from `meta/`.

Never set: certifications, distribution, pricing, visibility, the package.

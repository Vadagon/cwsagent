# cwsagent

Command line for [CWS Agent](../README.md): pushes an extension project's `meta/` listing folder into
the Chrome Web Store developer console (or Edge Partner Center) that is open in your browser, and
pulls the live listing back. Made to be run by your AI in the extension's folder. Node 18 or later,
no dependencies. Guide: https://extensiontower.com/instructions/cws-agent

```bash
npx -y cwsagent push meta
```

## Commands

```text
cwsagent push [meta] [--only <groups> | --except <groups>] [--languages <codes>] [--save]
              [--tabs listing,privacy,test] [--store chrome|edge] [--no-open] [--timeout 300]
cwsagent pull [meta] [--no-open] [--timeout 300]
cwsagent status [meta] [--map <extensions.json>]
cwsagent pack [meta] [--zip <release.zip>] [--write-locales] [--allow-claims]
cwsagent pair --map <extensions.json> [--from meta/cwsagent.json] [--root <folder>]
```

| | |
|---|---|
| `push` | Checks `meta/`, opens the console in the paired browser, sends the files, prints each tab's result. Exits 1 on any failure. |
| `pull` | Saves the live Chrome listing into `meta/live/` (`listing.json`, `images/`, `languages/`), replacing what was there. |
| `status` | Shows the pairing, the browser profile, whether CWS Agent is installed there, the languages a push fills and those waiting for the package, whether `store/publish.json` is out of date, a missing `edge.productId`, and the last push. Opens nothing. With `--map`: one line per mapped project, then the projects with no `edge.productId`. |
| `pack` | Writes `meta/store/publish.json` from the META.md layout and the release ZIP, read where it is (`--zip`; default: the newer of `store/package.zip` and the newest ZIP in `../release/`). Then checks it against `publish.schema.json` (built-in, no dependencies) and runs the claim check. Exits 1 on problems. |
| `pair` | Writes `meta/cwsagent.json` (and its `meta/.gitignore` line) into every project of an `extensions.json` map, from one paired `cwsagent.json` (`--from`, default `meta/cwsagent.json`). |
| `--zip` | `pack`: the release ZIP, read in place. |
| `--store-icon` | `pack`: writes a full-bleed `meta/store/icon-128.png` from the largest package icon (release ZIP's manifest icons or the project's icon files), cropped to its art and scaled down to 128. Never overwrites, never upscales. `pack` and `push` warn when the store icon has ≥ 8 px of transparent padding (the store would show it small). |
| `--write-locales` | `pack`: copies `meta/locales/<code>/messages.json` into the project's `_locales/` (or `public/_locales/`) for codes it doesn't have. Never overwrites. Then build and upload a new package. |
| `--allow-claims` | `pack`/`push`: report contradicted claims (below) as warnings instead of errors. |
| `--map` | `pair`/`status`: `{ publisherId, extensions: [{ slug, itemId, publisherId? }] }`. Projects are found by item ID (`store/publish.json`, `listing.json` or `cwsagent.json`) under the map's repository (`--root` to change). The map is never changed. |
| `meta` | The folder; `meta` by default. |
| `--only` | Fill only these field groups, comma-separated (below). |
| `--except` | Fill everything but these groups. Can't be combined with `--only`. |
| `--languages` | `_locales` codes, comma-separated: descriptions, localized screenshots and localized videos only for these. Global groups are unaffected. |
| `--save` | Press **Save draft** / **Save changes** (Edge: **Save & Continue**) after each tab, wait for the save, go on. Without it CWS Agent fills one tab and waits for you to save and open the next. |
| `--tabs` | A coarser filter on the tabs the groups need. Chrome: `listing`, `privacy`, `test`. Edge: `properties`, `privacy`, `listing`. |
| `--store` | `chrome` (default when `chrome.itemId` is set) or `edge`. |
| `--no-open` | Don't open the browser; open the item yourself. |
| `--timeout` | Seconds CWS Agent may stay silent before the CLI gives up (default 300). A long push keeps going as long as progress arrives. |

## Field groups

| Group | Fills | Tab |
|---|---|---|
| `descriptions` | Full description per language (Edge: also search terms) | Store listing |
| `videos` | Global and per-language promo videos. Videos `meta/` lacks are cleared only when this group is pushed | Store listing |
| `screenshots` | Both of the next two | Store listing |
| `screenshots:global` | The global set (Edge: each language's default set) | Store listing |
| `screenshots:localized` | Per-language sets | Store listing |
| `icon` | Store icon (Edge: logo) | Store listing |
| `tiles` | Small promo tile and marquee | Store listing |
| `details` | Category, official, homepage and support URLs, mature content | Store listing (Edge: Properties) |
| `privacy` | Single purpose, permissions, host permission, remote code, data usage, privacy policy URL | Privacy |
| `test` | Test instructions | Test instructions |

With neither `--only` nor `--except`, everything is pushed. The push opens only the tabs the
groups need (`--only privacy` opens Privacy only) and sends only the files they need
(`--only videos` sends `store/publish.json` and no images). Unknown groups or languages stop the
push before anything opens. The job carries `fields` (the resolved groups, `screenshots`
expanded, never empty) and `languages` (or null), and the report lists what was left untouched.

```bash
npx -y cwsagent push meta --only videos
npx -y cwsagent push meta --only descriptions --languages de,fr
npx -y cwsagent push meta --except screenshots --save
```

## What push checks first

- `store/publish.json` is current. Push stops and says to run `cwsagent pack` when `listing.json`,
  `descriptions/`, `locales/`, `screenshots/`, `promo/`, `edge/`, `data/keywords.json` or
  `data/dashboard.json` changed after it, or a release ZIP of this extension has a newer version
  than the one it was packed from.
- **Claims.** When the privacy answers declare data collection (data-usage boxes, or telemetry,
  analytics, error/crash reports or a license check in the answers), "no tracking", "no
  analytics", "fully local", "100% local", "nothing leaves your …" and similar in `descriptions/`,
  `languages/*/description.txt` and the screenshot/tile strings (`visuals/strings`) stop the push
  (`--allow-claims` makes them warnings). "One click" always gets a warning to check it's true.
- It prints which languages will be pushed and which wait for the package (in `meta/`, not in the
  uploaded `_locales`), with their codes.
- `meta/cwsagent.json` exists, is version 1 and has a `pairingKey`.
- git doesn't track `meta/cwsagent.json`; otherwise it stops and prints `git rm --cached meta/cwsagent.json`.
- `store/publish.json` (and every file it names) or the `listing.json` / `languages/` / `images/` layout is there.
- Images are PNG or JPEG at the store's sizes (icon 128×128, small tile 440×280, marquee
  1400×560, screenshots 1280×800 or 640×400, Edge logo 300×300), read from their headers.
- At most 5 screenshots per set; descriptions at most 16,000 characters (Edge: warns over 10,000).
- Descriptions for languages the console doesn't offer (`chrome.languages`) are listed as skipped.

Only the files the selected groups need are sent. `store/package.zip` is never sent.

## One key per publisher

The key a CWS Agent card copies covers every Chrome item of that publisher. Copy the prompt on
one item, save it as that project's `meta/cwsagent.json`, then:

```bash
cwsagent pair --map scripts/publishing/extensions.json --from meta/cwsagent.json
```

writes a `cwsagent.json` with the same key into each mapped project of the same publisher (items
of another publisher are listed: copy the prompt on one of theirs). CWS Agent accepts the key on
any item page of the publisher. After a push or pull, the console's own facts (the publisher in its
address, the console URL, the item's name and languages) are written back to `cwsagent.json`, so an
inferred `publisherId` is corrected. Revoking the key on any item stops it for all of them.

## How it reaches the browser

The CLI starts a bridge on `127.0.0.1`, on the first free port of 47615–47618, and opens the saved
console URL with `browser.launch` from `cwsagent.json`:

- macOS: `open -na "<app>" --args [--user-data-dir=…] [--profile-directory=…] <args> <url>`
- Windows: `"<exe>" [--user-data-dir=…] [--profile-directory=…] <args> <url>`
- Linux: `<binary> …` the same way

When `launch.profileDirectory` is empty and `browser.extensionId` is found in exactly one profile
(`<userDataDir>/<profile>/Extensions/<id>`, or `extensions.settings` in its Preferences), the CLI
saves that profile. After each run it writes back the browser facts that worked and `lastPush` /
`lastPull`.

**An open console is reused.** Every console page with CWS Agent asks the bridge every 2.5 s
whether a job is waiting (a "peek": no item, nothing claimed). The CLI waits up to 4.5 s for that
before launching anything. When an open page answers, CWS Agent focuses the item's tab if one is
open (matched on the item ID in its address, any publisher path or sub-tab; the page then moves to
the job's tab itself), or opens the item in that window, and the CLI launches nothing. The browser
is started only when no console page is open.

**One page per job.** CWS Agent's background worker gives each item's running job to one tab:
the first tab that claims it. Another tab of the same item shows "Running in another tab" and
fills nothing. When that tab closes or leaves the item, another tab can take the job over (a
reload keeps it in the same tab). A second push for an item whose push is still running, from a
retry or another CLI, is refused: its CLI exits 1 with "Another push for this item is already
running in the browser", and no tab is opened for it.

CWS Agent also looks for a job when a console page of a paired item loads (and every 2 s for 15
minutes after **Copy prompt**). It fills, then reports each tab. The CLI exits non-zero with a
reason when the browser never answers (closed, or CWS Agent not in that profile), when the open
page is another item, when the console asks to sign in, or on timeout.

## Bridge protocol

Every request must come from the extension (`Origin: chrome-extension://…`; web pages' Origins get
403), name the bridge by `127.0.0.1` or `localhost`, and carry `Authorization: Bearer <pairingKey>`
(401 otherwise).

| Request | Answer |
|---|---|
| `GET /v1/job` with `X-CWSAgent-Item: <itemId>`, `X-CWSAgent-Install: <installId>` | 200 `{job: {id, kind: "push"\|"pull", store: "chrome"\|"edge", itemId, tabs: […], save, files: [{path, size, type}], fields: […], languages: […]\|null}}`, or 204 when there is no job for that item |
| `GET /v1/job` with `X-CWSAgent-Peek: 1` (no item) | 200 `{job: {id, kind, store, itemId}}` while the job is unclaimed, else 204. Claims nothing. |
| `GET /v1/file?job=<id>&path=<path>` | The file's bytes. Only files listed in the job. |
| `POST /v1/progress` `{job, text}` | 200 |
| `POST /v1/report` `{job, tab, records: [{status, text}], done, browser, loginRequired?, item?: {itemId, publisherId, consoleUrl, name, languages}}` | 200 |
| `POST /v1/pull?job=<id>` with a ZIP body | 200 |

File paths are relative to the folder that holds `meta/` (`meta/store/publish.json`).

## Never

CWS Agent never submits for review, ticks the data-use certifications, changes visibility or
uploads a package, with or without `--save`.

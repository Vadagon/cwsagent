# cwsagent

Command line for [CWS Agent](../README.md): pushes an extension project's `meta/` listing folder into
the Chrome Web Store developer console (or Edge Partner Center) that is open in your browser, and
pulls the live listing back. Made to be run by your AI in the extension's folder. Node 18 or later,
no dependencies. Guide: https://extensiontower.com/instructions/cws-agent

## Update in one go

**Rules (one console tab, one run):**

- Open the console once. Every command (push, a rerun, pull, status) reuses that tab: CWS
  Agent's worker watches for the CLI while any console tab is open and focuses the item's tab,
  or moves an open console tab to the item. The CLI opens the browser only when no console tab
  answers within 10 s.
- `status` never opens or moves a tab.
- Keep the console window in front while a push runs: Chrome stalls background tabs, so CWS
  Agent asks to be brought to the front and waits until it is.
- Don't `pull` after a push: the read-back after Save draft is the check.
- Rerun only a printed `Rerun:` command, at most once.
- On "Saved but not kept" (exit 2), stop and tell the owner: it's a CWS Agent bug, and a third
  identical push is refused until `meta/` changes (or `--force`).
- To start over, reload the console tab; never open another.


```bash
npx -y cwsagent pack meta --zip <release.zip>   # publish.json, schema, claims, language gap
npx -y cwsagent status meta                     # pairing, live console languages, what will wait
npx -y cwsagent push meta --save                # fill, save, read back: ends verified
```

Then read the summary at the top of the push report. Exit 0 means every field was saved and read
back as written. If anything is left, the summary's **Rerun** line is the one command that redoes
exactly that (for example `npx -y cwsagent push meta --save --only videos --languages pt_BR,vi`):
run only it. Never push again to double-check, and don't pull to compare: the read-back already
did.

What a push does to get there:

- **Every group, every language, one line each.** A push with no `--only` includes everything,
  promo videos too. The report has a line per language with each group's outcome (description
  written / unchanged / nothing in meta/, video set / cleared / unchanged, screenshots replaced /
  none in meta/), and a line for every global field, "nothing in meta/" included. Nothing is
  skipped silently.
- **Live languages.** At the start CWS Agent reads the languages from the console itself; a
  language it doesn't offer (the uploaded package lacks it) is reported as waiting for the package.
  `cwsagent.json` `chrome.languages` is refreshed from that list, never used to decide.
- **No long silences.** Each step has its own limit and retries in place: a language switch
  re-opens the picker up to twice more, a field is typed again up to twice, an upload or screenshot
  set is tried once more, and Save draft is pressed a second time if the save didn't stick. A
  heartbeat reaches the CLI every 15 s while work goes on (and while a push without `--save` waits
  for you), so `--timeout` only fires when the browser really stopped answering.
- **Retry in the run.** After the main pass, every failed field or language is tried once more
  before the report.
- **Read back.** With `--save`, after each tab is saved the page reloads and CWS Agent checks what
  the console kept: descriptions, each language's video, screenshot counts, details, tiles, every
  privacy answer including the data types, test instructions. Each is reported verified or
  mismatch.

## Summary block

```text
── Summary ──────────────────────────────────────────
Item:      Playbar – Video Controls (mbimekcjagcbokfbomfmgjmjaalkhlph)
Console:   version 1.3.0 · 55 languages (live)
Languages: 52 pushed · 3 waiting for the package: am sw ta
Groups:    everything
Saved:     yes
Verified:  214/214 ✓
Result:    ✓ 230 · ✗ 0 · – 9 skipped
─────────────────────────────────────────────────────
```

A step that failed to run (timeout, language switch, upload) gets a `Rerun:` line and exit 1. A
field that was saved but read back differently gets "Saved but not kept" and exit 2: no rerun.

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
| `--force` | `push`: run a push that was saved but not kept twice with `meta/` unchanged. |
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

## What push checks first (in under a second)

- `store/publish.json` is current. Push stops and says to run `cwsagent pack` when `listing.json`,
  `descriptions/`, `locales/`, `screenshots/`, `promo/`, `edge/`, `data/keywords.json` or
  `data/dashboard.json` changed after it, or a release ZIP of this extension has a newer version
  than the one it was packed from.
- **Claims.** Checked by `pack` too, each phrase with its file and line. Once the owner confirms
  a phrase is true, record it in `meta/listing.json` and it is accepted from then on (a new or
  reworded phrase is still flagged):
  `"claimsApproved": [{ "phrase": "no tracking", "reason": "Analytics is opt-in and off by default" }]`.
  When the privacy answers declare data collection (data-usage boxes, or telemetry,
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
| `GET /v1/job` with `X-CWSAgent-Item: <itemId>`, `X-CWSAgent-Install: <installId>` | 200 `{job: {id, kind: "push"\|"pull"\|"status", store: "chrome"\|"edge", itemId, tabs: […], save, files: [{path, size, type}], fields: […], languages: […]\|null}}`, or 204 when there is no job for that item |
| `GET /v1/job` with `X-CWSAgent-Peek: 1` (no item) | 200 `{job: {id, kind, store, itemId}}` while the job is unclaimed, else 204. Claims nothing. |
| `GET /v1/file?job=<id>&path=<path>` | The file's bytes. Only files listed in the job. |
| `POST /v1/progress` `{job, text, facts?: {languages, live, version}}` (facts at job start and for `status`) | 200 |
| `POST /v1/report` `{job, tab, records: [{status, text, group?, lang?, verify?}], done, browser, loginRequired?, item?: {itemId, publisherId, consoleUrl, name, languages}}` | 200 |
| `POST /v1/pull?job=<id>` with a ZIP body | 200 |

File paths are relative to the folder that holds `meta/` (`meta/store/publish.json`).

## Never

CWS Agent never submits for review, ticks the data-use certifications, changes visibility or
uploads a package, with or without `--save`.

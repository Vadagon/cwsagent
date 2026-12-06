# cwsagent

Syncs an extension project's `meta/` folder with its Chrome Web Store (or Edge Add-ons) listing,
through the CWS Agent extension in the open store console. Node 18+, no dependencies.
Guide: https://extensiontower.com/instructions/cws-agent

## Run it

Not on npm (`npx -y cwsagent` and `npm install cwsagent` fail with 404). From GitHub:
`npx -y github:Vadagon/cwsagent <command> meta` — npx downloads this repository into its cache on
the first run, then runs it; nothing to install globally. Or from a checkout:
`node <path to cwsagent>/cli/bin/cwsagent.js <command> meta`.

First time on a new computer: start the publishing window, sign in to Google in it and load CWS
Agent there before the first push ([README → First sync on a new computer](../README.md#first-sync-on-a-new-computer)).
The CLI opens `browser.launch.userDataDir` from `meta/cwsagent.json`; a folder nobody signed in to
opens as a fresh profile with Google's sign-in screen.

## Install and pair

1. Install CWS Agent in the browser you publish from (Chrome needs a window started with
   `--apps-gallery-url`; the extension's popup shows the command).
2. Open the item in the store console and press **Copy prompt** on the CWS Agent card.
3. Give the prompt to your AI in the extension's folder. It saves `meta/cwsagent.json` (gitignored).
   One key covers every item of that publisher; `cwsagent pair --map <extensions.json>` writes it
   into each mapped project. Revoking it (card Settings or popup) unpairs all of them.

## Commands

```text
cwsagent pack   [meta] [--zip <release.zip>] [--store-icon] [--write-locales]   writes and checks store/publish.json
cwsagent status [meta]                                                          pairing, console languages, what waits for the package
cwsagent push   [meta] [--no-save] [--submit] [--only <groups> | --except <groups>] [--languages <codes>] [--store edge]
cwsagent pull   [meta]                                                          live listing → meta/live/
```

## How a run works

The CLI checks `meta/`, offers one job on the bridge and prints the report; CWS Agent's background
worker does the rest. It reuses the item's console tab or opens one in the background, asks the page
for its state, and stops at once with one sentence if signed out. Pending review (the console is read-only) still compares: the
report lists what differs from `meta/`, writes nothing, and says to wait or cancel the review (⋮ → Cancel review).
Otherwise it reads each tab, compares it with `meta/`, fills only what differs, saves, reloads and
reads back what it wrote. Images are compared with the console's and uploaded only when they differ.
After a saved change it presses Save draft on the listing last, then checks Submit for review and reports the console's own reasons when it is off
(for example "Support URL is not reachable"). `pull` is the read, `status` is the state, `push` is the
whole pipeline. When something is left for the owner, it brings the console to the front on Store
listing; otherwise it closes any tab it opened. The report lists changed, unchanged, failed and skipped
fields with reasons. Exit 0: done; exit 1: something failed (the report says what).
Closing the console tab, or taking it to another page, stops the run at once with "Interrupted: …"
and the step it was on. The extension sends a heartbeat every 20 s; two minutes of silence (browser or
extension closed) ends the run too. Either way, run the push again: it writes only what still differs.

Nothing is submitted for review unless the owner asks for it: then the AI adds `--submit`, and CWS
Agent presses Submit for review only after a clean, saved, verified sync with Submit on. A field left
out of `meta/` stays as it is in the console; an empty string (`"supportUrl": ""`) clears it.

| Option | |
|---|---|
| `--no-save` | Fill only; you press Save draft (the next push starts from what the console saved) |
| `--submit` | Submit for review after a clean sync. Only when the owner asked for it |
| `--only` / `--except` | Field groups, comma-separated (below) |
| `--languages` | `_locales` codes; limits the per-language groups |
| `--store edge` | Edge Partner Center instead of the Chrome Web Store |
| `--zip` | `pack`: the release ZIP |
| `--store-icon` | `pack`: make a full-bleed `store/icon-128.png` from the largest package icon |
| `--write-locales` | `pack`: copy `meta/locales/<code>/messages.json` into `_locales/` for missing codes |
| `--allow-claims` | Accept copy claims the privacy answers contradict (or record them in `listing.json` `claimsApproved`) |

## Field groups

| Group | Fills | Tab |
|---|---|---|
| `descriptions` | Full description per language (Edge: also search terms) | Store listing |
| `videos` | Global and per-language promo videos | Store listing |
| `screenshots` | `screenshots:global` + `screenshots:localized` | Store listing |
| `screenshots:global` | Global set (Edge: each language's default) | Store listing |
| `screenshots:localized` | Per-language sets | Store listing |
| `icon` | Store icon (Edge: logo) | Store listing |
| `tiles` | Small tile, marquee | Store listing |
| `details` | Category, URLs, mature content | Store listing (Edge: Properties) |
| `privacy` | Single purpose, permissions, host access, remote code, data usage, policy URL | Privacy |
| `test` | Test instructions | Test instructions |

No `--only`/`--except`: everything. Formats and limits: [FORMAT.md](../FORMAT.md).

## Bridge protocol

HTTP on `127.0.0.1:47615–47618`. Every request: `Origin: chrome-extension://…` (other Origins 403),
`Authorization: Bearer <pairingKey>` (else 401). Paths are relative to the folder holding `meta/`.

| Request | Answer |
|---|---|
| `GET /v1/job` + `X-CWSAgent-Item`, `X-CWSAgent-Install` | 200 `{job: {id, kind: push\|pull\|status, store, itemId, tabs, save, files[{path,size,type}], fields, languages}}` or 204 |
| `GET /v1/job` + `X-CWSAgent-Peek: 1` | 200 `{job: {id, kind, store, itemId}}` while unclaimed, else 204 |
| `GET /v1/file?job=&path=` | File bytes (listed files only) |
| `POST /v1/progress` `{job, text, facts?: {languages, live, version}}` | 200 |
| `POST /v1/report` `{job, tab, records[{status, text, group?, lang?, verify?}], done, item?, loginRequired?}` | 200 |
| `POST /v1/pull?job=` (ZIP body) | 200 |

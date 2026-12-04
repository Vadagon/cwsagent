# cwsagent

Syncs an extension project's `meta/` folder with its Chrome Web Store (or Edge Add-ons) listing,
through the CWS Agent extension in the open store console. Node 18+, no dependencies.
Guide: https://extensiontower.com/instructions/cws-agent

## Run it

Not on npm yet. From GitHub: `npx -y github:Vadagon/cwsagent <command> meta`, or from a checkout:
`node <path to cwsagent>/cli/bin/cwsagent.js <command> meta`.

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
cwsagent push   [meta] [--no-save] [--only <groups> | --except <groups>] [--languages <codes>] [--store edge]
cwsagent pull   [meta]                                                          live listing → meta/live/
```

## Behavior

CWS Agent works in a background tab and shows progress on its toolbar badge. It brings the console
to the front only when the owner has something to do.

- **Sync** (a push that changes the listing): fills, saves and reads back in the background, then
  focuses the console with Submit for review pointed out ("Everything is synced and ready to
  submit"), or with the list of problems. The tab stays open.
- **Check** (`pull`, `status`, a push with nothing to change): reads in the background and closes
  any tab it opened. A console tab you had open stays as it is.

`push` fills the console from `meta/`, saves each tab and reads it back (`--no-save`: fill only). Its
report starts with a summary (languages pushed and waiting, saved, verified) and lists what changed
and what didn't, per group and language. Exit 0: done. Exit 1: some steps didn't run, and the
report prints the one command that finishes them. Exit 2: the console saved, but a field read back differently; tell the owner. An item in review is locked: nothing changes until the review ends.

| Option | |
|---|---|
| `--no-save` | Fill only; you press Save draft |
| `--only` / `--except` | Field groups, comma-separated (below) |
| `--languages` | `_locales` codes; limits the per-language groups |
| `--store edge` | Edge Partner Center instead of the Chrome Web Store |
| `--zip` | `pack`: the release ZIP |
| `--store-icon` | `pack`: make a full-bleed `store/icon-128.png` from the largest package icon |
| `--write-locales` | `pack`: copy `meta/locales/<code>/messages.json` into `_locales/` for missing codes |
| `--allow-claims` | Accept copy claims the privacy answers contradict (or record them in `listing.json` `claimsApproved`) |
| `--max-minutes` | Stop a run after this long (default 30) |
| `--force` | Push again after "saved but not kept" with `meta/` unchanged |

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
| `POST /v1/report` `{job, tab, records[{status, text, group?, lang?, verify?}], done, browser?, item?, loginRequired?}` | 200 |
| `POST /v1/pull?job=` (ZIP body) | 200 |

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
cwsagent push [meta] [--save] [--tabs listing,privacy,test] [--store chrome|edge] [--no-open] [--timeout 300]
cwsagent pull [meta] [--no-open] [--timeout 300]
cwsagent status [meta]
```

| | |
|---|---|
| `push` | Checks `meta/`, opens the console in the paired browser, sends the files, prints each tab's result. Exits 1 on any failure. |
| `pull` | Saves the live Chrome listing into `meta/live/` (`listing.json`, `images/`, `languages/`), replacing what was there. |
| `status` | Shows the pairing, the browser profile, whether CWS Agent is installed there, and the last push. Opens nothing. |
| `meta` | The folder; `meta` by default. |
| `--save` | Press **Save draft** / **Save changes** (Edge: **Save & Continue**) after each tab, wait for the save, go on. Without it CWS Agent fills one tab and waits for you to save and open the next. |
| `--tabs` | Chrome: `listing`, `privacy`, `test` (default all, in that order). Edge: `properties`, `privacy`, `listing`. |
| `--store` | `chrome` (default when `chrome.itemId` is set) or `edge`. |
| `--no-open` | Don't open the browser; open the item yourself. |
| `--timeout` | Seconds to wait for CWS Agent to finish (default 300). |

## What push checks first

- `meta/cwsagent.json` exists, is version 1 and has a `pairingKey`.
- git doesn't track `meta/cwsagent.json`; otherwise it stops and prints `git rm --cached meta/cwsagent.json`.
- `store/publish.json` (and every file it names) or the `listing.json` / `languages/` / `images/` layout is there.
- Images are PNG or JPEG at the store's sizes (icon 128×128, small tile 440×280, marquee
  1400×560, screenshots 1280×800 or 640×400, Edge logo 300×300), read from their headers.
- At most 5 screenshots per set; descriptions at most 16,000 characters (Edge: warns over 10,000).
- Descriptions for languages the console doesn't offer (`chrome.languages`) are listed as skipped.

Images are sent only when the `listing` tab is pushed. `store/package.zip` is never sent.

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

CWS Agent looks for a job when a console page of a paired item loads (and every 2 s for 15
minutes after **Copy prompt**). It fills, then reports each tab. The CLI exits non-zero with a
reason when the browser never answers (closed, or CWS Agent not in that profile), when the open
page is another item, when the console asks to sign in, or on timeout.

## Bridge protocol

Every request must come from the extension (`Origin: chrome-extension://…`; web pages' Origins get
403), name the bridge by `127.0.0.1` or `localhost`, and carry `Authorization: Bearer <pairingKey>`
(401 otherwise).

| Request | Answer |
|---|---|
| `GET /v1/job` with `X-CWSAgent-Item: <itemId>`, `X-CWSAgent-Install: <installId>` | 200 `{job: {id, kind: "push"\|"pull", store: "chrome"\|"edge", itemId, tabs: […], save, files: [{path, size, type}]}}`, or 204 when there is no job for that item |
| `GET /v1/file?job=<id>&path=<path>` | The file's bytes. Only files listed in the job. |
| `POST /v1/progress` `{job, text}` | 200 |
| `POST /v1/report` `{job, tab, records: [{status, text}], done, browser, loginRequired?}` | 200 |
| `POST /v1/pull?job=<id>` with a ZIP body | 200 |

File paths are relative to the folder that holds `meta/` (`meta/store/publish.json`).

## Never

CWS Agent never submits for review, ticks the data-use certifications, changes visibility or
uploads a package, with or without `--save`.

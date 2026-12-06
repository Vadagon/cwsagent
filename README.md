# CWS Agent

Chrome extension that fills your Chrome Web Store and Microsoft Edge Add-ons listings from the
`meta/` folder in your extension's own project. Your AI (Claude Code, Codex, Cursor…) prepares
`meta/` and runs `npx -y github:Vadagon/cwsagent push meta`; CWS Agent fills the open store console and reports
back. Nothing goes through a server: the listing stays on your machine.

| | |
|---|---|
| **Push** | The [`cwsagent` CLI](cli/README.md) sends `meta/` to the console: descriptions in every language, icon, tiles, screenshots, promo videos, privacy answers, test instructions |
| **Pull** | `npx -y github:Vadagon/cwsagent pull meta` saves the live console listing into `meta/live/` |
| **Extract** | Settings → Extract to ZIP, with optional installs, impressions, users, ratings and user support |

## How it works

1. Open the item in the Chrome Web Store console. The CWS Agent card under the tab's heading shows
   **Copy prompt**.
2. Paste the prompt into your AI, in the extension's folder. It saves `meta/cwsagent.json` (this
   item, this browser and a pairing key; kept out of git), brings `meta/` up to date following the
   [guide](https://extensiontower.com/instructions/cws-agent), and runs `npx -y github:Vadagon/cwsagent push meta`.
3. The CLI checks the files, starts a local bridge on `127.0.0.1` and opens the console in the
   paired browser. The card picks the job up, fills each tab and sends the report back to the CLI,
   which prints it for the AI.

Later the AI just edits `meta/` and pushes again. With `--save` CWS Agent presses **Save draft** on
each tab and moves to the next; without it, it fills one tab and waits for you to save and open the
next. The card shows **Paired · last push …**; Settings → **Revoke** stops the key working. The
popup lists paired items with **Open console** and **Revoke**.

The AI can update part of a listing: `--only videos`, `--only descriptions --languages de,fr`,
`--except screenshots`. Only those fields are filled, only the tabs they need are opened, and the
rest stays as it is ([field groups](cli/README.md#field-groups)). Switching languages waits on the
console itself rather than fixed pauses, so a description-only push takes about a second per language.

Promo videos follow `meta/` exactly: a push sets the global video and each language's own, and
clears them when `meta/` has none (when videos are part of the push). Anything else `meta/` leaves out stays as it is in the console.
The card follows the console's light or dark theme.

| Store | Page | CWS Agent does | You do |
|---|---|---|---|
| Chrome | Store listing | Category, URLs, icon, small tile, marquee, global screenshots, then every listing language: description, localized screenshots, promo video | Save draft (or `--save`) |
| Chrome | Privacy | Single purpose, each permission, host access, remote code, data usage, privacy URL | Tick the certifications, Save draft |
| Chrome | Test instructions | Reviewer steps, when `meta/` has them | Save changes, then **Submit for review** |
| Chrome | Package | Not handled | Upload when the version changed |
| Edge | Properties | Category | Save & Continue (or `--save`) |
| Edge | Privacy | Same answers as Chrome | Certifications, Save & Continue |
| Edge | Store listings | Every language: description, images, screenshots, search terms; saves each as a draft | **Publish** |

Nothing is submitted for review unless the owner asks their AI to (`push --submit`, Chrome, after a
clean saved sync). Nothing is published on Edge, certifications are never ticked, visibility is never
changed and no package is uploaded. Languages the uploaded extension's `_locales` lacks are
skipped: neither store offers them. The prompt lists the languages the console offers.

## Private by design

- **Runs on your computer**, inside your own browser, only on the Web Store developer console and Partner Center's Edge pages.
- **Sends nothing out**: no analytics, no tracking, no account. Your listings, stats and user messages never leave your machine.
- Network traffic is between you and the stores' own consoles (uploading your images, Extract downloading your listing's images) and the `cwsagent` CLI on `127.0.0.1` (your own computer).
- **The bridge only answers CWS Agent.** It listens on `127.0.0.1` only, refuses web pages by their Origin, and every request must carry the item's pairing key. The key lives in the extension's storage and in `meta/cwsagent.json`, which the CLI refuses to use while git tracks it.
- **Permissions**: `storage` (pairings) and `http://127.0.0.1/*` (the bridge). It runs only on the developer console pages, and the [code is open](entrypoints) for anyone to check.

## Install

> [!IMPORTANT]
> Chrome blocks all extensions on the Web Store. CWSAgent only works in a Chrome
> profile started with `--apps-gallery-url`. Use a **separate profile** for this:
> in it, every installed extension can access Web Store pages.

**1. Download** [**cwsagent-chrome.zip**](https://github.com/Vadagon/cwsagent/releases/latest/download/cwsagent-chrome.zip) (latest release) and unzip it into a folder you'll keep.

**2. Start a publishing window** (your normal Chrome can stay open):

<details open><summary>macOS</summary>

```bash
open -na "Google Chrome" --args --user-data-dir="$HOME/Chrome Publishing" --apps-gallery-url=https://webstore.invalid/ https://chrome.google.com/webstore/devconsole
```
</details>

<details><summary>Windows</summary>

```bat
"%ProgramFiles%\Google\Chrome\Application\chrome.exe" --user-data-dir="%USERPROFILE%\Chrome Publishing" --apps-gallery-url=https://webstore.invalid/ https://chrome.google.com/webstore/devconsole
```
</details>

<details><summary>Linux</summary>

```bash
google-chrome --user-data-dir="$HOME/.chrome-publishing" --apps-gallery-url=https://webstore.invalid/ https://chrome.google.com/webstore/devconsole
```
</details>

**3. Load it:** `chrome://extensions` → **Developer mode** → **Load unpacked** → pick the unzipped folder.

Always open the publishing window with the same command. To update, download the ZIP again, replace the folder, and press reload on CWSAgent in `chrome://extensions`.

## First sync on a new computer

Do these once, in this order. Skipping step 2 or 3 is why a first push opens a Google sign-in window.

1. **Node.js 18 or newer** (`node -v`). Nothing else to install: no `npm install`, no global package.
2. **Start the publishing window** with the exact command from step 2 above. The folder in it
   (`$HOME/Chrome Publishing`, `%USERPROFILE%\Chrome Publishing`, `$HOME/.chrome-publishing`) is a
   new, empty Chrome profile. The CLI reopens this same folder later, so don't change it.
3. **Sign in to Google in that window** with the account that owns the developer console, and open
   the devconsole once to confirm the items show. Chrome may first show its welcome / "Sign in to
   Chrome" screen; signing in to the Web Store page is enough.
4. **Load CWS Agent in that window** (Install step 3). Not in your everyday Chrome profile.
5. **Open the item → Store listing → Copy prompt** on the CWS Agent card, in that window.
6. **Paste the prompt to your AI** in the extension's folder. It saves `meta/cwsagent.json`, then runs
   `npx -y github:Vadagon/cwsagent push meta`.
7. **Leave the publishing window open** during the push. If it's closed, the CLI starts it again with
   the same folder (no sign-in needed after step 3).

What you'll see on the first run:

- **npm downloads the CLI.** `cwsagent` isn't on npm; `npx -y github:Vadagon/cwsagent` fetches this
  repository into npm's cache (a few seconds, first run only) and runs `cli/bin/cwsagent.js`. That
  is the only "install". The AI shouldn't run `npm install cwsagent`, `npm i -g` or search npm: the
  package `cwsagent` on npm doesn't exist. Offline, or without npm: clone this repository and run
  `node <path>/cli/bin/cwsagent.js push meta` instead.
- **A Google sign-in window** means the CLI opened a profile folder you haven't signed in to. It
  opens the folder in `browser.launch.userDataDir` of `meta/cwsagent.json` (the publishing folder
  above). Either sign in there and load CWS Agent there (steps 3–4), or, if you set up a different
  folder, put that folder in `browser.launch.userDataDir`. `npx -y github:Vadagon/cwsagent status meta`
  prints the profile it uses and opens nothing.
- **"Signed out"** in the report: sign in in the publishing window and push again.

## Use

### Chrome Web Store

Open the item's Store listing tab in the publishing window and press **Copy prompt** on the card,
then follow the AI's push. The CLI opens the publishing window itself with the saved command
(`browser.launch` in `meta/cwsagent.json`).

| Step | Action |
|---|---|
| Pair | **Copy prompt** → paste into your AI in the extension's folder |
| Push | The AI runs `npx -y github:Vadagon/cwsagent push meta` (saves drafts; `--no-save` only fills) |
| Review | Check each tab, then **Submit for review** yourself, or ask your AI to push with `--submit` |
| Extract | **Settings** → **Extract to ZIP** → tick what to save → ZIP lands in Downloads |

### Microsoft Edge Add-ons

Partner Center doesn't block extensions, so no publishing window is needed there. Open the
extension in Partner Center; the CWS Agent panel offers **Copy prompt** (pick the Chrome pairing
it shares `meta/` with, so one `cwsagent.json` covers both stores). The AI runs
`npx -y github:Vadagon/cwsagent push meta --store edge`.

On Edge, images belong to each language, uploads are PNG (converted when needed), up to 6
screenshots are used, and descriptions over 10,000 characters are reported, not cut. Edge asks
descriptions not to mention other browsers; the panel points it out.

## Development

Pull requests are welcome! Fixes for console layout changes, new languages,
better extraction or UI improvements: open an issue or send a PR.

```bash
git clone https://github.com/Vadagon/cwsagent.git
cd cwsagent
npm install
npm run dev       # dev mode with reload
npm run build     # → dist/ (load unpacked)
npm test          # unit tests
npm run mock      # mock console at http://127.0.0.1:8767, no real listing needed
```

Releases are built by GitHub Actions: pushing a `v*` tag publishes the ZIPs. The CLI lives in
[cli/](cli/README.md) (plain Node, no dependencies). Bump the version in `package.json` with each
meaningful change.

React + TypeScript on [WXT](https://wxt.dev). Not affiliated with Google.

## Listing kit — 2 November 2026

The owner-requested listing deliverables are in [meta/](meta/README.md): 55 locale drafts, five screenshots per locale, five unselected promo concepts at both dimensions and a [local review page](meta/index.html). Manifest name/description sources are localized for 0.6.1, unbuilt and unverified. Account grants, privacy and public-page release state are recorded in [meta/EXTENSIONTOWER.md](meta/EXTENSIONTOWER.md). No store submission occurred.

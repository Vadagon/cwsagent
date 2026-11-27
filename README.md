# CWS Agent

Chrome extension that fills your Chrome Web Store and Microsoft Edge Add-ons listings from your
[Extension Tower](https://extensiontower.com) account. Extension Tower holds the listing (copy in every
language, images, store answers); CWS Agent puts it into the store's dashboard. Listings come only
from the Extension Tower API: dropping or uploading local folders and ZIPs is not supported.

| | |
|---|---|
| **Sync** | Loads the item's listing from Extension Tower and fills descriptions in every language, icon, tiles, screenshots and privacy answers |
| **Extract** | Saves a live listing as a ZIP. Optional: installs, impressions, users, ratings, user support |

## Connect Extension Tower

Open an item's Store listing, Privacy or Test instructions tab in the Chrome Web Store console. The
CWS Agent card under the heading asks for your API token (from your Extension Tower dashboard) and
connects. It then finds the item in your account by its link, its ID or store URL, then a unique name;
when none matches, you search your account's listings (by name, with icons) and press **Link**, then
**Sync**. Linking an unpublished listing also saves this store ID to it in Extension Tower, so it's found
by ID from then on; otherwise the link is kept in this browser. Settings → **Change listing** or
**Unlink** undoes it. **Sync** fills the open tab. The popup also lists your extensions, with **Chrome** and **Edge**
buttons that open that store's dashboard, sync the listing and fill it.

Anything the listing doesn't hold stays as it is in the console, except promo videos: Sync sets the
global video and each language's own to what Extension Tower has, and clears them when it has none. The card follows the console's light
or dark theme.

| Store | Page | CWS Agent does | You do |
|---|---|---|---|
| Chrome | Store listing | Category, small tile, marquee, global screenshots, then every listing language: description and localized screenshots | Save draft |
| Chrome | Privacy | Single purpose, each permission, host access, privacy URL | Tick the certifications, Save draft |
| Chrome | Test instructions | Reviewer steps, when the listing has them | Save draft, then **Submit for review** |
| Chrome | Package | Not handled | Upload when the version changed |
| Edge | Properties | Category | Save & Continue |
| Edge | Privacy | Same answers as Chrome | Certifications, Save & Continue |
| Edge | Store listings | **Fill all languages**: opens each language, fills description, images and screenshots, presses Save draft and Close, next | **Publish** |

Nothing is submitted or published, and certifications are never ticked. Languages the uploaded
extension's `_locales` lacks are skipped: neither store offers them.

## Private by design

- **Runs on your computer**, inside your own Chrome, only on the Web Store developer console and Partner Center's Edge pages.
- **Sends nothing out**: no analytics, no tracking. Your listings, stats and user messages never leave your browser.
- Network traffic is between you and the stores' own consoles (uploading your images, Extract downloading your listing's images) and Extension Tower: CWS Agent reads your extension list from extensiontower.com to find the open item, reads that listing to show what it holds, and on **Sync** downloads its images too.
- **Your API key stays inside the extension.** It's kept in the extension's own storage and used only by its background worker, never on the console page.
- **No permissions requested**. It only runs on the developer console pages, and the [code is open](entrypoints) for anyone to check.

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

## Use

### Microsoft Edge Add-ons

Partner Center doesn't block extensions, so no publishing window is needed there.

1. In the popup, press **Edge** next to an extension. The first time, CWSAgent looks for it by name in Partner Center, links it and opens it. If it isn't there, a dialog offers **Create new listing** (upload the package; CWSAgent links the new extension) or **Choose it myself** (open it, then press **Link**).
2. The panel syncs the listing from Extension Tower. Open **Properties**, **Privacy** or a language's **Edit details** under Store listings and press **Autofill**.
3. Review and press **Save & Continue** yourself on Properties and Privacy. On a language page, Autofill replaces the images, writes the description last and presses **Save draft**: Partner Center saves each language separately.

On Edge, images belong to each language, uploads are PNG (converted when needed), up to 6 screenshots are used, and descriptions over 10,000 characters are reported, not cut. Edge asks descriptions not to mention other browsers; the panel points it out.

### Chrome Web Store

From the popup, **Chrome** opens the item, or looks for it in your item list (by ID, then by name) and opens it. If it isn't there, the same dialog offers a new listing or picking it yourself.

| Step | Action |
|---|---|
| Connect | Paste your API token in the card once |
| Sync | **Sync** loads the listing and fills the open tab (replacing screenshots asks first) → **Save draft** on each tab |
| Fill again | Refills the open tab from the last sync, without loading again |
| Extract | **Settings** → **Extract to ZIP** → tick what to save → ZIP lands in Downloads |

CWS Agent never saves, submits, ticks certifications or changes visibility. (On Edge, a language page's Autofill and the all-languages run are the exception to saving: they press Save draft for each language after you confirm.)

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

Releases are built by GitHub Actions: pushing a `v*` tag publishes the ZIPs. Every request checks for a local
Extension Tower at localhost:3000 first (it must answer within a second) and uses
extensiontower.com when it isn't up. Bump the version in `package.json` with each meaningful change.

React + TypeScript on [WXT](https://wxt.dev). Not affiliated with Google.

## Listing kit — 2 November 2026

The owner-requested listing deliverables are in [meta/](meta/README.md): 55 locale drafts, five screenshots per locale, five unselected promo concepts at both dimensions and a [local review page](meta/index.html). Manifest name/description sources are localized for 0.6.1, unbuilt and unverified. Account grants, privacy and public-page release state are recorded in [meta/EXTENSIONTOWER.md](meta/EXTENSIONTOWER.md). No store submission occurred.

# Nova Browser

A small custom web browser for Windows, built with [Electron](https://electronjs.org) (the same Chromium engine
real browsers use), so actual websites work properly. For your own PC, not a school Chromebook.

## Run it

Double-click **`Nova Browser.bat`**. The first run installs Electron, about 200 MB, and takes a few minutes. After
that it opens straight away.

Needs [Node.js](https://nodejs.org) installed.

## What it does

- **Tabs** — new (`Ctrl+T` or the `+`), close (`Ctrl+W`, the tab's `×`, or middle-click), switch by clicking.
- **Address bar** — type a web address, or anything else to search DuckDuckGo. `Ctrl+L` jumps to it.
- **Back / forward / reload / home**, and a custom **start page** with a clock and your bookmarks.
- **Bookmarks** — the ☆ in the address bar saves the current page; they show on the start page, where you can
  remove them.
- **Dark / light / system theme** — in the ⋮ menu.
- **Built-in DevTools** — `F12`, or the ⋮ menu. This is your own app on your own PC, so nothing can switch it off.
- **Shortcuts** — `Ctrl+T` new tab, `Ctrl+W` close, `Ctrl+L` address bar, `Ctrl+R` reload, `Alt+←/→` back/forward,
  `Ctrl +/-/0` zoom, `F12` DevTools, `F11` full screen.

Bookmarks and settings are saved in your Windows user folder (`%APPDATA%\nova-browser\nova-data.json`).

## How it's built

- **`main.js`** — the main process. It owns the window and the tabs. The window holds the toolbar
  (a `WebContentsView` running `ui.html`) pinned to the top, and one `WebContentsView` per tab below it. It turns
  what you type into a URL or a search, tracks each tab's title, address, favicon and loading state, and keeps
  bookmarks and settings.
- **`ui.html` / `ui.css` / `ui.js`** — the browser's own toolbar and tab strip. It only draws what the main process
  tells it and sends back button presses; it never touches the web pages directly.
- **`pages/newtab.html`** — the start page shown in a new tab.
- **`preload-ui.js`** — the small, safe bridge the toolbar uses to talk to the main process.
- **`preload-page.js`** — runs in every tab. Real websites get nothing extra; only Nova's own start page gets a tiny
  bookmarks API. Tab pages run sandboxed with context isolation, so websites can't reach into the browser.

No build step. To change the look, edit `ui.css` or `pages/newtab.html` and restart.

## Changing it

- **Rename it:** change `APP_NAME` in `main.js` and `name` in `package.json`.
- **Default search engine:** edit the `SEARCH` line in `main.js` (and the matching one in `pages/newtab.html`).
- **Toolbar height:** `CHROME_HEIGHT` in `main.js`.

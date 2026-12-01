# Site Grabber

Saves a website or browser game so it runs from your own computer. It opens the site in Chrome and keeps **every
file the site loads**, including the ones its JavaScript fetches later (code split into pieces, fonts, WebAssembly,
game assets). That's what simple website copiers miss on modern sites.

## Setup (once)

Needs [Node.js](https://nodejs.org) and Chrome or Edge.

```
cd site-grabber
npm install
```

## The easy way: the Site Grabber window

Double-click **`Site Grabber.bat`**. The first time, it installs what it needs. Then it opens Site Grabber in your
browser:

- **Grab:** type an address and press **Grab**. Progress shows live. For games, tick **Let me use it while it
  saves**: a Chrome window opens, you play, then press **Finish**.
- **Saved sites:** each saved copy has **Play** (runs it and opens it in your browser), **Stop**, a folder button
  (opens it in Explorer), and **Delete**.

Keep the black window open while you use it; closing it quits Site Grabber. A saved site always runs on the same
port, so game saves and settings it keeps in the browser are still there next time you play it. Only this computer
can use the window: its address has a secret key that changes every time it starts.

## Grabbing from the terminal

```
node grab.mjs https://example.com
```

It saves the copy in `sites/<site name>/`, then **checks it**: it opens the copy from your computer, downloads
anything that's still missing, and repeats until nothing more is missing.

**For games and apps, use `--interactive`:**

```
node grab.mjs https://some-game.example --interactive
```

A Chrome window opens. Play the game: go through menus, start levels, open different screens. Every file that
loads is saved, so the more of it you use, the more of it works offline. Close the window (or press Enter in the
terminal) when you're done. You can also log in to a site in that window.

| Option | What it does |
|---|---|
| `--interactive`, `-i` | Opens a Chrome window to use the site yourself while it saves |
| `--pages 20` | Also follows links on the same site, up to 20 pages |
| `--wait 15` | Keeps saving 15 seconds after each page loads (default 8), for slow sites |
| `--spa` | For sites that change pages with JavaScript: unknown addresses get the start page |
| `--out folder` | Where to save it |
| `--keep-ads` | Also save ads and analytics (blocked by default, since they can't work offline) |
| `--max-mb 500` | Skips files bigger than this (default 200 MB) |
| `--no-scroll` | Doesn't scroll pages (scrolling makes lazy-loading images load) |
| `--no-check` | Skips checking the copy |
| `--insecure` | Lets Chrome open a site whose security certificate is broken or expired. Only for sites you trust. |
| `--chrome path` | Which Chrome or Edge to use |

## Running a copy

Double-click **`start.bat`** in the saved folder. It starts the copy and opens it at `http://localhost:8080`.
Or from a terminal:

```
node serve.mjs sites/example.com
```

Each saved folder has its own copy of `serve.mjs`, so the folder works by itself: you can move it or zip it. It
still needs Node.js on the computer that runs it. Anything the copy asks for that wasn't saved is printed in the
terminal as `not saved: …`. Grab again with `--interactive` and use that part of the site to add it.

## What works and what doesn't

**Works:** anything that runs in the browser, like static sites, documentation, single-page apps, canvas and
WebAssembly games.

**When a game's files are saved but it doesn't start**, it's usually one of these:

- **It's inside a game website** (itch.io, game portals). The website around it may need its servers for login or
  ads before it shows the game. Use **Just the game** in the Site Grabber window: it opens the game's own page from
  the copy, without the website around it.
- **The game only downloads when you press Play.** Grab it with **Let me use it while it saves** (`--interactive`)
  and actually start the game, so its files are saved.
- **It's site-locked.** Games on Poki, and many on CrazyGames, check which website they're on and show a "not
  available on this site" message anywhere else. That's on purpose, and copies of those games won't run.
- **It's online-only:** multiplayer, accounts and leaderboards need the game's servers.

Saved pages also get a small helper script at the top, which sends addresses the page builds while it runs to the
copy instead of the internet.

**Doesn't work offline:** anything that needs the site's own server, like logging in, accounts, saving to the
cloud, multiplayer, leaderboards, search, payments, and live data. The copy still opens, but those parts fail.
Some sites also check that they're on their own web address and refuse to run anywhere else.

**Please use it fairly.** A copy for your own offline use, studying how something is built, or modding it on your
own computer is generally fine. Publishing someone else's site, or passing it off as your own, usually isn't, and
some sites' terms don't allow copying at all.

## How it works

1. **Grab** (`grab.mjs`): Chrome, controlled by [Puppeteer](https://pptr.dev), opens the site. Every response is
   saved under `files/`. The site's own files keep their paths, and files from other sites go under
   `_ext/<that site>/`. `manifest.json` records which saved file answers which address, including `?query`
   versions, plus redirects.
2. **Point it home:** in HTML, CSS, JavaScript and JSON files, the site's address and the other sites' addresses
   are changed to local ones. `integrity` checks and Content-Security-Policy tags, which those changes would break,
   are removed.
3. **Check:** the copy is served locally and opened in Chrome. Whatever it asks for that's missing is downloaded
   from the original site, and the check runs again, up to 8 rounds. This also catches code that loads in a chain.
4. **Serve** (`serve.mjs`): a small server that answers each address from `manifest.json`. It falls back to the
   address without its `?query` and to folder pages, and sends the cross-origin isolation headers that some
   WebAssembly games need, if the original site sent them.

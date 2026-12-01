#!/usr/bin/env node
// Site Grabber: saves a website or browser game by opening it in Chrome and keeping every file it loads (including
// ones its JavaScript fetches later), so it runs from your own computer with serve.mjs. See README.md.
//
//   node grab.mjs <url> [--interactive] [--pages 20] [--wait 8] [--out folder] [--spa] [--no-scroll]
//                       [--max-mb 200] [--chrome path]
//
// 1. Grab: Chrome opens the site; every response is saved under <out>/files (the site's own address at the root,
//    other sites under _ext/<host>/), and manifest.json records which file answers which address.
// 2. Point it home: in HTML, CSS, JavaScript and JSON, the site's address and the other sites' addresses are changed
//    to local ones; integrity checks and Content-Security-Policy tags, which the changes would break, are removed.
// 3. Check: the copy is served locally and opened in Chrome; anything it asks for that wasn't saved is downloaded
//    from the original site and the check runs again.
import puppeteer from "puppeteer-core";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import readline from "readline";
import { fileURLToPath } from "url";
import { startServer } from "./serve.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHROMES = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Google/Chrome/Application/chrome.exe"),
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser"
].filter(Boolean);
// Ads, analytics and trackers: blocked while grabbing (unless --keep-ads), since they can't work offline anyway
const AD_HOSTS = [
  "doubleclick.net", "googlesyndication.com", "googleadservices.com", "google-analytics.com", "googletagmanager.com",
  "googletagservices.com", "adservice.google.com", "adtrafficquality.google", "fundingchoicesmessages.google.com",
  "amazon-adsystem.com", "adnxs.com", "pubmatic.com", "rubiconproject.com", "criteo.com", "criteo.net", "taboola.com",
  "outbrain.com", "simpleanalyticscdn.com", "plausible.io", "scorecardresearch.com", "quantserve.com", "moatads.com", "hotjar.com", "clarity.ms",
  "connect.facebook.net", "analytics.tiktok.com", "ads-twitter.com", "static.ads-twitter.com", "doubleverify.com",
  "adsafeprotected.com", "casalemedia.com", "openx.net", "33across.com", "sharethrough.com", "media.net", "yieldmo.com",
  // ad auctions (prebid) and the identity and syncing services around them
  "adinplay.com", "liadm.com", "3lift.com", "indexww.com", "smartadserver.com", "bidswitch.net", "gumgum.com",
  "onetag-sys.com", "yellowblue.io", "opti-digital.com", "optidigital.com", "intentiq.com", "atmtd.com", "adthrive.com",
  "raptivecdn.com", "ay.delivery", "the-ozone-project.com", "a-mo.net", "rlcdn.com", "deepintent.com", "stackadapt.com",
  "everesttech.net", "omnitagjs.com", "connatix.com", "streamrail.com", "imrworldwide.com", "adsrvr.org", "vntsm.com",
  "affec.tv", "ad-delivery.net", "page-kit.io", "lijit.com", "sonobi.com", "teads.tv", "unrulymedia.com", "adform.net",
  "bat.bing.com", "c.bing.com", "px.ads.linkedin.com", "ads.yahoo.com", "pbs.yahoo.com", "analytics.yahoo.com",
  "static.cloudflareinsights.com", "imasdk.googleapis.com", "2mdn.net", "doubleverify.com", "amplitude.com",
  "segment.io", "mixpanel.com", "newrelic.com", "nr-data.net"
];
const AD_PATTERNS = AD_HOSTS.flatMap((h) => [`*://${h}/*`, `*://*.${h}/*`]);

async function blockAds(page) {
  const cdp = await page.createCDPSession();
  await cdp.send("Network.enable");
  await cdp.send("Network.setBlockedURLs", { urls: AD_PATTERNS });
}

// A script put at the top of every saved page. Sites often build addresses while they run ("https://" + cdn + path),
// which the rewriting can't see; this changes those too, as they are used: fetch, XMLHttpRequest, workers, and src /
// href on scripts, images, frames, media and links. Addresses of sites that weren't saved are left alone.
function urlHelper(hosts, mainHost) {
  const code = `(() => {
  const saved = new Set(${JSON.stringify(hosts)}), main = ${JSON.stringify(mainHost)};
  const local = (u) => {
    try {
      const x = new URL(u, location.href);
      if (x.origin === location.origin || !/^https?:$/.test(x.protocol) || !saved.has(x.host)) return u;
      return location.origin + (x.host === main ? "" : "/_ext/" + x.host) + x.pathname + x.search + x.hash;
    } catch { return u; }
  };
  const fetch0 = window.fetch;
  window.fetch = (input, init) => fetch0(input instanceof Request ? new Request(local(input.url), input) : local(String(input)), init);
  const open0 = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) { return open0.call(this, method, local(String(url)), ...rest); };
  for (const [type, prop] of [[HTMLScriptElement, "src"], [HTMLImageElement, "src"], [HTMLIFrameElement, "src"], [HTMLMediaElement, "src"], [HTMLSourceElement, "src"], [HTMLLinkElement, "href"]]) {
    const d = Object.getOwnPropertyDescriptor(type.prototype, prop);
    if (d?.set) Object.defineProperty(type.prototype, prop, { ...d, set(v) { d.set.call(this, local(String(v))); } });
  }
  const setAttribute0 = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) { return setAttribute0.call(this, name, /^(src|href)$/i.test(name) ? local(String(value)) : value); };
  for (const name of ["Worker", "SharedWorker"]) {
    const W = window[name];
    if (W) window[name] = new Proxy(W, { construct: (T, [u, ...rest]) => new T(local(String(u)), ...rest) });
  }
})();`;
  return `<script data-site-grabber>${code.replace(/<\/script/gi, "<\\/script")}</script>`;
}

// Paths that pages report errors and visits to: never part of what makes a copy work
const TELEMETRY = /\/(jserror|gen_204|log|logs|collect|beacon|telemetry|ping|rum|cdn-cgi\/zaraz\/.*)$|\/recordsession\.php$/i;

const TEXT_TYPES = /^(text\/|application\/(javascript|x-javascript|ecmascript|json|ld\+json|manifest\+json|xml|xhtml\+xml)|image\/svg\+xml)/;
const EXTENSIONS = {
  "text/html": ".html", "text/css": ".css", "text/javascript": ".js", "application/javascript": ".js", "application/json": ".json",
  "image/svg+xml": ".svg", "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/avif": ".avif",
  "font/woff2": ".woff2", "font/woff": ".woff", "application/wasm": ".wasm", "audio/mpeg": ".mp3", "audio/ogg": ".ogg", "video/mp4": ".mp4",
  "text/plain": ".txt", "application/xml": ".xml", "text/xml": ".xml", "application/manifest+json": ".webmanifest"
};

// --- Options ---------------------------------------------------------------------------------------------------------

function parseArgs(argv) {
  const o = { url: null, interactive: false, pages: 1, wait: 8, out: null, spa: false, scroll: true, maxMb: 200, chrome: null, checks: 8, insecure: false, keepAds: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--interactive" || a === "-i") o.interactive = true;
    else if (a === "--pages") o.pages = Math.max(1, Number(next()) || 1);
    else if (a === "--wait") o.wait = Math.max(0, Number(next()) || 0);
    else if (a === "--out") o.out = next();
    else if (a === "--spa") o.spa = true;
    else if (a === "--no-scroll") o.scroll = false;
    else if (a === "--max-mb") o.maxMb = Number(next()) || 200;
    else if (a === "--chrome") o.chrome = next();
    else if (a === "--no-check") o.checks = 0;
    else if (a === "--insecure") o.insecure = true;
    else if (a === "--keep-ads") o.keepAds = true;
    else if (a === "--help" || a === "-h") o.help = true;
    else if (!a.startsWith("-")) o.url = a;
    else throw new Error("Unknown option " + a);
  }
  return o;
}

const HELP = `Site Grabber: save a website or browser game to run on your own computer.

  node grab.mjs <url> [options]

  --interactive, -i  Opens a Chrome window: click around, log in, play the game. Everything that loads is saved.
                     Close the window (or press Enter here) when you're done.
  --pages <n>        Also visits links on the same site, up to n pages in all (default 1)
  --wait <seconds>   How long to keep saving after each page has loaded (default 8)
  --out <folder>     Where to save it (default: sites/<site name>)
  --spa              The site changes pages in JavaScript: unknown addresses get the start page
  --no-scroll        Don't scroll down each page (scrolling loads lazy images)
  --max-mb <n>       Skip files bigger than this (default 200)
  --no-check         Skip checking the copy afterwards
  --insecure         Let Chrome open it even if its security certificate is broken or expired (only for a site
                     you trust: the connection is then not checked)
  --keep-ads         Also save ads and analytics (they are blocked by default)
  --chrome <path>    Which Chrome or Edge to use

Then run the copy with start.bat in its folder, or: node serve.mjs <folder>`;

// --- Saving files ----------------------------------------------------------------------------------------------------

const hash = (s) => crypto.createHash("sha1").update(s).digest("hex").slice(0, 8);
const cleanSegment = (s) => s.replace(/[<>:"|?*\\\x00-\x1f]/g, "_").replace(/[. ]+$/, (m) => "_".repeat(m.length)) || "_";

class Site {
  constructor(start, out, maxMb) {
    this.start = new URL(start);
    this.host = this.start.host;
    this.out = out;
    this.maxBytes = maxMb * 1024 * 1024;
    this.files = {}; // local address (path + query) -> { file, type, url }
    this.redirects = {};
    this.hosts = new Set([this.host]);
    this.skipped = [];
    this.isolated = false;
    this.frames = new Set(); // pages that loaded inside the page (iframes)
    fs.mkdirSync(path.join(out, "files"), { recursive: true });
  }

  // The address an original URL gets in the copy: the site itself at /, others under /_ext/<host>/
  localPath(url) {
    const u = new URL(url);
    return (u.host === this.host ? "" : "/_ext/" + u.host) + decodeURI(u.pathname);
  }

  localKey(url) {
    return this.localPath(url) + new URL(url).search;
  }

  // Back from a local address to where it came from
  originalUrl(key) {
    const m = key.match(/^\/_ext\/([^/]+)(\/.*)?$/);
    return m ? `https://${m[1]}${m[2] ?? "/"}` : `${this.start.protocol}//${this.host}${key}`;
  }

  // Where it is saved: readable paths; folder addresses get index.html, extensionless ones a name of their own, and
  // ?query versions a short tag, so none of them collide
  fileName(url, type) {
    const u = new URL(url);
    let p = this.localPath(url);
    if (p.endsWith("/")) p += "index" + (EXTENSIONS[type] ?? ".html");
    else if (!path.posix.extname(p)) p += "/__index" + (EXTENSIONS[type] ?? ".bin");
    if (u.search) p = p.replace(/(\.[^./]*)?$/, (ext) => "__" + hash(u.search) + ext);
    // Windows allows 255 characters per name and about 260 per path, and some sites (Google's scripts) have
    // addresses far longer: long names keep their start plus a short code, and a path that is still too long goes
    // into _long/ by its code. manifest.json says which address each file answers, so the names only need to be unique.
    let segments = p.split("/").filter(Boolean).map(cleanSegment).map((s) => (s.length > 80 ? s.slice(0, 40) + "~" + hash(s) + path.posix.extname(s).slice(0, 12) : s));
    if (segments.join("/").length > 150) segments = ["_long", hash(url) + (path.posix.extname(segments.at(-1)).slice(0, 12) || EXTENSIONS[type] || ".bin")];
    return segments.join("/");
  }

  add(url, type, body, status = 200) {
    if (!/^https?:/.test(url) || status !== 200) return false;
    if (body.length > this.maxBytes) {
      this.skipped.push(`${url} (${Math.round(body.length / 1048576)} MB)`);
      return false;
    }
    type = (type || "application/octet-stream").split(";")[0].trim().toLowerCase();
    const file = this.fileName(url, type);
    const full = path.join(this.out, "files", file);
    try {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, body);
    } catch (e) {
      // one file that can't be saved (a name the disk won't take, a file where a folder should be) doesn't stop the grab
      this.skipped.push(`${url.slice(0, 120)} (${e.code || e.message})`);
      return false;
    }
    this.files[this.localKey(url)] = { file, type, url };
    this.hosts.add(new URL(url).host);
    return true;
  }

  addRedirect(url, location) {
    const target = new URL(location, url).href;
    this.redirects[this.localKey(url)] = this.localKey(target);
    this.hosts.add(new URL(target).host);
  }

  has(url) {
    return this.files[this.localKey(url)] != null;
  }

  // Points every saved text file at the copy instead of the internet
  rewriteAll() {
    const hosts = [...this.hosts].sort((a, b) => b.length - a.length);
    const rules = hosts.map((host) => {
      const local = host === this.host ? "" : "/_ext/" + host;
      const h = host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return [
        // https://host/x -> /x (or /_ext/host/x); just https://host -> / ; the same with JSON-escaped slashes
        [new RegExp(`(?:https?:)?//${h}(?=/)`, "g"), local],
        [new RegExp(`(?:https?:)?//${h}(?![\\w.:-])`, "g"), local || "/"],
        [new RegExp(`(?:https?:)?\\\\/\\\\/${h}(?=\\\\/)`, "g"), local.replace(/\//g, "\\/")],
        [new RegExp(`(?:https?:)?\\\\/\\\\/${h}(?![\\w.:-])`, "g"), (local || "/").replace(/\//g, "\\/")]
      ];
    });
    for (const entry of Object.values(this.files)) {
      if (!TEXT_TYPES.test(entry.type) || entry.rewritten) continue;
      const full = path.join(this.out, "files", entry.file);
      const bytes = fs.readFileSync(full);
      let text = bytes.toString("utf8");
      entry.rewritten = true;
      // only real UTF-8 text is changed (anything else would be damaged by reading it as text)
      if (!Buffer.from(text, "utf8").equals(bytes)) continue;
      if (entry.type !== "text/html" && !hosts.some((h) => text.includes(h))) continue;
      for (const hostRules of rules) for (const [re, to] of hostRules) text = text.replace(re, to);
      if (entry.type === "text/html") {
        text = text
          .replace(/\s(integrity|nonce)=("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
          .replace(/<meta[^>]+http-equiv=["']?content-security-policy["']?[^>]*>/gi, "");
        // first thing in the page: the helper that sends addresses built while it runs to the copy too
        const helper = urlHelper(hosts, this.host);
        text = /<head[^>]*>/i.test(text) ? text.replace(/<head[^>]*>/i, (h) => h + helper) : helper + text;
      }
      fs.writeFileSync(full, text);
    }
  }

  writeManifest(extra) {
    const manifest = {
      source: this.start.href,
      saved: new Date().toISOString(),
      start: this.localKey(this.start.href),
      isolated: this.isolated,
      frames: [...this.frames].filter((k) => this.files[k]),
      ...extra,
      redirects: this.redirects,
      files: Object.fromEntries(Object.entries(this.files).map(([k, { file, type }]) => [k, { file, type }]))
    };
    fs.writeFileSync(path.join(this.out, "manifest.json"), JSON.stringify(manifest, null, 1));
    return manifest;
  }
}

// --- Grabbing with Chrome --------------------------------------------------------------------------------------------

function findChrome(given) {
  const found = [given, ...CHROMES].find((p) => p && fs.existsSync(p));
  if (!found) throw new Error("Couldn't find Chrome or Edge. Give its path with --chrome.");
  return found;
}

async function autoScroll(page) {
  await page.evaluate(async () => {
    for (let y = 0; y < document.documentElement.scrollHeight && y < 30000; y += innerHeight * 0.8) {
      scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 250));
    }
    scrollTo(0, 0);
  }).catch(() => {});
}

function waitForEnterOrClose(browser) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    console.log("\nUse the site in the Chrome window (click around, play). Press Enter here or close the window when done.");
    rl.question("", () => {
      rl.close();
      resolve();
    });
    browser.on("disconnected", () => {
      rl.close();
      resolve();
    });
  });
}

async function grab(site, o) {
  const browser = await puppeteer.launch({
    executablePath: findChrome(o.chrome),
    headless: !o.interactive,
    acceptInsecureCerts: o.insecure,
    defaultViewport: o.interactive ? null : { width: 1366, height: 900 },
    args: ["--autoplay-policy=no-user-gesture-required", "--mute-audio"]
  });
  const pending = new Set();
  const toFetch = new Set(); // responses Chrome couldn't hand over (media ranges, some streams): downloaded afterwards
  let count = 0;
  const watch = (page) => {
    if (!o.keepAds) blockAds(page).catch(() => {});
    page.on("response", (res) => {
      const job = (async () => {
        const url = res.url();
        if (!/^https?:/.test(url) || res.request().method() !== "GET") return;
        const status = res.status();
        if (status >= 300 && status < 400 && res.headers().location) return site.addRedirect(url, res.headers().location);
        if (status === 206) return toFetch.add(url);
        if (status !== 200) return;
        if (res.request().resourceType() === "document") {
          const frame = res.frame();
          if (frame && frame !== page.mainFrame()) {
            // a page inside the page: often the game itself, which can then be played on its own
            if (!AD_HOSTS.some((h) => new URL(url).hostname.endsWith(h))) site.frames.add(site.localKey(url));
          } else {
            const h = res.headers();
            if (h["cross-origin-embedder-policy"] === "require-corp" || h["cross-origin-embedder-policy"] === "credentialless") site.isolated = true;
          }
        }
        let body;
        try {
          body = await res.buffer();
        } catch {
          return toFetch.add(url);
        }
        if (site.add(url, res.headers()["content-type"], body)) {
          count++;
        }
      })();
      pending.add(job);
      job.finally(() => pending.delete(job));
    });
  };
  browser.on("targetcreated", async (target) => {
    const page = await target.page().catch(() => null);
    if (page) watch(page); // pop-ups and new tabs in interactive mode
  });
  const page = (await browser.pages())[0] ?? (await browser.newPage());
  watch(page);

  const visited = new Set();
  const queue = [site.start.href];
  while (queue.length && visited.size < o.pages) {
    const url = queue.shift();
    if (visited.has(url)) continue;
    visited.add(url);
    console.log(`Opening ${url}`);
    try {
      await page.goto(url, { waitUntil: "networkidle2", timeout: 60000 });
    } catch (e) {
      console.log(`  (${e.message.split("\n")[0]}; keeping what loaded)`);
    }
    if (o.scroll) await autoScroll(page);
    await new Promise((r) => setTimeout(r, o.wait * 1000));
    console.log(`  ${count} files saved so far`);
    if (visited.size < o.pages) {
      const links = await page.$$eval("a[href]", (as) => as.map((a) => a.href)).catch(() => []);
      for (const link of links) {
        const u = new URL(link);
        u.hash = "";
        if (u.host === site.host && /^https?:$/.test(u.protocol) && !visited.has(u.href) && !queue.includes(u.href)) queue.push(u.href);
      }
    }
  }
  if (o.interactive) await waitForEnterOrClose(browser);
  site.title ??= await page.title().catch(() => "");
  await Promise.allSettled([...pending]);
  await browser.close().catch(() => {});
  for (const url of toFetch) if (!site.has(url)) await download(site, url);
  console.log(`Saved ${Object.keys(site.files).length} files from ${site.hosts.size} site(s).`);
}

// Fetches one file straight from where it came from
async function download(site, url) {
  try {
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36", Referer: site.start.href } });
    if (!res.ok) return false;
    return site.add(url, res.headers.get("content-type"), Buffer.from(await res.arrayBuffer()));
  } catch {
    return false;
  }
}

// --- Checking the copy -----------------------------------------------------------------------------------------------

// Opens the copy from a local server; whatever it asks for that wasn't saved is downloaded, then it checks again.
// Resolves with what is still missing and which other sites the copy still loads from.
async function check(site, o, writeManifest) {
  let missing = new Set();
  const online = new Set();
  const tried = new Set(); // addresses (without ?query) already downloaded or tried
  for (let round = 1; round <= o.checks; round++) {
    missing = new Set();
    writeManifest();
    const server = await startServer(site.out, { port: 0, spa: o.spa, quiet: true, onMissing: (key) => missing.add(key) });
    const port = server.address().port;
    const browser = await puppeteer.launch({ executablePath: findChrome(o.chrome), headless: true, args: ["--autoplay-policy=no-user-gesture-required", "--mute-audio"] });
    const page = await browser.newPage();
    if (!o.keepAds) await blockAds(page);
    page.on("request", (req) => {
      const u = new URL(req.url());
      const blocked = !o.keepAds && AD_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith("." + h));
      if (/^https?:$/.test(u.protocol) && u.hostname !== "127.0.0.1" && u.hostname !== "localhost" && !blocked) online.add(u.host);
    });
    // the start page, then each game page on its own (a game's later files are only asked for when it runs, and the
    // website around it may not get that far in a copy)
    const pages = [site.writeStart ?? site.localKey(site.start.href), ...[...site.frames].filter((k) => site.files[k]?.type === "text/html").slice(0, 5)];
    for (const [i, key] of pages.entries()) {
      try {
        await page.goto(`http://127.0.0.1:${port}${key}`, { waitUntil: "networkidle2", timeout: 60000 });
      } catch {}
      if (i == 0 && o.scroll) await autoScroll(page);
      await new Promise((r) => setTimeout(r, Math.min(o.wait, i == 0 ? 6 : 10) * 1000));
    }
    await browser.close();
    server.close();
    // addresses the copy asks for that are on purpose not there (the browser asks for these by itself), and reports
    // pages send home (errors, visits): those don't make the copy work and come back with a new address every time
    for (const key of missing) {
      if (/^\/(favicon\.ico|apple-touch-icon|\.well-known\/)/.test(key) || TELEMETRY.test(key.split("?")[0])) missing.delete(key);
    }
    // the same address with only a new ?query (a timestamp, a counter) was already tried: not again every round
    const fresh = [...missing].filter((key) => !tried.has(key.split("?")[0]));
    if (fresh.length == 0) break;
    console.log(`Check ${round}: ${fresh.length} file(s) missing, downloading them…`);
    let got = 0;
    for (const key of fresh) {
      tried.add(key.split("?")[0]);
      if (await download(site, site.originalUrl(key))) got++;
    }
    site.rewriteAll();
    if (got == 0) break; // nothing more can be fetched
  }
  return { missing: [...missing], online: [...online] };
}

// --- Main ------------------------------------------------------------------------------------------------------------

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help || !o.url) {
    console.log(HELP);
    process.exit(o.url || o.help ? 0 : 1);
  }
  if (!/^https?:\/\//.test(o.url)) o.url = "https://" + o.url;
  // where the address really leads (example.com -> www.example.com, a project page -> its own domain): that site is
  // the one served at the root of the copy
  try {
    const res = await fetch(o.url, { redirect: "follow", signal: AbortSignal.timeout(15000) });
    if (res.url && res.url !== o.url) {
      console.log(`${o.url} leads to ${res.url}`);
      o.url = res.url;
    }
  } catch {}
  const start = new URL(o.url);
  const out = path.resolve(o.out ?? path.join(HERE, "sites", cleanSegment(start.host + (start.pathname.length > 1 ? start.pathname.replace(/\/+$/, "").replace(/\//g, "_") : ""))));
  const site = new Site(start.href, out, o.maxMb);
  await grab(site, o);
  // when the start address redirects (to /en/, or http to https), the copy starts where it ended up
  let startKey = site.localKey(start.href);
  for (let i = 0; i < 5 && site.redirects[startKey]; i++) startKey = site.redirects[startKey];
  if (site.files[startKey] == null) {
    if (Object.keys(site.files).length == 0) fs.rmSync(out, { recursive: true, force: true }); // no empty folder left behind
    throw new Error(`The page itself couldn't be saved (${site.originalUrl(startKey)}). It may be down, blocked, need a login (try --interactive), or have a broken security certificate (try --insecure).`);
  }
  site.rewriteAll();
  site.writeStart = startKey;
  const writeManifest = () => site.writeManifest({ title: site.title, start: startKey, spa: o.spa });
  writeManifest();
  let result = { missing: [], online: [] };
  if (o.checks > 0) {
    console.log("Checking the copy…");
    result = await check(site, o, writeManifest);
  }
  writeManifest();
  // the copy runs by itself: its own server, and a file to double-click
  fs.copyFileSync(path.join(HERE, "serve.mjs"), path.join(out, "serve.mjs"));
  fs.writeFileSync(path.join(out, "start.bat"), `@echo off\r\ncd /d "%~dp0"\r\necho Starting ${start.host}... (close this window to stop it)\r\nstart "" "http://localhost:8080${encodeURI(startKey)}"\r\nnode serve.mjs --port 8080${o.spa ? " --spa" : ""}\r\npause\r\n`);
  const size = Object.values(site.files).reduce((n, f) => n + fs.statSync(path.join(out, "files", f.file)).size, 0);
  console.log(`\nDone: ${Object.keys(site.files).length} files, ${(size / 1048576).toFixed(1)} MB, in\n  ${out}`);
  if (site.skipped.length) console.log(`Skipped (too big for --max-mb, or not savable): ${site.skipped.length}\n  ` + site.skipped.slice(0, 5).join("\n  "));
  if (result.missing.length) console.log(`Still missing (the copy may be incomplete): ${result.missing.length}\n  ` + result.missing.slice(0, 8).join("\n  "));
  if (result.online.length) console.log(`The copy still talks to these sites when online (live data, ads, analytics): ${result.online.slice(0, 8).join(", ")}`);
  console.log(`\nRun it: double-click start.bat in that folder, or: node serve.mjs "${out}"\nThen open http://localhost:8080${startKey}`);
}

main().catch((e) => {
  console.error("Error: " + e.message);
  process.exit(1);
});

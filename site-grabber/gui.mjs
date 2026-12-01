#!/usr/bin/env node
// Site Grabber's window: a page in your browser for grabbing sites and playing the saved copies.
//   node gui.mjs        (or double-click "Site Grabber.bat")
//
// It runs grab.mjs for each grab and streams what it prints to the page, and serves saved copies with serve.mjs.
// Only this computer can reach it (127.0.0.1), and every request must carry the random key in the page's address,
// so other websites open in the browser can't use it.
import http from "http";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { spawn } from "child_process";
import { fileURLToPath } from "url";
import { startServer, loadManifest } from "./serve.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITES = path.join(HERE, "sites");
const KEY = crypto.randomBytes(16).toString("hex");
const PORT = Number(process.env.PORT) || 5055;

// Which browser plays the copies (some games break in some browsers: an old sound library hangs in Opera, for one).
// Kept in gui-settings.json next to this file.
const SETTINGS_FILE = path.join(HERE, "gui-settings.json");
const BROWSERS = {
  chrome: ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Google/Chrome/Application/chrome.exe"),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome"],
  edge: ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "/usr/bin/microsoft-edge"]
};
const browserPath = (name) => (BROWSERS[name] ?? []).find((p) => p && fs.existsSync(p)) ?? null;
const installed = () => Object.keys(BROWSERS).filter(browserPath);

function loadSettings() {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"));
  } catch {}
  // Chrome when there is one: that's where the copies are tested
  const browser = saved.browser === "default" || browserPath(saved.browser) ? saved.browser : installed()[0] ?? "default";
  return { browser };
}

function saveSettings(settings) {
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 1));
}

// Opens a saved copy in the chosen browser
function openCopy(url) {
  const exe = browserPath(loadSettings().browser);
  if (!exe || process.argv.includes("--no-open")) return openInBrowser(url);
  spawn(exe, [url], { detached: true, stdio: "ignore" }).unref();
}

// Grabs: { id, url, options, state (waiting, grabbing, done, failed, cancelled), interactive, log: [lines], process }.
// Up to MAX_RUNNING run at once (each one is a Chrome); the rest wait their turn.
const jobs = new Map();
const MAX_RUNNING = 3;
const MAX_LOG = 400;
let nextJob = 1;
const listeners = new Set(); // pages following the log
const running = new Map(); // saved site folder name -> { server, url }

// Opens an address in the default browser, or a folder in the file manager
function openInBrowser(target) {
  if (process.argv.includes("--no-open")) return console.log("(would open " + target + ")");
  const web = /^https?:\/\//.test(target);
  // On Windows, explorer.exe opens Documents instead when an address has ? or & in it, so addresses go to the
  // URL handler (which hands them to the default browser exactly as they are) and only folders to Explorer
  const [cmd, args] = process.platform === "win32"
    ? (web ? ["rundll32.exe", ["url.dll,FileProtocolHandler", target]] : ["explorer.exe", [target]])
    : process.platform === "darwin" ? ["open", [target]] : ["xdg-open", [target]];
  spawn(cmd, args, { detached: true, stdio: "ignore" }).unref();
}

function broadcast(event) {
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of listeners) res.write(data);
}

function listSites() {
  if (!fs.existsSync(SITES)) return [];
  return fs.readdirSync(SITES, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(SITES, d.name, "manifest.json")))
    .map((d) => {
      const m = loadManifest(path.join(SITES, d.name));
      const files = Object.values(m.files);
      let bytes = 0;
      for (const f of files) {
        try {
          bytes += fs.statSync(path.join(SITES, d.name, "files", f.file)).size;
        } catch {}
      }
      // a page without a title is named by its address
      const source = new URL(m.source);
      return { name: d.name, title: m.title || (source.host + source.pathname).replace(/^www\./, "").replace(/\/(index\.html?)?$/, ""), source: m.source, saved: m.saved, files: files.length, bytes, running: running.get(d.name)?.url ?? null, games: gamePages(m) };
    })
    .sort((a, b) => b.saved.localeCompare(a.saved));
}

// A saved site keeps the same port every time, so what it stores in the browser (game saves, settings) is still
// there next time (the browser keeps that per address, and the port is part of it)
function portFor(name) {
  return 8100 + (parseInt(crypto.createHash("sha1").update(name).digest("hex").slice(0, 6), 16) % 800);
}

// Pages that were inside the page (usually the game in a game site), to play without the site around them
function gamePages(manifest) {
  return (manifest.frames ?? [])
    .filter((k) => manifest.files[k]?.type === "text/html")
    .slice(0, 8)
    .map((k) => {
      const host = k.match(/^\/_ext\/([^/]+)/)?.[1] ?? new URL(manifest.source).host;
      return { page: k, label: host.replace(/^www\./, "") + " " + (k.split("?")[0].split("/").filter(Boolean).slice(-2).join("/")) };
    });
}

async function runSite(name) {
  if (running.has(name)) return running.get(name).url;
  const dir = path.join(SITES, name);
  const manifest = loadManifest(dir);
  let port = portFor(name);
  for (let tries = 0; ; tries++) {
    try {
      // files a copy asks for but doesn't have are listed in the Site Grabber window
      const server = await startServer(dir, { port, spa: manifest.spa, quiet: true, onMissing: (key) => console.log(`  ${name}: not saved: ${key.slice(0, 160)}`) });
      const url = `http://localhost:${port}${manifest.start}`;
      running.set(name, { server, url });
      return url;
    } catch (e) {
      if (e.code !== "EADDRINUSE" || tries > 20) throw e;
      port++;
    }
  }
}

function stopSite(name) {
  running.get(name)?.server.close();
  running.delete(name);
}

const jobSummary = (j) => ({ id: j.id, url: j.url, state: j.state, interactive: j.interactive, log: j.log });

function addGrab(o) {
  let url = String(o.url || "").trim();
  if (!url) throw new Error("Type the address of a site.");
  if (!/^https?:\/\//i.test(url)) url = "https://" + url;
  new URL(url); // throws if it isn't an address
  // two grabs of one address would write into the same folder
  for (const j of jobs.values()) {
    if (j.url === url && (j.state === "waiting" || j.state === "grabbing")) throw new Error("That address is already being grabbed.");
  }
  const job = { id: nextJob++, url, options: o, state: "waiting", interactive: !!o.interactive, log: [], process: null };
  jobs.set(job.id, job);
  broadcast({ type: "job", job: jobSummary(job) });
  startWaiting();
  return job.id;
}

// Starts waiting grabs while there is room
function startWaiting() {
  for (const job of jobs.values()) {
    if ([...jobs.values()].filter((j) => j.state === "grabbing").length >= MAX_RUNNING) return;
    if (job.state === "waiting") runGrab(job);
  }
}

function runGrab(job) {
  const o = job.options;
  const args = [path.join(HERE, "grab.mjs"), job.url];
  if (o.interactive) args.push("--interactive");
  if (o.pages > 1) args.push("--pages", String(Math.min(500, Math.floor(o.pages))));
  if (o.wait != null && o.wait !== 8) args.push("--wait", String(Math.max(0, Math.min(120, Number(o.wait) || 0))));
  if (o.spa) args.push("--spa");
  if (o.keepAds) args.push("--keep-ads");
  if (o.insecure) args.push("--insecure");
  job.state = "grabbing";
  job.process = spawn(process.execPath, args, { cwd: HERE, stdio: ["pipe", "pipe", "pipe"] });
  broadcast({ type: "job", job: jobSummary(job) });
  const line = (text) => {
    for (const l of text.split(/\r?\n/)) {
      if (!l.trim() || l.startsWith("Use the site in the Chrome window")) continue;
      job.log.push(l);
      if (job.log.length > MAX_LOG) job.log.splice(0, job.log.length - MAX_LOG);
      broadcast({ type: "log", id: job.id, line: l });
    }
  };
  let buffer = "";
  const onData = (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop();
    line(lines.join("\n"));
  };
  job.process.stdout.on("data", onData);
  job.process.stderr.on("data", onData);
  job.process.on("close", (code) => {
    if (buffer) line(buffer);
    if (job.state === "grabbing") job.state = code === 0 ? "done" : "failed";
    job.process = null;
    broadcast({ type: "job", job: jobSummary(job) });
    startWaiting();
  });
}

function cancelGrab(id) {
  const job = jobs.get(id);
  if (!job) return;
  if (job.state === "waiting") {
    job.state = "cancelled";
    broadcast({ type: "job", job: jobSummary(job) });
  } else if (job.state === "grabbing") {
    job.state = "cancelled";
    job.process?.kill();
  }
}

// Takes finished grabs off the page
function clearFinished() {
  for (const [id, job] of jobs) if (!["waiting", "grabbing"].includes(job.state)) jobs.delete(id);
  broadcast({ type: "jobs", jobs: [...jobs.values()].map(jobSummary) });
}

// --- HTTP ------------------------------------------------------------------------------------------------------------

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
      if (body.length > 1e5) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(e);
      }
    });
  });
}

const reply = (res, status, data) => {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/" && req.method === "GET") {
    if (url.searchParams.get("key") !== KEY) {
      res.writeHead(403, { "Content-Type": "text/plain" });
      return res.end("Open Site Grabber with the address it printed when it started.");
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(fs.readFileSync(path.join(HERE, "gui.html"), "utf8").replace("__KEY__", KEY));
  }
  // everything else is the page talking to this program: it must carry the key
  if (req.headers["x-key"] !== KEY && url.searchParams.get("key") !== KEY) return reply(res, 403, { error: "Wrong key" });
  try {
    if (url.pathname === "/api/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
      res.write(`data: ${JSON.stringify({ type: "jobs", jobs: [...jobs.values()].map(jobSummary) })}\n\n`);
      listeners.add(res);
      req.on("close", () => listeners.delete(res));
      return;
    }
    if (url.pathname === "/api/sites") return reply(res, 200, listSites());
    if (url.pathname === "/api/settings" && req.method === "GET") return reply(res, 200, { ...loadSettings(), installed: installed() });
    if (req.method !== "POST") return reply(res, 404, { error: "Not found" });
    const body = await readJson(req);
    const name = body.name && path.basename(String(body.name)); // a folder in sites/, nothing else
    if (name && !fs.existsSync(path.join(SITES, name, "manifest.json"))) return reply(res, 404, { error: "No such saved site" });
    switch (url.pathname) {
      case "/api/grab":
        return reply(res, 200, { id: addGrab(body) });
      case "/api/finish": { // interactive grabs wait for Enter: this is the Finish button
        const job = jobs.get(Number(body.id));
        if (job?.state === "grabbing") job.process.stdin.write("\n");
        return reply(res, 200, { ok: true });
      }
      case "/api/cancel":
        cancelGrab(Number(body.id));
        return reply(res, 200, { ok: true });
      case "/api/clear":
        clearFinished();
        return reply(res, 200, { ok: true });
      case "/api/play": {
        let siteUrl = await runSite(name);
        if (body.page) {
          // a page of that copy (Just the game): only one it saved
          const manifest = loadManifest(path.join(SITES, name));
          if (!manifest.files[body.page]) return reply(res, 404, { error: "That page isn't in the copy" });
          siteUrl = new URL(siteUrl).origin + body.page;
        }
        openCopy(siteUrl);
        return reply(res, 200, { url: siteUrl });
      }
      case "/api/stop":
        stopSite(name);
        return reply(res, 200, { ok: true });
      case "/api/settings": {
        const browser = String(body.browser);
        if (browser !== "default" && !browserPath(browser)) return reply(res, 400, { error: "That browser isn't installed" });
        saveSettings({ ...loadSettings(), browser });
        return reply(res, 200, loadSettings());
      }
      case "/api/folder":
        openInBrowser(path.join(SITES, name));
        return reply(res, 200, { ok: true });
      case "/api/delete":
        stopSite(name);
        fs.rmSync(path.join(SITES, name), { recursive: true, force: true });
        return reply(res, 200, { ok: true });
    }
    return reply(res, 404, { error: "Not found" });
  } catch (e) {
    return reply(res, 400, { error: e.message });
  }
});

server.on("error", (e) => {
  console.error(e.code === "EADDRINUSE" ? `Port ${PORT} is busy: Site Grabber may already be open. Or start it on another: set PORT=5056` : e.message);
  process.exit(1);
});
server.listen(PORT, "127.0.0.1", () => {
  const address = `http://localhost:${PORT}/?key=${KEY}`;
  console.log(`Site Grabber is open at\n  ${address}\nKeep this window open while you use it; close it to quit.`);
  openInBrowser(address);
});

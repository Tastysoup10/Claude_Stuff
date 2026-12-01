#!/usr/bin/env node
// Runs a site saved by grab.mjs on your own computer: node serve.mjs [folder] [--port 8080] [--spa]
//
// The saved folder has manifest.json, which says which saved file answers each address (path and ?query) the site
// asks for, with its content type. The site's own address is served from the root (/), and files that came from
// other sites (fonts, libraries, CDNs) under /_ext/<host>/. Anything not saved is a 404, printed here so it can be
// grabbed (grab.mjs fetches those itself when it checks the copy).
import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

export function loadManifest(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
}

// spa: an address with no saved file and no file extension gets the start page (for sites that route in JavaScript)
// onMissing(path): told about every address that wasn't saved
export function startServer(dir, { port = 8080, spa = false, quiet = false, onMissing = null } = {}) {
  // the list is read again whenever it changes, so a copy that is grabbed again while it's being played stays right
  let manifest, files, redirects, readAt = 0;
  const refresh = () => {
    try {
      const changed = fs.statSync(path.join(dir, "manifest.json")).mtimeMs;
      if (changed === readAt) return;
      manifest = loadManifest(dir);
      ({ files, redirects } = manifest);
      readAt = changed;
    } catch {
      // being written right now, or gone: keep the list from before (if there is one)
      if (!manifest) throw new Error("No saved site in " + dir);
    }
  };
  refresh();
  const server = http.createServer((req, res) => {
    refresh();
    const url = new URL(req.url, "http://localhost");
    const key = decodeURI(url.pathname) + url.search;
    const plain = decodeURI(url.pathname);
    const send = (entry) => {
      res.writeHead(200, {
        "Content-Type": entry.type || "application/octet-stream",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-cache",
        // some games (Godot, Unity, Emscripten threads) need these to run at all
        "Cross-Origin-Opener-Policy": manifest.isolated ? "same-origin" : "unsafe-none",
        "Cross-Origin-Embedder-Policy": manifest.isolated ? "require-corp" : "unsafe-none"
      });
      if (req.method === "HEAD") return res.end();
      fs.createReadStream(path.join(dir, "files", entry.file)).pipe(res);
    };
    if (redirects[key] || redirects[plain]) {
      res.writeHead(302, { Location: redirects[key] || redirects[plain] });
      return res.end();
    }
    // the exact address, then without its ?query (sites often add one that changes every time), then folder pages
    const entry = files[key] ?? files[plain] ?? files[plain.replace(/\/?$/, "/")] ?? files[plain.replace(/\/index\.html?$/, "/")] ?? (spa && !path.extname(plain) ? files[manifest.start] : null);
    if (entry) return send(entry);
    if (!quiet) console.log("  not saved: " + key);
    onMissing?.(key);
    res.writeHead(404, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" });
    res.end("Not saved in this copy: " + key);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

async function main() {
  const args = process.argv.slice(2);
  const option = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 ? args.splice(i, 2)[1] : fallback;
  };
  const port = Number(option("--port", 8080));
  const spaIndex = args.indexOf("--spa");
  const spa = spaIndex >= 0 && args.splice(spaIndex, 1).length > 0;
  const dir = path.resolve(args[0] ?? path.dirname(fileURLToPath(import.meta.url)));
  if (!fs.existsSync(path.join(dir, "manifest.json"))) {
    console.error(`No saved site in ${dir} (manifest.json is missing). Usage: node serve.mjs <folder> [--port 8080] [--spa]`);
    process.exit(1);
  }
  const manifest = loadManifest(dir);
  try {
    await startServer(dir, { port, spa: spa || manifest.spa });
  } catch (e) {
    console.error(e.code === "EADDRINUSE" ? `Port ${port} is already in use. Try: node serve.mjs --port ${port + 1}` : e.message);
    process.exit(1);
  }
  console.log(`${manifest.title || manifest.source} is running at:\n\n  http://localhost:${port}${manifest.start}\n\nCopied from ${manifest.source}. Press Ctrl+C to stop.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

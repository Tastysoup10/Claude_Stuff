// Nova: a small web browser. The window holds the toolbar (a WebContentsView running ui.html) pinned to the top, and
// one WebContentsView per tab below it. The main process owns the tabs and tells the toolbar what to show.
const { app, BaseWindow, WebContentsView, ipcMain, Menu, nativeTheme, shell, session } = require("electron");
const path = require("path");
const fs = require("fs");

const APP_NAME = "Nova";
const CHROME_HEIGHT = 76; // the toolbar + tab strip, in pixels
const SEARCH = (q) => "https://duckduckgo.com/?q=" + encodeURIComponent(q);
const NEWTAB = path.join(__dirname, "pages", "newtab.html");
const isInternal = (url) => /\/pages\/newtab\.html(\?|#|$)/.test(url || "");

// --- Saved data (bookmarks and settings) ----------------------------------------------------------------------------

const DATA_FILE = path.join(app.getPath("userData"), "nova-data.json");
let data = { bookmarks: [], settings: { theme: "system" } };
try {
  data = { ...data, ...JSON.parse(fs.readFileSync(DATA_FILE, "utf8")) };
} catch {}
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => fs.writeFile(DATA_FILE, JSON.stringify(data, null, 1), () => {}), 300);
}

// --- Tabs ------------------------------------------------------------------------------------------------------------

let win = null;
let ui = null; // the toolbar's WebContentsView
const tabs = []; // { id, view, title, url, favicon, loading, canBack, canForward }
let activeId = null;
let seq = 0;

const nav = (wc) => wc.navigationHistory ?? wc; // navigationHistory on newer Electron, the webContents itself on older
const active = () => tabs.find((t) => t.id === activeId) ?? null;
const displayUrl = (url) => (!url || isInternal(url) ? "" : url);

function layout() {
  if (!win) return;
  const { width, height } = win.getContentBounds();
  ui.setBounds({ x: 0, y: 0, width, height: CHROME_HEIGHT });
  const t = active();
  if (t) t.view.setBounds({ x: 0, y: CHROME_HEIGHT, width, height: Math.max(0, height - CHROME_HEIGHT) });
}

function sendState() {
  if (!ui) return;
  const t = active();
  ui.webContents.send("state", {
    tabs: tabs.map((x) => ({ id: x.id, title: x.title || "New tab", favicon: x.favicon, loading: x.loading, active: x.id === activeId })),
    active: t && {
      url: displayUrl(t.url),
      loading: t.loading,
      canBack: t.canBack,
      canForward: t.canForward,
      bookmarked: !!t.url && data.bookmarks.some((b) => b.url === t.url)
    },
    theme: data.settings.theme
  });
}

function updateNav(t) {
  t.canBack = nav(t.view.webContents).canGoBack();
  t.canForward = nav(t.view.webContents).canGoForward();
}

function createTab(url, { background = false } = {}) {
  const view = new WebContentsView({
    webPreferences: { preload: path.join(__dirname, "preload-page.js"), sandbox: true, contextIsolation: true, spellcheck: true }
  });
  const id = ++seq;
  const tab = { id, view, title: "New tab", url: "", favicon: null, loading: false, canBack: false, canForward: false };
  tabs.push(tab);
  const wc = view.webContents;
  wc.on("page-title-updated", (_e, title) => {
    tab.title = title;
    sendState();
  });
  const navigated = (u) => {
    tab.url = u;
    tab.favicon = isInternal(u) ? null : tab.favicon;
    updateNav(tab);
    sendState();
  };
  wc.on("did-navigate", (_e, u) => navigated(u));
  wc.on("did-navigate-in-page", (_e, u, isMain) => isMain && navigated(u));
  wc.on("did-start-loading", () => {
    tab.loading = true;
    sendState();
  });
  wc.on("did-stop-loading", () => {
    tab.loading = false;
    updateNav(tab);
    sendState();
  });
  wc.on("page-favicon-updated", (_e, favs) => {
    tab.favicon = favs[0] ?? null;
    sendState();
  });
  // links that open a new window (target=_blank, window.open) become new tabs instead
  wc.setWindowOpenHandler(({ url: u }) => {
    if (/^https?:|^file:/.test(u)) createTab(u, { background: true });
    else shell.openExternal(u).catch(() => {}); // mailto:, etc.
    return { action: "deny" };
  });
  if (url) wc.loadURL(url).catch(() => {});
  else wc.loadFile(NEWTAB).catch(() => {});
  if (!background || activeId == null) setActive(id);
  else sendState();
  return tab;
}

function setActive(id) {
  const t = tabs.find((x) => x.id === id);
  if (!t || id === activeId) return;
  const prev = active();
  if (prev) win.contentView.removeChildView(prev.view);
  activeId = id;
  win.contentView.addChildView(t.view, 0); // index 0 is the bottom, so the toolbar stays on top
  layout();
  sendState();
}

function closeTab(id) {
  const i = tabs.findIndex((x) => x.id === id);
  if (i < 0) return;
  const [t] = tabs.splice(i, 1);
  if (id === activeId) {
    activeId = null;
    win.contentView.removeChildView(t.view);
    const next = tabs[i] ?? tabs[i - 1];
    if (next) setActive(next.id);
  }
  t.view.webContents.destroy();
  if (tabs.length === 0) createTab();
  else sendState();
}

// Turns what the user typed into a URL: a full address as-is, something that looks like a domain to https, else a search
function toURL(text) {
  text = text.trim();
  if (!text) return null;
  if (/^(https?|file|about|data):/i.test(text)) return text;
  if (/^localhost([:/]|$)/i.test(text)) return "http://" + text;
  if (/^[^\s]+\.[^\s.]{2,}([/:?#]|$)/.test(text) && !/\s/.test(text)) return "https://" + text;
  return SEARCH(text);
}

function toggleDevTools() {
  const wc = active()?.view.webContents;
  if (!wc) return;
  if (wc.isDevToolsOpened()) wc.closeDevTools();
  else wc.openDevTools({ mode: "bottom" });
}

// --- Messages from the toolbar ---------------------------------------------------------------------------------------

ipcMain.on("new-tab", (_e, url) => createTab(url));
ipcMain.on("close-tab", (_e, id) => closeTab(id));
ipcMain.on("switch-tab", (_e, id) => setActive(id));
ipcMain.on("navigate", (_e, text) => {
  const url = toURL(text);
  if (url) active()?.view.webContents.loadURL(url).catch(() => {});
});
ipcMain.on("back", () => active() && nav(active().view.webContents).goBack());
ipcMain.on("forward", () => active() && nav(active().view.webContents).goForward());
ipcMain.on("reload", () => active()?.view.webContents.reload());
ipcMain.on("stop", () => active()?.view.webContents.stop());
ipcMain.on("home", () => active()?.view.webContents.loadFile(NEWTAB));
ipcMain.on("devtools", toggleDevTools);
ipcMain.on("ui-ready", sendState);
ipcMain.on("toggle-bookmark", () => {
  const t = active();
  if (!t?.url || isInternal(t.url)) return;
  const i = data.bookmarks.findIndex((b) => b.url === t.url);
  if (i >= 0) data.bookmarks.splice(i, 1);
  else data.bookmarks.push({ url: t.url, title: t.title || t.url, favicon: t.favicon });
  save();
  sendState();
});
ipcMain.on("set-theme", (_e, theme) => {
  data.settings.theme = ["system", "light", "dark"].includes(theme) ? theme : "system";
  nativeTheme.themeSource = data.settings.theme;
  save();
  sendState();
});
ipcMain.handle("get-bookmarks", () => data.bookmarks);
ipcMain.handle("get-theme", () => data.settings.theme);
ipcMain.on("remove-bookmark", (_e, url) => {
  data.bookmarks = data.bookmarks.filter((b) => b.url !== url);
  save();
  sendState();
});

// --- Menu (keyboard shortcuts) ---------------------------------------------------------------------------------------

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: "File", submenu: [
      { label: "New Tab", accelerator: "CmdOrCtrl+T", click: () => createTab() },
      { label: "Close Tab", accelerator: "CmdOrCtrl+W", click: () => activeId && closeTab(activeId) },
      { type: "separator" },
      { role: "quit" }
    ] },
    { label: "Edit", role: "editMenu" },
    { label: "View", submenu: [
      { label: "Reload", accelerator: "CmdOrCtrl+R", click: () => active()?.view.webContents.reload() },
      { label: "Back", accelerator: "Alt+Left", click: () => active() && nav(active().view.webContents).goBack() },
      { label: "Forward", accelerator: "Alt+Right", click: () => active() && nav(active().view.webContents).goForward() },
      { label: "Home", accelerator: "Alt+Home", click: () => active()?.view.webContents.loadFile(NEWTAB) },
      { type: "separator" },
      { label: "Focus Address Bar", accelerator: "CmdOrCtrl+L", click: () => ui.webContents.send("focus-address") },
      { label: "Zoom In", accelerator: "CmdOrCtrl+=", click: () => zoom(0.5) },
      { label: "Zoom Out", accelerator: "CmdOrCtrl+-", click: () => zoom(-0.5) },
      { label: "Reset Zoom", accelerator: "CmdOrCtrl+0", click: () => active() && (active().view.webContents.zoomLevel = 0) },
      { type: "separator" },
      { label: "Toggle DevTools", accelerator: "F12", click: toggleDevTools },
      { role: "togglefullscreen" }
    ] }
  ]));
}
function zoom(by) {
  const wc = active()?.view.webContents;
  if (wc) wc.zoomLevel = Math.max(-4, Math.min(5, wc.zoomLevel + by));
}

// --- Start up --------------------------------------------------------------------------------------------------------

app.whenReady().then(async () => {
  nativeTheme.themeSource = data.settings.theme;
  // every tab gets a modern browser identity, so sites don't send an "unsupported browser" page
  const ua = session.defaultSession.getUserAgent().replace(/\sElectron\/[^\s]+/, "").replace(new RegExp("\\s" + APP_NAME + "\\/[^\\s]+"), "");
  app.userAgentFallback = ua;

  win = new BaseWindow({ width: 1280, height: 820, minWidth: 560, minHeight: 360, title: APP_NAME, backgroundColor: "#1b1e25" });
  win.setMenuBarVisibility(false);
  win.setAutoHideMenuBar(true);
  buildMenu();

  ui = new WebContentsView({ webPreferences: { preload: path.join(__dirname, "preload-ui.js"), contextIsolation: true } });
  win.contentView.addChildView(ui);
  await ui.webContents.loadFile(path.join(__dirname, "ui.html"));
  layout();
  win.on("resize", layout);

  const startUrl = process.argv.find((a) => /^https?:\/\//.test(a));
  createTab(startUrl);

  if (process.env.NOVA_SHOT) runShot();
  if (process.env.NOVA_TEST) runTest();
});

// Exercises the tab logic without the UI, to check nothing crashes
async function runTest() {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const show = (label) => console.log(`TEST ${label}: tabs=${tabs.length} active=${activeId} url=${displayUrl(active()?.url) || "(new tab)"}`);
  await wait(1500);
  show("start");
  createTab("https://example.com");
  createTab("https://duckduckgo.com", { background: true });
  await wait(2500);
  show("after opening two");
  setActive(tabs[1].id);
  show("switched to tab 2");
  ipcMain.emit("navigate", null, "wikipedia.org");
  await wait(2500);
  show("navigated tab 2");
  console.log("TEST toURL: " + JSON.stringify(["hello world", "example.com", "localhost:3000", "https://a.b/c"].map(toURL)));
  closeTab(tabs[0].id);
  show("closed tab 1");
  while (tabs.length > 1) closeTab(tabs[tabs.length - 1].id);
  show("closed all but one");
  console.log("TEST done, no crash");
  app.quit();
}

app.on("window-all-closed", () => app.quit());

// Saves screenshots of the toolbar and the page, for checking the browser renders, then quits
async function runShot() {
  const dir = process.env.NOVA_SHOT;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await wait(4500);
  try {
    fs.writeFileSync(path.join(dir, "ui.png"), (await ui.webContents.capturePage()).toPNG());
    const t = active();
    if (t) fs.writeFileSync(path.join(dir, "page.png"), (await t.view.webContents.capturePage()).toPNG());
    console.log("SHOT ok: tabs=" + tabs.length + " activeUrl=" + (t?.url || ""));
  } catch (e) {
    console.log("SHOT failed: " + e.message);
  }
  app.quit();
}

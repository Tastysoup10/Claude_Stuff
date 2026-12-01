// Runs in the toolbar page (ui.html) and gives it a small, safe way to talk to the main process. No Node here.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("nova", {
  newTab: (url) => ipcRenderer.send("new-tab", url),
  closeTab: (id) => ipcRenderer.send("close-tab", id),
  switchTab: (id) => ipcRenderer.send("switch-tab", id),
  navigate: (text) => ipcRenderer.send("navigate", text),
  back: () => ipcRenderer.send("back"),
  forward: () => ipcRenderer.send("forward"),
  reload: () => ipcRenderer.send("reload"),
  stop: () => ipcRenderer.send("stop"),
  home: () => ipcRenderer.send("home"),
  toggleBookmark: () => ipcRenderer.send("toggle-bookmark"),
  devtools: () => ipcRenderer.send("devtools"),
  setTheme: (theme) => ipcRenderer.send("set-theme", theme),
  ready: () => ipcRenderer.send("ui-ready"),
  onState: (cb) => ipcRenderer.on("state", (_e, s) => cb(s)),
  onFocusAddress: (cb) => ipcRenderer.on("focus-address", () => cb())
});

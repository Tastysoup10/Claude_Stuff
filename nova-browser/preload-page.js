// Runs in every tab's page. For real websites it exposes nothing, so pages get no extra powers. Only Nova's own
// internal pages (the start page, which is a local file) get a tiny API for bookmarks and the theme.
const { contextBridge, ipcRenderer } = require("electron");

if (location.protocol === "file:" && /\/pages\/newtab\.html$/.test(location.pathname)) {
  contextBridge.exposeInMainWorld("home", {
    getBookmarks: () => ipcRenderer.invoke("get-bookmarks"),
    removeBookmark: (url) => ipcRenderer.send("remove-bookmark", url),
    getTheme: () => ipcRenderer.invoke("get-theme")
  });
}

// The toolbar's own script. It draws the tabs and buttons from the state the main process sends, and sends back what
// the user does. All the real work (tabs, navigation) happens in main.js.
const $ = (id) => document.getElementById(id);
const address = $("address");
let addressEdited = false; // don't overwrite the address bar while the user is typing in it

const GLOBE = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18"/></svg>';

function renderTabs(tabs) {
  const box = $("tabs");
  box.replaceChildren();
  for (const t of tabs) {
    const el = document.createElement("div");
    el.className = "tab" + (t.active ? " active" : "");
    el.title = t.title;
    el.addEventListener("mousedown", (e) => {
      if (e.button === 1) nova.closeTab(t.id); // middle-click closes
      else if (e.button === 0) nova.switchTab(t.id);
    });

    const fav = document.createElement("span");
    fav.className = "fav";
    if (t.loading) fav.innerHTML = '<span class="spin"></span>';
    else if (t.favicon) {
      const img = document.createElement("img");
      img.className = "fav";
      img.src = t.favicon;
      img.onerror = () => (fav.innerHTML = GLOBE);
      fav.replaceChildren(img);
    } else fav.innerHTML = GLOBE;

    const label = document.createElement("span");
    label.className = "label";
    label.textContent = t.title || "New tab";

    const close = document.createElement("button");
    close.className = "close";
    close.title = "Close tab (Ctrl+W)";
    close.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    close.addEventListener("click", (e) => {
      e.stopPropagation();
      nova.closeTab(t.id);
    });

    el.append(fav, label, close);
    box.append(el);
  }
}

nova.onState((s) => {
  document.documentElement.dataset.theme = s.theme === "system" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : s.theme;
  renderTabs(s.tabs);
  const a = s.active;
  $("back").disabled = !a?.canBack;
  $("forward").disabled = !a?.canForward;
  if (a && !addressEdited && document.activeElement !== address) address.value = a.url;
  $("star").classList.toggle("on", !!a?.bookmarked);
  $("star").style.visibility = a ? "visible" : "hidden";
  $("reload-icon").innerHTML = a?.loading
    ? '<path d="M6 6l12 12M18 6L6 18"/>' // an X while loading: press to stop
    : '<path d="M3 12a9 9 0 1 0 2.6-6.4L3 8"/><path d="M3 3v5h5"/>';
  $("reload").title = a?.loading ? "Stop" : "Reload (Ctrl+R)";
  $("reload").dataset.loading = a?.loading ? "1" : "";
  for (const b of document.querySelectorAll(".theme-row button")) b.classList.toggle("on", b.dataset.theme === s.theme);
});

// --- Buttons ---
$("new-tab").addEventListener("click", () => nova.newTab());
$("back").addEventListener("click", () => nova.back());
$("forward").addEventListener("click", () => nova.forward());
$("home").addEventListener("click", () => nova.home());
$("reload").addEventListener("click", () => ($("reload").dataset.loading ? nova.stop() : nova.reload()));
$("star").addEventListener("click", () => nova.toggleBookmark());

$("addressbar").addEventListener("submit", (e) => {
  e.preventDefault();
  if (address.value.trim()) nova.navigate(address.value);
  addressEdited = false;
  address.blur();
});
address.addEventListener("input", () => (addressEdited = true));
address.addEventListener("focus", () => address.select());
address.addEventListener("blur", () => (addressEdited = false));
address.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    addressEdited = false;
    address.blur();
  }
});

// --- Menu ---
const menu = $("menu");
const toggleMenu = (show) => (menu.hidden = show === undefined ? !menu.hidden : !show);
$("menu-btn").addEventListener("click", (e) => {
  e.stopPropagation();
  toggleMenu();
});
document.addEventListener("click", () => toggleMenu(false));
menu.addEventListener("click", (e) => e.stopPropagation());
for (const b of document.querySelectorAll(".theme-row button")) b.addEventListener("click", () => nova.setTheme(b.dataset.theme));
for (const b of document.querySelectorAll(".menu-item")) {
  b.addEventListener("click", () => {
    if (b.dataset.act === "devtools") nova.devtools();
    else if (b.dataset.act === "newtab") nova.newTab();
    toggleMenu(false);
  });
}

nova.onFocusAddress(() => {
  address.focus();
  address.select();
});

nova.ready();

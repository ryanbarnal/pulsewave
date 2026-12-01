// Pulsewave desktop app — created by Ryan Ocbina Barnal
const { app, BrowserWindow, Menu, shell, dialog, ipcMain } = require("electron");
const path = require("path");
const fs = require("fs");
const fsp = require("fs/promises");
const crypto = require("crypto");

/* ---------- 30-day free trial, then an activation key ----------
   Keys are made on the family server (🏠 → Activation keys) and signed there.
   This is only the PUBLIC half: it can check a key, never make one. */
const LICENSE_PUBLIC_KEY = "MCowBQYDK2VwAyEAJ//4JdwdUydCmsT3YBq+xK3Q2Hv4m8hKBK13fF6+Bb0=";
const TRIAL_DAYS = 30, DAY = 864e5;
const nowMs = () => Date.now() + (!app.isPackaged && process.env.PULSEWAVE_TEST_DAYS ? +process.env.PULSEWAVE_TEST_DAYS * DAY : 0);
const statePaths = () => [path.join(app.getPath("userData"), "state.json"), path.join(app.getPath("appData"), ".pulsewave-state")];
function readState() {
  const st = { first: Infinity, last: 0, key: null };
  for (const p of statePaths()) { try { const s = JSON.parse(fs.readFileSync(p, "utf8")); st.first = Math.min(st.first, s.first || Infinity); st.last = Math.max(st.last, s.last || 0); st.key = st.key || s.key || null; } catch {} }
  return st;
}
function writeState(st) { for (const p of statePaths()) { try { fs.writeFileSync(p, JSON.stringify(st)); } catch {} } }
function checkKey(key) {
  try {
    const [tag, p, s] = String(key || "").replace(/\s+/g, "").split(".");
    if (tag !== "PW1" || !p || !s) return null;
    const pub = crypto.createPublicKey({ key: Buffer.from(LICENSE_PUBLIC_KEY, "base64"), format: "der", type: "spki" });
    const payload = Buffer.from(p, "base64url");
    if (!crypto.verify(null, payload, pub, Buffer.from(s, "base64url"))) return null;
    const info = JSON.parse(payload.toString("utf8"));
    return info && info.v === 1 && info.n ? info : null;
  } catch { return null; }
}
function licenseStatus() {
  const st = readState(), now = nowMs();
  if (!isFinite(st.first)) st.first = now;
  st.last = Math.max(st.last, now);              // turning the clock back doesn't add days
  writeState(st);
  const lic = st.key && checkKey(st.key);
  if (lic) return { state: "active", name: lic.n };
  const left = Math.max(0, Math.ceil(TRIAL_DAYS - (st.last - st.first) / DAY));
  return { state: left > 0 ? "trial" : "expired", daysLeft: left, trialDays: TRIAL_DAYS };
}
ipcMain.handle("pw-license", () => licenseStatus());
ipcMain.handle("pw-activate", (_e, key) => {
  const lic = checkKey(key);
  if (!lic) return { ok: false, error: "That key isn't valid. Copy the whole key, it starts with PW1." };
  const st = readState(); if (!isFinite(st.first)) st.first = nowMs();
  st.key = String(key).replace(/\s+/g, ""); writeState(st);
  return { ok: true, name: lic.n };
});

// Opened from a double-clicked song: play straight away, no "Tap to start" needed
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

/* ---------- Open songs from the computer (double-click / Open with → Pulsewave) ---------- */
const AUDIO = /\.(mp3|m4a|aac|flac|wav|ogg|oga|opus|webm|aiff?|alac)$/i;
const TYPES = { ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".flac": "audio/flac", ".wav": "audio/wav", ".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg", ".webm": "audio/webm", ".aif": "audio/aiff", ".aiff": "audio/aiff", ".alac": "audio/mp4" };
let pending = [], rendererReady = false;
const filesIn = argv => argv.slice(1).filter(a => a && !a.startsWith("-") && AUDIO.test(a) && fs.existsSync(a));
function openPaths(paths) {
  if (!paths.length) return;
  pending.push(...paths);
  if (mainWin) { if (mainWin.isMinimized()) mainWin.restore(); mainWin.show(); mainWin.focus(); }
  flush();
}
async function flush() {
  if (!rendererReady || !mainWin || !pending.length) return;
  const items = [];
  for (const p of pending.splice(0)) {
    try {
      const st = await fsp.stat(p); if (st.size > 700 * 1048576) continue;
      let lrc = null; try { lrc = await fsp.readFile(p.replace(/\.[^.\\/]+$/, ".lrc"), "utf8"); } catch {}
      items.push({ name: path.basename(p), type: TYPES[path.extname(p).toLowerCase()] || "", mtime: st.mtimeMs, data: await fsp.readFile(p), lrc });
    } catch (e) { console.log("can't open", p, e.message); }
  }
  if (items.length) mainWin.webContents.send("pw-open-files", items);
}
ipcMain.on("pw-ready", () => { rendererReady = true; flush(); });
// macOS hands files over with an event (it can arrive before the app is ready)
app.on("open-file", (e, p) => { e.preventDefault(); openPaths([p]); });
// One window only: a second double-click goes to the Pulsewave that's already open
const firstCopy = app.requestSingleInstanceLock();
if (!firstCopy) app.quit();
else app.on("second-instance", (_e, argv) => { openPaths(filesIn(argv)); if (mainWin) { if (mainWin.isMinimized()) mainWin.restore(); mainWin.focus(); } });

const DOWNLOAD_PAGE = "https://pulsewave.ryanbarnal.com/download.html";
const RELEASES_API = "https://api.github.com/repos/ryanbarnal/pulsewave/releases/latest";
let mainWin = null;

function createWindow() {
  mainWin = new BrowserWindow({
    width: 1280, height: 820, minWidth: 380, minHeight: 600,
    backgroundColor: "#0e0e11", title: "Pulsewave",
    icon: path.join(__dirname, "build", "icon.png"),
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, "preload.js"), devTools: !app.isPackaged }
  });
  rendererReady = false;
  mainWin.loadFile(path.join(__dirname, "web", "index.html"));
  mainWin.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http")) { shell.openExternal(url); return { action: "deny" }; }
    return { action: "allow", overrideBrowserWindowOptions: { autoHideMenuBar: true, backgroundColor: "#0e0e11" } };
  });
}

/* ---------- Automatic updates: a thin bar at the top of the window (like DupeSort) ----------
   Hidden until a newer release is found. "Install update" downloads it, then:
   Windows installs and reopens by itself; Mac downloads the disk image to drag into place. */
const newer = (a, b) => {   // is version a newer than b?
  const x = String(a).replace(/^v/, "").split(".").map(Number), y = String(b).replace(/^v/, "").split(".").map(Number);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return false;
};
const prefsFile = () => path.join(app.getPath("userData"), "update-prefs.json");
const readPrefs = () => { try { return JSON.parse(fs.readFileSync(prefsFile(), "utf8")); } catch { return {}; } };
const writePrefs = p => { try { fs.writeFileSync(prefsFile(), JSON.stringify(p)); } catch {} };
const RELEASE_PAGE = v => `https://github.com/ryanbarnal/pulsewave/releases/tag/v${String(v).replace(/^v/, "")}`;

let winUpdater = null, CancellationToken = null, checking = false, offered = null, busy = null, macFile = null;
const sendUpdate = msg => { if (mainWin && rendererReady) mainWin.webContents.send("pw-update", msg); };
function offer(rel) { offered = rel; sendUpdate({ type: "offer", version: rel.version, current: app.getVersion(), selfInstall: rel.selfInstall }); }
function setupWindowsUpdater() {
  try { const u = require("electron-updater"); winUpdater = u.autoUpdater; CancellationToken = u.CancellationToken; } catch { return; }
  winUpdater.autoDownload = false;              // wait for "Install update"
  winUpdater.autoInstallOnAppQuit = false;
  winUpdater.on("download-progress", p => sendUpdate({ type: "progress", percent: Math.round(p.percent || 0) }));
  winUpdater.on("error", e => console.log("update error:", e && e.message));
}
async function checkForUpdates(manual) {
  if (checking || busy) return; checking = true;
  try {
    // test hook for development builds only
    if (!app.isPackaged && process.env.PULSEWAVE_TEST_UPDATE) { const v = process.env.PULSEWAVE_TEST_UPDATE; if (manual || readPrefs().skip !== v) offer({ version: v, selfInstall: process.platform === "win32" }); return; }
    if (!app.isPackaged) { if (manual) dialog.showMessageBox(mainWin, { message: "Updates are checked in the installed app." }); return; }
    let rel = null;
    if (winUpdater) {
      const r = await winUpdater.checkForUpdates(), v = r && r.updateInfo && r.updateInfo.version;
      if (v) rel = { version: v, selfInstall: true };
    } else {
      const res = await fetch(RELEASES_API, { headers: { "Accept": "application/vnd.github+json", "User-Agent": "Pulsewave-desktop" } });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const j = await res.json(), want = process.arch === "arm64" ? "Pulsewave-arm64.dmg" : "Pulsewave-x64.dmg";
      const asset = (j.assets || []).find(a => a.name === want);
      rel = { version: String(j.tag_name || "").replace(/^v/, ""), selfInstall: false, url: asset && asset.browser_download_url, name: want };
    }
    if (!rel || !newer(rel.version, app.getVersion())) {
      if (manual) dialog.showMessageBox(mainWin, { type: "info", message: "Check for updates", detail: `You have the latest version of Pulsewave (${app.getVersion()}).` });
      return;
    }
    if (manual || readPrefs().skip !== rel.version) offer(rel);
  } catch (e) {
    if (manual) dialog.showMessageBox(mainWin, { type: "info", message: "Check for updates", detail: "Couldn't reach GitHub to check for updates. Check your internet connection and try again." });
  } finally { checking = false; }
}
async function installUpdate() {
  const rel = offered; if (!rel) return;
  if (!app.isPackaged) { shell.openExternal(RELEASE_PAGE(rel.version)); return; }
  if (rel.selfInstall && winUpdater) {
    busy = { token: new CancellationToken() };
    sendUpdate({ type: "progress", percent: 0 });
    try {
      await winUpdater.downloadUpdate(busy.token);
      busy = null;
      sendUpdate({ type: "installing", version: rel.version });
      setTimeout(() => winUpdater.quitAndInstall(true, true), 1500);
    } catch (e) {
      const cancelled = busy && busy.cancelled; busy = null;
      sendUpdate(cancelled ? { type: "cancelled" } : { type: "failed" });
    }
    return;
  }
  // Mac: download the disk image, then open it to drag into Applications
  if (!rel.url) { shell.openExternal(DOWNLOAD_PAGE); return; }
  const ctrl = new AbortController(); busy = { ctrl };
  sendUpdate({ type: "progress", percent: 0 });
  try {
    const res = await fetch(rel.url, { signal: ctrl.signal });
    if (!res.ok || !res.body) throw new Error("HTTP " + res.status);
    const total = +res.headers.get("content-length") || 0, file = path.join(app.getPath("downloads"), rel.name), tmp = file + ".part";
    const out = fs.createWriteStream(tmp); let got = 0, last = -1;
    for await (const chunk of res.body) {
      got += chunk.length; out.write(chunk);
      const pct = total ? Math.floor(got / total * 100) : 0; if (pct !== last) { last = pct; sendUpdate({ type: "progress", percent: pct }); }
    }
    await new Promise(r => out.end(r)); fs.renameSync(tmp, file);
    busy = null; macFile = file; shell.openPath(file);
    sendUpdate({ type: "downloaded", version: rel.version, how: "Open the disk image and drag Pulsewave into Applications, replacing the old copy." });
  } catch (e) {
    const cancelled = ctrl.signal.aborted; busy = null;
    sendUpdate(cancelled ? { type: "cancelled" } : { type: "failed" });
  }
}
ipcMain.on("pw-update-action", (_e, action) => {
  if (action === "install") installUpdate();
  else if (action === "notes") shell.openExternal(RELEASE_PAGE(offered ? offered.version : app.getVersion()));
  else if (action === "skip") { if (offered) writePrefs({ ...readPrefs(), skip: offered.version }); }
  else if (action === "later") {
    if (busy) { busy.cancelled = true; if (busy.token) busy.token.cancel(); if (busy.ctrl) busy.ctrl.abort(); }
  }
  else if (action === "show") { if (macFile) shell.openPath(macFile); }
});
ipcMain.on("pw-ready-updates", () => { if (offered && !busy) offer(offered); });

const menu = [
  ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
  { role: "fileMenu" },
  { label: "View", submenu: [{ role: "reload" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
  { role: "windowMenu" },
  { role: "help", submenu: [
    { label: "Pulsewave Manual", click: () => { const w = new BrowserWindow({ width: 900, height: 800, autoHideMenuBar: true, backgroundColor: "#0e0e11" }); w.loadFile(path.join(__dirname, "web", "help.html")); } },
    { label: "Check for Updates…", click: () => checkForUpdates(true) },
    { type: "separator" },
    { label: `Version ${app.getVersion()} — Created by Ryan Ocbina Barnal`, enabled: false }
  ] }
];

app.whenReady().then(() => {
  if (!firstCopy) return;
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu));
  app.setAboutPanelOptions({ applicationName: "Pulsewave", applicationVersion: app.getVersion(), copyright: "© 2026 Ryan Ocbina Barnal", credits: "Created by Ryan Ocbina Barnal" });
  createWindow();
  openPaths(filesIn(process.argv));      // Windows / Linux: the song you double-clicked
  if (process.platform === "win32") setupWindowsUpdater();
  setTimeout(() => checkForUpdates(false), 8000);                 // shortly after opening
  setInterval(() => checkForUpdates(false), 6 * 3600 * 1000);     // and every 6 hours while open
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });

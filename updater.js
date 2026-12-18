'use strict';
// SayScript Pro+ in-app updates.
//   Help > Check for Updates...   (also a button in About)
// Reads the update address from update-config.json, asks that address whether a newer version exists,
// downloads it on request and installs it when SayScript restarts. Only works in the INSTALLED app.
const { app, dialog, Menu, ipcMain } = require('electron');
const fs = require('fs'), path = require('path');

let autoUpdater = null;
try { ({ autoUpdater } = require('electron-updater')); } catch { autoUpdater = null; }

let getWin = () => null, hooks = { isDirty: () => false, allowClose: () => {}, isLicensed: () => true, openLicense: () => {} };
let state = { state: 'idle', version: '', percent: 0, message: '' };
let busy = false, prompting = false, manual = false, downloadedVersion = '', declinedVersion = '', wired = false;

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const prefsFile = () => path.join(app.getPath('userData'), 'update-prefs.json');
const autoCheckOn = () => readJson(prefsFile(), {}).autoCheck !== false;
const setAutoCheck = v => { try { fs.mkdirSync(path.dirname(prefsFile()), { recursive: true }); fs.writeFileSync(prefsFile(), JSON.stringify({ autoCheck: !!v })); } catch {} };
const feedUrl = () => String(readJson(path.join(__dirname, 'update-config.json'), {}).url || '').trim().replace(/\/+$/, '');

function say(next) {
  state = Object.assign({}, state, next);
  const w = getWin();
  if (w && !w.isDestroyed()) { try { w.webContents.send('update:status', state); } catch {} }
  buildMenu();
}
function box(opts) { const w = getWin(); return dialog.showMessageBox(w && !w.isDestroyed() ? w : undefined, Object.assign({ type: 'info', noLink: true, title: 'SayScript Pro+ updates' }, opts)); }
async function ask(opts) { prompting = true; try { return await box(opts); } finally { prompting = false; } }
function progress(p) { const w = getWin(); if (w && !w.isDestroyed()) w.setProgressBar(p); }

// The File / Help menus now live inside the app window (SayScript.html), so there is no native menu bar.
function buildMenu() {
  Menu.setApplicationMenu(null);
}
function buildNativeMenuUnused() {   // kept for reference only (the old native menu)
  const ready = !!downloadedVersion;
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [{ label: 'Exit', role: 'quit' }] },
    { label: 'Help', submenu: [
      { label: busy ? 'Checking for updates...' : 'Check for Updates...', enabled: !busy, click: () => check(true) },
      { label: 'Restart to Install Version ' + downloadedVersion, visible: ready, click: () => restartNow() },
      { label: 'Check for updates automatically', type: 'checkbox', checked: autoCheckOn(), click: item => setAutoCheck(item.checked) },
      { type: 'separator' },
      ...(hooks.extraHelp || []),
      { label: 'About SayScript Pro+', click: () => { const w = getWin(); if (w && !w.isDestroyed()) w.webContents.executeJavaScript("document.getElementById('about')&&document.getElementById('about').click()").catch(() => {}); } }
    ] }
  ]));
}

function restartNow() {
  if (!downloadedVersion || !autoUpdater) return;
  hooks.allowClose();                       // skip the "unsaved changes" prompt; we already asked
  autoUpdater.quitAndInstall(true, true);   // silent install, then reopen SayScript
}

function wire() {
  if (wired || !autoUpdater) return; wired = true;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;  // a downloaded update also installs the next time you close SayScript
  autoUpdater.allowPrerelease = false;
  autoUpdater.on('update-available', async info => {
    busy = false; say({ state: 'available', version: info.version, message: 'Version ' + info.version + ' is available.' });
    if (!manual && declinedVersion === info.version) return;
    const r = await ask({ message: 'SayScript Pro+ ' + info.version + ' is available', detail: 'You have version ' + app.getVersion() + '. Download the update now? You can keep working while it downloads.', buttons: ['Download', 'Later'], defaultId: 0, cancelId: 1 });
    if (r.response !== 0) { declinedVersion = info.version; return; }
    if (!hooks.isLicensed()) { busy = false; say({ state: 'unlicensed', message: 'Updates are available with a license key.' }); await box({ message: 'A license key is needed to download updates', detail: 'Enter your license key under Help > License...', buttons: ['OK'] }); return; }
    busy = true; say({ state: 'downloading', percent: 0, message: 'Downloading version ' + info.version + '...' });
    autoUpdater.downloadUpdate().catch(fail);
  });
  autoUpdater.on('update-not-available', () => {
    busy = false; say({ state: 'none', message: 'You have the latest version (' + app.getVersion() + ').' });
    if (manual) box({ message: 'You are up to date', detail: 'SayScript Pro+ ' + app.getVersion() + ' is the latest version.' });
  });
  autoUpdater.on('download-progress', p => { progress(p.percent / 100); say({ state: 'downloading', percent: Math.round(p.percent), message: 'Downloading... ' + Math.round(p.percent) + '%' }); });
  autoUpdater.on('update-downloaded', async info => {
    busy = false; progress(-1); downloadedVersion = info.version;
    say({ state: 'downloaded', version: info.version, message: 'Version ' + info.version + ' is ready to install.' });
    if (hooks.isDirty()) {
      await ask({ message: 'Update ' + info.version + ' is ready', detail: 'You have unsaved changes. Save your project first, then choose Help > Restart to Install Version ' + info.version + '. It also installs automatically the next time you close SayScript.', buttons: ['OK'] });
      return;
    }
    const r = await ask({ message: 'Update ' + info.version + ' is ready to install', detail: 'SayScript Pro+ will close, install the update and open again.', buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1 });
    if (r.response === 0) restartNow();
  });
  autoUpdater.on('error', fail);
}

function fail(err) {
  busy = false; progress(-1);
  const msg = (err && err.message ? err.message : String(err)).split('\n')[0].slice(0, 300);
  say({ state: 'error', message: 'Update failed: ' + msg });
  if (manual) box({ type: 'error', message: 'Could not check for updates', detail: msg + '\n\nCheck your internet connection and the address in update-config.json.' });
}

async function check(isManual) {
  if (prompting && !isManual) return;       // a question is already on screen
  manual = !!isManual;
  if (busy) { if (manual) box({ message: 'An update check or download is already running.' }); return; }
  if (downloadedVersion) { if (manual) { const r = await ask({ message: 'Update ' + downloadedVersion + ' is already downloaded', detail: 'Restart SayScript Pro+ to install it.', buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1 }); if (r.response === 0 && !hooks.isDirty()) restartNow(); } return; }
  if (!app.isPackaged || !autoUpdater) {
    say({ state: 'unsupported', message: 'Updates work in the installed version.' });
    if (manual) box({ message: 'Updates only work in the installed version', detail: 'Install SayScript-Pro-Plus-Setup.exe once. After that, Help > Check for Updates works.' });
    return;
  }
  if (!hooks.isLicensed()) {                // updates are only for licensed copies (not during the trial or after it ends)
    say({ state: 'unlicensed', message: 'Updates are available with a license key.' });
    if (manual) { const r = await ask({ message: 'Updates need a license key', detail: 'Updates are included with a licensed copy of SayScript Pro+. Enter your license key to check for and install updates.', buttons: ['Enter license key', 'Close'], defaultId: 0, cancelId: 1 }); if (r.response === 0) hooks.openLicense(); }
    return;
  }
  const url = feedUrl();
  if (!url) {
    say({ state: 'error', message: 'No update address is set.' });
    if (manual) box({ type: 'warning', message: 'No update address is set', detail: 'Open update-config.json before building the installer and put your update address in "url". See README.txt, "PUBLISH AN UPDATE".' });
    return;
  }
  wire();
  try { autoUpdater.setFeedURL({ provider: 'generic', url }); } catch (e) { return fail(e); }
  busy = true; say({ state: 'checking', message: 'Checking for updates...' });
  try { await autoUpdater.checkForUpdates(); } catch (e) { fail(e); }
}

function register(winGetter, h) {
  getWin = winGetter; hooks = Object.assign(hooks, h || {});
  ipcMain.handle('update:check', () => { check(true); return state; });
  ipcMain.handle('update:state', () => Object.assign({ current: app.getVersion() }, state, { downloaded: downloadedVersion, busy }));
  ipcMain.handle('update:get-auto', () => autoCheckOn());
  ipcMain.handle('update:set-auto', (_e, v) => { setAutoCheck(!!v); return autoCheckOn(); });
  ipcMain.handle('update:restart', () => { if (!hooks.isDirty || !hooks.isDirty()) restartNow(); return true; });
  buildMenu();
}
// Looks for updates by itself: a few seconds after SayScript starts, then again every 30 minutes while it stays open.
// Silent unless a NEW version exists (you are asked once per version). Switch off: Help > Check for updates automatically.
const EVERY_MS = 30 * 60 * 1000;
function startAutoCheck() {
  setTimeout(() => { if (autoCheckOn()) check(false); }, 8000);
  setInterval(() => { if (autoCheckOn()) check(false); }, EVERY_MS);
}

module.exports = { register, check, startAutoCheck };

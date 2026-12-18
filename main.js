'use strict';
const { app, BrowserWindow, Menu, shell, dialog, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path'), cp = require('child_process');
const { createServer } = require('./server');
const googleDrive = require('./google-drive');
const localSave = require('./local-save');
const support = require('./support');
const updater = require('./updater');
const license = require('./license');

// Let SayScript/Electron select the graphics device by default. The Transcribe tab can request
// a high-performance or low-power adapter only when the user explicitly overrides the setting.
// Chromium's blocked-device list is still bypassed so supported GPU features can be detected.
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

if (!app.requestSingleInstanceLock()) app.quit();

let win, srv, projectPath = '', projectDirty = false, permitWindowClose = false, closePromptOpen = false;
googleDrive.register(() => win);
localSave.register(() => win);
support.register();
ipcMain.on('win:titlebar', (_e, c) => {   // page tells us its theme colours so the window buttons match the top bar
  try {
    if (!win || win.isDestroyed() || !c || typeof win.setTitleBarOverlay !== 'function') return;
    const ok = v => typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v.trim());
    if (ok(c.color) && ok(c.symbolColor)) win.setTitleBarOverlay({ color: c.color.trim(), symbolColor: c.symbolColor.trim(), height: 40 });
  } catch {}
});
ipcMain.on('win:close', () => { if (win && !win.isDestroyed()) win.close(); });   // File > Exit (still asks about unsaved work)
ipcMain.on('project:dirty', (_e, value) => { projectDirty = !!value; });
let designPath = '';
ipcMain.handle('project:save', async (_e, contents, opts) => {
  const isDesign = !!(opts && opts.kind === 'design');
  const choice = await dialog.showSaveDialog(win, isDesign
    ? { title: 'Save Photo Studio design', defaultPath: designPath || 'sayscript-design.saydesign', filters: [{ name: 'SayScript Design', extensions: ['saydesign'] }] }
    : { title: 'Save SayScript Project', defaultPath: projectPath || 'Untitled.sayproj', filters: [{ name: 'SayScript Project', extensions: ['sayproj'] }] });
  if (win && !win.isDestroyed()) win.webContents.focus();   // native dialogs can leave the page without keyboard focus
  if (choice.canceled || !choice.filePath) return { canceled: true };
  try {
    await fs.promises.writeFile(choice.filePath, contents, 'utf8');
    if (isDesign) { designPath = choice.filePath; return { saved: true, path: designPath }; }
    projectPath = choice.filePath; projectDirty = false; return { saved: true, path: projectPath };
  }
  catch (err) { dialog.showErrorBox('Could not save', err.message); return { saved: false, error: err.message }; }
});
ipcMain.handle('project:open', async () => {
  const choice = await dialog.showOpenDialog(win, { title: 'Open SayScript Project', properties: ['openFile'], filters: [{ name: 'SayScript Project', extensions: ['sayproj'] }] });
  if (choice.canceled || !choice.filePaths.length) return { canceled: true };
  if (win && !win.isDestroyed()) win.webContents.focus();
  try { const contents = await fs.promises.readFile(choice.filePaths[0], 'utf8'); projectPath = choice.filePaths[0]; return { opened: true, path: projectPath, contents }; }
  catch (err) { dialog.showErrorBox('Could not open project', err.message); return { opened: false, error: err.message }; }
});
ipcMain.on('project:close-save-result', (_e, ok) => {
  closePromptOpen = false;
  if (ok) { projectDirty = false; permitWindowClose = true; if (win && !win.isDestroyed()) win.close(); }
});

// ---- Licence notice shown on first run (and again if the licence text changes) ----
const LICENSE_VERSION = '2.0';
async function licenceAccepted() {
  const f = path.join(app.getPath('userData'), 'licence.json');
  try { if (JSON.parse(fs.readFileSync(f, 'utf8')).version === LICENSE_VERSION) return true; } catch {}
  const r = await dialog.showMessageBox({
    type: 'info', title: 'SayScript Pro+ - Licence', noLink: true, cancelId: 1, defaultId: 0,
    buttons: ['I agree', 'Exit'],
    message: 'SayScript Pro+ licence',
    detail: 'SayScript Pro+ is a product of Grei Project. You may install and use it under the terms in LICENSE.txt (also shown in the installer and in About). Copying, selling or redistributing it without written permission is not allowed.\n\n' +
      'Questions or permissions: grei.project2026@gmail.com, +63 945 415 2186.\n\n' +
      'By continuing you agree to the full terms.' });
  if (r.response !== 0) return false;
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify({ version: LICENSE_VERSION, accepted: new Date().toISOString() })); } catch {}
  return true;
}

app.whenReady().then(async () => {
  license.register(() => win);
  updater.register(() => win, { isDirty: () => projectDirty, allowClose: () => { permitWindowClose = true; }, isLicensed: () => license.status(false).mode === 'licensed', openLicense: () => license.openWindow(false),   // Help > Check for Updates
    extraHelp: [{ label: 'License...', click: () => license.openWindow(false) }, { type: 'separator' }] });
  if (!(await licenceAccepted())) { app.quit(); return; }
  if (!(await license.gate())) { app.quit(); return; }   // 15-day trial or license key; opens the license window when the trial has ended
  license.watch();
  const s = await createServer({ dataDir: path.join(app.getPath('userData'), 'data'), htmlPath: path.join(__dirname, 'SayScript.html') });
  srv = s.server;
  // Frameless look: no native title bar and no native menu bar. The File / Help menus live inside the app window
  // (top bar of SayScript.html); the OS minimise / maximise / close buttons are drawn over that bar (titleBarOverlay).
  win = new BrowserWindow({ width: 1280, height: 900, minWidth: 420, minHeight: 360, backgroundColor: '#1b1d20', title: 'SayScript Pro+',
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#25282c', symbolColor: '#e6e6e6', height: 40 }, autoHideMenuBar: true,
    icon: path.join(__dirname, 'sayscript.ico'), webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  win.setMenuBarVisibility(false);
  win.loadURL(s.url);
  updater.startAutoCheck();
  win.on('close', e => {
    if (permitWindowClose || !projectDirty) return;
    e.preventDefault(); if (closePromptOpen) return; closePromptOpen = true;
    dialog.showMessageBox(win, { type: 'question', title: 'Unsaved changes', message: 'Save your changes before closing?', detail: 'Your video project and/or Photo Studio design has unsaved changes. Choose Save to keep them in a file.', buttons: ['Save', "Don't Save", 'Cancel'], defaultId: 0, cancelId: 2, noLink: true }).then(({ response }) => {
      if (response === 0) { win.webContents.focus(); win.webContents.send('project:save-before-close'); }
      else if (response === 1) { closePromptOpen = false; projectDirty = false; permitWindowClose = true; win.close(); }
      else { closePromptOpen = false; win.webContents.focus(); }
    }).catch(() => { closePromptOpen = false; });
  });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(s.url)) { e.preventDefault(); shell.openExternal(url); } });
  win.on('page-title-updated', e => e.preventDefault());
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => { if (win) app.quit(); });   // (before the main window exists, the license window closing must not quit)
app.on('before-quit', () => { try { srv && srv.close(); } catch {} });

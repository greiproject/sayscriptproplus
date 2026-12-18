'use strict';
// Local auto-save for SayScript Pro (v2.9.0): keeps a copy of the transcript in a folder on this computer, so nothing is
// lost when there is no internet. If the chosen folder is one that Google Drive for Desktop syncs (for example G:\My Drive\...),
// the copy also reaches Google Drive by itself, with no Google sign-in or client ID needed.
// The renderer never sends a path: it only sends a file NAME and the text. The folder is chosen by the user in a system dialog.
const { app, dialog, shell, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

const MAX_CONTENT = 20 * 1024 * 1024;
const cfgFile = () => path.join(app.getPath('userData'), 'autosave.json');
const defaultFolder = () => path.join(app.getPath('documents'), 'SayScript Transcripts');

function folder() {
  try { const f = JSON.parse(fs.readFileSync(cfgFile(), 'utf8')).folder; if (f && typeof f === 'string') return f; } catch {}
  return defaultFolder();
}
function setFolder(f) { fs.mkdirSync(app.getPath('userData'), { recursive: true }); fs.writeFileSync(cfgFile(), JSON.stringify({ folder: f })); }

const clean = n => path.basename(String(n || 'Transcript')).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 150) || 'Transcript';

// Writes through a temporary file and renames it, so a crash or power cut never leaves a half-written transcript.
async function write({ name, content, reuse }) {
  content = String(content == null ? '' : content);
  if (Buffer.byteLength(content) > MAX_CONTENT) throw new Error('The transcript is too large to save.');
  const dir = folder();
  await fs.promises.mkdir(dir, { recursive: true });
  name = clean(name);
  let target = path.join(dir, name);
  if (!reuse) {
    // A new transcript never overwrites an older file that has the same name: interview.txt, interview (2).txt, ...
    const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
    for (let i = 2; fs.existsSync(target) && i < 1000; i++) target = path.join(dir, `${base} (${i})${ext}`);
  }
  const tmp = target + '.saving';
  await fs.promises.writeFile(tmp, content, 'utf8');
  await fs.promises.rename(tmp, target);
  return { name: path.basename(target), path: target, folder: dir };
}

function register(getWindow) {
  const guard = e => { const w = getWindow(); if (!w || w.isDestroyed() || e.sender !== w.webContents) throw new Error('Not allowed.'); };
  const wrap = fn => async (e, ...a) => { try { guard(e); return await fn(...a); } catch (err) { return { ok: false, error: err.message || String(err) }; } };
  ipcMain.handle('local:info', wrap(async () => ({ ok: true, folder: folder() })));
  ipcMain.handle('local:choose', wrap(async () => {
    const c = await dialog.showOpenDialog(getWindow(), { title: 'Choose where SayScript keeps your transcripts', defaultPath: folder(), properties: ['openDirectory', 'createDirectory'] });
    if (c.canceled || !c.filePaths.length) return { ok: true, canceled: true, folder: folder() };
    setFolder(c.filePaths[0]); return { ok: true, folder: c.filePaths[0] };
  }));
  ipcMain.handle('local:open', wrap(async () => { const d = folder(); await fs.promises.mkdir(d, { recursive: true }); const err = await shell.openPath(d); return err ? { ok: false, error: err } : { ok: true }; }));
  ipcMain.handle('local:write', wrap(async o => { if (!o || typeof o !== 'object') throw new Error('Nothing to save.'); return { ok: true, ...(await write(o)) }; }));
}

module.exports = { register, _write: write };

'use strict';
// SayScript Pro+ licensing: a 15-day trial, then a license key unlocks the full version.
// Keys are signed (ECDSA P-256) with a PRIVATE key that only the owner has (SayScript-KeyMaker.html).
// This app contains only the PUBLIC key (license-public.pem), so it can check keys but cannot make them.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), cp = require('child_process');

const TRIAL_DAYS = 15, DAY = 86400000;
const STATE_SECRET = 'spp-trial-v1-7d3f0c8e51a94b62';           // only makes the saved trial data tamper-evident
const REG_KEY = 'HKCU\\Software\\GreiProject\\SayScriptProPlus';  // second copy of the trial start (Windows)
let PUBLIC_KEY = '';
try { PUBLIC_KEY = fs.readFileSync(path.join(__dirname, 'license-public.pem'), 'utf8'); } catch {}
let clock = () => Date.now();

const stateFile = () => path.join(app.getPath('userData'), 'trial.dat');
const keyFile = () => path.join(app.getPath('userData'), 'license.key');
const readSafe = f => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };
const writeSafe = (f, t) => { try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); } catch {} };

// ---------- machine code (shown to the customer; optional binding of a key to one PC) ----------
function machineId() {
  let g = '';
  if (process.platform === 'win32') {
    try {
      const out = cp.execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      g = (/MachineGuid\s+REG_SZ\s+(\S+)/.exec(out) || [])[1] || '';
    } catch {}
  }
  if (!g) g = os.hostname() + '|' + os.userInfo().username;
  const h = crypto.createHash('sha256').update('sspm|' + g).digest('hex').toUpperCase();
  return [0, 4, 8, 12].map(i => h.slice(i, i + 4)).join('-');
}

// ---------- license key check ----------
function verifyKey(key) {
  const m = /^SSP1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(String(key || '').replace(/\s+/g, ''));
  if (!m) return { ok: false, error: 'That is not a valid license key. Paste the whole key exactly as you received it.' };
  let payload, sig, p;
  try {
    payload = Buffer.from(m[1], 'base64url'); sig = Buffer.from(m[2], 'base64url');
    if (!crypto.verify('sha256', payload, { key: PUBLIC_KEY, dsaEncoding: 'ieee-p1363' }, sig)) throw new Error('bad signature');
    p = JSON.parse(payload.toString('utf8'));
  } catch { return { ok: false, error: 'That license key is not valid. Check that it is copied completely.' }; }
  if (p.m && p.m !== machineId()) return { ok: false, error: 'This key was issued for a different computer. Send your machine code (shown above) to Grei Project to get a key for this PC.' };
  if (p.x && clock() > Date.parse(p.x) + DAY) return { ok: false, error: 'This license key expired on ' + p.x + '.' };
  return { ok: true, p };
}

// ---------- trial clock (kept in two places; the earliest start wins; a set-back clock ends the trial) ----------
const sign = o => crypto.createHmac('sha256', STATE_SECRET).update(o.s + '|' + o.l).digest('hex').slice(0, 32);
const encode = o => Buffer.from(JSON.stringify({ s: o.s, l: o.l, h: sign(o) })).toString('base64url');
function decode(t) {
  try { const o = JSON.parse(Buffer.from(t, 'base64url').toString('utf8')); if (o && Number.isFinite(o.s) && Number.isFinite(o.l) && o.h === sign(o)) return { s: o.s, l: o.l }; } catch {}
  return null;
}
function regRead() {
  if (process.platform !== 'win32') return '';
  try { const out = cp.execFileSync('reg', ['query', REG_KEY, '/v', 'Trial'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); return (/Trial\s+REG_SZ\s+(\S+)/.exec(out) || [])[1] || ''; } catch { return ''; }
}
function regWrite(v) {
  if (process.platform !== 'win32') return;
  try { cp.execFileSync('reg', ['add', REG_KEY, '/v', 'Trial', '/t', 'REG_SZ', '/d', v, '/f'], { windowsHide: true, stdio: 'ignore' }); } catch {}
}
function trial() {
  const now = clock(), fRaw = readSafe(stateFile()), rRaw = regRead();
  const f = fRaw ? decode(fRaw) : null, r = rRaw ? decode(rRaw) : null;
  if ((fRaw && !f) || (rRaw && !r)) return { mode: 'expired', daysLeft: 0, message: 'The trial data was changed, so the trial cannot continue.' };
  const have = [f, r].filter(Boolean);
  let start = now, last = now;
  if (have.length) { start = Math.min(...have.map(x => x.s)); last = Math.max(...have.map(x => x.l)); }
  if (now + 10 * 60000 < last) return { mode: 'expired', daysLeft: 0, message: 'The computer clock was set back, so the trial cannot continue.' };
  const rec = encode({ s: start, l: Math.max(now, last) });
  writeSafe(stateFile(), rec); regWrite(rec);
  const left = TRIAL_DAYS * DAY - (now - start);
  if (left <= 0) return { mode: 'expired', daysLeft: 0, message: 'Your ' + TRIAL_DAYS + '-day trial has ended.' };
  return { mode: 'trial', daysLeft: Math.ceil(left / DAY), message: 'Trial: ' + Math.ceil(left / DAY) + (Math.ceil(left / DAY) === 1 ? ' day' : ' days') + ' left' };
}

// ---------- current status ----------
let cached = null, cachedAt = 0;
function status(force) {
  if (!force && cached && clock() - cachedAt < 5 * 60000) return cached;
  let out = null, keyProblem = '';
  const key = readSafe(keyFile());
  if (key) { const v = verifyKey(key); if (v.ok) out = { mode: 'licensed', licensee: v.p.n || '', email: v.p.e || '', expires: v.p.x || '', message: 'Licensed' + (v.p.n ? ' to ' + v.p.n : '') }; else keyProblem = v.error; }
  if (!out) { out = trial(); if (keyProblem) out.keyProblem = keyProblem; }
  out.machineId = machineId(); out.trialDays = TRIAL_DAYS;
  cached = out; cachedAt = clock(); return out;
}
function notify() { const st = status(true); for (const w of BrowserWindow.getAllWindows()) { try { w.webContents.send('license:changed', st); } catch {} } return st; }
function activate(key) {
  const v = verifyKey(key);
  if (!v.ok) return { ok: false, error: v.error };
  writeSafe(keyFile(), String(key).replace(/\s+/g, ''));
  return { ok: true, status: notify() };
}

// ---------- activation window ----------
let licWin = null, licDone = null, registered = false, getWin = () => null;
function openWindow(blocking) {
  if (licWin && !licWin.isDestroyed()) { licWin.focus(); return licDone; }
  const parent = !blocking && getWin() && !getWin().isDestroyed() ? getWin() : undefined;
  licWin = new BrowserWindow({ width: 560, height: 650, resizable: false, minimizable: false, maximizable: false, parent, modal: !!parent,
    title: 'SayScript Pro+ - License', backgroundColor: '#1b1d20', icon: path.join(__dirname, 'sayscript.ico'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true } });
  licWin.removeMenu();
  licWin.loadFile(path.join(__dirname, 'license.html'), { query: { blocking: blocking ? '1' : '0' } });
  licWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  licDone = new Promise(res => licWin.on('closed', () => { licWin = null; res(); }));
  return licDone;
}

// Called once at startup. Resolves true when the app may open (licensed, or trial days left).
async function gate() {
  if (status(true).mode !== 'expired') return true;
  await openWindow(true);
  return status(true).mode !== 'expired';
}

function register(winGetter) {
  getWin = winGetter;
  if (registered) return; registered = true;
  ipcMain.handle('license:status', () => status(false));
  ipcMain.handle('license:activate', (_e, key) => activate(key));
  ipcMain.handle('license:open', () => { openWindow(false); return true; });
  ipcMain.handle('license:close', () => { if (licWin && !licWin.isDestroyed()) licWin.close(); return true; });
}
// While the app stays open: if the trial runs out, show the license window (the app locks at the next start).
function watch() { setInterval(() => { if (status(true).mode === 'expired') openWindow(false); }, 30 * 60000); }

module.exports = { register, gate, watch, openWindow, status, activate, verifyKey, machineId, _setClock: f => { clock = f; cached = null; } };

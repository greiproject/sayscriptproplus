'use strict';
// "Request a key" / "Ask a question" form: sends the user's name, email and message to the developer.
// The message goes to the web address in request-config.json (a small Google Apps Script web app that emails the developer).
// If that address is empty or the send fails, the page falls back to opening the user's own email app.
const { ipcMain, app } = require('electron');
const fs = require('fs'), path = require('path');

const MAX = { name: 100, email: 160, message: 2000 };
const EMAIL_RE = /^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]{2,}$/;
let lastSent = 0;

function endpoint() {
  try { return String(JSON.parse(fs.readFileSync(path.join(__dirname, 'request-config.json'), 'utf8')).url || '').trim(); } catch { return ''; }
}
const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);

async function send(d, url, doFetch) {
  const f = doFetch || fetch;
  const name = clean(d && d.name, MAX.name), email = clean(d && d.email, MAX.email), message = clean(d && d.message, MAX.message);
  if (!name) return { ok: false, reason: 'name' };
  if (!EMAIL_RE.test(email)) return { ok: false, reason: 'email' };
  if (d && d.website) return { ok: true };                                  // hidden "website" box is filled only by bots
  if (!url || !/^https:\/\//i.test(url)) return { ok: false, reason: 'not-configured' };
  if (Date.now() - lastSent < 30000) return { ok: false, reason: 'wait' };
  const payload = { type: d.type === 'question' ? 'question' : 'key', name, email, message, version: clean(d.version, 40), sentAt: new Date().toISOString() };
  try {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 20000);
    // text/plain keeps this a "simple" request, which Apps Script accepts without a CORS preflight
    const res = await f(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload), signal: ctl.signal, redirect: 'follow' });
    clearTimeout(t);
    const text = await res.text();
    if (!res.ok || !/"ok"\s*:\s*true/.test(text)) return { ok: false, reason: 'failed' };
    lastSent = Date.now();
    return { ok: true };
  } catch { return { ok: false, reason: 'failed' }; }
}

function register() {
  ipcMain.handle('support:send', (_e, d) => send(d || {}, endpoint()));
  ipcMain.handle('support:configured', () => !!endpoint());
}
module.exports = { register, send };

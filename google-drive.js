'use strict';
// Google sign-in and Google Drive saving for SayScript Pro (v2.8.0).
//
// - Sign-in uses the "installed app" OAuth flow with PKCE: the user's normal browser opens Google's page and Google sends
//   the answer back to a short-lived server on 127.0.0.1. SayScript never sees the Google password.
// - Only the narrow "drive.file" permission is requested: SayScript can see and change ONLY the files it created itself.
//   It cannot read the rest of the user's Drive.
// - The refresh token is stored encrypted with the operating system (Electron safeStorage / Windows DPAPI) in the app's
//   user-data folder, and is deleted on sign-out.
const { app, shell, safeStorage, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const SCOPES = ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/drive.file'].join(' ');
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const DRIVE_FILES = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_NAME = 'SayScript Transcripts';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const DOC_MIME = 'application/vnd.google-apps.document';
const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_CONTENT = 20 * 1024 * 1024;

let session = null;        // { refresh, access, expires, email, name, folderId }
let signingIn = false, cancelSignIn = null;

const userFile = n => path.join(app.getPath('userData'), n);

// ---------- OAuth client settings: the user's own (entered in the app) win over a bundled google-oauth.json ----------
function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }
function clientConfig() {
  const mine = readJson(userFile('google-oauth.json')) || {};
  const bundled = readJson(path.join(__dirname, 'google-oauth.json')) || {};
  const clientId = (mine.clientId || bundled.clientId || '').trim();
  const clientSecret = (mine.clientSecret || bundled.clientSecret || '').trim();
  return { clientId, clientSecret };
}
function saveClientConfig(clientId, clientSecret) {
  clientId = String(clientId || '').trim(); clientSecret = String(clientSecret || '').trim();
  const old = readJson(userFile('google-oauth.json')) || {};
  if (!clientSecret && old.clientId === clientId) clientSecret = old.clientSecret || '';
  if (clientId && !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId)) throw new Error('That does not look like a Google Client ID. It ends with .apps.googleusercontent.com');
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(userFile('google-oauth.json'), JSON.stringify({ clientId, clientSecret }), { mode: 0o600 });
  // A different client means the old tokens no longer belong to it.
  if (old.clientId !== clientId) dropSession();
}

// ---------- Token storage ----------
function loadSession() {
  if (session) return session;
  try {
    const raw = fs.readFileSync(userFile('google-token.bin'));
    const text = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString('utf8');
    const s = JSON.parse(text);
    if (s && s.refresh) session = { ...s, access: '', expires: 0 };
  } catch {}
  return session;
}
function persistSession() {
  if (!session) return;
  const { refresh, email, name, folderId } = session;
  const text = JSON.stringify({ refresh, email, name, folderId });
  const buf = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : Buffer.from(text, 'utf8');
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(userFile('google-token.bin'), buf, { mode: 0o600 });
}
function dropSession() { session = null; try { fs.unlinkSync(userFile('google-token.bin')); } catch {} }

// ---------- Helpers ----------
const b64url = b => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><body style="font:16px system-ui,sans-serif;background:#1b1d20;color:#eee;display:grid;place-items:center;height:100vh;margin:0"><div style="max-width:420px;text-align:center;padding:24px"><h2 style="margin:0 0 10px">${esc(title)}</h2><p style="opacity:.8;line-height:1.5">${esc(body)}</p></div>`;

async function postForm(url, params) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error_description || data.error || ('Google returned ' + res.status)); e.code = data.error; throw e; }
  return data;
}

// ---------- Sign in ----------
async function signIn() {
  const { clientId, clientSecret } = clientConfig();
  if (!clientId) return { ok: false, needsSetup: true, error: 'Google sign-in is not set up yet.' };
  if (signingIn) return { ok: false, error: 'A sign-in is already open in your browser.' };
  signingIn = true;
  let srv;
  try {
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));

    const code = await new Promise((resolve, reject) => {
      let timer;
      const done = (fn, v) => { clearTimeout(timer); fn(v); };
      cancelSignIn = () => done(reject, new Error('Sign-in was cancelled.'));
      srv = http.createServer((req, res) => {
        const u = new URL(req.url, 'http://127.0.0.1');
        if (u.pathname !== '/oauth2callback') { res.writeHead(404); return res.end(); }
        const reply = (code, title, body) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page(title, body)); };
        if (u.searchParams.get('state') !== state) { reply(400, 'Sign-in failed', 'This sign-in did not start from SayScript. You can close this tab.'); return; }
        const err = u.searchParams.get('error'), c = u.searchParams.get('code');
        if (err || !c) { reply(200, 'Sign-in cancelled', 'Google did not give SayScript access. You can close this tab and try again.'); return done(reject, new Error(err === 'access_denied' ? 'Sign-in was cancelled.' : (err || 'Google sign-in failed.'))); }
        reply(200, 'You are signed in', 'You can close this tab and go back to SayScript Pro.');
        done(resolve, c);
      });
      srv.on('error', e => done(reject, e));
      srv.listen(0, '127.0.0.1', () => {
        const redirect = `http://127.0.0.1:${srv.address().port}/oauth2callback`;
        srv._redirect = redirect;
        const url = AUTH_URL + '?' + new URLSearchParams({
          client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: SCOPES, state,
          code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent select_account'
        });
        shell.openExternal(url).catch(e => done(reject, e));
        timer = setTimeout(() => done(reject, new Error('Sign-in timed out. Try again.')), SIGN_IN_TIMEOUT_MS);
      });
    });

    const tok = await postForm(TOKEN_URL, {
      code, client_id: clientId, ...(clientSecret && { client_secret: clientSecret }),
      redirect_uri: srv._redirect, grant_type: 'authorization_code', code_verifier: verifier
    });
    if (!tok.refresh_token) throw new Error('Google did not return a long-lived sign-in. Remove SayScript from your Google account permissions and try again.');
    if (!String(tok.scope || '').includes('drive.file')) throw new Error('The Google Drive permission was not granted. Tick the Drive box on Google\'s page and try again.');
    let info = {};
    try { const r = await fetch(USERINFO_URL, { headers: { Authorization: 'Bearer ' + tok.access_token } }); if (r.ok) info = await r.json(); } catch {}
    session = { refresh: tok.refresh_token, access: tok.access_token, expires: Date.now() + (tok.expires_in || 3600) * 1000, email: info.email || '', name: info.name || '', folderId: '' };
    persistSession();
    return { ok: true, ...publicStatus() };
  } catch (e) {
    return { ok: false, error: isOffline(e) ? 'No internet connection. Signing in needs internet once; after that saving works offline and uploads later.' : (e.message || String(e)) };
  } finally {
    signingIn = false; cancelSignIn = null;
    try { srv && srv.close(); } catch {}
  }
}

async function signOut() {
  const s = loadSession();
  if (s && s.refresh) { try { await fetch(REVOKE_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: s.refresh }) }); } catch {} }
  dropSession();
  return { ok: true, ...publicStatus() };
}

function publicStatus() {
  const s = loadSession(), cfg = clientConfig();
  return { configured: !!cfg.clientId, signedIn: !!s, email: s ? s.email : '', name: s ? s.name : '', encrypted: safeStorage.isEncryptionAvailable() };
}

async function accessToken() {
  const s = loadSession();
  if (!s) throw Object.assign(new Error('Sign in to Google first.'), { signedOut: true });
  if (s.access && Date.now() < s.expires - 60000) return s.access;
  const { clientId, clientSecret } = clientConfig();
  try {
    const t = await postForm(TOKEN_URL, { client_id: clientId, ...(clientSecret && { client_secret: clientSecret }), refresh_token: s.refresh, grant_type: 'refresh_token' });
    s.access = t.access_token; s.expires = Date.now() + (t.expires_in || 3600) * 1000;
    return s.access;
  } catch (e) {
    if (e.code === 'invalid_grant' || e.code === 'invalid_client') { dropSession(); throw Object.assign(new Error('Your Google sign-in expired. Please sign in again.'), { signedOut: true }); }
    throw e;
  }
}

// ---------- Drive ----------
async function drive(method, url, { headers = {}, body } = {}, retried = false) {
  const token = await accessToken();
  const res = await fetch(url, { method, headers: { Authorization: 'Bearer ' + token, ...headers }, body });
  if (res.status === 401 && !retried) { if (session) session.expires = 0; return drive(method, url, { headers, body }, true); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data.error && (data.error.message || data.error)) || ('Google Drive returned ' + res.status);
    const e = new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)); e.status = res.status; throw e;
  }
  return data;
}

async function ensureFolder(force) {
  const s = loadSession();
  if (s.folderId && !force) return s.folderId;
  // With the drive.file permission, this search only ever sees folders SayScript made itself.
  const q = `mimeType='${FOLDER_MIME}' and name='${FOLDER_NAME}' and trashed=false`;
  const found = await drive('GET', `${DRIVE_FILES}?${new URLSearchParams({ q, fields: 'files(id)', pageSize: '1', spaces: 'drive' })}`);
  let id = found.files && found.files[0] && found.files[0].id;
  if (!id) {
    const made = await drive('POST', `${DRIVE_FILES}?fields=id`, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: FOLDER_NAME, mimeType: FOLDER_MIME }) });
    id = made.id;
  }
  s.folderId = id; persistSession();
  return id;
}

function multipart(meta, content, mime) {
  const boundary = 'sayscript' + crypto.randomBytes(12).toString('hex');
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${mime}; charset=UTF-8\r\n\r\n`, 'utf8'),
    Buffer.from(content, 'utf8'),
    Buffer.from(`\r\n--${boundary}--`, 'utf8')
  ]);
  return { body, headers: { 'Content-Type': `multipart/related; boundary=${boundary}` } };
}

// Create the file in the SayScript folder, or update it in place when it was saved before.
async function upload({ name, content, mime, asDoc, fileId }) {
  name = String(name || 'Transcript').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 180) || 'Transcript';
  content = String(content == null ? '' : content);
  if (Buffer.byteLength(content) > MAX_CONTENT) throw new Error('The transcript is too large to save to Drive.');
  mime = ['text/plain', 'text/vtt'].includes(mime) ? mime : 'text/plain';
  const fields = 'id,name,webViewLink,trashed';
  await accessToken();   // fails cleanly with "sign in first" when there is no session

  if (fileId) {
    try {
      const m = multipart({ name }, content, asDoc ? 'text/plain' : mime);
      const r = await drive('PATCH', `${DRIVE_UPLOAD}/${encodeURIComponent(fileId)}?uploadType=multipart&fields=${fields}`, m);
      if (!r.trashed) return { id: r.id, name: r.name, link: r.webViewLink || '', created: false };
      // The user deleted it from Drive: fall through and make a new one.
    } catch (e) { if (e.status !== 404) throw e; }
  }
  const create = async force => {
    const folder = await ensureFolder(force);
    const meta = { name, parents: [folder], ...(asDoc && { mimeType: DOC_MIME }) };
    const m = multipart(meta, content, asDoc ? 'text/plain' : mime);
    return drive('POST', `${DRIVE_UPLOAD}?uploadType=multipart&fields=${fields}`, m);
  };
  let r;
  try { r = await create(false); }
  catch (e) { if (e.status === 404) r = await create(true); else throw e; }   // the folder was removed from Drive
  return { id: r.id, name: r.name, link: r.webViewLink || '', created: true };
}

const NET = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'ENETUNREACH', 'EHOSTUNREACH'];
const isOffline = e => !!e && (NET.includes(e.code) || (e.cause && NET.includes(e.cause.code)) || (e.name === 'TypeError' && /fetch failed|network/i.test(e.message || '')));

// ---------- IPC ----------
function register(getWindow) {
  const guard = e => { const w = getWindow(); if (!w || w.isDestroyed() || e.sender !== w.webContents) throw new Error('Not allowed.'); };
  const wrap = fn => async (e, ...a) => {
    try { guard(e); return await fn(...a); }
    catch (err) {
      const offline = isOffline(err);
      return { ok: false, offline, error: offline ? 'No internet connection.' : (err.message || String(err)), signedOut: !!err.signedOut, ...(err.signedOut && publicStatus()) };
    }
  };
  ipcMain.handle('google:status', wrap(async () => ({ ok: true, ...publicStatus() })));
  ipcMain.handle('google:config', wrap(async () => { const c = clientConfig(); return { ok: true, clientId: c.clientId, hasSecret: !!c.clientSecret }; }));
  ipcMain.handle('google:save-config', wrap(async (id, secret) => { saveClientConfig(id, secret); return { ok: true, ...publicStatus() }; }));
  ipcMain.handle('google:sign-in', wrap(() => signIn()));
  ipcMain.handle('google:cancel-sign-in', wrap(async () => { if (cancelSignIn) cancelSignIn(); return { ok: true }; }));
  ipcMain.handle('google:sign-out', wrap(() => signOut()));
  ipcMain.handle('google:upload', wrap(async (opts) => {
    if (!opts || typeof opts !== 'object') throw new Error('Nothing to save.');
    return { ok: true, ...(await upload(opts)) };
  }));
}

module.exports = { register };

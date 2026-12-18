'use strict';
// SayScript local helper: serves the app, saves models, downloads online videos (yt-dlp) and edits video (ffmpeg).
const http = require('http'), fs = require('fs'), fsp = fs.promises, path = require('path'), cp = require('child_process'), readline = require('readline');
const crypto = require('crypto'), os = require('os');
const WIN = process.platform === 'win32', MAC = process.platform === 'darwin';
const TV = '3.7.5', CDN = `https://cdn.jsdelivr.net/npm/@huggingface/transformers@${TV}`;
const ALLOWED = new Set(['onnx-community/whisper-tiny', 'onnx-community/whisper-base', 'onnx-community/whisper-small',
  'onnx-community/whisper-large-v3-turbo']);
const NEEDED = {
  default: ['encoder_model.onnx', 'encoder_model_quantized.onnx', 'decoder_model_merged.onnx', 'decoder_model_merged_quantized.onnx'],   // fp32 (graphics card) and q8 (processor)
  // fp16 pair = graphics card; quantized pair = processor (and the processor half of the hybrid mode); q4 pair = last-resort graphics card mode
  large: ['encoder_model_fp16.onnx', 'decoder_model_merged_fp16.onnx', 'encoder_model_quantized.onnx', 'decoder_model_merged_quantized.onnx'],
};
const PROBE = { default: 'decoder_model_merged.onnx', large: 'decoder_model_merged_fp16.onnx' };
const MIME = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json',
  '.html': 'text/html; charset=utf-8', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.mp4': 'video/mp4', '.mkv': 'video/x-matroska', '.webm': 'video/webm' };

let DATA, HTML, ytReady = Promise.resolve();
const media = new Map(), jobs = new Map(), locks = new Map();
const clean = m => String(m && m.message || m).replace(/\x1b\[[0-9;]*m/g, '').trim();
const exists = p => fs.existsSync(p);

// ---------------------------------------------------------------- downloads
async function getJson(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'SayScript' } });
  if (!r.ok) throw new Error(`Could not reach ${new URL(url).host} (${r.status})`);
  return r.json();
}
async function download(url, dest, cb) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const r = await fetch(url, { headers: { 'User-Agent': 'SayScript' } });
  if (!r.ok) throw new Error(`Download failed (${r.status})`);
  const total = +r.headers.get('content-length') || 0, tmp = dest + '.part', out = fs.createWriteStream(tmp);
  let done = 0, t0 = 0;
  for await (const chunk of r.body) {
    if (!out.write(chunk)) await new Promise(res => out.once('drain', res));
    done += chunk.length;
    if (cb && Date.now() - t0 > 200) { t0 = Date.now(); cb(done, total); }
  }
  await new Promise((res, rej) => out.end(e => e ? rej(e) : res()));
  if (cb) cb(done, total);
  await fsp.rename(tmp, dest);
}
let libBusy = null;
function ensureLib() {
  return libBusy = libBusy || (async () => {
    const lib = path.join(DATA, 'lib');
    if (exists(path.join(lib, 'ready.txt'))) return true;
    try {
      const meta = await getJson(`https://data.jsdelivr.com/v1/packages/npm/@huggingface/transformers@${TV}?structure=flat`);
      const names = meta.files.map(f => f.name).filter(n => /^\/dist\/(transformers\.min\.js|ort-wasm[^/]*\.(mjs|wasm))$/.test(n));
      if (!names.includes('/dist/transformers.min.js')) return false;
      for (const n of names) if (!exists(path.join(lib, path.basename(n)))) await download(CDN + n, path.join(lib, path.basename(n)));
      await fsp.writeFile(path.join(lib, 'ready.txt'), TV);
      return true;
    } catch (e) { console.log('Speech engine not saved (online copy will be used):', clean(e)); return false; }
  })().finally(() => { libBusy = null; });
}
async function ensureModel(model, emit, f32) {
  const d = path.join(DATA, 'models', model);
  const kind = model.includes('large') ? 'large' : 'default';
  // A copy saved by an older version lacks the fp32 decoder the graphics card now needs, so it is topped up.
  const extra = f32 && kind === 'large' ? ['encoder_model.onnx'] : [];   // full-precision encoder, only for cards without fp16
  if (exists(path.join(d, '.complete')) && exists(path.join(d, 'onnx', PROBE[kind])) && extra.every(f => exists(path.join(d, 'onnx', f)))) return emit({ ok: true });
  const tree = await getJson(`https://huggingface.co/api/models/${model}/tree/main?recursive=true`);
  const want = [];
  for (const e of tree) {
    if (e.type !== 'file') continue;
    const p = e.path;
    if (!p.includes('/') && /\.(json|txt|model)$/.test(p)) want.push([p, e.size || 0]);
    else if (p.startsWith('onnx/') && p.split('/').length === 2 && NEEDED[kind].concat(extra).includes(p.slice(5).split('.onnx')[0] + '.onnx')) want.push([p, e.size || 0]);
  }
  const probe = 'onnx/' + PROBE[kind];
  if (!want.some(w => w[0] === probe)) throw new Error('This model has no files the app can use.');
  want.sort((a, b) => (a[0] === probe) - (b[0] === probe) || a[0].localeCompare(b[0]));   // probe file last
  for (let i = 0; i < want.length; i++) {
    const [p, size] = want[i], dest = path.join(d, p);
    if (exists(dest) && size && fs.statSync(dest).size === size) continue;
    await download(`https://huggingface.co/${model}/resolve/main/${p}`, dest, (done, total) => emit({ file: i + 1, files: want.length, done, total: total || size }));
  }
  await fsp.writeFile(path.join(d, '.complete'), 'ok');
  emit({ ok: true });
}

// ---------------------------------------------------------------- tools
function ffmpegPath() {
  try { let p = require('ffmpeg-static'); if (p) { p = p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep); if (exists(p)) return p; } } catch {}
  return 'ffmpeg';
}
const ffmpegOk = () => !cp.spawnSync(ffmpegPath(), ['-version'], { windowsHide: true }).error;
const ytName = WIN ? 'yt-dlp.exe' : MAC ? 'yt-dlp_macos' : 'yt-dlp';
const ytFile = () => path.join(DATA, ytName);
function ensureYtdlp(force) {
  if (!force && exists(ytFile())) return Promise.resolve();
  return download(`https://github.com/yt-dlp/yt-dlp/releases/latest/download/${ytName}`, ytFile()).then(() => { if (!WIN) fs.chmodSync(ytFile(), 0o755); });
}
const spawnOpts = cwd => ({ cwd, windowsHide: true });

// ---- Saving with the graphics card (GPU) ----
// ffmpeg can use the video encoder chip of the graphics card: NVIDIA (NVENC), AMD (AMF) or Intel (Quick Sync). Each one is really tried on a
// tiny test clip first, because an encoder can be listed in ffmpeg and still not work on this computer (no such card, old driver).
// The video is also decoded by the graphics card when it can be (-hwaccel auto, which quietly falls back to the processor).
const GPU_ENCODERS = (MAC
  ? [{ name: 'h264_videotoolbox', label: 'Apple VideoToolbox', args: ['-c:v', 'h264_videotoolbox', '-q:v', '60', '-pix_fmt', 'yuv420p'] }]
  : [{ name: 'h264_nvenc', label: 'NVIDIA NVENC', args: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '21', '-b:v', '0', '-pix_fmt', 'yuv420p'] },
     { name: 'h264_amf', label: 'AMD AMF', args: ['-c:v', 'h264_amf', '-usage', 'transcoding', '-quality', 'balanced', '-rc', 'cqp', '-qp_i', '21', '-qp_p', '23', '-pix_fmt', 'yuv420p'] },
     { name: 'h264_qsv', label: 'Intel Quick Sync', args: ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', '21', '-pix_fmt', 'nv12'] },
     // Windows Media Foundation: the graphics driver's own encoder. A safety net for Intel graphics (Core Ultra, Iris Xe, Arc) when this ffmpeg's Quick Sync cannot start.
     { name: 'h264_mf', label: 'Windows hardware encoder (Intel / any graphics card)', args: ['-c:v', 'h264_mf', '-hw_encoding', '1', '-b:v', '8M', '-pix_fmt', 'nv12'] }]);
let gpuNotes = [];   // why an encoder was not used, shown in the Save panel when none works
let gpuEncP = null;
function detectGpuEncoder(force) {
  if (gpuEncP && !force) return gpuEncP;
  return gpuEncP = (async () => {
    const ff = ffmpegPath();
    const list = cp.spawnSync(ff, ['-hide_banner', '-encoders'], { windowsHide: true, encoding: 'utf8' }).stdout || '';
    gpuNotes = [];
    for (const e of GPU_ENCODERS.filter(x => list.includes(x.name))) {
      let err = '';
      const ok = await new Promise(res => {
        let p; const t = setTimeout(() => { try { p.kill(); } catch {} res(false); }, 20000);
        try { p = cp.spawn(ff, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=1', '-frames:v', '20', ...e.args, '-f', 'null', '-'], { windowsHide: true }); }
        catch { clearTimeout(t); return res(false); }
        p.stderr.on('data', b => { err = (err + b).slice(-300); });
        p.on('close', c => { clearTimeout(t); res(c === 0); }).on('error', () => { clearTimeout(t); res(false); });
      });
      if (ok) return e;
      gpuNotes.push(e.label + ': ' + (err.trim().split(/\r?\n/).pop() || 'did not start'));
    }
    if (!gpuNotes.length) gpuNotes.push('This copy of ffmpeg has no graphics card encoder.');
    return null;
  })();
}

// ---- Compression levels (smaller files with good quality) ----
// crf: x264 quality (lower = better picture, bigger file). x265 gets crf + 5 for the same look. gq: the same idea for graphics-card encoders.
// ab: audio bitrate in kbit/s. The processor (x264 / x265) makes much smaller files than the graphics card at the same quality, so the
// compressed levels use the processor unless the person explicitly chose the graphics card.
const COMP = {
  standard: { crf: 20, preset: 'veryfast', gq: 21, vt: 60, ab: 192 },   // what the editor always did: fast, big
  high:     { crf: 18, preset: 'fast',     gq: 19, vt: 68, ab: 192 },
  balanced: { crf: 23, preset: 'fast',     gq: 24, vt: 55, ab: 128 },   // small file, picture still looks clean
  small:    { crf: 27, preset: 'fast',     gq: 28, vt: 45, ab: 96 },
  smallest: { crf: 30, preset: 'medium',   gq: 31, vt: 36, ab: 64 },
};
let encListCache = null;
const hasEncoder = name => {
  if (encListCache === null) encListCache = cp.spawnSync(ffmpegPath(), ['-hide_banner', '-encoders'], { windowsHide: true, encoding: 'utf8' }).stdout || '';
  return encListCache.includes(name);
};
// The graphics-card encoder arguments for a compression level (same encoders as GPU_ENCODERS, with the quality number changed).
function gpuTuned(e, c, maxk) {
  const cap = maxk ? ['-maxrate', maxk + 'k', '-bufsize', maxk * 2 + 'k'] : [];
  if (e.name === 'h264_nvenc') return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', String(c.gq), '-b:v', '0', ...cap, '-pix_fmt', 'yuv420p'];
  if (e.name === 'h264_amf') return ['-c:v', 'h264_amf', '-usage', 'transcoding', '-quality', 'balanced', '-rc', 'cqp', '-qp_i', String(c.gq), '-qp_p', String(c.gq + 2), '-pix_fmt', 'yuv420p'];
  if (e.name === 'h264_qsv') return ['-c:v', 'h264_qsv', '-preset', 'fast', '-global_quality', String(c.gq), ...cap, '-pix_fmt', 'nv12'];
  if (e.name === 'h264_videotoolbox') return ['-c:v', 'h264_videotoolbox', '-q:v', String(c.vt), '-pix_fmt', 'yuv420p'];
  if (e.name === 'h264_mf') return ['-c:v', 'h264_mf', '-hw_encoding', '1', '-b:v', (maxk ? Math.min(maxk, 16000) : c.gq <= 20 ? 14000 : c.gq <= 24 ? 10000 : c.gq <= 28 ? 6000 : 4000) + 'k', '-pix_fmt', 'nv12'];
  return e.args;
}

async function downloadVideo(url, emit, kind, height) {
  await ytReady.catch(() => {});
  if (!exists(ytFile())) throw new Error('The video downloader is not ready. Check your internet connection and click "Update downloader".');
  const out = path.join(DATA, 'downloads', crypto.randomBytes(6).toString('hex'));
  await fsp.mkdir(out, { recursive: true });
  const ff = ffmpegPath(), ok = ffmpegOk();
  const isVid = kind === 'video', H = [360, 480, 720, 1080, 1440, 2160].includes(+height) ? +height : 0, hf = H ? `[height<=${H}]` : '';
  const args = ['--no-playlist', '-o', path.join(out, '%(title).120B.%(ext)s'), '--newline', '--windows-filenames'];
  if (isVid) {   // the picture and sound together, as an MP4 that plays everywhere
    if (ok) args.push('-f', `bv*${hf}[vcodec^=avc1]+ba[ext=m4a]/bv*${hf}+ba/b${hf}/b`, '--merge-output-format', 'mp4', '--ffmpeg-location', ff);
    else args.push('-f', `b${hf}[ext=mp4]/b${hf}/b`);
  } else {
    args.push('-f', 'bestaudio/best');
    if (ok) args.push('--ffmpeg-location', ff, '-x', '--audio-format', 'mp3', '--audio-quality', '128K');
  }
  const p = cp.spawn(ytFile(), [...args, url], { windowsHide: true });
  let tail = [];
  const onLine = l => {
    tail = [...tail, l.trim()].slice(-6);
    const m = l.match(/\[download\]\s+([\d.]+)%/);
    if (m) emit({ status: `Downloading ${isVid ? 'video' : 'audio'}… ${Math.round(+m[1])}%`, value: +m[1] / 100 });
  };
  readline.createInterface({ input: p.stdout }).on('line', onLine);
  readline.createInterface({ input: p.stderr }).on('line', onLine);
  const code = await new Promise(res => p.on('close', res).on('error', () => res(-1)));
  if (code !== 0) throw new Error(clean(tail.filter(l => l.startsWith('ERROR')).join(' ') || tail.join(' ')));
  const files = (await fsp.readdir(out)).filter(f => !/\.(part|ytdl|json|temp)$/.test(f)).map(f => [f, fs.statSync(path.join(out, f)).size]);
  if (!files.length) throw new Error('Nothing was downloaded. The link may be private or unsupported.');
  const f = files.sort((a, b) => b[1] - a[1])[0][0], id = path.basename(out);
  media.set(id, path.join(out, f));
  return { ok: true, id, name: f, title: f.replace(/\.[^.]+$/, ''), converted: ok, kind: isVid ? 'video' : 'audio' };
}

// Windows font files for the fonts offered in the editor (regular, bold, italic, bold italic).
const FONT_FILES = {
  'Arial': ['arial.ttf', 'arialbd.ttf', 'ariali.ttf', 'arialbi.ttf'], 'Arial Black': ['ariblk.ttf'],
  'Segoe UI': ['segoeui.ttf', 'segoeuib.ttf', 'segoeuii.ttf', 'segoeuiz.ttf'], 'Calibri': ['calibri.ttf', 'calibrib.ttf', 'calibrii.ttf', 'calibriz.ttf'],
  'Verdana': ['verdana.ttf', 'verdanab.ttf', 'verdanai.ttf', 'verdanaz.ttf'], 'Tahoma': ['tahoma.ttf', 'tahomabd.ttf'],
  'Trebuchet MS': ['trebuc.ttf', 'trebucbd.ttf', 'trebucit.ttf', 'trebucbi.ttf'], 'Impact': ['impact.ttf'],
  'Georgia': ['georgia.ttf', 'georgiab.ttf', 'georgiai.ttf', 'georgiaz.ttf'], 'Times New Roman': ['times.ttf', 'timesbd.ttf', 'timesi.ttf', 'timesbi.ttf'],
  'Courier New': ['cour.ttf', 'courbd.ttf', 'couri.ttf', 'courbi.ttf'], 'Consolas': ['consola.ttf', 'consolab.ttf', 'consolai.ttf', 'consolaz.ttf'],
  'Comic Sans MS': ['comic.ttf', 'comicbd.ttf', 'comici.ttf', 'comicz.ttf']
};

/* ---- every font installed on this computer (including ones installed after SayScript started) ----
   Reads just the 'name' table of each font file in the operating system's font folders. */
const FONT_DIRS = () => {
  const home = os.homedir(), l = [];
  if (WIN) l.push(path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts'), path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Microsoft', 'Windows', 'Fonts'));
  else if (MAC) l.push('/System/Library/Fonts', '/Library/Fonts', path.join(home, 'Library', 'Fonts'));
  else l.push('/usr/share/fonts', '/usr/local/share/fonts', path.join(home, '.fonts'), path.join(home, '.local', 'share', 'fonts'));
  return l;
};
const fontNameCache = new Map();   // path|mtime|size -> [family names]
function sfntFamilies(fd, base) {
  const rd = (pos, len) => { const b = Buffer.alloc(len); const n = fs.readSync(fd, b, 0, len, pos); return n < len ? b.subarray(0, n) : b; };
  const h = rd(base, 12); if (h.length < 12) return [];
  const nt = h.readUInt16BE(4); const dir = rd(base + 12, nt * 16); let off = 0, len = 0;
  for (let i = 0; i + 16 <= dir.length; i += 16) if (dir.toString('latin1', i, i + 4) === 'name') { off = dir.readUInt32BE(i + 8); len = dir.readUInt32BE(i + 12); break; }
  if (!off || len < 6 || len > 4e6) return [];
  const t = rd(off, len); if (t.length < 6) return [];
  const cnt = t.readUInt16BE(2), so = t.readUInt16BE(4), got = {};
  for (let i = 0; i < cnt; i++) {
    const r = 6 + i * 12; if (r + 12 > t.length) break;
    const plat = t.readUInt16BE(r), lang = t.readUInt16BE(r + 4), id = t.readUInt16BE(r + 6), l = t.readUInt16BE(r + 8), o = t.readUInt16BE(r + 10);
    if (id !== 1 && id !== 16) continue; if (plat !== 3 && plat !== 1 && plat !== 0) continue;
    const raw = t.subarray(so + o, so + o + l); if (!raw.length) continue;
    let str; if (plat === 1) str = raw.toString('latin1'); else { const sw = Buffer.from(raw); if (sw.length % 2) continue; sw.swap16(); str = sw.toString('utf16le'); }
    str = str.trim(); if (!str) continue;
    const rank = plat === 3 && lang === 0x409 ? 3 : plat === 3 ? 2 : 1, cur = got[id];
    if (!cur || rank > cur.rank) got[id] = { rank, str };
  }
  return [...new Set([got[16] && got[16].str, got[1] && got[1].str].filter(Boolean))];
}
function fontFileFamilies(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const h = Buffer.alloc(12); fs.readSync(fd, h, 0, 12, 0); const tag = h.toString('latin1', 0, 4), out = [];
    if (tag === 'ttcf') { const n = Math.min(h.readUInt32BE(8), 64), offs = Buffer.alloc(n * 4); fs.readSync(fd, offs, 0, n * 4, 12); for (let i = 0; i < n; i++) out.push(...sfntFamilies(fd, offs.readUInt32BE(i * 4))); }
    else if (tag === '\x00\x01\x00\x00' || tag === 'OTTO' || tag === 'true') out.push(...sfntFamilies(fd, 0));
    return out;
  } finally { fs.closeSync(fd); }
}
let fontScan = { at: 0, fam: new Map(), shown: new Map() };
function installedFonts(maxAge = 4000) {   // Map: family -> [font file paths]
  if (Date.now() - fontScan.at < maxAge) return fontScan;
  const fam = new Map(), shown = new Map();
  const walk = (dir, depth) => {
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < 4) walk(f, depth + 1); continue; }
      if (!/\.(ttf|otf|ttc|otc)$/i.test(e.name)) continue;
      let st; try { st = fs.statSync(f); } catch { continue; }
      const key = f + '|' + st.mtimeMs + '|' + st.size; let names = fontNameCache.get(key);
      if (!names) { try { names = fontFileFamilies(f); } catch { names = []; } fontNameCache.set(key, names); }
      names.forEach((n, i) => { if (!fam.has(n)) fam.set(n, []); fam.get(n).push(f); if (i === 0) shown.set(n, 1); });
    }
  };
  for (const d of FONT_DIRS()) walk(d, 0);
  fontScan = { at: Date.now(), fam, shown };
  return fontScan;
}

// ---- Video keyframes (size, place) and animated colour grading, sent by the editor per video clip ----
const VK_LIM = { s: [0.05, 10], x: [-3, 3], y: [-3, 3], op: [0, 1] };
const VK_EASES = ['linear', 'easeIn', 'easeOut', 'easeInOut'];
function cleanVkf(kf) {
  const out = {}; if (!kf || typeof kf !== 'object') return out;
  for (const p of Object.keys(VK_LIM)) {
    const a = (Array.isArray(kf[p]) ? kf[p] : []).filter(k => k && isFinite(+k.t) && isFinite(+k.v))
      .map(k => ({ t: Math.max(0, +k.t), v: Math.min(VK_LIM[p][1], Math.max(VK_LIM[p][0], +k.v)), ease: VK_EASES.includes(k.ease) ? k.ease : 'linear' })).sort((x, y) => x.t - y.t);
    if (a.length) out[p] = a;
  }
  return out;
}
function cleanGs(gs) {   // animated colour grade: a list of looks at moments of the clip (clip time), each easing toward the next
  if (!Array.isArray(gs)) return null;
  const a = gs.filter(k => k && isFinite(+k.t)).slice(0, 60).map(k => ({ t: Math.max(0, +k.t), ease: VK_EASES.includes(k.ease) ? k.ease : 'linear',
    b: isFinite(+k.b) ? +k.b : 0, c: isFinite(+k.c) ? +k.c : 100, s: isFinite(+k.s) ? +k.s : 100, g: k.g && typeof k.g === 'object' ? k.g : {} })).sort((x, y) => x.t - y.t);
  return a.length ? a : null;
}
function vkfEase(f, ease) {   // f: an expression from 0 to 1; returns the eased expression
  return ease === 'easeIn' ? `(${f})*(${f})` : ease === 'easeOut' ? `(1-(1-(${f}))*(1-(${f})))`
    : ease === 'easeInOut' ? `if(lt(${f}\\,0.5)\\,2*(${f})*(${f})\\,1-pow(-2*(${f})+2\\,2)/2)` : `(${f})`;
}
// A number that changes with time as an ffmpeg expression. keys: [{t, v, ease}] in clip time; tv: the expression for the clip's time.
function vkfExpr(keys, base, tv) {
  if (!keys || !keys.length) return String(+(+base).toFixed(5));
  const E = vkfEase, n = keys.length; let e = keys[n - 1].v.toFixed(5);
  for (let j = n - 1; j >= 1; j--) {
    const a = keys[j - 1], b = keys[j], d = Math.max(0.001, b.t - a.t), f = `((${tv})-${a.t.toFixed(4)})/${d.toFixed(4)}`;
    e = `if(lt(${tv}\\,${b.t.toFixed(4)})\\,${a.v.toFixed(5)}+(${(b.v - a.v).toFixed(5)})*${E(f, a.ease)}\\,${e})`;
  }
  return `if(lt(${tv}\\,${keys[0].t.toFixed(4)})\\,${keys[0].v.toFixed(5)}\\,${e})`;
}
// Export frame rate: a plain number or an NTSC fraction. Returns null for "same as the video".
function parseFps(x) {
  x = String(x == null ? '' : x).trim(); let m;
  if ((m = /^(\d{4,6})\/1001$/.exec(x))) return { expr: x, num: +m[1] / 1001 };
  if (/^\d{1,3}(\.\d{1,3})?$/.test(x) && +x >= 1 && +x <= 240) return { expr: String(+x), num: +x };
  return null;
}
async function runJob(jid, q, emit) {
  const j = jobs.get(jid), d = j.dir, ff = ffmpegPath();
  if (!ffmpegOk()) throw new Error('ffmpeg was not found.');
  const files = fs.readdirSync(d), vid = files.find(f => f.startsWith('input.'));   // vid is missing when the project has no video (pictures and sound only)
  let col = q.color || 'ffffff'; if (!/^[0-9a-fA-F]{6}$/.test(col)) col = 'ffffff';
  const size = Math.max(8, Math.min(80, parseInt(q.size) || 20)), align = { bottom: 2, middle: 5, top: 8 }[q.pos] || 2, dur = parseFloat(q.duration) || 0;
  // The edit: video clips and audio clips, each placed on the timeline. Older callers sent only "cuts".
  let plan = { v: [], a: [] };
  if (exists(path.join(d, 'plan.json'))) plan = JSON.parse(fs.readFileSync(path.join(d, 'plan.json'), 'utf8'));
  else plan.v = JSON.parse(q.cuts || '[]').map(c => ({ s: +c[0], e: +c[1], at: +c[0] }));
  const num = x => (isFinite(+x) ? +x : 0);
  const explicit = plan.explicit === true, want = explicit ? Math.max(0, num(plan.total)) : 0;   // explicit: the editor sent the whole timeline, so no video clips means a black picture, and "total" is the length to save
  const TR_OK = new Set(['fade', 'fadeblack', 'fadewhite', 'wipeleft', 'wiperight', 'wipeup', 'wipedown', 'revealleft', 'revealright', 'revealup', 'revealdown', 'circleopen', 'circleclose', 'horzopen', 'horzclose', 'vertopen', 'vertclose']);
  const cleanTr = t => (t && TR_OK.has(String(t.t)) && isFinite(+t.d)) ? { t: String(t.t), d: Math.max(0.1, Math.min(3, +t.d)) } : null;   // a transition into a clip: how, and for how long
  const AFX = { bass: 'bass=g=8', treble: 'treble=g=6', voice: 'highpass=f=80,equalizer=f=3000:t=q:w=1:g=3', phone: 'highpass=f=400,lowpass=f=3400', muffled: 'lowpass=f=1200',
    echo: 'aecho=0.8:0.6:300:0.4', compress: 'acompressor=threshold=0.125:ratio=3:attack=20:release=250:makeup=2', denoise: 'afftdn=nr=12:nf=-30', loud: 'loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000' };   // audio effects (the editor's preview uses matching Web Audio nodes)
  const afadeS = (c, len) => (c.fadeIn > 0 ? `,afade=t=in:st=0:d=${f3(Math.min(c.fadeIn, len))}` : '') + (c.fadeOut > 0 ? `,afade=t=out:st=${f3(Math.max(0, len - c.fadeOut))}:d=${f3(Math.min(c.fadeOut, len))}` : '');
  const vclipsAll = (plan.v || []).map(c => ({ s: Math.max(0, num(c.s)), e: num(c.e), at: Math.max(0, num(c.at)), mute: !!c.mute, ln: Math.max(0, parseInt(c.ln) || 0), vi: Math.max(0, parseInt(c.vi) || 0), kf: cleanVkf(c.kf), gs: cleanGs(c.gs), tr: cleanTr(c.tr), tro: cleanTr(c.tro), op: Math.max(0, Math.min(1, c.op == null ? 1 : num(c.op))), fadeIn: Math.max(0, num(c.fadeIn)), fadeOut: Math.max(0, num(c.fadeOut)) })).filter(c => c.e - c.s > 0.01).sort((x, y) => x.at - y.at);
  // What each video holds (size, frame rate, sound). Number 0 is the main video; videos added from the Media tab are vsrc1, vsrc2, ...
  const probe = file => {
    const info = cp.spawnSync(ff, ['-hide_banner', '-i', file], { ...spawnOpts(d), encoding: 'utf8' }).stderr || '';
    const vl = (info.match(/Stream #.*Video:.*/) || [''])[0], wh = vl.match(/,\s*(\d{2,5})x(\d{2,5})/), fm = vl.match(/([\d.]+)\s*fps/), rot = info.match(/rotation of (-?[\d.]+) degrees/);
    let w = wh ? +wh[1] : 1280, h = wh ? +wh[2] : 720;
    if (wh && rot && Math.round(Math.abs(+rot[1])) % 180 === 90) [w, h] = [h, w];   // a phone video stored sideways is shown turned, so its size is the other way round
    const dm = info.match(/Duration:\s*(\d+):(\d+):([\d.]+)/), dur = dm ? +dm[1] * 3600 + +dm[2] * 60 + +dm[3] : 0;
    return { file, dur, hasA: /Audio:/.test(info), vidLine: vl, W: Math.floor(w / 2) * 2, H: Math.floor(h / 2) * 2, fps: fm && +fm[1] >= 1 && +fm[1] <= 120 ? +fm[1] : 30 };
  };
  const vsrcFiles = new Map(); for (const f of files) { const mm = /^vsrc(\d+)\./.exec(f); if (mm) vsrcFiles.set(+mm[1], f); }
  const srcInfo = new Map();
  if (vid) srcInfo.set(0, probe(vid));
  for (const c of vclipsAll) if (c.vi > 0 && vsrcFiles.has(c.vi) && !srcInfo.has(c.vi)) srcInfo.set(c.vi, probe(vsrcFiles.get(c.vi)));
  const vclips = vclipsAll.filter(c => srcInfo.has(c.vi));   // a clip whose video did not arrive is left out
  const overClips = vclips.filter(c => c.ln > 0).sort((x, y) => x.ln - y.ln || x.at - y.at);
  const vsrcList = [...new Set(vclips.filter(c => c.vi > 0).map(c => c.vi))].sort((x, y) => x - y);   // the videos from Media that are inputs of ffmpeg, in order   // clips on higher video tracks: drawn on top of the main track
  const aclips = (plan.a || []).map(c => ({ src: c.src === 'video' ? 'video' : 'file', n: parseInt(c.n) || 0, s: Math.max(0, num(c.s)), e: num(c.e), at: Math.max(0, num(c.at)), vol: Math.max(0, Math.min(4, c.vol == null ? 1 : num(c.vol))), fadeIn:Math.max(0,num(c.fadeIn)), fadeOut:Math.max(0,num(c.fadeOut)), fx: AFX[c.fx] ? c.fx : '' })).filter(c => c.e - c.s > 0.01);
  const soft = q.mode === 'soft', mkv = soft && q.container === 'mkv', out = mkv ? 'output.mkv' : 'output.mp4';
  const hasSubs = exists(path.join(d, 'subs.ass')) || exists(path.join(d, 'subs.srt'));
  const base = ['-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', '-y'];
  const scale = 'scale=trunc(iw/2)*2:trunc(ih/2)*2';
  // Video encoder: the graphics card when it works (and the person did not ask for the processor), otherwise the processor (x264).
  const wantEnc = ['gpu', 'cpu'].includes(q.enc) ? q.enc : 'auto';
  let gpu = wantEnc === 'cpu' ? null : await detectGpuEncoder();
  if (wantEnc === 'gpu' && !gpu) emit({ status: 'No graphics card video encoder was found, so the processor is used…' });
  // Compression: level, codec (H.264 plays everywhere, H.265 makes files about a third smaller), an optional top bitrate (for upload sites)
  // and an optional target file size (the bitrate is worked out from the length of the video).
  const compKey = COMP[q.comp] ? q.comp : 'standard', C = COMP[compKey];
  let wantH265 = q.codec === 'h265';
  if (wantH265 && !hasEncoder('libx265')) { wantH265 = false; emit({ status: 'H.265 is not available in this copy of ffmpeg, so H.264 is used…' }); }
  const maxk = Math.max(0, Math.min(200000, parseInt(q.maxk) || 0));
  const tsize = Math.max(0, Math.min(100000, parseFloat(q.tsize) || 0));
  const tbits = tsize > 0 && dur > 0.5 ? tsize * 1048576 * 8 * 0.95 / dur / 1000 : 0;   // kbit/s for the whole file; 5% is kept for the container
  const abK = tbits ? (tbits > 700 ? Math.min(C.ab, 128) : tbits > 300 ? 96 : 64) : C.ab;
  const vbK = tbits ? Math.max(40, Math.round(tbits - abK)) : 0;
  const recomp = compKey !== 'standard' || wantH265 || maxk > 0 || vbK > 0;   // anything that asks for a smaller file must really re-encode the picture
  const cpuOnly = wantH265 || vbK > 0 || (compKey !== 'standard' && q.enc !== 'gpu');
  const mkEnc = g => {
    let v;
    if (g) v = gpuTuned(g, C, maxk);
    else {
      const crf = wantH265 ? C.crf + 5 : C.crf, preset = wantH265 && C.preset === 'veryfast' ? 'fast' : C.preset;
      v = ['-c:v', wantH265 ? 'libx265' : 'libx264', '-preset', preset];
      if (vbK) v.push('-b:v', vbK + 'k', '-maxrate', Math.round(vbK * 1.25) + 'k', '-bufsize', vbK * 2 + 'k');
      else { v.push('-crf', String(crf)); if (maxk) v.push('-maxrate', maxk + 'k', '-bufsize', maxk * 2 + 'k'); }
      v.push('-pix_fmt', 'yuv420p');
      if (!wantH265) v.push('-profile:v', 'high');
      else if (!mkv) v.push('-tag:v', 'hvc1');   // lets QuickTime, iPhones and Macs play H.265 in an MP4
    }
    return [...v, '-c:a', 'aac', '-b:a', abK + 'k', ...(mkv ? [] : ['-movflags', '+faststart'])];
  };
  if (cpuOnly && gpu) { gpu = null; emit({ status: (wantH265 ? 'H.265' : vbK ? 'A target file size' : 'Compression') + ' uses the processor, which makes smaller files…' }); }
  let subF = null;
  if (hasSubs && !soft) {
    if (WIN) {   // ffmpeg looks for fonts in the job folder, so copy the chosen font (all its bold/italic files) there
      const fonts = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
      const textFonts = String(q.tfonts || '').split('|').flatMap(n => FONT_FILES[n] || []);   // fonts used by text clips
      for (const f of ['arial.ttf', ...(FONT_FILES[q.font] || []), ...textFonts]) try { fs.copyFileSync(path.join(fonts, f), path.join(d, f)); } catch {}
    }
    {   // any other font installed on this computer: copy all of its files (regular, bold, italic) next to the job
      const { fam } = installedFonts(0);
      for (const n of new Set([q.font, ...String(q.tfonts || '').split('|')])) for (const f of (fam.get(n) || [])) try { fs.copyFileSync(f, path.join(d, path.basename(f))); } catch {}
    }
    const fontName = FONT_FILES[q.font] || installedFonts().fam.has(q.font) ? q.font : 'Arial';
    const style = `FontName=${fontName},Bold=${q.bold === '0' ? 0 : -1},Italic=${q.italic === '1' ? -1 : 0},FontSize=${size},PrimaryColour=&H00${col.slice(4, 6)}${col.slice(2, 4)}${col.slice(0, 2)},OutlineColour=&H00000000,BorderStyle=1,Outline=2,Shadow=0,Alignment=${align},MarginV=20`;
    subF = exists(path.join(d, 'subs.ass')) ? 'ass=subs.ass:fontsdir=.' : `subtitles=subs.srt:fontsdir=.:force_style='${style}'`;
  }
  // What the video file holds.
  // The size and frame rate of the saved picture follow the main video, or when there is none, the first video from the Media tab.
  const refSrc = srcInfo.get(0) || srcInfo.get((vclips[0] || {}).vi) || { hasA: false, vidLine: '', W: 1280, H: 720, fps: 30 };
  const hasA = srcInfo.has(0) ? srcInfo.get(0).hasA : false, vidLine = refSrc.vidLine;   // hasA: the main video has sound
  const anyA = [...srcInfo.values()].some(x => x.hasA);   // some video has sound, so the saved video has an audio track
  const W = refSrc.W, H = refSrc.H;
  const SW = W, SH = H;
  const hasForeign = vclips.some(c => c.vi > 0);
  // Output size from the chosen quality (short side: 4K 2160, Full HD 1080, HD 720, SD 480) and aspect ratio.
  let OW = W, OH = H, resized = false;
  {
    const am = /^(\d{1,2}):(\d{1,2})$/.exec(q.aspect || ''), asp = am && +am[1] > 0 && +am[2] > 0 ? +am[1] / +am[2] : SW / SH;
    const rs = parseInt(q.res) || 0, short = [480, 720, 1080, 2160].includes(rs) ? rs : Math.min(SW, SH);
    if (am || rs) {
      let w = asp >= 1 ? short * asp : short, h = asp >= 1 ? short : short / asp;
      const cap = Math.max(w, h) / 3840; if (cap > 1) { w /= cap; h /= cap; }
      OW = Math.max(2, Math.round(w / 2) * 2); OH = Math.max(2, Math.round(h / 2) * 2);
    }
    resized = OW !== SW || OH !== SH;
  }
  const fill = q.fit === 'fill';
  const fitVf = fill ? `scale=${OW}:${OH}:force_original_aspect_ratio=increase,crop=${OW}:${OH},setsar=1`
    : `scale=${OW}:${OH}:force_original_aspect_ratio=decrease,pad=${OW}:${OH}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
  const srcFps = refSrc.fps;
  const fpsWant = parseFps(q.fps), FPS = fpsWant ? fpsWant.expr : srcFps, FPSN = fpsWant ? fpsWant.num : srcFps;   // FPS: the frame rate of the saved video (the chosen one, or the video's own)
  const fpsForce = !!fpsWant && !!vid && Math.abs(fpsWant.num - srcFps) > 0.01;   // a different rate than the video has: the picture must be re-encoded
  const f3 = x => (+x).toFixed(3);
  // The picture can be moved and scaled in the viewer (vs = size, vx / vy = centre offset as a share of the frame).
  const clampN = (x, a, b, d) => { x = parseFloat(x); return isFinite(x) ? Math.min(b, Math.max(a, x)) : d; };
  const vs = clampN(q.vs, 0.05, 10, 1), vx = clampN(q.vx, -3, 3, 0), vy = clampN(q.vy, -3, 3, 0);
  const moved = Math.abs(vs - 1) > 0.001 || Math.abs(vx) > 0.001 || Math.abs(vy) > 0.001;
  const sgn = n => (n < 0 ? '-' : '+') + Math.abs(Math.round(n));
  const AF = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo';
  // Audio inputs that were added from files.
  const audioFiles = []; const idxOf = n => { let i = audioFiles.indexOf(n); if (i < 0) { audioFiles.push(n); i = audioFiles.length - 1; } return i + 1; };
  const audioHas = new Map(), fileHasA = n => { if (!audioHas.has(n)) { const f = files.find(x => x.startsWith('audio' + n + '.')); audioHas.set(n, !!f && probe(f).hasA); } return audioHas.get(n); };
  const usable = aclips.filter(c => c.src === 'video' ? hasA : fileHasA(c.n));
  usable.forEach(c => { if (c.src === 'file') c.idx = idxOf(c.n); });

  // Pictures (photos, graphics) laid over the video: {n: image file, iw/ih: its size, at/d: start and length on the timeline,
  // px/py: centre offset as a share of the frame, sc: size (1 = fitted inside the frame), op: opacity, z: stacking order}.
  const pclips = (plan.p || []).map(c => ({ n: parseInt(c.n) || 0, iw: Math.max(1, num(c.iw)), ih: Math.max(1, num(c.ih)), at: Math.max(0, num(c.at)), d: num(c.d),
    px: clampN(c.px, -3, 3, 0), py: clampN(c.py, -3, 3, 0), sc: clampN(c.sc, 0.02, 10, 1), op: clampN(c.op, 0, 1, 1), rot:clampN(c.rot,-360,360,0), bright:clampN(c.bright,-100,100,0), contrast:clampN(c.contrast,0,200,100), sat:clampN(c.sat,0,200,100), blend:['normal','multiply','screen','overlay','darken','lighten','addition'].includes(c.blend)?c.blend:'normal', kf:c.kf&&typeof c.kf==='object'?c.kf:{}, z: parseInt(c.z) || 0 }))
    .filter(c => c.d > 0.01 && files.some(f => f.startsWith('image' + c.n + '.'))).sort((x, y) => x.z - y.z || x.at - y.at);
  const picFiles = [...new Set(pclips.map(c => c.n))];
  // Colour grading sent by the editor: one 17-point curve per colour channel, plus hue shift, vignette and sharpen.
  const parseJ = x => { try { return JSON.parse(x || '{}'); } catch { return null; } };
  const buildGradeChain = (g, bright, contrast, saturation, S = refSrc) => {
    if (!g || typeof g !== 'object') return [];
    const out = [], rgb = [], lut = Array.isArray(g.lut) && g.lut.length === 3 && g.lut.every(ch => Array.isArray(ch) && ch.length === 17) ? g.lut.map(ch => ch.map(v => clampN(v, 0, 1, 0))) : null;
    // Brightness, contrast and saturation use the same maths as the preview (RGB, clamped step by step), so the saved video looks like what you see.
    const bR = 1 + clampN(bright, -100, 100, 0) / 100, cN = clampN(contrast, 0, 200, 100) / 100, sN = clampN(saturation, 0, 200, 100) / 100;
    if (Math.abs(bR - 1) > 0.001 || Math.abs(cN - 1) > 0.001) rgb.push(`lutrgb=r='clip(clip(val/maxval*${bR.toFixed(4)}\\,0\\,1)*${cN.toFixed(4)}+${(0.5 - 0.5 * cN).toFixed(4)}\\,0\\,1)*maxval':g='clip(clip(val/maxval*${bR.toFixed(4)}\\,0\\,1)*${cN.toFixed(4)}+${(0.5 - 0.5 * cN).toFixed(4)}\\,0\\,1)*maxval':b='clip(clip(val/maxval*${bR.toFixed(4)}\\,0\\,1)*${cN.toFixed(4)}+${(0.5 - 0.5 * cN).toFixed(4)}\\,0\\,1)*maxval'`);
    if (Math.abs(sN - 1) > 0.001) { const m = [.213 + .787 * sN, .715 - .715 * sN, .072 - .072 * sN, .213 - .213 * sN, .715 + .285 * sN, .072 - .072 * sN, .213 - .213 * sN, .715 - .715 * sN, .072 + .928 * sN];
      rgb.push('colorchannelmixer=' + ['rr', 'rg', 'rb', 'gr', 'gg', 'gb', 'br', 'bg', 'bb'].map((k, i) => k + '=' + m[i].toFixed(4)).join(':')); }
    if (lut && !lut.every(ch => ch.every((v, i) => Math.abs(v - i / 16) < 0.002))) {
      const pts = ch => ch.map((v, i) => (i / 16).toFixed(4) + '/' + v.toFixed(4)).join(' ');
      rgb.push(`curves=r='${pts(lut[0])}':g='${pts(lut[1])}':b='${pts(lut[2])}'`);
    }
    const hue = clampN(g.hue, -180, 180, 0), sharp = clampN(g.sharp, 0, 100, 0), vig = clampN(g.vig, 0, 100, 0);
    if (Math.abs(hue) >= 0.5) {   // the same hue-rotate matrix the preview uses, so both look alike
      const c = Math.cos(hue * Math.PI / 180), s = Math.sin(hue * Math.PI / 180), m = [
        .213 + c * .787 - s * .213, .715 - c * .715 - s * .715, .072 - c * .072 + s * .928,
        .213 - c * .213 + s * .143, .715 + c * .285 + s * .140, .072 - c * .072 - s * .283,
        .213 - c * .213 - s * .787, .715 - c * .715 + s * .715, .072 + c * .928 + s * .072];
      rgb.push('colorchannelmixer=' + ['rr', 'rg', 'rb', 'gr', 'gg', 'gb', 'br', 'bg', 'bb'].map((k, i) => k + '=' + m[i].toFixed(4)).join(':'));
    }
    if (rgb.length) {
      // Convert to RGB and back with the video's own colour matrix and range (untagged: what players assume), so colours do not shift.
      const tag = (S.vidLine.match(/\b(bt709|bt470bg|smpte170m|bt2020nc|bt2020c)\b/) || [''])[0];
      const mat = tag === 'bt709' ? 'bt709' : tag === 'bt470bg' || tag === 'smpte170m' ? 'bt601' : tag.startsWith('bt2020') ? 'bt2020' : (S.W >= 1280 || S.H >= 720 ? 'bt709' : 'bt601');
      const sp = { bt709: 'bt709', bt601: tag === 'bt470bg' ? 'bt470bg' : 'smpte170m', bt2020: 'bt2020nc' }[mat], rg = /yuvj\d+|\(pc[,)]/.test(S.vidLine) ? 'pc' : 'tv';
      out.push(`scale=in_color_matrix=${mat}:in_range=${rg}`, 'format=gbrp', ...rgb, `scale=out_color_matrix=${mat}:out_range=${rg}`, 'format=yuv420p', `setparams=colorspace=${sp}:range=${rg}`);
    }
    if (sharp >= 1) out.push(`unsharp=lx=3:ly=3:la=${(sharp / 100 * 1.5).toFixed(3)}:cx=3:cy=3:ca=0`);
    if (vig >= 1) out.push(`vignette=angle=${(vig / 100 * 0.95).toFixed(3)}:mode=forward:eval=init`);
    return out;
  };
  const gradeVf = buildGradeChain(parseJ(q.grade), q.bright, q.contrast, q.saturation);
  const vkfMode = vclips.some(c => Object.keys(c.kf).length || c.gs || c.op < 0.999);   // some video clip has keyframes: size, place and colour are worked out per clip
  const adjustment = gradeVf.length > 0 || Math.abs(clampN(q.bright,-100,100,0))>0.1 || Math.abs(clampN(q.contrast,0,200,100)-100)>0.1 || Math.abs(clampN(q.saturation,0,200,100)-100)>0.1;
  const trivial = !!vid && vclips.length === 1 && (!explicit || Math.abs(want - vclips[0].e) < 0.05) && vclips[0].s < 0.01 && vclips[0].at < 0.01 && !vclips[0].mute && !usable.length && !pclips.length && Math.abs(vclips[0].e - (parseFloat(q.srcdur) || 0)) < 0.05;
  const noEdit = !!vid && !hasForeign && ((!vclips.length && !explicit) || trivial) && !moved && !pclips.length && !adjustment && !vkfMode && !vclips.some(c => c.tr || c.tro);
  const subIn = soft && hasSubs ? audioFiles.length + picFiles.length + vsrcList.length + 1 : -1;
  const copyOnly = noEdit && !usable.length && soft && !resized && !fpsForce && !recomp;   // the picture is not re-encoded at all, so there is nothing for the graphics card to do
  if (copyOnly) gpu = null;
  const build = g => {
  const enc = mkEnc(g), hw = g ? ['-hwaccel', 'auto'] : [];   // hw: let the graphics card decode the source video too
  let cmd;
  const inputs = [...(vid ? [...hw, '-i', vid] : ['-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=1:d=1']), ...audioFiles.flatMap(n => ['-i', files.find(f => f.startsWith('audio' + n + '.'))]),
    ...picFiles.flatMap(n => ['-i', files.find(f => f.startsWith('image' + n + '.'))]),
    ...vsrcList.flatMap(n => [...hw, '-i', vsrcFiles.get(n)])];
  const inNo = vi => vi > 0 ? 1 + audioFiles.length + picFiles.length + vsrcList.indexOf(vi) : 0;   // the ffmpeg input number of a video
  if (noEdit && !usable.length) {
    if (soft && !resized && !fpsForce && !recomp) cmd = [...base, '-i', vid, ...(hasSubs ? ['-i', 'subs.srt'] : []), '-map', '0:v', '-map', '0:a?', ...(hasSubs ? ['-map', '1:0'] : []),
      '-c', 'copy', ...(hasSubs ? ['-c:s', mkv ? 'srt' : 'mov_text'] : []), out];
    else if (soft) cmd = [...base, ...hw, '-i', vid, ...(hasSubs ? ['-i', 'subs.srt'] : []), '-vf', fitVf + (fpsForce ? `,fps=${FPS}` : ''), '-map', '0:v:0', '-map', '0:a?', ...(hasSubs ? ['-map', '1:0'] : []),
      ...enc, ...(hasSubs ? ['-c:s', mkv ? 'srt' : 'mov_text'] : []), out];
    else cmd = [...base, ...hw, '-i', vid, '-vf', (fpsForce ? `fps=${FPS},` : '') + (resized ? fitVf + ',' : '') + (subF ? subF + ',' : '') + scale, '-map', '0:v:0', '-map', '0:a?', ...enc, out];
  } else {
    const parts = [], vp = [], ap = [];
    let cur = 0, total = 0, n = 0;
    const list = vclips.length || explicit ? vclips.filter(c => c.ln === 0) : [{ s: 0, e: parseFloat(q.srcdur) || dur || 1, at: 0, mute: false, ln: 0, vi: 0 }];
    const blank = (len) => {   // black picture (and silence, when the video has sound) for gaps and for the part after the last video clip
      parts.push(`color=c=black:s=${OW}x${OH}:r=${FPS}:d=${f3(len)},format=yuv420p,setsar=1[v${n}]`); vp.push(`[v${n}]`); prevC = null;
      if (anyA) { parts.push(`anullsrc=r=48000:cl=stereo:d=${f3(len)},aformat=sample_fmts=fltp[a${n}]`); ap.push(`[a${n}]`); }
      n++;
    };
    // ---- Keyframes on video clips: each clip is graded, sized and placed on its own, and the values can change with time ----
    const globalSt = { g: parseJ(q.grade), b: q.bright, c: q.contrast, s: q.saturation };
    const gradeOf = (st, S) => { const ch = buildGradeChain(st.g, st.b, st.c, st.s, S); return (ch.length ? ch.join(',') + ',' : '') + 'format=yuv420p'; };
    const sameSt = (a, b) => JSON.stringify([a.b, a.c, a.s, a.g]) === JSON.stringify([b.b, b.c, b.s, b.g]);
    let gid = 0;
    // src: a stream of the clip (clip time, the video's own size). Returns the label of the graded stream. A look that changes is made by
    // grading the clip twice (the look at one moment and at the next) and fading from one to the other.
    const gradeClip = (src, c) => {
      const len = c.e - c.s, tag = 'gc' + (gid++), fq = x => Math.round(x * FPSN) / FPSN, S = srcInfo.get(c.vi);
      if (!c.gs) {
        const ch = buildGradeChain(globalSt.g, globalSt.b, globalSt.c, globalSt.s, S); if (!ch.length) return src;
        parts.push(`[${src}]${ch.join(',')},format=yuv420p[${tag}]`); return tag;
      }
      const gs = c.gs.map(k => ({ ...k, t: fq(Math.min(len, Math.max(0, k.t))) }));
      gs[0].t = 0; if (gs[gs.length - 1].t < len - 0.001) gs.push({ ...gs[gs.length - 1], t: len });
      const iv = []; for (let i = 0; i + 1 < gs.length; i++) if (gs[i + 1].t - gs[i].t >= 0.5 / FPSN) iv.push([gs[i], gs[i + 1]]);
      if (!iv.length) { parts.push(`[${src}]${gradeOf(gs[0], S)}[${tag}]`); return tag; }
      const lab = iv.map((_, i) => `${tag}i${i}`), outs = [];
      if (iv.length > 1) parts.push(`[${src}]split=${iv.length}${lab.map(l => `[${l}]`).join('')}`);
      iv.forEach(([a, b], i) => {
        const last = i === iv.length - 1, o = `${tag}o${i}`, input = iv.length > 1 ? lab[i] : src;
        const tr = `trim=start=${f3(a.t)}${last ? '' : ':end=' + f3(b.t)},setpts=PTS-STARTPTS`;
        if (sameSt(a, b)) parts.push(`[${input}]${tr},${gradeOf(a, S)}[${o}]`);
        else {
          const d = Math.max(0.001, b.t - a.t);
          parts.push(`[${input}]${tr},split=2[${o}a][${o}b]`);
          parts.push(`[${o}a]${gradeOf(a, S)}[${o}x]`); parts.push(`[${o}b]${gradeOf(b, S)}[${o}y]`);
          parts.push(`[${o}x][${o}y]blend=all_expr='A+(B-A)*${vkfEase(`clip(T/${d.toFixed(4)}\\,0\\,1)`, a.ease)}'[${o}]`);
        }
        outs.push(o);
      });
      if (outs.length === 1) return outs[0];
      parts.push(`${outs.map(o => `[${o}]`).join('')}concat=n=${outs.length}:v=1:a=0[${tag}]`); return tag;
    };
    // The expressions that size and place a clip. tv: the clip's own time as an expression.
    const placeExpr = (c, tv) => {
      const S = srcInfo.get(c.vi), SW = S.W, SH = S.H;   // the size of the video this clip is cut from
      const k = fill ? Math.max(OW / SW, OH / SH) : Math.min(OW / SW, OH / SH), kS = c.kf.s, kX = c.kf.x, kY = c.kf.y;
      const sE = vkfExpr(kS, vs, tv), xE = vkfExpr(kX, vx, tv), yE = vkfExpr(kY, vy, tv);
      return { evS: !!kS, evP: !!(kX || kY), anim: !!(kS || kX || kY),
        w: kS ? `max(2\\,round(${SW}*${k.toFixed(6)}*(${sE})/2)*2)` : String(Math.max(2, Math.round(SW * k * vs / 2) * 2)),
        h: kS ? `max(2\\,round(${SH}*${k.toFixed(6)}*(${sE})/2)*2)` : String(Math.max(2, Math.round(SH * k * vs / 2) * 2)),
        x: `round((main_w-overlay_w)/2+(${xE})*${OW})`, y: `round((main_h-overlay_h)/2+(${yE})*${OH})` };
    };
    const vkfMain = (c, n, len) => {
      parts.push(`[${inNo(c.vi)}:v]trim=start=${f3(c.s)}:end=${f3(c.e)},setpts=PTS-STARTPTS,fps=${FPS}[c${n}]`);
      const g = gradeClip(`c${n}`, c), pe = placeExpr(c, 't');
      if (!pe.anim && !moved) { parts.push(`[${g}]${fitVf},format=yuv420p[v${n}]`); return; }
      parts.push(`[${g}]scale=w='${pe.w}':h='${pe.h}'${pe.evS ? ':eval=frame' : ''},setsar=1,format=yuv420p[f${n}]`);
      parts.push(`color=c=black:s=${OW}x${OH}:r=${FPS}:d=${f3(len)},format=yuv420p,setsar=1[b${n}]`);
      parts.push(`[b${n}][f${n}]overlay=x='${pe.x}':y='${pe.y}'${pe.evP ? ':eval=frame' : ''},format=yuv420p,setsar=1[v${n}]`);
    };
    const vkfOver = (c, i, below) => {   // a clip on a higher video track, laid over what is below it
      const len = c.e - c.s, tv = `(t-${f3(c.at)})`;
      parts.push(`[${inNo(c.vi)}:v]trim=start=${f3(c.s)}:end=${f3(c.e)},setpts=PTS-STARTPTS,fps=${FPS}[oc${i}]`);
      const g = gradeClip(`oc${i}`, c), pe = placeExpr(c, tv);
      const opK = c.kf && c.kf.op && c.kf.op.length ? c.kf.op : null, opS = c.op == null ? 1 : c.op;   // opacity: the clip's alpha (keyframes change it frame by frame)
      const alpha = opK ? `,format=yuva420p,geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='255*(${vkfExpr(opK, opS, `(T-${f3(c.at)})`)})'` : opS < 0.999 ? `,format=yuva420p,lutyuv=a='val*${opS.toFixed(4)}'` : '';
      parts.push(`[${g}]setpts=PTS+${f3(c.at)}/TB,scale=w='${pe.w}':h='${pe.h}'${pe.evS ? ':eval=frame' : ''},setsar=1,format=yuv420p${alpha}[ov${i}]`);
      parts.push(`[${below}][ov${i}]overlay=x='${pe.x}':y='${pe.y}'${pe.evP ? ':eval=frame' : ''}:eof_action=pass:enable='between(t,${f3(c.at)},${f3(c.at + len)})',format=yuv420p,setsar=1[vo${i}]`);
      return 'vo' + i;
    };
    let prevC = null, prevOut = false;   // the clip just before (when nothing lies between), and whether it fades out at its end
    list.forEach(c => {
      const at = Math.max(c.at, cur), gap = at - cur, len = c.e - c.s;
      if (gap > 0.02) blank(gap);
      if (vkfMode) vkfMain(c, n, len);
      else if (!moved) parts.push(`[${inNo(c.vi)}:v]trim=start=${f3(c.s)}:end=${f3(c.e)},setpts=PTS-STARTPTS,fps=${FPS},${fitVf},format=yuv420p[v${n}]`);
      else {   // moved / scaled picture: size it like the preview, then lay it on a black frame at the chosen place
        const S = srcInfo.get(c.vi), SW = S.W, SH = S.H, k = fill ? Math.max(OW / SW, OH / SH) : Math.min(OW / SW, OH / SH);
        const pw = Math.max(2, Math.round(SW * k * vs / 2) * 2), ph = Math.max(2, Math.round(SH * k * vs / 2) * 2);
        parts.push(`[${inNo(c.vi)}:v]trim=start=${f3(c.s)}:end=${f3(c.e)},setpts=PTS-STARTPTS,fps=${FPS},scale=${pw}:${ph},setsar=1,format=yuv420p[f${n}]`);
        parts.push(`color=c=black:s=${OW}x${OH}:r=${FPS}:d=${f3(len)},format=yuv420p,setsar=1[b${n}]`);
        parts.push(`[b${n}][f${n}]overlay=x=(main_w-overlay_w)/2${sgn(vx * OW)}:y=(main_h-overlay_h)/2${sgn(vy * OH)},format=yuv420p,setsar=1[v${n}]`);
      }
      let cl = `v${n}`;   // the label of this clip's picture
      {   // opacity on the base track: the picture is mixed with black (like the preview, where the video is see-through over black)
        const opK = c.kf && c.kf.op && c.kf.op.length ? c.kf.op : null, opS = c.op == null ? 1 : c.op;
        if (opK) {
          parts.push(`color=c=black:s=${OW}x${OH}:r=${FPS}:d=${f3(len + 0.5)},format=yuv420p,setsar=1[opb${n}]`);
          parts.push(`[${cl}][opb${n}]blend=all_expr='B+(A-B)*(${vkfExpr(opK, opS, 'T')})':shortest=1,format=yuv420p,setsar=1[opv${n}]`); cl = `opv${n}`;
        } else if (opS < 0.999) {
          const f = opS.toFixed(4); parts.push(`[${cl}]lutyuv=y='16+(val-16)*${f}':u='128+(val-128)*${f}':v='128+(val-128)*${f}',format=yuv420p,setsar=1[opv${n}]`); cl = `opv${n}`;
        }
      }
      let vlab = `[${cl}]`;
      const trD = c.tr ? Math.min(c.tr.d, len) : 0;
      if (trD * FPSN >= 2) {   // transition into this clip: it plays over the first trD seconds (nothing moves in time)
        const tg = 'tr' + n;
        if (prevC && gap <= 0.02 && vp.length && !prevOut) {   // from the last picture of the clip before it
          const pv = vp[vp.length - 1].slice(1, -1), pl = prevC.e - prevC.s;
          const PS = srcInfo.get(prevC.vi), handle = PS && PS.dur ? PS.dur - prevC.e : 0, plain = !vkfMode && !moved && (prevC.op == null || prevC.op >= 0.999) && !(prevC.kf && prevC.kf.op && prevC.kf.op.length);
          if (plain && handle >= 0.1) {   // the clip before keeps playing (its own footage after the cut) while it goes away; when that footage runs out, its last picture is held
            const live = Math.min(trD, handle);
            parts.push(`[${inNo(prevC.vi)}:v]trim=start=${f3(prevC.e)}:end=${f3(prevC.e + live)},setpts=PTS-STARTPTS,fps=${FPS},${fitVf},format=yuv420p,tpad=stop_mode=clone:stop_duration=${f3(trD + 1)},trim=duration=${f3(trD)},setpts=PTS-STARTPTS,fps=${FPS},format=yuv420p,setsar=1[${tg}F]`);
          } else {
            parts.push(`[${pv}]split=2[${tg}k][${tg}f]`); vp[vp.length - 1] = `[${tg}k]`;
            parts.push(`[${tg}f]tpad=stop_mode=clone:stop_duration=${f3(trD + 1)},trim=start=${f3(Math.max(0, pl - 0.5 / FPSN))}:duration=${f3(trD)},setpts=PTS-STARTPTS,fps=${FPS},format=yuv420p,setsar=1[${tg}F]`);
          }
        } else {   // the first clip, after a gap, or after a clip that fades out: from black
          parts.push(`color=c=black:s=${OW}x${OH}:r=${FPS}:d=${f3(trD + 0.5)},format=yuv420p,setsar=1,trim=duration=${f3(trD)},setpts=PTS-STARTPTS,fps=${FPS}[${tg}F]`);
        }
        parts.push(`[${cl}]fps=${FPS},format=yuv420p,setsar=1[${tg}B]`);
        parts.push(`[${tg}F][${tg}B]xfade=transition=${c.tr.t}:duration=${f3(trD)}:offset=0,format=yuv420p,setsar=1[${tg}X]`);
        vlab = `[${tg}X]`;
      }
      // transition out of this clip: it plays over the last trOD seconds and goes to black (it never overlaps the transition in)
      const trOD = c.tro ? Math.min(c.tro.d, len - (trD * FPSN >= 2 ? trD : 0)) : 0;
      let outNow = false;
      if (trOD * FPSN >= 2) {
        const tg = 'to' + n;
        parts.push(`color=c=black:s=${OW}x${OH}:r=${FPS}:d=${f3(trOD + 0.5)},format=yuv420p,setsar=1,trim=duration=${f3(trOD)},setpts=PTS-STARTPTS,fps=${FPS}[${tg}K]`);
        parts.push(`${vlab}fps=${FPS},format=yuv420p,setsar=1[${tg}A]`);
        parts.push(`[${tg}A][${tg}K]xfade=transition=${c.tro.t}:duration=${f3(trOD)}:offset=${f3(len - trOD)},format=yuv420p,setsar=1[${tg}X]`);
        vlab = `[${tg}X]`; outNow = true;
      }
      vp.push(vlab); prevC = c; prevOut = outNow;
      if (anyA) {
        if (c.mute || !srcInfo.get(c.vi).hasA) parts.push(`anullsrc=r=48000:cl=stereo:d=${f3(len)},aformat=sample_fmts=fltp[a${n}]`);
        else parts.push(`[${inNo(c.vi)}:a]atrim=start=${f3(c.s)}:end=${f3(c.e)},asetpts=PTS-STARTPTS,${AF}${afadeS(c, len)}[a${n}]`);
        ap.push(`[a${n}]`);
      }
      n++; cur = at + len;
    });
    if (want > cur + 0.02) { blank(want - cur); cur = want; }   // the saved part is longer than the video: finish with black
    if (!vp.length) throw new Error('There is nothing to save.');
    total = cur;
    // Video adjustments (brightness, contrast, saturation, colour grading) change the video only, like the preview; pictures keep their own.
    const adjV = gradeVf.join(',');
    parts.push(`${vp.join('')}concat=n=${vp.length}:v=1:a=0[vb]`);
    // Clips on higher video tracks are laid over the main track (lowest track first), sized and placed like the main video in the viewer.
    let vtop = 'vb';
    overClips.forEach((c, i) => {
      if (vkfMode) { vtop = vkfOver(c, i, vtop); return; }
      const S = srcInfo.get(c.vi), SW = S.W, SH = S.H, len = c.e - c.s, k = fill ? Math.max(OW / SW, OH / SH) : Math.min(OW / SW, OH / SH);
      const pw = Math.max(2, Math.round(SW * k * vs / 2) * 2), ph = Math.max(2, Math.round(SH * k * vs / 2) * 2);
      parts.push(`[${inNo(c.vi)}:v]trim=start=${f3(c.s)}:end=${f3(c.e)},setpts=PTS-STARTPTS+${f3(c.at)}/TB,fps=${FPS},scale=${pw}:${ph},setsar=1,format=yuv420p[ov${i}]`);
      parts.push(`[${vtop}][ov${i}]overlay=x=(main_w-overlay_w)/2${sgn(vx * OW)}:y=(main_h-overlay_h)/2${sgn(vy * OH)}:eof_action=pass:enable='between(t,${f3(c.at)},${f3(c.at + len)})',format=yuv420p,setsar=1[vo${i}]`);
      vtop = 'vo' + i;
    });
    parts.push(`[${vtop}]${vkfMode ? 'null' : (adjV || 'null')}[vc]`);   // with keyframes, each clip was already graded on its own
    // Pictures go on top of the video (lowest layer first) and under the subtitles.
    let top = 'vc';
    pclips.forEach((c, i) => {
      const k = Math.min(OW / c.iw, OH / c.ih), w = Math.max(2, Math.round(c.iw * k * c.sc / 2) * 2), h = Math.max(2, Math.round(c.ih * k * c.sc / 2) * 2);
      const x = Math.round(OW / 2 + c.px * OW - w / 2), y = Math.round(OH / 2 + c.py * OH - h / 2), src = 1 + audioFiles.length + picFiles.indexOf(c.n);
      const kfExpr=(prop,base)=>{const ks=(Array.isArray(c.kf[prop])?c.kf[prop]:[]).filter(k=>isFinite(+k.t)&&isFinite(+k.v)).sort((a,b)=>a.t-b.t);if(!ks.length)return String(base);let e=String(ks[ks.length-1].v);for(let j=ks.length-1;j>=0;j--){const a=ks[j];if(j===0)e=`if(lt(t\\,${f3(c.at+a.t)})\\,${f3(a.v)}\\,${e})`;else{const b=ks[j],prev=ks[j-1];e=`if(lt(t\\,${f3(c.at+b.t)})\\,${f3(prev.v)}+(${f3(b.v-prev.v)})*(t-${f3(c.at+prev.t)})/${f3(Math.max(.001,b.t-prev.t))}\\,${e})`;}}return e;};
      const sx=kfExpr('sc',c.sc), px=kfExpr('px',c.px), py=kfExpr('py',c.py), op=kfExpr('op',c.op), rot=kfExpr('rot',c.rot), bright=`(${kfExpr('bright',c.bright)})/100`, contrast=`(${kfExpr('contrast',c.contrast)})/100`, sat=`(${kfExpr('sat',c.sat)})/100`;
      const opKeyed = (Array.isArray(c.kf.op) ? c.kf.op : []).some(k => isFinite(+k.t) && isFinite(+k.v));   // a changing opacity: colorchannelmixer only takes a fixed number, so geq draws it frame by frame
      const we=`max(2\\,round(${c.iw}*${k}*${sx}/2)*2)`, he=`max(2\\,round(${c.ih}*${k}*${sx}/2)*2)`;
      parts.push(`[${src}:v]loop=loop=-1:size=1:start=0,setpts=N/(${FPS}*TB)+${f3(c.at)}/TB,fps=${FPS},trim=duration=${f3(c.d)},format=rgba,scale=w='${we}':h='${he}':eval=frame,rotate='${rot}*PI/180':ow=rotw(iw):oh=roth(ih):c=none,eq=brightness='${bright}':contrast='${contrast}':saturation='${sat}':eval=frame` + (opKeyed ? `,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*clip(${op.replace(/\bt\b/g, 'T')}\\,0\\,1)'` : c.op < 0.999 ? `,colorchannelmixer=aa=${f3(c.op)}` : '') + `[pi${i}]`);
      const xp=`round(${OW}/2+(${px})*${OW}-overlay_w/2)`, yp=`round(${OH}/2+(${py})*${OH}-overlay_h/2)`;
      parts.push(`[${top}][pi${i}]overlay=x='${xp}':y='${yp}':format=auto:enable='between(t,${f3(c.at)},${f3(c.at + c.d)})'[po${i}]`);
      top = 'po' + i;
    });
    parts.push(`[${top}]` + (subF ? subF + ',' : '') + scale + '[v]');
    const mix = [];
    if (anyA) { parts.push(`${ap.join('')}concat=n=${ap.length}:v=0:a=1[va]`); mix.push('[va]'); }
    overClips.filter(c => !c.mute && srcInfo.get(c.vi).hasA).forEach((c, i) => {
      const ms = Math.round(c.at * 1000);
      parts.push(`[${inNo(c.vi)}:a]atrim=start=${f3(c.s)}:end=${f3(c.e)},asetpts=PTS-STARTPTS,${AF}${afadeS(c, c.e - c.s)},adelay=${ms}|${ms}[ox${i}]`); mix.push(`[ox${i}]`);
    });
    usable.forEach((c, i) => {
      const src = c.src === 'video' ? '0:a' : c.idx + ':a', ms = Math.round(c.at * 1000);
      let volExpr=c.vol.toFixed(3);const vk=(Array.isArray(c.kf&&c.kf.vol)?c.kf.vol:[]).filter(k=>isFinite(+k.t)&&isFinite(+k.v)).sort((a,b)=>a.t-b.t);if(vk.length){volExpr=String(vk[vk.length-1].v);for(let j=vk.length-1;j>=0;j--){const a=vk[j];volExpr=j===0?`if(lt(t\,${f3(a.t)})\,${f3(a.v)}\,${volExpr})`:`if(lt(t\,${f3(vk[j].t)})\,${f3(vk[j-1].v)}+(${f3(vk[j].v-vk[j-1].v)})*(t-${f3(vk[j-1].t)})/${f3(Math.max(.001,vk[j].t-vk[j-1].t))}\,${volExpr})`;}}
      parts.push(`[${src}]atrim=start=${f3(c.s)}:end=${f3(c.e)},asetpts=PTS-STARTPTS,${AF}${c.fx ? ',' + AFX[c.fx] : ''},volume='${volExpr}'${c.fadeIn>0?`,afade=t=in:st=0:d=${f3(Math.min(c.fadeIn,c.e-c.s))}`:''}${c.fadeOut>0?`,afade=t=out:st=${f3(Math.max(0,c.e-c.s-c.fadeOut))}:d=${f3(Math.min(c.fadeOut,c.e-c.s))}`:''},adelay=${ms}|${ms}[x${i}]`); mix.push(`[x${i}]`);
    });
    let amap = [];
    if (mix.length === 1) { parts.push(`${mix[0]}atrim=duration=${f3(total)},asetpts=PTS-STARTPTS[ao]`); amap = ['-map', '[ao]']; }
    else if (mix.length > 1) {
      parts.push(`${mix.join('')}amix=inputs=${mix.length}:duration=longest:normalize=0,alimiter=limit=0.97,atrim=duration=${f3(total)},asetpts=PTS-STARTPTS[ao]`); amap = ['-map', '[ao]'];
    }
    cmd = [...base, ...inputs, ...(subIn > 0 ? ['-i', 'subs.srt'] : []), '-filter_complex', parts.join(';'), '-map', '[v]', ...amap,
      ...(subIn > 0 ? ['-map', subIn + ':0', '-c:s', mkv ? 'srt' : 'mov_text'] : []), ...enc, '-t', f3(total), out];
  }
  return cmd;
  };
  // Run ffmpeg once with a chosen encoder. Returns the exit code and the last error lines.
  const run = async g => {
    const label = g ? g.label + ' (graphics card)' : copyOnly ? 'a fast copy' : 'the processor';
    const p = j.proc = cp.spawn(ff, build(g), spawnOpts(d));
    let tail = [], t0 = 0;
    const onLine = l => {
      const m = l.match(/^out_time_(?:us|ms)=(\d+)/);
      if (m && dur && Date.now() - t0 > 300) { t0 = Date.now(); const v = Math.min(1, +m[1] / 1e6 / dur); emit({ status: `Saving the video with ${label}… ${Math.round(v * 100)}%`, value: v }); }
      else if (!/^[a-z_0-9]+=/.test(l)) tail = [...tail, l.trim()].slice(-4);
    };
    readline.createInterface({ input: p.stdout }).on('line', onLine);
    readline.createInterface({ input: p.stderr }).on('line', onLine);
    const code = await new Promise(res => p.on('close', res).on('error', () => res(-1)));
    return { code, tail };
  };
  let used = gpu, r = await run(gpu);
  if (r.code !== 0 && gpu && !j.cancel) {   // the graphics card refused this video (size, format, driver): do it again with the processor
    emit({ status: 'The graphics card could not save this video, trying the processor…', value: 0 });
    used = null; r = await run(null);
  }
  if (r.code !== 0) throw new Error(j.cancel ? 'Cancelled.' : r.tail.join(' ') || 'ffmpeg could not process this video.');
  fs.readdirSync(d).filter(f => /^(input|vsrc\d+|audio\d+|image\d+)\./.test(f)).forEach(f => fs.unlinkSync(path.join(d, f)));
  media.set(jid, path.join(d, out));
  let bytes = 0; try { bytes = fs.statSync(path.join(d, out)).size; } catch {}
  return { ok: true, id: jid, name: out, enc: used ? used.label : copyOnly ? 'copy' : 'CPU', codec: used ? 'H.264' : copyOnly ? '' : wantH265 ? 'H.265' : 'H.264', bytes };
}


// ---------------------------------------------------------------- online transcription (no model download)
// The audio piece (a WAV file) is sent to a hosted Whisper service. This runs here, not in the page, so the browser's cross-site rules
// never get in the way. The key is only passed through for this one request and is never saved by this helper.
const ONLINE = {
  groq: { url: 'https://api.groq.com/openai/v1/audio/', name: 'Groq' },
};
// Built-in keys: online-keys.json next to the app (shipped inside the installer), or keys.json in the app's data folder (per user, wins),
// or the GROQ_API_KEY environment variable. A key typed in the app overrides all of these.
function builtinKeys() {
  const out = { groq: process.env.GROQ_API_KEY || '' };
  for (const f of [path.join(__dirname, 'online-keys.json'), path.join(DATA || '', 'keys.json')]) {
    try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); for (const k of Object.keys(ONLINE)) if (typeof j[k] === 'string' && j[k].trim()) out[k] = j[k].trim(); } catch {}
  }
  return out;
}
async function onlineTranscribe(q, key, body) {
  const prov = ONLINE[q.provider];
  if (!prov) throw new Error('Unknown online service.');
  if (!key) key = builtinKeys()[q.provider] || '';
  if (!/^[A-Za-z0-9._\-]{8,300}$/.test(key || '')) throw new Error('No ' + prov.name + ' API key yet. Paste one in the box under Accuracy' + ' (or put it in online-keys.json).');
  if (!/^[\w.\-]{3,60}$/.test(q.model || '')) throw new Error('Unknown online model.');
  const translate = q.task === 'translate';
  const form = new FormData();
  form.append('file', new Blob([body], { type: 'audio/wav' }), 'audio.wav');
  form.append('model', q.model);
  form.append('response_format', 'verbose_json');
  form.append('temperature', '0');
  if (!translate && /^[a-z]{2,3}$/.test(q.language || '')) form.append('language', q.language);
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 240000);
  let r;
  try { r = await fetch(prov.url + (translate ? 'translations' : 'transcriptions'), { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'User-Agent': 'SayScript' }, body: form, signal: ctl.signal }); }
  catch (e) { throw new Error(ctl.signal.aborted ? prov.name + ' took too long to answer.' : 'Could not reach ' + prov.name + '. Check your internet connection.'); }
  finally { clearTimeout(timer); }
  const raw = await r.text();
  let j = null; try { j = JSON.parse(raw); } catch {}
  if (!r.ok) {
    const msg = (j && j.error && (j.error.message || j.error)) || raw.slice(0, 200) || 'error ' + r.status;
    throw new Error(prov.name + (r.status === 401 ? ': the API key was not accepted. ' : r.status === 429 ? ': too many requests or the free limit was reached. ' : ': ') + String(msg).slice(0, 300));
  }
  if (!j) throw new Error(prov.name + ' sent back something unreadable.');
  const segs = (j.segments || []).map(x => ({ start: +x.start || 0, end: +x.end || 0, text: String(x.text || '').trim() })).filter(x => x.text);
  if (!segs.length && j.text && String(j.text).trim()) segs.push({ start: 0, end: +j.duration || 0, text: String(j.text).trim() });
  return { segments: segs, language: j.language || '' };
}
function readBody(req, max) {
  return new Promise((ok, bad) => {
    const parts = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > max) { bad(new Error('Audio piece is too large.')); req.destroy(); } else parts.push(c); });
    req.on('end', () => ok(Buffer.concat(parts))).on('error', bad);
  });
}

// ---------------------------------------------------------------- server
function createServer({ dataDir, htmlPath }) {
  DATA = dataDir; HTML = htmlPath;
  fs.rmSync(path.join(DATA, 'downloads'), { recursive: true, force: true });
  fs.rmSync(path.join(DATA, 'jobs'), { recursive: true, force: true });
  fs.mkdirSync(DATA, { recursive: true });
  ytReady = ensureYtdlp().catch(e => console.log('yt-dlp not downloaded:', clean(e)));
  ensureLib();

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), q = Object.fromEntries(u.searchParams);
    const host = (req.headers.host || '').split(':')[0];
    const origin = req.headers.origin;
    const head = (code, type, len, extra = {}) => res.writeHead(code, { 'Content-Type': type, ...(len != null && { 'Content-Length': len }),
      'Cache-Control': 'no-store', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless', ...extra });
    const text = (code, t, type = 'text/plain; charset=utf-8') => { const b = Buffer.from(t); head(code, type, b.length); res.end(req.method === 'HEAD' ? undefined : b); };
    const file = p => {
      if (!p || !exists(p) || !fs.statSync(p).isFile()) return text(404, 'Not found');
      head(200, MIME[path.extname(p).toLowerCase()] || 'application/octet-stream', fs.statSync(p).size);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(p).pipe(res);
    };
    const emit = o => res.write(JSON.stringify(o) + '\n');
    const stream = async fn => { head(200, 'application/x-ndjson'); try { await fn(); } catch (e) { emit({ error: clean(e).slice(0, 600) }); } res.end(); };
    try {
      if (!['127.0.0.1', 'localhost'].includes(host) || (origin && !['127.0.0.1', 'localhost'].includes(new URL(origin).hostname))) return text(403, 'Forbidden');
      if (req.method === 'GET' || req.method === 'HEAD') {
        const p = u.pathname;
        if (p === '/' || p === '/SayScript.html') return file(HTML);
        if (p === '/api/ping') return text(200, 'SayScript');
        if (p === '/api/heartbeat') return text(200, 'ok');
        if (p === '/api/online-keys') { const k = builtinKeys(); return text(200, JSON.stringify({ groq: !!k.groq }), 'application/json'); }
        if (p === '/api/fonts') { const { fam, shown } = installedFonts(); return text(200, JSON.stringify({ fonts: [...shown.keys()].filter(n => fam.has(n)).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })) }), 'application/json'); }
        if (p === '/api/hw') return text(200, JSON.stringify({ cpu: (os.cpus()[0] || {}).model || '' }), 'application/json');
        if (p === '/api/gpuenc') { const g = await detectGpuEncoder(); return text(200, JSON.stringify(g ? { ok: true, name: g.name, label: g.label } : { ok: false, notes: gpuNotes }), 'application/json'); }
        if (p === '/api/tools') { await ytReady.catch(() => {}); return text(200, JSON.stringify({ ytdlp: exists(ytFile()), ffmpeg: ffmpegOk() }), 'application/json'); }
        if (p.startsWith('/api/media/')) return file(media.get(p.slice(11)));
        for (const pre of ['lib', 'models']) if (p.startsWith(`/${pre}/`)) {
          const root = path.resolve(DATA, pre), f = path.resolve(root, decodeURIComponent(p.slice(pre.length + 2)));
          return f.startsWith(root + path.sep) ? file(f) : text(403, 'Forbidden');
        }
        return text(404, 'Not found');
      }
      if (req.method !== 'POST' || req.headers['x-sayscript'] !== '1') return text(403, 'Forbidden');
      if (u.pathname === '/api/ensure') {
        if (!ALLOWED.has(q.model)) return text(400, 'Unknown model');
        return stream(async () => {
          const prev = locks.get(q.model) || Promise.resolve();
          const run = prev.catch(() => {}).then(async () => { await ensureLib(); await ensureModel(q.model, emit, q.f32 === '1'); });
          locks.set(q.model, run);
          try { await run; } catch (e) { if (exists(path.join(DATA, 'models', q.model, '.complete'))) emit({ ok: true }); else throw e; }
        });
      }
      if (u.pathname === '/api/online') {
        const out = await onlineTranscribe(q, String(req.headers['x-api-key'] || ''), await readBody(req, 40 * 1048576)).then(v => ({ code: 200, v }), e => ({ code: 200, v: { error: clean(e).slice(0, 600) } }));
        return text(out.code, JSON.stringify(out.v), 'application/json');
      }
      if (u.pathname === '/api/video') {
        if (!/^https?:\/\//i.test(q.url || '') || q.url.length > 2000) return text(400, 'Bad link');
        return stream(async () => emit(await downloadVideo(q.url, emit, q.kind, q.height)));
      }
      if (u.pathname === '/api/update-tool') return stream(async () => { emit({ status: 'Downloading the newest video downloader…' }); ytReady = ensureYtdlp(true); await ytReady; emit({ ok: true }); });
      if (u.pathname === '/api/job/new') {
        const id = crypto.randomBytes(6).toString('hex'), dir = path.join(DATA, 'jobs', id);
        fs.mkdirSync(dir, { recursive: true }); jobs.set(id, { dir, proc: null });
        return text(200, JSON.stringify({ id }), 'application/json');
      }
      const m = u.pathname.match(/^\/api\/job\/(\w+)\/(\w+)$/), j = m && jobs.get(m[1]);
      if (!j) return text(404, 'Not found');
      if (m[2] === 'video' || m[2] === 'vsrc' || m[2] === 'subs' || m[2] === 'audio' || m[2] === 'image' || m[2] === 'plan') {
        const ext = (q.ext || 'mp4').replace(/[^A-Za-z0-9]/g, '').slice(0, 5) || 'mp4';
        const dest = path.join(j.dir, m[2] === 'video' ? 'input.' + ext : m[2] === 'vsrc' ? 'vsrc' + (parseInt(q.n) || 0) + '.' + ext : m[2] === 'audio' ? 'audio' + (parseInt(q.n) || 0) + '.' + ext : m[2] === 'image' ? 'image' + (parseInt(q.n) || 0) + '.' + ext : m[2] === 'plan' ? 'plan.json' : ext === 'ass' ? 'subs.ass' : 'subs.srt');
        await new Promise((ok, bad) => { const w = fs.createWriteStream(dest); req.pipe(w); w.on('finish', ok).on('error', bad); req.on('error', bad); });
        return text(200, 'ok');
      }
      if (m[2] === 'cancel') { j.cancel = true; if (j.proc) j.proc.kill(); return text(200, 'ok'); }
      if (m[2] === 'run') return stream(async () => emit(await runJob(m[1], q, emit)));
      text(404, 'Not found');
    } catch (e) { if (!res.headersSent) text(500, clean(e)); else res.end(); }
  });
  return new Promise((ok, bad) => {
    let port = 8765;
    server.on('error', e => { if (e.code === 'EADDRINUSE' && port < 8790) server.listen(++port, '127.0.0.1'); else bad(e); });
    server.on('listening', () => ok({ server, port, url: `http://127.0.0.1:${port}/` }));
    server.listen(port, '127.0.0.1');
  });
}
module.exports = { createServer, _test: { installedFonts, detectGpuEncoder, setGpuEncoder: g => { gpuEncP = Promise.resolve(g); } } };

'use strict';
// Laptop Doctor — a local, dependency-free health dashboard for Windows.
// Start:  node server.js      (opens http://127.0.0.1:7777 in your browser)
// Listens on 127.0.0.1 only. Every API call needs the per-run token embedded in the page.

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const store = require('./lib/store'), mover = require('./lib/move'), photos = require('./lib/photos'), report = require('./lib/report'), alerts = require('./lib/alerts');

const PORT = Number(process.env.LD_PORT) || 7777;
const HOST = '127.0.0.1';
const ARGS = process.argv.slice(2);
const TOKEN = crypto.randomBytes(18).toString('hex');
const INSTANCE = crypto.randomBytes(6).toString('hex');
const HOME = os.homedir();
const LA = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const RA = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');
const TEMP = process.env.TEMP || os.tmpdir();
const SYSROOT = process.env.SystemRoot || 'C:\\Windows';
const SYSDRIVE = (process.env.SystemDrive || 'C:').toUpperCase();
const DAY = 864e5;
const PS_DIR = path.join(__dirname, 'ps');
const INDEX = path.join(__dirname, 'public', 'index.html');
// Serve the page that matches this running server, and notice when the files on disk are updated.
const INDEX_HTML = fs.readFileSync(INDEX, 'utf8');
const codeStamp = () => { let m = 0; for (const f of [__filename, INDEX, ...['ps', 'lib'].flatMap(d => fs.readdirSync(path.join(__dirname, d)).map(n => path.join(__dirname, d, n)))]) { try { m = Math.max(m, fs.statSync(f).mtimeMs); } catch {} } return m; };
const STARTED_STAMP = codeStamp();

const arr = v => (v == null ? [] : Array.isArray(v) ? v : [v]);
const lower = s => String(s || '').toLowerCase();
const fmtB = b => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; b = +b || 0; while (b >= 1024 && i < 4) { b /= 1024; i++; } return (i === 0 || b >= 100 ? b.toFixed(0) : b.toFixed(1)) + ' ' + u[i]; };
const daysAgo = ms => { if (!ms) return 'unknown'; const d = Math.floor((Date.now() - ms) / DAY); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; };

// ---------------------------------------------------------------- PowerShell bridge
function runPS(name, args = {}, timeout = 180000) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(PS_DIR, name + '.ps1')],
      { timeout, maxBuffer: 256 * 1024 * 1024, windowsHide: true, env: { ...process.env, LD_ARGS: JSON.stringify(args) } },
      (err, stdout, stderr) => {
        const lines = String(stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        const last = lines[lines.length - 1];
        if (!last) return reject(new Error(String(stderr || (err && err.message) || 'No output from PowerShell').trim().slice(0, 800)));
        try { resolve(JSON.parse(last)); } catch { reject(new Error('Unexpected PowerShell output: ' + last.slice(0, 300))); }
      });
  });
}

// Long path lists are sent in batches, because Windows limits the size of an environment variable.
async function runPaths(op, paths) {
  const total = { ok: true, errors: [], done: 0 }; let batch = [], len = 0;
  const flush = async () => { if (!batch.length) return; const r = await runPS('action', { op, paths: batch }, 900000); total.done += r.done || 0; if (r.ok === false) { total.ok = false; total.errors.push(...arr(r.errors)); } batch = []; len = 0; };
  for (const p of paths) { if (len + p.length > 9000) await flush(); batch.push(p); len += p.length + 4; }
  await flush(); return total;
}

function isRunning(image) {
  return new Promise(res => execFile('tasklist', ['/FI', `IMAGENAME eq ${image}`, '/NH', '/FO', 'CSV'], { windowsHide: true },
    (e, out) => res(!e && lower(out).includes(`"${lower(image)}"`))));
}

function startDetached(parts) {
  const q = s => `"${String(s).replace(/"/g, '')}"`;
  spawn('cmd.exe', ['/d', '/c', 'start', '""', ...parts.map(q)], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore', windowsHide: true }).unref();
}
function revealInExplorer(p, select = true) {
  const clean = String(p).replace(/"/g, '');
  spawn('explorer.exe', [select ? `/select,"${clean}"` : `"${clean}"`], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' }).unref();
}

// ---------------------------------------------------------------- File-system helpers
async function dirSize(root) {
  let size = 0, files = 0, newest = 0, st;
  try { st = await fsp.lstat(root); } catch { return { size: 0, files: 0, newest: 0 }; }
  if (st.isFile()) return { size: st.size, files: 1, newest: st.mtimeMs };
  if (!st.isDirectory()) return { size: 0, files: 0, newest: 0 };
  const queue = [root];
  while (queue.length) {
    const batch = queue.splice(0, 24);
    await Promise.all(batch.map(async dir => {
      let ents;
      try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
      const filesHere = [];
      for (const e of ents) {
        if (e.isSymbolicLink()) continue;            // also skips junctions → no loops
        const fp = path.join(dir, e.name);
        if (e.isDirectory()) queue.push(fp); else filesHere.push(fp);
      }
      for (let i = 0; i < filesHere.length; i += 128) {
        await Promise.all(filesHere.slice(i, i + 128).map(fp => fsp.lstat(fp).then(s => { size += s.size; files++; if (s.mtimeMs > newest) newest = s.mtimeMs; }, () => {})));
      }
    }));
  }
  return { size, files, newest };
}
const sizeOf = async p => (await dirSize(p)).size;
async function sizeOfAll(paths) { let t = 0; for (const p of paths) t += await sizeOf(p); return t; }
async function subdirs(p) {
  try { return (await fsp.readdir(p, { withFileTypes: true })).filter(e => e.isDirectory() && !e.isSymbolicLink()).map(e => e.name); }
  catch { return []; }
}
async function cleanPaths(paths, olderMs) {
  let removed = 0, skipped = 0;
  const cutoff = olderMs ? Date.now() - olderMs : Infinity;
  for (const root of paths) {
    let ents;
    try { ents = await fsp.readdir(root, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const fp = path.join(root, e.name);
      try {
        if (olderMs) { const st = await fsp.lstat(fp); if (st.mtimeMs > cutoff) { skipped++; continue; } }
        await fsp.rm(fp, { recursive: true, force: true, maxRetries: 1 });
        removed++;
      } catch { skipped++; }
    }
  }
  return { removed, skipped };
}
const versionKey = v => String(v).split(/[^\d]+/).filter(Boolean).map(n => n.padStart(6, '0')).join('.');

// Refuse to recycle anything that would break Windows or a whole profile.
function guardUserPath(p) {
  if (typeof p !== 'string' || !p) throw new Error('Bad path');
  const r = path.resolve(p);
  const low = lower(r).replace(/\\+$/, '');
  if (/^[a-z]:$/.test(low)) throw new Error('Refusing to remove a whole drive');
  const sys = lower(SYSROOT);
  const pf = [lower(process.env.ProgramFiles || 'C:\\Program Files'), lower(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)')];
  const exact = [sys, ...pf, lower(process.env.ProgramData || 'C:\\ProgramData'), lower(path.dirname(HOME)), lower(HOME), lower(LA), lower(RA), lower(path.dirname(LA)),
    ...['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music', 'OneDrive'].map(n => lower(path.join(HOME, n)))];
  if (exact.includes(low)) throw new Error('Refusing to remove a protected folder: ' + r);
  for (const b of [sys, ...pf]) if (low.startsWith(b + '\\')) throw new Error(`Files inside ${b} must be removed by uninstalling the app, not deleted.`);
  if (/\\(pagefile|hiberfil|swapfile)\.sys$/.test(low)) throw new Error('System file — not deletable');
  return r;
}

// ---------------------------------------------------------------- Live CPU / RAM
function cpuTimes() { let idle = 0, total = 0; for (const c of os.cpus()) { for (const k in c.times) total += c.times[k]; idle += c.times.idle; } return { idle, total }; }
let lastCpu = cpuTimes();
const liveHist = [];
setInterval(() => {
  const n = cpuTimes(); const dt = n.total - lastCpu.total;
  const cpu = dt > 0 ? 100 * (1 - (n.idle - lastCpu.idle) / dt) : 0; lastCpu = n;
  liveHist.push({ t: Date.now(), cpu: Math.round(cpu), mem: Math.round(100 * (1 - os.freemem() / os.totalmem())) });
  if (liveHist.length > 90) liveHist.shift();
}, 2000).unref();

// ---------------------------------------------------------------- Cache
const cache = { overview: null, ovAt: 0, procList: null, prevProc: null, startup: null, targets: new Map() };

async function getOverview(force) {
  if (!force && cache.overview && Date.now() - cache.ovAt < 30000) return cache.overview;
  const o = await runPS('overview');
  for (const k of ['disks', 'volumes', 'pagefile', 'memModules']) o[k] = arr(o[k]);
  o.uptimeSec = os.uptime();
  if (o.battery && cache.hw && cache.hw.battery) { o.battery.design = o.battery.design || cache.hw.battery.design; o.battery.full = o.battery.full || cache.hw.battery.full; }
  cache.overview = o; cache.ovAt = Date.now();
  return o;
}

async function getHardware(force) {
  if (!force && cache.hw && Date.now() - cache.hwAt < 60000) return cache.hw;
  const h = await runPS('hardware'); for (const k of ['ssd', 'gpu', 'zones']) h[k] = arr(h[k]);
  if (h.battery) h.battery.history = arr(h.battery.history);
  cache.hw = h; cache.hwAt = Date.now(); return h;
}

// ---------------------------------------------------------------- Processes
const SYSTEM = new Set(['system', 'idle', 'registry', 'smss', 'csrss', 'wininit', 'winlogon', 'services', 'lsass', 'lsaiso', 'svchost',
  'memory compression', 'secure system', 'fontdrvhost', 'dwm', 'msmpeng', 'nissrv', 'securityhealthservice', 'sgrmbroker', 'spoolsv',
  'wudfhost', 'conhost', 'sihost', 'ctfmon', 'explorer', 'taskhostw', 'runtimebroker', 'searchhost', 'searchindexer', 'startmenuexperiencehost',
  'textinputhost', 'shellexperiencehost', 'audiodg', 'wmiprvse', 'dllhost', 'smartscreen', 'powershell', 'pwsh', 'lockapp', 'widgets',
  'systemsettings', 'applicationframehost', 'mpdefendercoreservice', 'vmcompute', 'wlanext', 'dashost', 'unsecapp', 'mousocoreworker']);
const NOTES = [
  [/^chrome-headless-shell$/i, 'leftover', 'Invisible Chrome used by automation / video-render tools (Playwright, Puppeteer, Remotion). If no such job is running right now, these are leftovers.'],
  [/^ffmpeg$/i, 'ffmpeg', ''],
  [/^(java|javaw|openjdk platform binary)$/i, 'dev', 'Java — usually Gradle / Kotlin build daemons left by Android Studio. Safe to end when you are not building; they start again on the next build.'],
  [/^studio64$/i, 'app', 'Android Studio'],
  [/^(qemu-system-.*|emulator)$/i, 'dev', 'Android emulator — uses 2–4 GB. Close it when you are not testing.'],
  [/^chrome$/i, 'app', 'Google Chrome — every tab and extension is its own process. Close unused tabs or turn on Memory Saver.'],
  [/^msedge$/i, 'app', 'Microsoft Edge — may keep running in the background (Startup boost).'],
  [/^msedgewebview2$/i, 'app', 'Web view used inside other apps (Widgets, Teams, Office, Claude…).'],
  [/^claude$/i, 'app', 'Claude desktop app — ending it closes Claude.'],
  [/^memory compression$/i, 'system', 'Windows compressing RAM because memory is short. A large value means memory pressure.'],
  [/^msmpeng$/i, 'system', 'Microsoft Defender antivirus — keep. Folder exclusions (Speed tune-up) cut its load during builds.'],
  [/^(dell.*|supportassist.*)$/i, 'helper', 'Dell background helper — optional.'],
  [/^(ms-teams|teams)$/i, 'helper', 'Microsoft Teams'],
  [/^onedrive$/i, 'helper', 'OneDrive sync'],
  [/^mysqld$/i, 'dev', 'MySQL database server — set its service to Manual if you only need it sometimes.'],
  [/^node$/i, 'app', 'Node.js — one of these is Laptop Doctor itself.'],
  [/^(adobe.*|acrobat.*|armsvc|agsservice|ccxprocess|coresync|creative cloud.*)$/i, 'helper', 'Adobe background helper — optional.'],
  [/^svchost$/i, 'system', 'Windows service host — runs many small Windows services.'],
  [/^explorer$/i, 'system', 'Windows Explorer (taskbar, desktop, file windows).'],
  [/^(vmmem|vmmemwsl)$/i, 'dev', 'WSL / Docker virtual machine. Run "wsl --shutdown" to release this memory.'],
  [/^(docker desktop|com\.docker\.backend)$/i, 'dev', 'Docker Desktop'],
];
function describe(g) {
  let flag = null, note = '';
  for (const [re, f, t] of NOTES) if (re.test(g.name)) { flag = f; note = t; break; }
  if (flag === 'ffmpeg') {
    if (g.cpuPct == null) { flag = 'dev'; note = 'Video encoder (measuring activity…)'; }
    else if (g.cpuPct >= 2) { flag = 'busy'; note = 'Video encoder — working right now, let it finish.'; }
    else { flag = 'leftover'; note = 'Video encoder sitting idle — the job probably finished or got stuck.'; }
  }
  const isSystem = SYSTEM.has(lower(g.name));
  if (!flag && isSystem) { flag = 'system'; note = 'Part of Windows'; }
  if (!flag && g.ws > 1024 ** 3) flag = 'heavy';
  return { flag, note, protected: isSystem };
}
async function getProcesses() {
  const list = arr((await runPS('processes')).items);
  const now = Date.now(), threads = os.cpus().length;
  const prev = cache.prevProc, dt = prev ? (now - prev.t) / 1000 : 0;
  const map = new Map();
  for (const p of list) {
    map.set(p.id, p.cpu);
    p.cpuPct = prev && prev.map.has(p.id) && dt > 0 ? Math.max(0, Math.round(((p.cpu - prev.map.get(p.id)) / dt / threads) * 1000) / 10) : null;
    p.self = p.id === process.pid;
  }
  cache.prevProc = { t: now, map };
  cache.procList = list;
  const groups = {};
  for (const p of list) {
    const g = groups[p.name] || (groups[p.name] = { name: p.name, count: 0, ws: 0, priv: 0, cpuPct: null, procs: [], path: null });
    g.count++; g.ws += p.ws; g.priv += p.priv; g.procs.push(p);
    if (p.cpuPct != null) g.cpuPct = Math.round(((g.cpuPct || 0) + p.cpuPct) * 10) / 10;
    if (!g.path && p.path) g.path = p.path;
  }
  const out = Object.values(groups).map(g => { g.procs.sort((a, b) => b.ws - a.ws); return Object.assign(g, describe(g)); }).sort((a, b) => b.ws - a.ws);
  return { groups: out, sampledAt: now, hasCpu: !!prev, total: os.totalmem(), free: os.freemem() };
}

// ---------------------------------------------------------------- Startup & services
const STARTUP_RULES = [
  [/securityhealth/i, 'keep', 'Windows Security tray icon — keep.'],
  [/rtkaud|realtek|waves|maxxaudio|nahimic/i, 'keep', 'Audio driver helper — keep for sound controls.'],
  [/igfx|intel.*graphic|nvidia|nvbackend|radeon/i, 'keep', 'Graphics driver helper.'],
  [/synaptics|elantech|touchpad/i, 'keep', 'Touchpad driver helper.'],
  [/onedrive/i, 'keep', 'OneDrive sync — keep if you rely on it.'],
  [/googledrivefs|drivefs|google drive/i, 'review', 'Google Drive sync — keep if you use it.'],
  [/edgeautolaunch|msedge.*no-startup-window/i, 'disable', 'Pre-loads Edge at sign-in even if you never open it.'],
  [/teams/i, 'disable', 'Opens Teams on every boot. Start it when you need it.'],
  [/mysql ?notifier/i, 'disable', 'MySQL tray notifier — MySQL works without it.'],
  [/jetbrains toolbox|toolbox/i, 'disable', 'Only needed when updating JetBrains IDEs — open it manually.'],
  [/adobe|ccxprocess|creative cloud/i, 'disable', 'Adobe updater / helper — not needed at startup.'],
  [/spotify|discord|steam|epicgames|skype|zoom|whatsapp|telegram|itunes|cortana|ccleaner|torrent|opera|brave/i, 'disable', 'Consumer app that opens itself — start it when you need it.'],
];
function startupAdvice(i) {
  const s = `${i.name} ${i.command}`;
  for (const [re, advice, note] of STARTUP_RULES) if (re.test(s)) return { advice, note };
  return { advice: 'review', note: 'Not in Laptop Doctor’s list — keep it unless you recognise it as unnecessary.' };
}
function serviceAdvice(s) {
  const t = `${s.name} ${s.display} ${s.path}`;
  if (/supportassist|techhub|dell data vault|ddvdatacollector|ddvcollectionsvc|dell client management|delloptimizer|dell digital delivery|dell update/i.test(t))
    return { advice: 'manual', note: 'Dell helper/telemetry service — optional. Manual = it starts only when a Dell app needs it.' };
  if (/telemetry|nvtelemetry/i.test(t)) return { advice: 'manual', note: 'Usage-data collection — not needed for the hardware to work.' };
  if (/adobe|agsservice|armsvc/i.test(t)) return { advice: 'manual', note: 'Adobe updater / licensing helper — optional.' };
  if (/mysql|postgres|mongodb|mssql|sql server|redis/i.test(t))
    return { advice: 'manual', note: 'Development database — runs all day and holds RAM. Set to Manual and start it (services.msc) when you work on a project.' };
  if (/update|updater/i.test(t)) return { advice: 'keep', note: 'Updater — runs briefly. Leave it.' };
  if (/intel|realtek|nvidia|waves|synaptics|elan|amd|killer|rivet|thunderbolt|bluetooth|audio|power/i.test(t)) return { advice: 'keep', note: 'Hardware / driver service — keep.' };
  return { advice: 'review', note: 'Third-party service.' };
}
async function getStartup() {
  const r = await runPS('startup');
  const items = arr(r.items).map(i => Object.assign(i, startupAdvice(i)));
  const services = arr(r.services).map(s => Object.assign(s, serviceAdvice(s)));
  cache.startup = { items, services, admin: !!r.admin };
  return cache.startup;
}

// ---------------------------------------------------------------- Storage targets
function sdkRoots() {
  const c = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, path.join(LA, 'Android', 'Sdk'), 'D:\\AndroidSDK', 'C:\\Android\\Sdk'].filter(Boolean).map(p => path.resolve(p));
  const seen = new Set();
  return c.filter(p => { const k = lower(p); if (seen.has(k) || !fs.existsSync(p)) return false; seen.add(k); return true; });
}
async function listAvds() {
  const dir = process.env.ANDROID_AVD_HOME || path.join(HOME, '.android', 'avd');
  const out = [];
  for (const n of await subdirs(dir)) {
    if (!n.endsWith('.avd')) continue;
    const p = path.join(dir, n);
    let sysdir = '';
    try { const m = (await fsp.readFile(path.join(p, 'config.ini'), 'utf8')).match(/^image\.sysdir\.1\s*=\s*(.+)$/m); if (m) sysdir = lower(m[1].trim().replace(/\//g, '\\').replace(/\\+$/, '')); } catch {}
    let used = 0;
    for (const f of ['userdata-qemu.img', 'userdata-qemu.img.qcow2', 'snapshots']) { const st = await fsp.stat(path.join(p, f)).catch(() => null); if (st) used = Math.max(used, st.mtimeMs); }
    if (!used) { const st = await fsp.stat(p).catch(() => null); used = st ? st.mtimeMs : 0; }
    out.push({ name: n.replace(/\.avd$/, ''), path: p, sysdir, lastUsed: used, size: await sizeOf(p), snapshots: await sizeOf(path.join(p, 'snapshots')) });
  }
  return out;
}
async function avdItems() {
  return (await listAvds()).map(a => ({
    name: a.name, path: a.path, size: a.size, snapshots: a.snapshots, reclaim: a.snapshots,
    old: Date.now() - a.lastUsed > 90 * DAY,
    note: `Last used ${daysAgo(a.lastUsed)} · quick-boot snapshots ${fmtB(a.snapshots)}`,
    actions: a.snapshots > 50 * 2 ** 20 ? ['snapshots', 'open'] : ['open'],
  }));
}
async function sysImageItems() {
  const used = new Set((await listAvds()).map(a => a.sysdir));
  const out = [];
  for (const sdk of sdkRoots()) {
    const base = path.join(sdk, 'system-images');
    for (const api of await subdirs(base)) for (const tag of await subdirs(path.join(base, api))) for (const abi of await subdirs(path.join(base, api, tag))) {
      const p = path.join(base, api, tag, abi);
      const isUsed = used.has(lower(['system-images', api, tag, abi].join('\\')));
      const size = await sizeOf(p);
      out.push({ name: `${api} · ${tag} · ${abi}`, path: p, size, reclaim: isUsed ? 0 : size, old: !isUsed,
        note: isUsed ? 'Used by one of your emulators — keep' : 'No emulator uses this — SDK Manager can re-download it', actions: isUsed ? ['open'] : ['delete', 'open'] });
    }
  }
  return out;
}
async function ideVersionItems() {
  const parents = [[path.join(LA, 'Google'), 'Local'], [path.join(RA, 'Google'), 'Roaming'], [path.join(LA, 'JetBrains'), 'Local'], [path.join(RA, 'JetBrains'), 'Roaming']];
  const found = [];
  for (const [par, where] of parents) for (const n of await subdirs(par)) {
    const m = n.match(/^([A-Za-z]+?)(\d{4}\.\d+(?:\.\d+)?)$/);
    if (m) found.push({ product: m[1], version: m[2], name: `${n}  (${where})`, path: path.join(par, n) });
  }
  const newest = {};
  for (const f of found) if (!newest[f.product] || versionKey(f.version) > versionKey(newest[f.product])) newest[f.product] = f.version;
  for (const f of found) {
    f.size = await sizeOf(f.path);
    f.old = f.version !== newest[f.product];
    f.reclaim = f.old ? f.size : 0;
    f.note = f.old ? `Left over from an older ${f.product} (you now have ${newest[f.product]})` : 'Current version — keep';
    f.actions = f.old ? ['delete', 'open'] : ['open'];
  }
  return found;
}
async function gradleDistItems() {
  const base = path.join(HOME, '.gradle', 'wrapper', 'dists');
  const items = [];
  for (const n of await subdirs(base)) { const m = n.match(/^gradle-(.+?)-(bin|all)$/); const p = path.join(base, n); items.push({ name: n, path: p, version: m ? m[1] : n, size: await sizeOf(p) }); }
  items.sort((a, b) => (versionKey(b.version) > versionKey(a.version) ? 1 : -1));
  items.forEach((it, i) => {
    it.old = i >= 2; it.reclaim = it.old ? it.size : 0;
    it.note = it.old ? 'Older Gradle — downloaded again automatically if a project still needs it' : 'Recent version — keep';
    it.actions = it.old ? ['delete', 'open'] : ['open'];
  });
  return items;
}
async function browserCachePaths(userData) {
  const out = [];
  for (const prof of await subdirs(userData)) {
    if (!/^(Default|Profile \d+|Guest Profile|System Profile)$/.test(prof)) continue;
    for (const c of ['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache']) out.push(path.join(userData, prof, c));
  }
  for (const c of ['ShaderCache', 'GrShaderCache', 'GraphiteDawnCache', 'component_crx_cache']) out.push(path.join(userData, c));
  return out;
}

let TARGETS = null;
function targets() {
  if (TARGETS) return TARGETS;
  const vols = () => (cache.overview && cache.overview.volumes.length ? cache.overview.volumes.map(v => v.letter) : ['C']);
  const chromeUD = path.join(LA, 'Google', 'Chrome', 'User Data');
  const edgeUD = path.join(LA, 'Microsoft', 'Edge', 'User Data');
  TARGETS = [
    { id: 'temp', group: 'System junk', name: 'Your temporary files', cat: 'safe', paths: () => [TEMP],
      why: 'Leftovers from installers, updates and apps. Anything touched in the last 24 hours is kept and files in use are skipped.', action: { type: 'clean', label: 'Clean', olderMs: DAY } },
    { id: 'wintemp', group: 'System junk', name: 'Windows temp folder', cat: 'safe', admin: true, paths: () => [path.join(SYSROOT, 'Temp')],
      why: 'Temporary files left by Windows and installers (needs admin to see/clean). Files from the last 24 hours are kept.', action: { type: 'clean', label: 'Clean', olderMs: DAY } },
    { id: 'recycle', group: 'System junk', name: 'Recycle Bin', cat: 'safe', paths: () => vols().map(l => `${l}:\\$Recycle.Bin`),
      why: 'Files you already deleted, on every drive. Emptying it is permanent.', action: { type: 'emptyRecycle', label: 'Empty' } },
    { id: 'crash', group: 'System junk', name: 'Crash dumps & error reports', cat: 'safe',
      paths: () => [path.join(LA, 'CrashDumps'), path.join(LA, 'Microsoft', 'Windows', 'WER', 'ReportArchive'), path.join(LA, 'Microsoft', 'Windows', 'WER', 'ReportQueue')],
      why: 'Memory dumps and reports written when apps crash. Only useful for debugging those crashes.', action: { type: 'clean', label: 'Clean', olderMs: 0 } },
    { id: 'wu', group: 'System junk', name: 'Windows Update leftovers', cat: 'safe', paths: () => [path.join(SYSROOT, 'SoftwareDistribution', 'Download'), SYSDRIVE + '\\Windows.old'],
      why: 'Already-installed update packages (and Windows.old after an upgrade). Windows Storage Sense removes these the safe way.', action: { type: 'open', label: 'Open Storage Sense', target: 'storagesense' } },
    { id: 'chrome', group: 'Browsers', name: 'Chrome cache', cat: 'safe', paths: () => browserCachePaths(chromeUD),
      why: 'Cached pages, images and compiled scripts. Logins, history, passwords and bookmarks are NOT touched. Chrome must be closed.', action: { type: 'clean', label: 'Clean', olderMs: 0, closed: ['chrome.exe'] } },
    { id: 'edge', group: 'Browsers', name: 'Edge cache', cat: 'safe', paths: () => browserCachePaths(edgeUD),
      why: 'Same as above for Microsoft Edge. Edge must be fully closed (it can hide in the background with “Startup boost”).', action: { type: 'clean', label: 'Clean', olderMs: 0, closed: ['msedge.exe'] } },
    { id: 'gradle', group: 'Developer caches', name: 'Gradle build caches', cat: 'rebuild', paths: () => [path.join(HOME, '.gradle', 'caches'), path.join(HOME, '.gradle', 'daemon')],
      why: 'Downloaded libraries and build outputs for Android projects. Gradle rebuilds them automatically — your next build is just slower. Close Android Studio first.',
      action: { type: 'clean', label: 'Clean', olderMs: 0, closed: ['studio64.exe'] } },
    { id: 'pkgcache', group: 'Developer caches', name: 'npm / pip / yarn / NuGet caches', cat: 'rebuild',
      paths: () => [path.join(LA, 'npm-cache'), path.join(LA, 'pip', 'cache'), path.join(LA, 'Yarn', 'Cache'), path.join(HOME, '.nuget', 'packages')],
      why: 'Package download caches. Re-downloaded when a project needs them.', action: { type: 'clean', label: 'Clean', olderMs: 0 } },
    { id: 'avd', group: 'Developer caches', name: 'Android emulators', cat: 'review', items: avdItems,
      why: 'Each emulator keeps a virtual disk plus quick-boot snapshots. Clear snapshots here (the emulator just cold-boots next time). Delete whole emulators you no longer use in Android Studio → Device Manager.' },
    { id: 'sysimg', group: 'Developer caches', name: 'Android SDK system images', cat: 'review', items: sysImageItems,
      why: 'Emulator operating-system images. Ones that none of your emulators use can go — SDK Manager can re-download them.' },
    { id: 'ide', group: 'Developer caches', name: 'Android Studio / JetBrains data folders', cat: 'review', items: ideVersionItems,
      why: 'Settings, caches and indexes per IDE version. Folders from versions you have since upgraded from are leftovers.' },
    { id: 'gradledists', group: 'Developer caches', name: 'Gradle versions', cat: 'review', items: gradleDistItems,
      why: 'Every project can download its own Gradle version and old ones pile up. The two newest are kept.' },
    { id: 'playwright', group: 'Developer caches', name: 'Playwright / automation browsers', cat: 'info', paths: () => [path.join(LA, 'ms-playwright')], revealPath: path.join(LA, 'ms-playwright'),
      why: 'Browsers downloaded by automation tools. Needed by those tools; old versions can be removed with “npx playwright uninstall”.', action: { type: 'reveal', label: 'Open folder' } },
    { id: 'downloads', group: 'Your files', name: 'Downloads folder', cat: 'review', paths: () => [path.join(HOME, 'Downloads')], scanPath: path.join(HOME, 'Downloads'),
      why: 'Old installers, zips and videos you already used. Review the biggest ones in Disk explorer (they go to the Recycle Bin).', action: { type: 'scan', label: 'Review files' } },
    { id: 'hiber', group: 'Your files', name: 'Hibernation file (hiberfil.sys)', cat: 'review', admin: true,
      measure: async () => { const o = await getOverview(); return { size: o.hiberfil || 0, reclaim: o.hiberfil || 0 }; },
      why: 'Disk space reserved so the laptop can hibernate. Turning hibernation off frees it but also disables Fast Startup. Sleep keeps working.', action: { type: 'hibernateOff', label: 'Turn off hibernation' } },
  ];
  return TARGETS;
}
const publicTarget = t => ({ id: t.id, group: t.group, name: t.name, cat: t.cat, why: t.why, admin: !!t.admin, action: t.action || null, hasItems: !!t.items, scanPath: t.scanPath || null, revealPath: t.revealPath || null });
async function measureTarget(t) {
  let r;
  if (t.measure) r = await t.measure();
  else if (t.items) {
    const items = await t.items();
    r = { size: items.reduce((s, i) => s + i.size, 0), reclaim: items.reduce((s, i) => s + (i.reclaim || 0), 0), items };
  } else {
    const size = await sizeOfAll(await t.paths());
    r = { size, reclaim: t.cat === 'info' || t.id === 'downloads' ? 0 : size };
  }
  r.at = Date.now();
  cache.targets.set(t.id, r);
  return r;
}

// ---------------------------------------------------------------- Installed apps & leftovers
const PF = process.env.ProgramFiles || 'C:\\Program Files';
const PF86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
const PD = process.env.ProgramData || 'C:\\ProgramData';
const norm = s => lower(s).replace(/[^a-z0-9]/g, '');

async function exeNames(dir) {
  const out = [];
  const scan = async (d, depth) => {
    let ents; try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (out.length > 300) return;
      if (e.isFile() && /\.exe$/i.test(e.name)) out.push(e.name.toUpperCase());
      else if (e.isDirectory() && depth < 1) await scan(path.join(d, e.name), depth + 1);
    }
  };
  await scan(dir, 0);
  return out;
}
const isRootish = p => { const l = lower(path.resolve(p)).replace(/\\+$/, ''); return /^[a-z]:$/.test(l) || [PF, PF86, PD, HOME, LA, RA].map(x => lower(x)).includes(l); };

async function getApps() {
  const r = await runPS('apps', {}, 240000);
  const pf = new Map();
  for (const p of arr(r.prefetch)) { const k = p.exe.toUpperCase(), t = Date.parse(p.t); if (!pf.has(k) || pf.get(k) < t) pf.set(k, t); }
  const seen = new Set(), list = [];
  for (const a of arr(r.apps)) {
    const k = lower(a.name + '|' + a.version);
    if (seen.has(k)) continue; seen.add(k);
    a.id = crypto.createHash('sha1').update(a.key).digest('hex').slice(0, 12);
    a.location = String(a.location || '').replace(/^"|"$/g, '').trim();
    a.size = (a.estKB || 0) * 1024;
    if (!a.size && a.location && !isRootish(a.location) && fs.existsSync(a.location)) a.size = await sizeOf(a.location);
    a.lastUsed = null; a.usageKnown = !!r.admin;
    if (r.admin) {
      const exes = new Set();
      const icon = String(a.icon || '').replace(/,[-\d]+$/, '').replace(/"/g, '');
      if (/\.exe$/i.test(icon)) exes.add(path.basename(icon).toUpperCase());
      if (a.location && !isRootish(a.location)) for (const e of await exeNames(a.location)) exes.add(e);
      exes.delete('UNINSTALL.EXE'); exes.delete('UNINS000.EXE');
      for (const e of exes) { const t = pf.get(e); if (t && (!a.lastUsed || t > a.lastUsed)) a.lastUsed = t; }
    }
    a.canUninstall = !!a.uninstall;
    list.push(a);
  }
  list.sort((a, b) => b.size - a.size);
  const wsl = [];
  for (const d of arr(r.wsl)) {
    const base = String(d.base || '').replace(/^\\\\\?\\/, '');
    let size = 0; try { size = (await fsp.stat(path.join(base, 'ext4.vhdx'))).size; } catch { size = base ? await sizeOf(base) : 0; }
    wsl.push({ name: d.name, base, size });
  }
  cache.apps = { apps: list, wsl, admin: !!r.admin, at: Date.now() };
  return cache.apps;
}

// Folders that belong to Windows, dev tools Laptop Doctor already handles, or apps that don't register an uninstaller.
const LEFT_EXCLUDE = new Set(['microsoft', 'windows', 'packages', 'temp', 'programs', 'comms', 'connecteddevicesplatform', 'd3dscache', 'crashdumps',
  'google', 'mozilla', 'npm', 'npmcache', 'pip', 'nuget', 'yarn', 'jetbrains', 'android', 'gradle', 'claude', 'claudedata', 'claudecode', 'anthropicclaude', 'anthropic',
  'wsl', 'lxss', 'intel', 'nvidia', 'nvidiacorporation', 'realtek', 'commonfiles', 'windowsapps', 'packagecache', 'windowsdefender', 'windowsdefenderadvancedthreatprotection',
  'windowsmail', 'windowsmediaplayer', 'windowsnt', 'windowsphotoviewer', 'windowsportabledevices', 'windowssecurity', 'windowssidebar', 'windowspowershell',
  'internetexplorer', 'modifiablewindowsapps', 'referenceassemblies', 'msbuild', 'uninstallinformation', 'dotnet', 'iis', 'iisexpress', 'usoshared', 'usoprivate',
  'ssh', 'softwaredistribution', 'history', 'virtualstore', 'placeholdertilelogofolder', 'peerdistrepub', 'msplaywright', 'node', 'nodejs', 'python', 'git',
  'powershell', 'openssh', 'applicationdata', 'microsoftedge', 'edge', 'onedrive', 'whatsapp', 'squirreltemp', 'fontcache', 'iconcache', 'cache', 'caches', 'logs',
  'crashpad', 'sentry', 'electron', 'java', 'oracle', 'chocolatey', 'scoop', 'vlc', 'windowskits', 'microsoftsdks', 'microsoftvisualstudio', 'microsoftsqlserver',
  'packagedprograms', 'ccleaner', 'regid199106commicrosoft', 'ssl', 'desktopini', 'identities', 'deviceinventory', 'sustainability', 'vmware', 'docker',
  'adobe', 'codexsandbox', 'openai', 'cowork', 'coworkvm', 'claudevm', 'tencent', 'pythonsoftwarefoundation', 'githubdesktop', 'github', 'uv']);
const KNOWN_APPS = [
  { app: 'Docker Desktop', re: /docker/i, paths: () => [path.join(HOME, '.docker'), path.join(LA, 'Docker'), path.join(RA, 'Docker'), path.join(RA, 'Docker Desktop'), path.join(PD, 'Docker'), path.join(PD, 'DockerDesktop'), path.join(PF, 'Docker')] },
  { app: 'VirtualBox', re: /virtualbox/i, paths: () => [path.join(HOME, 'VirtualBox VMs'), path.join(HOME, '.VirtualBox'), path.join(PF, 'Oracle', 'VirtualBox')] },
  { app: 'Visual Studio Code', re: /visual studio code/i, paths: () => [path.join(RA, 'Code'), path.join(HOME, '.vscode')] },
  { app: 'Genymotion', re: /genymotion/i, paths: () => [path.join(LA, 'Genymobile'), path.join(HOME, '.Genymobile')] },
  { app: 'Zoom', re: /zoom/i, paths: () => [path.join(RA, 'Zoom')] },
  { app: 'Discord', re: /discord/i, paths: () => [path.join(LA, 'Discord'), path.join(RA, 'discord')] },
  { app: 'Spotify', re: /spotify/i, paths: () => [path.join(RA, 'Spotify'), path.join(LA, 'Spotify')] },
  { app: 'Slack', re: /slack/i, paths: () => [path.join(LA, 'slack'), path.join(RA, 'Slack')] },
  { app: 'Postman', re: /postman/i, paths: () => [path.join(LA, 'Postman'), path.join(RA, 'Postman')] },
  { app: 'Skype', re: /skype/i, paths: () => [path.join(RA, 'Skype')] },
];
// Caches inside vendor folders: safe to delete even if the app is still installed.
const CACHE_RULES = [
  { app: 'Adobe', name: 'Adobe Bridge thumbnail cache', path: () => path.join(RA, 'Adobe', 'Bridge', 'Cache') },
  { app: 'Adobe', name: 'Adobe media cache (Premiere / After Effects / Media Encoder)', path: () => path.join(RA, 'Adobe', 'Common', 'Media Cache Files') },
  { app: 'Adobe', name: 'Adobe media cache index', path: () => path.join(RA, 'Adobe', 'Common', 'Media Cache') },
  { app: 'Adobe', name: 'Adobe Creative Cloud downloads cache', path: () => path.join(LA, 'Adobe', 'AAMUpdater') },
];
// Vendor folders whose sub-folders are per-product (checked one level deeper).
const VENDOR_DIRS = [
  { vendor: 'Adobe', dir: () => path.join(RA, 'Adobe'), keep: ['common', 'oobe', 'ccxwelcome', 'cep', 'creativecloudlibraries', 'logs', 'sl', 'ccxprocess', 'adobegcclient', 'adobesynckit', 'linguistics', 'headlights', 'crlogs'] },
  { vendor: 'Adobe', dir: () => path.join(LA, 'Adobe'), keep: ['oobe', 'ccxwelcome', 'creativecloudlibraries', 'logs', 'aamupdater', 'acrobat', 'adobegcclient', 'ccxprocess'] },
];

const appBaseName = n => String(n).replace(/\(.*?\)/g, '').replace(/\s+v?\d[\d.]*\s*$/i, '').replace(/\s+-\s+[a-z]{2}-[a-z]{2}$/i, '');
function installedHay(apps) { return apps.map(a => ({ n: norm(appBaseName(a.name)), h: [a.name, a.publisher, a.location, a.icon].map(norm).join('|') })); }
function matchesInstalled(name, hay) {
  const f = norm(name.replace(/\s*\d{4}$/, '')); // "Adobe Photoshop 2021" -> "adobephotoshop"
  if (f.length < 3) return true;
  for (const a of hay) { if (a.h.includes(f)) return true; if (a.n.length >= 5 && f.includes(a.n)) return true; }
  return false;
}
function inUseByProcess(p) { const l = lower(p) + '\\'; return (cache.procList || []).some(x => x.path && lower(x.path).startsWith(l)); }

async function findLeftovers() {
  const A = cache.apps || await getApps();
  if (!cache.procList) await getProcesses().catch(() => {});
  const hay = installedHay(A.apps);
  const out = [];
  const add = async (app, p, kind, note, minSize = 1) => {
    if (!fs.existsSync(p) || out.some(o => lower(o.path) === lower(p))) return;
    if (inUseByProcess(p)) return;
    const d = await dirSize(p);
    if (d.size < minSize) return;
    const recent = d.newest && Date.now() - d.newest < 30 * DAY;
    out.push({ app, path: p, size: d.size, newest: d.newest, kind, note: note + (recent && kind !== 'cache' ? ' Something wrote here in the last 30 days — make sure you really don’t use it.' : ''),
      admin: [PF, PF86, PD].some(r => lower(p).startsWith(lower(r) + '\\')) });
  };
  // 1. Caches (safe even if the app is installed)
  for (const c of CACHE_RULES) await add(c.app, c.path(), 'cache', `${c.name}. Rebuilt automatically if the app is used again.`, 20 * 2 ** 20);
  // 2. Known apps that are no longer installed
  for (const k of KNOWN_APPS) {
    if (A.apps.some(a => k.re.test(a.name))) continue;
    for (const p of k.paths()) await add(k.app, p, 'leftover', `${k.app} is not installed any more — this is what it left behind.`);
  }
  // 3. Per-product folders inside vendor folders (e.g. AppData\Roaming\Adobe\Bridge)
  for (const v of VENDOR_DIRS) {
    const dir = v.dir();
    for (const n of await subdirs(dir)) {
      if (v.keep.includes(norm(n)) || matchesInstalled(n, hay)) continue;
      await add(v.vendor, path.join(dir, n), 'leftover', `${v.vendor} “${n}” is not installed — settings/cache it left behind.`, 30 * 2 ** 20);
    }
  }
  // 4. Big top-level folders that no installed app claims
  for (const par of [LA, RA, PD, PF, PF86]) {
    for (const n of await subdirs(par)) {
      if (LEFT_EXCLUDE.has(norm(n)) || n.startsWith('.')) continue;
      if (/[-_ ]updater$/i.test(n)) {
        const owner = n.replace(/[-_ ]updater$/i, '');
        const installed = matchesInstalled(owner, hay);
        await add(owner, path.join(par, n), installed ? 'cache' : 'leftover',
          installed ? `Downloaded update installers for ${owner}. Safe to delete — the app downloads them again when it updates.` : `Update downloads for ${owner}, which is no longer installed.`, 20 * 2 ** 20);
        continue;
      }
      if (matchesInstalled(n, hay)) continue;
      await add(n, path.join(par, n), 'orphan', 'No installed app matches this folder. It may be left over from an uninstalled app — or belong to a portable/Store app. Check before removing.', 200 * 2 ** 20);
    }
  }
  // drop entries nested inside another entry
  const res = out.filter(o => !out.some(x => x !== o && lower(o.path).startsWith(lower(x.path) + '\\')));
  res.sort((a, b) => b.size - a.size);
  cache.leftovers = res;
  return { leftovers: res, admin: A.admin };
}

// ---------------------------------------------------------------- Updates: apps (winget), drivers, firmware, end-of-life
const REPO_URL = 'https://github.com/abdulwaheed18/laptop-doctor';
cache.allowedUrls = new Set([`${REPO_URL}/issues/new?template=suggestion.yml`, `${REPO_URL}/issues/new?template=bug.yml`]);
const allowUrl = u => { if (/^https:\/\/[^\s"'<>]+$/i.test(u || '')) cache.allowedUrls.add(u); return u; };
function runCmd(file, args, timeout = 240000) {
  return new Promise(res => execFile(file, args, { timeout, windowsHide: true, maxBuffer: 32 << 20 },
    (e, out, err) => res({ code: e ? (e.code ?? 1) : 0, out: String(out || ''), err: String(err || '') })));
}
const cmpVer = (a, b) => { const x = String(a).split(/[^\d]+/).filter(Boolean).map(Number), y = String(b).split(/[^\d]+/).filter(Boolean).map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return Math.sign(d); } return 0; };
const WINGET_ID = /^[A-Za-z0-9][A-Za-z0-9.+_-]*$/;

const SECURITY_APPS = [/java|jre|jdk/i, /putty/i, /^git$/i, /tortoisegit/i, /mobaxterm|winscp|filezilla/i, /openssh/i, /7-zip|winrar/i, /chrome|firefox|brave|opera/i,
  /zoom|teams|skype/i, /vlc/i, /notepad\+\+/i, /python/i, /node\.?js/i, /ffmpeg/i, /powershell/i, /subsystem for linux/i, /visual c\+\+/i, /mysql/i, /acrobat|reader/i, /outlook|office/i];
async function wingetUpgrades() {
  const r = await runCmd('winget.exe', ['upgrade', '--include-unknown', '--source', 'winget', '--disable-interactivity']);
  const lines = r.out.split(/\n/).map(l => l.replace(/\r$/, '').replace(/^.*\r/, ''));
  const items = []; let cols = null;
  for (const l of lines) {
    if (/\bId\b/.test(l) && /\bVersion\b/.test(l) && /\bAvailable\b/.test(l)) { cols = ['Name', 'Id', 'Version', 'Available', 'Source'].map(c => l.indexOf(c)); continue; }
    if (!cols || /^-{5,}/.test(l.trim()) || !l.trim() || l.length < cols[3]) { if (!l.trim()) cols = cols; continue; }
    if (/upgrades? available|cannot be determined|require explicit targeting/i.test(l)) continue;
    const name = l.slice(0, cols[1]).trim(), id = l.slice(cols[1], cols[2]).trim(), version = l.slice(cols[2], cols[3]).trim();
    const available = l.slice(cols[3], cols[4] > 0 ? cols[4] : undefined).trim(), source = cols[4] > 0 ? l.slice(cols[4]).trim() : '';
    if (!WINGET_ID.test(id) || !available) continue;
    const security = SECURITY_APPS.some(re => re.test(name));
    const vMaj = parseInt(version.replace(/^[<>\s]+/, ''), 10), aMaj = parseInt(available, 10);
    const bigJump = !isNaN(vMaj) && !isNaN(aMaj) && aMaj !== vMaj;
    items.push({ name, id, version, available, source, security, bigJump });
  }
  if (!items.length && r.code && !/No installed package|No applicable/i.test(r.out)) throw new Error('winget failed: ' + (r.err || r.out).trim().slice(-300));
  items.sort((a, b) => (b.security - a.security) || a.name.localeCompare(b.name));
  cache.winget = items;
  return items;
}
async function wingetShow(id) {
  if (!WINGET_ID.test(id)) throw new Error('Bad package id');
  const r = await runCmd('winget.exe', ['show', '--id', id, '-e', '--source', 'winget', '--disable-interactivity'], 120000);
  const info = { id };
  const want = { 'Version': 'version', 'Publisher': 'publisher', 'Publisher Url': 'publisherUrl', 'Homepage': 'homepage', 'License': 'license',
    'Release Notes Url': 'releaseNotesUrl', 'Installer Type': 'installerType', 'Installer Url': 'installerUrl', 'Description': 'description' };
  for (const l of r.out.split(/\r?\n/)) {
    const m = l.match(/^\s*([A-Za-z ]+):\s*(.*)$/);
    if (m && want[m[1].trim()] && !info[want[m[1].trim()]]) info[want[m[1].trim()]] = m[2].trim();
  }
  for (const k of ['publisherUrl', 'homepage', 'releaseNotesUrl', 'installerUrl']) if (info[k]) allowUrl(info[k]);
  if (!info.version) throw new Error('winget could not show this package');
  return info;
}

// Software that no longer gets security fixes (checked against installed apps).
const EOL_RULES = [
  { re: /^MySQL Server 5\.(\d)/i, test: () => true, why: 'MySQL 5.x no longer gets security fixes (5.5 ended Dec 2018, 5.7 ended Oct 2023). It also runs as a background service all day.', fix: 'If you don’t need it, uninstall it (Apps & leftovers). If you do, install MySQL 8.4 LTS from dev.mysql.com and migrate your databases.' },
  { re: /^MySQL Workbench 6\./i, updateFixes: true, test: () => true, why: 'Workbench 6.3 is from 2017 and unsupported.', fix: 'Update to the current MySQL Workbench (listed below if winget has it), or uninstall it.' },
  { re: /^Python 3\.(\d+)\./i, test: m => +m[1] <= 10, why: m => `Python 3.${m[1]} has reached end of life (no more security fixes).`, fix: 'Uninstall it unless a project still needs it. If you need Python, install a supported version from python.org or with “winget install Python.Python.3.14”.' },
  { re: /Office.*\b(2013|2016|2019)\b/i, test: () => true, why: m => `Office ${m[1]} no longer gets security updates (Office 2016/2019 support ended 14 Oct 2025).`, fix: 'If Microsoft 365 is also installed, uninstall this older entry; otherwise move to Microsoft 365 or Office 2024.' },
  { re: /^PuTTY release 0\.(\d+)/i, updateFixes: true, test: m => +m[1] < 81, why: 'PuTTY 0.68–0.80 has a known flaw (CVE-2024-31497) that can expose NIST P-521 private keys.', fix: 'Update to 0.81 or newer (winget can do it — see below). If you used a P-521 key with it, replace that key.' },
  { re: /^Node\.js$/i, updateFixes: true, test: (m, a) => parseInt(a.version, 10) < 20, why: 'This Node.js line is out of support.', fix: 'Install the current LTS from nodejs.org or with winget.' },
  { re: /^Java \d+ Update (\d+)/i, updateFixes: true, test: () => true, why: 'Old Java runtimes are a frequent security target. Only keep it if an app you use needs Java 8.', fix: 'Update it (see below) or uninstall it. Android Studio ships its own Java and doesn’t need this.' },
];
async function eolList() {
  const A = cache.apps || await getApps();
  const out = [];
  for (const a of A.apps) for (const r of EOL_RULES) {
    const m = a.name.match(r.re);
    if (m && r.test(m, a)) { out.push({ name: a.name, version: a.version, id: a.id, why: typeof r.why === 'function' ? r.why(m) : r.why, fix: r.fix, updateFixes: !!r.updateFixes }); break; }
  }
  return out;
}

// Where to get a driver for this exact laptop
function driverSource(d, bios) {
  const dell = /dell/i.test(bios.maker);
  const dellUrl = dell && bios.tag ? allowUrl(`https://www.dell.com/support/home/product-support/servicetag/${encodeURIComponent(bios.tag)}/drivers`) : null;
  const IDSA = allowUrl('https://www.intel.com/content/www/us/en/support/detect.html');
  if (/nvidia/i.test(d.provider) && d.cls === 'DISPLAY') return { name: 'NVIDIA', url: allowUrl('https://www.nvidia.com/en-us/drivers/'),
    note: 'On the NVIDIA page pick your exact GPU (laptops: the “Notebooks” series) and your Windows version; it then offers the newest driver that still supports your card. GTX 900 and 10-series cards moved to security-only updates after NVIDIA’s R580 branch. Your laptop maker’s page may have an older version tested for your model.' };
  if (/intel/i.test(d.provider) && d.cls === 'DISPLAY') return { name: 'Intel Driver & Support Assistant', url: IDSA,
    note: 'Intel Driver & Support Assistant detects your graphics chip and offers the right driver branch for it (older chips are on a separate “legacy” branch). If the laptop misbehaves afterwards, Device Manager → Roll back driver.' };
  if (/intel/i.test(d.provider)) return { name: 'Intel Driver & Support Assistant', url: IDSA, note: 'Intel chipset/storage drivers rarely need updating unless something misbehaves. Your laptop maker’s support page has the versions tested for your model.' };
  if (dellUrl) return { name: 'Dell support (your exact model)', url: dellUrl, note: `Dell’s page for this laptop (service tag ${bios.tag}) lists only drivers tested for your ${bios.model}. Download, run, restart.` };
  return { name: 'Windows Update', url: null, note: 'Check Settings → Windows Update → Advanced options → Optional updates.' };
}
const KEY_CLASSES = { DISPLAY: 'Graphics', NET: 'Wi-Fi / network', BLUETOOTH: 'Bluetooth', MEDIA: 'Audio', BIOMETRIC: 'Fingerprint', SCSIADAPTER: 'Storage controller',
  HDC: 'Storage controller', CAMERA: 'Camera', IMAGE: 'Camera', FIRMWARE: 'Firmware', SYSTEM: 'Chipset', HIDCLASS: 'Touchpad / input', EXTENSION: 'Driver add-on' };
const prettyVer = d => {
  if (/nvidia/i.test(d.provider) && d.cls === 'DISPLAY') { const p = d.version.split('.'); if (p.length === 4) { const s = (p[2].slice(-1) + p[3]).padStart(5, '0'); return `${d.version}  (NVIDIA ${+s.slice(0, 3)}.${s.slice(3)})`; } }
  return d.version;
};
const words = s => new Set(lower(s).replace(/\((r|tm)\)/g, ' ').split(/[^a-z0-9]+/).filter(w => w.length >= 3 && !['the', 'and', 'with', 'device', 'driver'].includes(w)));
function sameDevice(a, b) {
  const x = words(a), y = words(b); if (!x.size || !y.size) return false;
  const sub = (p, q) => [...p].every(w => q.has(w));
  return sub(x, y) || sub(y, x);
}
async function getDriverInfo(withWU) {
  const r = await runPS('updates', { part: 'drivers' });
  const bios = r.bios;
  let wu = cache.wu || null;
  if (withWU) { try { wu = arr((await runPS('updates', { part: 'wu' }, 300000)).updates); cache.wu = wu; } catch (e) { wu = null; cache.wuError = e.message; } }
  const now = Date.now();
  const groups = new Map();
  for (const d of arr(r.drivers)) {
    if (!KEY_CLASSES[d.cls] || !d.provider || /^microsoft$/i.test(d.provider)) continue;
    const key = d.cls === 'SYSTEM' ? `SYSTEM|${d.provider}|${d.version}` : `${d.cls}|${d.device}`;
    const g = groups.get(key);
    if (g) { g.count++; continue; }
    groups.set(key, Object.assign({}, d, { count: 1 }));
  }
  const drivers = [];
  for (const d of groups.values()) {
    const t = Date.parse(d.date); const dated = t && new Date(t).getFullYear() > 1990;
    d.ageYears = dated ? (now - t) / (365.25 * DAY) : null;
    d.kind = KEY_CLASSES[d.cls];
    d.versionLabel = prettyVer(d);
    if (d.cls === 'SYSTEM' && d.count > 1) d.device = `${d.provider} chipset devices (${d.count})`;
    const offer = (wu || []).find(u => u.type === 2 && u.model && !/firmware/i.test(u.title) && sameDevice(u.model, d.device)
      && cmpVer((u.title.match(/ - ([\d.]+)\s*$/) || [])[1] || '0', d.version) > 0);
    d.wuOffer = offer ? offer.title : null;
    const important = ['DISPLAY', 'NET', 'BLUETOOTH', 'MEDIA'].includes(d.cls);
    d.status = offer ? 'wu' : important && d.ageYears != null && d.ageYears >= 3 ? 'old' : important && d.ageYears != null && d.ageYears >= 2 ? 'aging' : 'ok';
    d.source = driverSource(d, bios);
    drivers.push(d);
  }
  const rank = { wu: 0, old: 1, aging: 2, ok: 3 };
  drivers.sort((a, b) => rank[a.status] - rank[b.status] || (b.ageYears || 0) - (a.ageYears || 0));
  const wuList = (wu || []).map(u => {
    const v = (u.title.match(/ - ([\d.]+)\s*$/) || [])[1] || '';
    const o = { title: u.title, type: u.type === 2 ? 'Driver/firmware' : 'Software', model: u.model, verDate: u.verDate, size: u.size, version: v, note: '' };
    if (/firmware/i.test(u.title) && v) {
      const fw = v.replace(/^0\./, '');
      o.note = cmpVer(fw, bios.version) === 0 ? `Same as the BIOS you already run (${bios.version}) — this is the newest firmware Microsoft distributes for your model; Windows just hasn’t marked it installed.`
        : cmpVer(fw, bios.version) > 0 ? `Newer than your BIOS ${bios.version}. Install with the charger plugged in and don’t interrupt it.` : `Older than your BIOS ${bios.version} — skip it.`;
    } else if (u.type === 2) {
      const inst = drivers.find(d => d.wuOffer === u.title) || arr(r.drivers).find(d => d.version && sameDevice(u.model, d.device));
      if (inst && v) o.note = cmpVer(v, inst.version) > 0 ? `Newer than your ${inst.version}.` : cmpVer(v, inst.version) < 0 ? `Your installed ${inst.version} is already newer — skip it.` : 'Same version you have.';
      o.installed = inst ? inst.version : null;
    }
    return o;
  });
  const dellUrl = /dell/i.test(bios.maker) && bios.tag ? allowUrl(`https://www.dell.com/support/home/product-support/servicetag/${encodeURIComponent(bios.tag)}/drivers`) : null;
  const res = { bios, drivers, wu: wu ? wuList : null, wuError: wu ? null : (cache.wuError || null), dellUrl, checkedAt: Date.now() };
  cache.driverInfo = res;
  return res;
}

// ---------------------------------------------------------------- Disk explorer (scan jobs)
const TYPE_MAP = {};
for (const [cat, exts] of Object.entries({
  Videos: 'mp4 mkv mov avi wmv m4v webm mts m2ts 3gp flv', Photos: 'jpg jpeg png heic heif gif bmp webp raw cr2 cr3 nef arw dng tif tiff psd',
  Audio: 'mp3 wav flac aac m4a ogg wma', Archives: 'zip rar 7z tar gz tgz bz2 xz iso', 'Disk images & VMs': 'img vhd vhdx vmdk vdi qcow2',
  Installers: 'exe msi msix appx appxbundle apk aab xapk', Documents: 'pdf doc docx xls xlsx ppt pptx txt csv md epub',
  'Code & build output': 'class jar dex so dll lib obj o pdb pch ipch', 'Databases & logs': 'db sqlite ldb log etl',
})) for (const e of exts.split(' ')) TYPE_MAP['.' + e] = cat;

const jobs = new Map();
function startScan(root, dupes) {
  root = path.resolve(String(root).trim().replace(/^"|"$/g, '').replace(/%([^%]+)%/g, (m, v) => process.env[v] ?? m));
  if (!fs.existsSync(root)) throw new Error('Folder not found: ' + root);
  for (const j of jobs.values()) j.cancel = true;
  jobs.clear();
  const job = { id: crypto.randomBytes(6).toString('hex'), root, state: 'scanning', started: Date.now(), files: 0, dirs: 0, bytes: 0, errors: 0,
    cancel: false, dupes: !!dupes, dirSizes: new Map(), dirKids: new Map(), largest: [], types: {}, old: [], dupGroups: [], hashBytes: 0, hashTotal: 0, current: root };
  jobs.set(job.id, job);
  runScan(job).catch(e => { job.state = 'error'; job.error = e.message; });
  return job;
}
function pushTop(list, item, max) { list.push(item); if (list.length > max * 2) { list.sort((a, b) => b.size - a.size); list.length = max; } }
async function runScan(job) {
  const buckets = job.dupes ? new Map() : null;
  const yearAgo = Date.now() - 365 * DAY;
  const addSize = (dir, size) => { let d = dir; for (;;) { job.dirSizes.set(d, (job.dirSizes.get(d) || 0) + size); if (d === job.root) break; const p = path.dirname(d); if (p === d) break; d = p; } };
  job.dirKids.set(job.root, []);
  const queue = [job.root];
  let active = 0;
  const processDir = async dir => {
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { job.errors++; return; }
    job.current = dir;
    const files = [];
    for (const e of ents) {
      if (e.isSymbolicLink()) continue;
      const fp = path.join(dir, e.name);
      if (e.isDirectory()) { queue.push(fp); job.dirKids.get(dir).push(fp); job.dirKids.set(fp, []); job.dirs++; }
      else files.push(fp);
    }
    for (let i = 0; i < files.length; i += 64) {
      await Promise.all(files.slice(i, i + 64).map(async fp => {
        let st; try { st = await fsp.lstat(fp); } catch { job.errors++; return; }
        const size = st.size; job.files++; job.bytes += size; addSize(dir, size);
        const ext = lower(path.extname(fp)); const cat = TYPE_MAP[ext] || 'Other';
        job.types[cat] = (job.types[cat] || 0) + size;
        if (size >= 20 * 2 ** 20) pushTop(job.largest, { path: fp, size, mtime: st.mtimeMs }, 300);
        if (size >= 100 * 2 ** 20 && st.mtimeMs < yearAgo) pushTop(job.old, { path: fp, size, mtime: st.mtimeMs }, 300);
        if (buckets && size >= 256 * 1024) { const b = buckets.get(size); if (b) b.push({ path: fp, mtime: st.mtimeMs }); else buckets.set(size, [{ path: fp, mtime: st.mtimeMs }]); }
      }));
    }
  };
  await new Promise(resolve => {
    const pump = () => {
      if (job.cancel) { if (active === 0) resolve(); return; }
      while (active < 16 && queue.length) { const d = queue.pop(); active++; processDir(d).finally(() => { active--; pump(); }); }
      if (active === 0 && queue.length === 0) resolve();
    };
    pump();
  });
  for (const k of ['largest', 'old']) { job[k].sort((a, b) => b.size - a.size); if (job[k].length > 300) job[k].length = 300; }
  if (job.cancel) { job.state = 'cancelled'; return; }
  if (buckets) {
    job.state = 'hashing';
    const cands = [...buckets.entries()].filter(([, l]) => l.length > 1);
    job.hashTotal = cands.reduce((s, [size, l]) => s + size * l.length, 0);
    const groups = [];
    for (const [size, list] of cands) {
      if (job.cancel) break;
      const byPart = new Map();
      for (const f of list) { try { const h = await hashPart(f.path, size); (byPart.get(h) || byPart.set(h, []).get(h)).push(f); } catch {} }
      for (const sub of byPart.values()) {
        if (sub.length < 2) { job.hashBytes += size * sub.length; continue; }
        const byFull = new Map();
        for (const f of sub) { if (job.cancel) break; try { const h = await hashFull(f.path, job); (byFull.get(h) || byFull.set(h, []).get(h)).push(f); } catch {} }
        for (const g of byFull.values()) if (g.length > 1) groups.push({ size, wasted: size * (g.length - 1), files: g.sort((a, b) => a.mtime - b.mtime) });
      }
    }
    groups.sort((a, b) => b.wasted - a.wasted);
    job.dupGroups = groups.slice(0, 300);
    if (job.cancel) { job.state = 'cancelled'; return; }
  }
  job.state = 'done'; job.finished = Date.now();
}
async function hashPart(fp, size) {
  const fh = await fsp.open(fp, 'r');
  try {
    const n = Math.min(65536, size), h = crypto.createHash('sha1');
    const b1 = Buffer.alloc(n); await fh.read(b1, 0, n, 0); h.update(b1);
    if (size > n) { const b2 = Buffer.alloc(n); await fh.read(b2, 0, n, size - n); h.update(b2); }
    return h.digest('hex');
  } finally { await fh.close(); }
}
function hashFull(fp, job) {
  return new Promise((res, rej) => {
    const h = crypto.createHash('sha1'), s = fs.createReadStream(fp, { highWaterMark: 1 << 20 });
    s.on('data', d => { h.update(d); job.hashBytes += d.length; if (job.cancel) s.destroy(new Error('cancelled')); });
    s.on('end', () => res(h.digest('hex'))); s.on('error', rej);
  });
}
const jobStatus = j => ({ id: j.id, root: j.root, state: j.state, files: j.files, dirs: j.dirs, bytes: j.bytes, errors: j.errors, current: j.current,
  hashBytes: j.hashBytes, hashTotal: j.hashTotal, elapsed: ((j.finished || Date.now()) - j.started) / 1000, error: j.error || null, dupes: j.dupes });
function scanView(j, p) {
  const key = p ? path.resolve(p) : j.root;
  const kids = j.dirKids.get(key);
  if (!kids) throw new Error('That folder is not part of this scan');
  const children = kids.map(c => ({ name: path.basename(c), path: c, size: j.dirSizes.get(c) || 0 })).sort((a, b) => b.size - a.size);
  const total = j.dirSizes.get(key) || 0;
  const sub = children.reduce((s, c) => s + c.size, 0);
  return { path: key, root: j.root, parent: key === j.root ? null : path.dirname(key), total, filesHere: Math.max(0, total - sub), children: children.slice(0, 300), more: Math.max(0, children.length - 300) };
}
function getJob(id) { const j = jobs.get(id); if (!j) throw new Error('Scan not found — start a new one'); return j; }

// ---------------------------------------------------------------- Tune-up
function suggestedExclusions() {
  const c = [path.join(HOME, '.gradle'), path.join(HOME, '.android'), path.join(HOME, 'AndroidStudioProjects'), ...sdkRoots(),
    path.join(LA, 'Google'), 'C:\\Program Files\\Android\\Android Studio'];
  return c.filter(p => fs.existsSync(p));
}
async function getTune() {
  const o = await getOverview();
  let exclusions = null;
  try { const r = await runPS('action', { op: 'defenderList' }); const ex = arr(r.exclusions); exclusions = ex.some(x => /^N\/A/i.test(x)) ? null : ex; } catch {}
  const sugg = suggestedExclusions().map(p => ({ path: p, excluded: exclusions ? exclusions.some(e => lower(p).startsWith(lower(e).replace(/\\+$/, ''))) : null }));
  return { admin: o.admin, uptimeSec: os.uptime(), hiberfil: o.hiberfil, powerPlan: o.powerPlan, exclusionsKnown: exclusions !== null, suggested: sugg,
    volumes: o.volumes, disks: o.disks, ramTotal: o.ramTotal, memModules: o.memModules, maxMemKB: o.maxMemKB, memSlots: o.memSlots, model: o.model, battery: o.battery };
}

// ---------------------------------------------------------------- Actions
function chromeExe() {
  return [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(LA, 'Google', 'Chrome', 'Application', 'chrome.exe')].find(p => fs.existsSync(p));
}
const OPENERS = {
  storagesense: () => ['ms-settings:storagesense'], power: () => ['ms-settings:powersleep'], startupapps: () => ['ms-settings:startupapps'],
  apps: () => ['ms-settings:appsfeatures'], optionalUpdates: () => ['ms-settings:windowsupdate-optionalupdates'], windowsUpdate: () => ['ms-settings:windowsupdate'],
  devmgmt: () => ['devmgmt.msc'], defender: () => ['windowsdefender://threatsettings'], taskmgr: () => ['taskmgr.exe'],
  perf: () => ['SystemPropertiesPerformance.exe'], services: () => ['services.msc'], recycle: () => ['shell:RecycleBinFolder'],
  chromePerf: () => { const c = chromeExe(); if (!c) throw new Error('Chrome not found'); return [c, 'chrome://settings/performance']; },
};
let server;
// ---------------------------------------------------------------- Move folders, alerts, activity log
const TASK = process.env.LD_TASK || 'Laptop Doctor check';
const TRAY = ARGS.includes('--tray');
const notify = (title, body) => runPS('action', { op: 'toast', title, body });
async function moveCandidates() {
  const c = [[path.join(HOME, '.android'), 'Android emulators'], [path.join(HOME, '.gradle'), 'Gradle downloads and caches'], [path.join(HOME, '.m2'), 'Maven packages'], [path.join(LA, 'Android', 'Sdk'), 'Android SDK'],
    [path.join(HOME, '.ollama'), 'Ollama AI models'], [path.join(HOME, '.lmstudio'), 'LM Studio AI models'], [path.join(HOME, '.cache'), 'Tool caches'], [path.join(LA, 'npm-cache'), 'npm cache'], [path.join(LA, 'pip'), 'Python package cache'],
    [path.join(HOME, '.nuget'), 'NuGet packages'], [path.join(HOME, '.cargo'), 'Rust packages'], [path.join(HOME, 'AndroidStudioProjects'), 'Android Studio projects'], [path.join(HOME, 'VirtualBox VMs'), 'Virtual machines']];
  const out = [];
  for (const [p, note] of c) if (fs.existsSync(p) && !mover.isLink(p)) { const size = await sizeOf(p); if (size > 300 * 2 ** 20) out.push({ path: p, note, size }); }
  return { items: out.sort((a, b) => b.size - a.size), volumes: (await getOverview()).volumes };
}
async function startMove(b) {
  let from; try { from = guardUserPath(String(b.path || '').trim().replace(/^"|"$/g, '')); } catch { throw new Error('This is a drive, a Windows or program folder, or a main personal folder, so it can’t be moved here. You can move Documents, Pictures and similar folders from their Properties → Location tab.'); }
  const low = lower(from) + '\\';
  const no = [LA + '\\Packages', LA + '\\Microsoft', RA + '\\Microsoft', process.env.ProgramData || 'C:\\ProgramData', __dirname, store.DATA, process.env.OneDrive, process.env.OneDriveConsumer, process.env.OneDriveCommercial].filter(Boolean).map(p => lower(path.resolve(p)) + '\\');
  if (no.some(p => low.startsWith(p) || p.startsWith(low)) || /\\(\$recycle\.bin|system volume information|onedrive[^\\]*)\\/.test(low)) throw new Error('This folder belongs to Windows, OneDrive or Laptop Doctor and can’t be moved safely.');
  const vols = (await getOverview(true)).volumes, to = vols.find(v => v.letter === String(b.to || '').toUpperCase());
  if (!to || lower(from[0]) === lower(to.letter)) throw new Error('Choose a different internal drive as the destination.');
  for (const v of [to, vols.find(x => lower(x.letter) === lower(from[0]))]) if (!v || v.fs !== 'NTFS') throw new Error('Both drives must be internal and use NTFS.');
  await getProcesses(); if (inUseByProcess(from)) throw new Error('A program is running from this folder. Close it first.');
  return mover.start(from, to.letter, r => { cache.ovAt = 0; store.log.add({ op: 'move', title: `Moved ${path.basename(r.from)} to ${r.to[0]}:`, detail: `${r.from} → ${r.to} (${fmtB(r.size)})`, page: 'move' }); });
}
async function getAlerts() {
  const t = await runPS('action', { op: 'scheduleGet', task: TASK });
  return { settings: alerts.settings(), last: alerts.last(), on: !!t.on, next: t.next || null, otherCopy: !!t.on && !lower(t.command).includes(lower(__filename)) };
}
async function runCheck(notifyFn, samples) { cache.hwAt = 0; const hw = await getHardware().catch(() => null); return alerts.run(await getOverview(true), hw, notifyFn, samples); }
const scheduleOn = hours => runPS('action', { op: 'scheduleOn', task: TASK, node: process.execPath, script: __filename, hours });

// What a finished action means in plain words, and how to reverse it.
function describeAction(b, r, x) {
  const n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`, names = l => l.slice(0, 20).join('\n') + (l.length > 20 ? `\n…and ${l.length - 20} more` : '');
  switch (b.op) {
    case 'kill': return { title: `Ended ${n(r.done, 'process').replace('processs', 'processes')}`, detail: [...new Set(x.procs)].join(', ') };
    case 'startup': return { title: `${b.enable ? 'Turned on' : 'Turned off'} ${b.name} at startup`, undo: { type: 'startup', name: b.name, aroot: b.aroot, asub: b.asub, enable: !b.enable } };
    case 'service': return { title: `Set service ${x.service || b.name} to Manual`, undo: x.mode === 'Auto' ? { type: 'service', name: b.name } : null };
    case 'clean': return { title: `Cleaned ${x.target}`, detail: `Freed ${fmtB(r.freed)}` };
    case 'emptyRecycle': return { title: 'Emptied the Recycle Bin', detail: `Freed ${fmtB(r.freed)}` };
    case 'itemDelete': return b.mode === 'open' ? null : { title: b.mode === 'snapshots' ? 'Cleared emulator snapshots' : 'Deleted an old tool version', detail: `${b.path}\nFreed ${fmtB(r.freed)}` };
    case 'recycle': { const gone = arr(b.paths).map(p => path.resolve(p)).filter(p => !fs.existsSync(p)); return gone.length ? { title: `Sent ${n(gone.length, 'item')} to the Recycle Bin`, detail: names(gone), undo: { type: 'restore', paths: gone } } : null; }
    case 'leftoverRemove': return { title: x.cacheKind ? 'Deleted an app cache' : 'Recycled an app leftover', detail: `${b.path}\n${fmtB(r.freed)}`, undo: x.cacheKind ? null : { type: 'restore', paths: [b.path] } };
    case 'uninstall': return { title: `Opened the uninstaller for ${x.app}` };
    case 'wingetUpgrade': return { title: b.all ? 'Opened the updater for all apps' : `Opened the updater for ${b.id}` };
    case 'wslUnregister': return { title: `Deleted the Linux system ${b.name}` };
    case 'hibernateOff': return { title: 'Turned off hibernation', undo: { type: 'hibernate' } };
    case 'defenderAdd': return { title: 'Added Defender exclusions', detail: names(arr(b.paths)), undo: { type: 'defender', paths: arr(b.paths) } };
    case 'restorePoint': return { title: 'Created a restore point' };
    case 'alertsOn': return { title: `Turned on background checks (every ${alerts.settings().hours} h)`, page: 'alerts' };
    case 'alertsOff': return { title: 'Turned off background checks', page: 'alerts' };
    case 'moveFinalize': return { title: 'Deleted the spare copy of a moved folder', detail: `${r.rec.from}\nFreed ${fmtB(r.freed)}` };
    default: return null;
  }
}
async function loggedAction(b) {
  const x = {};
  if (b.op === 'kill') x.procs = (cache.procList || []).filter(p => arr(b.ids).map(Number).includes(p.id)).map(p => p.name);
  if (b.op === 'service') { const s = (cache.startup ? cache.startup.services : []).find(i => i.name === b.name); if (s) { x.mode = s.mode; x.service = s.display; } }
  if (b.op === 'clean') x.target = (targets().find(t => t.id === b.id) || {}).name;
  if (b.op === 'leftoverRemove') x.cacheKind = ((cache.leftovers || []).find(i => i.path === b.path) || {}).kind === 'cache';
  if (b.op === 'uninstall') x.app = ((cache.apps ? cache.apps.apps : []).find(i => i.id === b.id) || {}).name;
  const r = await doAction(b);
  if (r.ok !== false || r.done > 0) { try { const e = describeAction(b, r, x); if (e) store.log.add(Object.assign({ op: b.op }, e)); } catch (e) { console.error('Activity log:', e.message); } }
  if (b.op === 'recycle' || b.op === 'undo') photos.prune();
  return r;
}
async function undo(id) {
  const e = store.log.all().find(i => i.id === id), u = e && e.undo;
  if (!u) throw new Error('This can’t be undone'); if (e.undone) throw new Error('Already undone');
  const op = { startup: () => ({ op: 'startup', name: u.name, aroot: u.aroot, asub: u.asub, enable: u.enable }), service: () => ({ op: 'serviceAuto', name: u.name }), restore: () => ({ op: 'restore', paths: u.paths }),
    hibernate: () => ({ op: 'hibernateOn' }), defender: () => ({ op: 'defenderRemove', paths: u.paths }) }[u.type];
  if (!op) throw new Error('This can’t be undone');
  const r = u.type === 'restore' ? await runPaths('restore', u.paths) : await runPS('action', op(), 600000);
  if (u.type === 'restore') { const left = u.paths.filter(p => !fs.existsSync(p)); if (r.done) store.log.patch(id, left.length ? { undo: { type: 'restore', paths: left } } : { undone: Date.now() }); }
  else if (r.ok) store.log.patch(id, { undone: Date.now() });
  cache.startup = null; cache.ovAt = 0;
  return r;
}
async function doAction(b) {
  const done = r => { if (r && r.ok === false) return r; return Object.assign({ ok: true }, r || {}); };
  switch (b.op) {
    case 'kill': {
      const ids = arr(b.ids).map(Number).filter(Number.isInteger);
      const known = new Map((cache.procList || []).map(p => [p.id, p]));
      const bad = ids.filter(id => { const p = known.get(id); return !p || id === process.pid || SYSTEM.has(lower(p.name)); });
      if (!ids.length) throw new Error('Nothing to end');
      if (bad.length) throw new Error('Refusing to end protected or unknown processes: ' + bad.join(', ') + ' (refresh the list and try again)');
      return done(await runPS('action', { op: 'kill', ids }));
    }
    case 'startup': {
      const it = (cache.startup ? cache.startup.items : []).find(i => i.name === b.name && i.aroot === b.aroot && i.asub === b.asub);
      if (!it) throw new Error('Startup item not found — refresh');
      const r = await runPS('action', { op: 'startup', name: it.name, aroot: it.aroot, asub: it.asub, enable: !!b.enable });
      if (r.ok) it.enabled = !!b.enable;
      return done(r);
    }
    case 'service': {
      const s = (cache.startup ? cache.startup.services : []).find(x => x.name === b.name);
      if (!s) throw new Error('Service not found — refresh');
      const r = await runPS('action', { op: 'service', name: s.name, stop: !!b.stop });
      if (r.ok) { s.mode = 'Manual'; if (b.stop) s.state = 'Stopped'; }
      return done(r);
    }
    case 'clean': {
      const t = targets().find(x => x.id === b.id);
      if (!t || !t.action || t.action.type !== 'clean') throw new Error('Not a cleanable item');
      for (const img of t.action.closed || []) if (await isRunning(img)) throw new Error(`Please close ${img.replace('.exe', '')} first, then try again.`);
      const paths = await t.paths();
      const before = await sizeOfAll(paths);
      const r = await cleanPaths(paths, t.action.olderMs);
      const m = await measureTarget(t);
      return { ok: true, freed: Math.max(0, before - m.size), skipped: r.skipped, removed: r.removed, measure: m };
    }
    case 'emptyRecycle': {
      const t = targets().find(x => x.id === 'recycle');
      const before = await sizeOfAll(await t.paths());
      const r = await runPS('action', { op: 'emptyRecycle' });
      const m = await measureTarget(t);
      return done(Object.assign(r, { freed: Math.max(0, before - m.size), measure: m }));
    }
    case 'itemDelete': {
      const m = cache.targets.get(b.id);
      const it = m && m.items && m.items.find(i => i.path === b.path);
      if (!it) throw new Error('Item not found — rescan and try again');
      if (!it.actions.includes(b.mode)) throw new Error('That action is not allowed for this item');
      if (b.mode === 'open') { revealInExplorer(it.path, false); return { ok: true }; }
      if (b.mode === 'snapshots') {
        if (await isRunning('qemu-system-x86_64.exe') || await isRunning('emulator.exe')) throw new Error('Close the Android emulator first.');
        await fsp.rm(path.join(it.path, 'snapshots'), { recursive: true, force: true, maxRetries: 2 });
        const freed = it.snapshots; it.snapshots = 0; it.size -= freed; it.reclaim = 0; it.actions = ['open'];
        it.note = it.note.replace(/snapshots .*$/, 'snapshots cleared');
        return { ok: true, freed };
      }
      if (b.mode === 'delete') {
        if (b.id === 'ide' && await isRunning('studio64.exe')) throw new Error('Close Android Studio first.');
        await fsp.rm(it.path, { recursive: true, force: true, maxRetries: 2 });
        m.items = m.items.filter(i => i !== it); m.size -= it.size; m.reclaim -= it.reclaim || 0;
        return { ok: true, freed: it.size };
      }
      throw new Error('Unknown item action');
    }
    case 'recycle': {
      const paths = arr(b.paths).map(guardUserPath);
      if (!paths.length) throw new Error('Nothing selected');
      return done(await runPaths('recycle', paths));
    }
    case 'uninstall': {
      const a = cache.apps && cache.apps.apps.find(x => x.id === b.id);
      if (!a) throw new Error('App not found — rescan and try again');
      if (!a.uninstall) throw new Error('This app has no uninstaller registered — use Windows Settings → Apps → Installed apps.');
      return done(await runPS('action', { op: 'uninstall', command: a.uninstall, msi: a.msi }));
    }
    case 'leftoverRemove': {
      const it = (cache.leftovers || []).find(x => x.path === b.path);
      if (!it) throw new Error('Not in the leftovers list — rescan and try again');
      if (inUseByProcess(it.path)) throw new Error('A running program is using this folder — close it first.');
      if (it.kind === 'cache') {
        await fsp.rm(it.path, { recursive: true, force: true, maxRetries: 2 });
      } else {
        const r = await runPS('action', { op: 'recycle', paths: [it.path] }, 900000);
        if (!r.ok) return r;
      }
      const left = fs.existsSync(it.path) ? await sizeOf(it.path) : 0;
      cache.leftovers = cache.leftovers.filter(x => x !== it);
      return { ok: true, freed: Math.max(0, it.size - left), partial: left > 0 };
    }
    case 'wingetUpgrade': {
      // Runs in a visible terminal window so the user sees progress, license prompts and UAC.
      let cmd;
      if (b.all) cmd = 'winget upgrade --all --source winget';
      else {
        const it = (cache.winget || []).find(x => x.id === b.id);
        if (!it || !WINGET_ID.test(it.id)) throw new Error('Package not in the update list — refresh');
        cmd = `winget upgrade --id ${it.id} -e --source winget`;
      }
      spawn('cmd.exe', ['/d', '/c', 'start', '"Laptop Doctor - updating"', 'cmd.exe', '/k', `echo ${cmd} & echo. & ${cmd} & echo. & echo Done. You can close this window.`],
        { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' }).unref();
      cache.winget = null;
      return { ok: true };
    }
    case 'undo': return done(await undo(b.id));
    case 'logClear': store.log.clear(); return { ok: true };
    case 'moveBack': mover.back(b.id, r => { cache.ovAt = 0; store.log.add({ op: 'moveBack', title: `Moved ${path.basename(r.from)} back`, detail: r.from, page: 'move' }); }); return { ok: true };
    case 'moveFinalize': { const r = await mover.finalize(b.id); cache.ovAt = 0; return r; }
    case 'moveCancel': mover.cancel(); return { ok: true };
    case 'photoCancel': photos.cancel(); return { ok: true };
    case 'alertsOn': alerts.save(b); return done(await scheduleOn(alerts.settings().hours));
    case 'alertsOff': return done(await runPS('action', { op: 'scheduleOff', task: TASK }));
    case 'alertsTest': return done(await notify('Laptop Doctor', 'Notifications work. You will see one like this when something needs attention.'));
    case 'report': {
      const recs = arr(b.recs).slice(0, 40).map(r => ({ sev: String(r.sev), title: String(r.title).slice(0, 300), detail: String(r.detail).slice(0, 1500) }));
      const file = await report.make({ o: await getOverview(), hw: await getHardware().catch(() => null), score: Math.round(+b.score) || 0, recs, fmt: fmtB, updates: cache.winget ? { items: cache.winget.length } : null });
      if (b.open !== false) startDetached([file]); return { ok: true, file };
    }
    case 'quit': setTimeout(() => { server.close(); process.exit(0); }, 300); return { ok: true };
    case 'restorePoint': return done(await runPS('action', { op: 'restorePoint' }, 600000));
    case 'openUrl': {
      if (!cache.allowedUrls.has(b.url)) throw new Error('That link is not one Laptop Doctor generated');
      startDetached([b.url]); return { ok: true };
    }
    case 'wslUnregister': {
      const d = cache.apps && cache.apps.wsl.find(x => x.name === b.name);
      if (!d) throw new Error('Distro not found — rescan');
      return done(await runPS('action', { op: 'wslUnregister', name: d.name }, 600000));
    }
    case 'hibernateOff': { const r = await runPS('action', { op: 'hibernateOff' }); cache.ovAt = 0; return done(r); }
    case 'retrim': {
      const letters = (await getOverview()).volumes.map(v => v.letter);
      return done(await runPS('action', { op: 'retrim', letters }, 900000));
    }
    case 'defenderAdd': {
      const allowed = suggestedExclusions().map(lower);
      const paths = arr(b.paths).filter(p => allowed.includes(lower(p)));
      if (!paths.length) throw new Error('No valid folders');
      return done(await runPS('action', { op: 'defenderAdd', paths }));
    }
    case 'open': {
      const f = OPENERS[b.target]; if (!f) throw new Error('Unknown shortcut');
      startDetached(f()); return { ok: true };
    }
    case 'reveal': {
      if (typeof b.path !== 'string' || !fs.existsSync(b.path)) throw new Error('Path not found');
      revealInExplorer(b.path, !b.folder); return { ok: true };
    }
    case 'elevate': {
      const r = await runPS('action', { op: 'elevate', node: process.execPath, script: __filename, cwd: __dirname, hidden: TRAY, extra: TRAY ? ARGS.filter(a => a === '--tray' || a.startsWith('--parent=')) : [] });
      if (r.ok) setTimeout(() => { server.close(); process.exit(0); }, 700);
      return done(r);
    }
    default: throw new Error('Unknown action: ' + b.op);
  }
}

// ---------------------------------------------------------------- HTTP
function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let d = ''; req.on('data', c => { d += c; if (d.length > 4e6) { reject(new Error('Body too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch { reject(new Error('Bad JSON')); } });
  });
}
async function route(method, p, q, body) {
  const key = `${method} ${p}`;
  switch (key) {
    case 'GET /api/overview': return getOverview(q.force === '1');
    case 'GET /api/live': return { history: liveHist, memTotal: os.totalmem(), memFree: os.freemem(), uptimeSec: os.uptime() };
    case 'GET /api/processes': return getProcesses();
    case 'GET /api/startup': return getStartup();
    case 'GET /api/storage/targets': return { targets: targets().map(publicTarget), measured: Object.fromEntries(cache.targets) };
    case 'GET /api/storage/measure': { const t = targets().find(x => x.id === q.id); if (!t) throw new Error('Unknown target'); return measureTarget(t); }
    case 'GET /api/tuneup': return getTune();
    case 'GET /api/updates/apps': return { items: (q.force !== '1' && cache.winget) ? cache.winget : await wingetUpgrades(), eol: await eolList() };
    case 'GET /api/updates/show': return wingetShow(String(q.id || ''));
    case 'GET /api/updates/drivers': return (q.force !== '1' && cache.driverInfo && q.wu !== '1') ? cache.driverInfo : getDriverInfo(q.wu === '1' || !cache.wu);
    case 'GET /api/apps': return (q.force !== '1' && cache.apps) ? cache.apps : getApps();
    case 'GET /api/leftovers': if (q.force === '1') await getApps(); return findLeftovers();
    case 'POST /api/scan/start': return jobStatus(startScan(String(body.path || ''), body.dupes));
    case 'GET /api/scan/status': return jobStatus(getJob(q.id));
    case 'GET /api/scan/view': return scanView(getJob(q.id), q.path);
    case 'GET /api/scan/result': { const j = getJob(q.id); return { status: jobStatus(j), largest: j.largest, old: j.old, types: j.types, dupes: j.dupGroups }; }
    case 'POST /api/scan/cancel': { const j = jobs.get(body.id); if (j) j.cancel = true; return { ok: true }; }
    case 'GET /api/hardware': return getHardware(q.force === '1');
    case 'GET /api/log': return { items: store.log.all() };
    case 'GET /api/alerts': return getAlerts();
    case 'POST /api/alerts/check': return runCheck(null, 2);
    case 'GET /api/photos/status': return { status: photos.status() };
    case 'GET /api/photos/result': return photos.result();
    case 'POST /api/photos/start': return photos.start(body.path, body.level);
    case 'GET /api/move/candidates': return moveCandidates();
    case 'GET /api/move/status': return { job: mover.status(), records: mover.records() };
    case 'POST /api/move/start': return startMove(body);
    case 'POST /api/action': return loggedAction(body);
    default: { const e = new Error('Not found'); e.code = 404; throw e; }
  }
}
server = http.createServer(async (req, res) => {
  try {
    const host = lower(req.headers.host);
    if (host !== `127.0.0.1:${PORT}` && host !== `localhost:${PORT}`) return send(res, 403, { error: 'Forbidden host' });
    const u = new URL(req.url, `http://127.0.0.1:${PORT}`);
    if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/index.html')) {
      const html = INDEX_HTML.replace('__LD_TOKEN__', TOKEN);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'" });
      return res.end(html);
    }
    if (u.pathname === '/ping') return send(res, 200, { app: 'laptop-doctor', instance: INSTANCE, stale: codeStamp() > STARTED_STAMP + 1000 });
    if (!u.pathname.startsWith('/api/')) return send(res, 404, { error: 'Not found' });
    if (req.headers['x-token'] !== TOKEN) return send(res, 401, { error: 'This page belongs to an older Laptop Doctor session — reload the page.' });
    if (req.method === 'GET' && u.pathname === '/api/photos/thumb') {
      const f = photos.thumb(Number(u.searchParams.get('id'))); if (!f || !fs.existsSync(f)) return send(res, 404, { error: 'No preview' });
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' }); return fs.createReadStream(f).pipe(res);
    }
    const body = req.method === 'POST' ? await readBody(req) : {};
    send(res, 200, await route(req.method, u.pathname, Object.fromEntries(u.searchParams), body));
  } catch (e) {
    send(res, e.code === 404 ? 404 : 500, { error: e.message || String(e) });
  }
});

function pingExisting() {
  return new Promise(res => {
    http.get({ host: HOST, port: PORT, path: '/ping', timeout: 1500 }, r => { let d = ''; r.on('data', c => d += c); r.on('end', () => { try { res(JSON.parse(d).app === 'laptop-doctor'); } catch { res(false); } }); })
      .on('error', () => res(false)).on('timeout', function () { this.destroy(); res(false); });
  });
}
function listen(tries = 0) {
  server.once('error', async e => {
    if (e.code !== 'EADDRINUSE') { console.error(e); process.exit(1); }
    if (ARGS.includes('--elevated') && tries < 30) return setTimeout(() => listen(tries + 1), 500);
    if (await pingExisting()) {
      console.log('Laptop Doctor is already running — opening it.');
      if (!ARGS.includes('--no-open')) startDetached([`http://127.0.0.1:${PORT}/`]);
      return setTimeout(() => process.exit(0), 300);
    }
    console.error(`Port ${PORT} is used by another program. Set LD_PORT to another port.`); process.exit(1);
  });
  server.listen(PORT, HOST, () => {
    const url = `http://127.0.0.1:${PORT}/`;
    console.log(`\n  Laptop Doctor is running at ${url}`);
    console.log('  Keep this window open while you use it. Close it (or press Ctrl+C) to stop.\n');
    if (!ARGS.includes('--no-open') && !ARGS.includes('--elevated')) startDetached([url]);
    try { mover.recover(); } catch (e) { console.error(e.message); }
    getHardware().catch(() => {}).then(() => getOverview(true)).catch(() => {});
    getProcesses().catch(() => {});
  });
}
if (ARGS.includes('--check')) runCheck(notify).then(() => process.exit(0), e => { console.error(e.message); process.exit(1); });
else {
  // Started by the tray app: stop when it stops, so nothing is left running.
  const parent = Number((ARGS.find(a => a.startsWith('--parent=')) || '').split('=')[1]);
  if (parent) setInterval(() => { try { process.kill(parent, 0); } catch (e) { if (e.code === 'ESRCH' && (mover.status() || {}).state !== 'running') process.exit(0); } }, 5000).unref();
  listen();
}

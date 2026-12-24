'use strict';
// Finds photos that look alike. The pixel work runs in ps/photos.cs (Windows' own image decoders).
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const store = require('./store');
let job = null;
function start(root, level) {
  root = path.resolve(String(root || '').trim().replace(/^"|"$/g, '').replace(/%([^%]+)%/g, (m, v) => process.env[v] ?? m));
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error('Folder not found: ' + root);
  if (job && job.child) { job.state = 'cancelled'; job.child.kill(); }
  const thumbs = store.file('thumbs'), out = store.file('photos.tsv');
  fs.rmSync(thumbs, { recursive: true, force: true }); fs.rmSync(out, { force: true }); fs.mkdirSync(thumbs, { recursive: true });
  const j = job = { root, level: level === 'similar' ? 'similar' : 'same', state: 'running', phase: 'Finding photos', done: 0, total: 0, groups: [], skipped: 0, online: 0, started: Date.now(), error: null };
  const args = { root, limit: j.level === 'similar' ? 18 : 8, cache: store.file('photo-cache.tsv'), out, thumbs };
  const c = j.child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '..', 'ps', 'photos.ps1')],
    { windowsHide: true, env: { ...process.env, LD_ARGS: JSON.stringify(args) } });
  let buf = '', err = '';
  c.stdout.setEncoding('utf8'); c.stderr.setEncoding('utf8');
  c.stdout.on('data', d => { buf += d; const L = buf.split(/\r?\n/); buf = L.pop(); for (const l of L) { const p = l.split('\t'); if (p[0] === 'P') { j.phase = p[1]; j.done = +p[2]; j.total = +p[3]; } else if (p[0] === 'S') { j.skipped = +p[1]; j.online = +p[2]; j.photos = +p[3]; } else if (p[0] === 'OK') j.ok = true; } });
  c.stderr.on('data', d => { err += d; });
  c.on('error', e => { j.child = null; j.state = 'error'; j.error = e.message; });
  c.on('close', () => {
    j.child = null; if (j.state === 'cancelled') return;
    if (!j.ok) { j.state = 'error'; j.error = (err.trim() || 'The photo scan stopped unexpectedly').slice(0, 500); return; }
    const g = new Map(); let id = 0;
    for (const l of fs.readFileSync(out, 'utf8').split(/\r?\n/)) { if (!l) continue; const [k, p, size, mtime, w, h, th] = l.split('\t'); if (!g.has(k)) g.set(k, []); g.get(k).push({ id: id++, path: p, size: +size, mtime: +mtime, w: +w, h: +h, thumb: th }); }
    j.groups = [...g.values()]; j.state = 'done'; j.finished = Date.now();
  });
  return status();
}
const status = () => job && { root: job.root, level: job.level, state: job.state, phase: job.phase, done: job.done, total: job.total, photos: job.photos || 0, skipped: job.skipped, online: job.online, error: job.error, elapsed: ((job.finished || Date.now()) - job.started) / 1000 };
const cancel = () => { if (job && job.child) { job.state = 'cancelled'; job.child.kill(); } };
const result = () => ({ status: status(), groups: job ? job.groups : [] });
function thumb(id) { for (const g of job ? job.groups : []) for (const f of g) if (f.id === id) return /^\d+\.jpg$/.test(f.thumb) ? path.join(store.file('thumbs'), f.thumb) : null; return null; }
// After recycling, drop the files that are gone.
function prune() { if (job) job.groups = job.groups.map(g => g.filter(f => fs.existsSync(f.path))).filter(g => g.length > 1); }
module.exports = { start, status, cancel, result, thumb, prune };

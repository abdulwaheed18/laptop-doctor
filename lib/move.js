'use strict';
// Move a big folder to another drive and leave a junction behind, so programs still find it.
// Order: copy → compare every file by content → rename the original → junction. The original copy is only
// deleted later, when the user asks for it.
const fs = require('fs'), fsp = fs.promises, path = require('path'), crypto = require('crypto');
const store = require('./store');
const FILE = 'moves.json', PARENT = 'Moved by Laptop Doctor';
const list = () => store.read(FILE, []);
const save = r => { const l = list().filter(x => x.id !== r.id); l.unshift(r); store.write(FILE, l); };
const isLink = p => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };
const isDir = p => { try { const s = fs.lstatSync(p); return s.isDirectory() && !s.isSymbolicLink(); } catch { return false; } };
let job = null;

async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const x = items[i++]; await fn(x); } })); }
async function walk(root) {
  const out = { files: [], dirs: [], size: 0 }, queue = [''];
  while (queue.length) {
    const rel = queue.pop();
    for (const e of await fsp.readdir(path.join(root, rel), { withFileTypes: true })) {
      const r = path.join(rel, e.name);
      if (e.isSymbolicLink()) throw new Error(`This folder contains a link (${r}), so it can’t be moved safely.`);
      if (e.isDirectory()) { out.dirs.push(r); queue.push(r); }
      else if (e.isFile()) out.files.push(r);
      else throw new Error(`Unsupported item: ${r}`);
    }
  }
  const files = []; await pool(out.files, 32, async r => { const s = await fsp.lstat(path.join(root, r)); files.push({ rel: r, size: s.size, mtime: s.mtimeMs }); out.size += s.size; });
  out.files = files.sort((a, b) => a.rel < b.rel ? -1 : 1);
  return out;
}
function same(a, b) {
  if (a.files.length !== b.files.length || a.dirs.length !== b.dirs.length) return false;
  return a.files.every((f, i) => f.rel === b.files[i].rel && f.size === b.files[i].size && Math.abs(f.mtime - b.files[i].mtime) < 2);
}
const sha = (p, j) => new Promise((res, rej) => {
  const h = crypto.createHash('sha1'), s = fs.createReadStream(p, { highWaterMark: 1 << 20 });
  s.on('data', d => { h.update(d); if (j.cancel) s.destroy(new Error('Cancelled')); }); s.on('end', () => res(h.digest('hex'))); s.on('error', rej);
});
async function copyVerified(from, to, j) {
  j.phase = 'Listing files';
  const m = await walk(from); j.total = m.size; j.files = m.files.length;
  const st = await fsp.statfs(path.parse(to).root);
  if (st.bavail * st.bsize < m.size * 1.02 + 2 * 2 ** 30) throw new Error('Not enough free space on the destination drive (it needs the folder size plus 2 GB).');
  await fsp.mkdir(path.dirname(to), { recursive: true });
  await fsp.mkdir(to); j.created = to;                       // fails if it exists, so nothing is overwritten
  for (const d of m.dirs) await fsp.mkdir(path.join(to, d), { recursive: true });
  j.phase = 'Copying'; j.done = 0;
  await pool(m.files, 6, async f => { if (j.cancel) throw new Error('Cancelled'); await fsp.copyFile(path.join(from, f.rel), path.join(to, f.rel), fs.constants.COPYFILE_EXCL); j.done += f.size; });
  j.phase = 'Checking every file'; j.done = 0;
  await pool(m.files, 4, async f => {
    if (j.cancel) throw new Error('Cancelled');
    const [a, b] = await Promise.all([sha(path.join(from, f.rel), j), sha(path.join(to, f.rel), j)]);
    if (a !== b) throw new Error(`The copy of ${f.rel} is different from the original. Nothing was changed.`);
    j.done += f.size;
  });
  return m;
}
async function renameBusy(a, b) {
  for (let i = 0; ; i++) {
    try { return await fsp.rename(a, b); }
    catch (e) {
      if (i < 4) { await new Promise(r => setTimeout(r, 500)); continue; }
      throw new Error(`A program is using ${a}. Close the programs that use it and try again. Nothing was changed.`);
    }
  }
}
function begin(info, fn) {
  if (job && job.state === 'running') throw new Error('Another folder is being moved. Wait until it finishes.');
  const j = job = Object.assign({ state: 'running', phase: 'Starting', done: 0, total: 0, cancel: false, created: null }, info);
  fn(j).then(() => { j.state = 'done'; }, async e => {
    // Only ever remove the unfinished copy this job created itself.
    if (j.created) await fsp.rm(j.created, { recursive: true, force: true }).catch(() => {});
    j.state = 'error'; j.error = e.message;
  });
  return status();
}
function start(from, letter, onDone) {
  if (!isDir(from)) throw new Error(isLink(from) ? 'This folder is already a link to another place.' : 'Folder not found');
  const base = path.join(`${letter}:\\`, PARENT, path.basename(from)); let to = base;
  for (let i = 2; fs.existsSync(to); i++) to = `${base}-${i}`;
  return begin({ kind: 'move', from, to }, async j => {
    const m = await copyVerified(from, to, j);
    j.phase = 'Switching over';
    const old = `${from}.old-${Date.now()}`;
    const rec = { id: crypto.randomBytes(6).toString('hex'), from, to, size: m.size, files: m.files.length, movedAt: Date.now(), state: 'switching', old, extra: [old] };
    save(rec);
    try {
      await renameBusy(from, old);
      if (!same(m, await walk(old))) throw new Error('Files changed while they were being copied. Nothing was moved; close programs that use the folder and try again.');
      await fsp.symlink(to, from, 'junction');
      if ((await fsp.readdir(from)).length !== (await fsp.readdir(old)).length) throw new Error('The link could not be read.');
    } catch (e) {
      if (isLink(from)) await fsp.unlink(from);
      if (!fs.existsSync(from) && fs.existsSync(old)) await renameBusy(old, from);
      store.write(FILE, list().filter(x => x.id !== rec.id));
      throw e;
    }
    j.created = null; rec.state = 'moved'; save(rec); j.id = rec.id; onDone(rec);
  });
}
function back(id, onDone) {
  const rec = list().find(x => x.id === id && x.state === 'moved'); if (!rec) throw new Error('Move not found');
  if (!isLink(rec.from)) throw new Error(`${rec.from} is no longer a link, so it was left alone.`);
  if (path.resolve(fs.readlinkSync(rec.from)).replace(/\\+$/, '').toLowerCase() !== rec.to.toLowerCase()) throw new Error('The link now points somewhere else, so it was left alone.');
  return begin({ kind: 'back', from: rec.to, to: rec.from }, async j => {
    // Always bring back the current files, because programs may have changed them since the move.
    const tmp = `${rec.from}.returning-${Date.now()}`;
    const m = await copyVerified(rec.to, tmp, j);
    j.phase = 'Switching over';
    if (!same(m, await walk(rec.to))) throw new Error('Files changed while they were being copied. Close programs that use the folder and try again.');
    await fsp.unlink(rec.from);                               // removes the link only
    try { await renameBusy(tmp, rec.from); } catch (e) { await fsp.symlink(rec.to, rec.from, 'junction'); throw e; }
    j.created = null; rec.state = 'back'; rec.extra = [...rec.extra.filter(p => isDir(p)), rec.to]; save(rec); onDone(rec);
  });
}
async function finalize(id) {
  const rec = list().find(x => x.id === id); if (!rec) throw new Error('Move not found');
  if (job && job.state === 'running') throw new Error('Wait until the current move finishes.');
  const live = rec.state === 'moved' ? rec.to : rec.from;
  if (!isDir(live)) throw new Error(`The folder in use (${live}) can’t be found, so the other copy was kept.`);
  if (rec.state === 'moved' && !isLink(rec.from)) throw new Error('The link is missing, so the old copy was kept.');
  let freed = 0;
  for (const p of rec.extra) {
    if (path.resolve(p).toLowerCase() === path.resolve(live).toLowerCase() || !isDir(p)) continue;
    await fsp.rm(p, { recursive: true, force: true, maxRetries: 2 }); freed += rec.size;
  }
  rec.extra = []; if (rec.state === 'back') store.write(FILE, list().filter(x => x.id !== id)); else save(rec);
  return { ok: true, freed, rec };
}
// If the PC lost power in the middle of the switch, put the original folder back.
function recover() {
  for (const r of list().filter(x => x.state === 'switching')) {
    try {
      if (isLink(r.from) && isDir(r.to)) { r.state = 'moved'; save(r); continue; }
      if (!fs.existsSync(r.from) && isDir(r.old)) fs.renameSync(r.old, r.from);
      if (isDir(r.from)) { r.state = 'back'; r.extra = isDir(r.to) ? [r.to] : []; save(r); }
    } catch (e) { console.error('Move recovery:', e.message); }
  }
}
const status = () => job && { kind: job.kind, state: job.state, phase: job.phase, done: job.done, total: job.total, files: job.files, from: job.from, to: job.to, error: job.error || null };
const cancel = () => { if (job && job.state === 'running') job.cancel = true; };
const records = () => list().filter(r => r.state !== 'switching').map(r => ({ id: r.id, from: r.from, to: r.to, size: r.size, files: r.files, movedAt: r.movedAt, state: r.state, extra: r.extra.filter(isDir), ok: r.state === 'moved' ? isLink(r.from) && isDir(r.to) : isDir(r.from) }));
module.exports = { start, back, finalize, recover, status, cancel, records, isLink };

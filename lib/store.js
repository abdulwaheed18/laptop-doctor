'use strict';
// Local data (settings, activity log, move records). Nothing here leaves the PC.
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const DATA = process.env.LD_DATA || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'LaptopDoctor');
const file = n => path.join(DATA, n);
function read(name, fallback) {
  try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); }
  catch (e) {
    // Keep a damaged file for inspection instead of overwriting it.
    if (e.code !== 'ENOENT') { try { fs.renameSync(file(name), file(`${name}.damaged-${Date.now()}`)); } catch {} }
    return fallback;
  }
}
function write(name, value) {
  fs.mkdirSync(DATA, { recursive: true });
  const tmp = file(`${name}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
  fs.renameSync(tmp, file(name));
}
const log = {
  all: () => read('activity.json', []),
  add(e) { const l = log.all(); const x = Object.assign({ id: crypto.randomBytes(6).toString('hex'), time: Date.now(), detail: '', undo: null }, e); l.unshift(x); write('activity.json', l.slice(0, 1000)); return x; },
  patch(id, p) { const l = log.all(); const x = l.find(i => i.id === id); if (x) { Object.assign(x, p); write('activity.json', l); } return x; },
  clear: () => write('activity.json', []),
};
module.exports = { DATA, file, read, write, log };

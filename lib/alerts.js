'use strict';
// One-shot background check. Windows Task Scheduler starts it, so nothing stays in memory between checks.
const os = require('os'); const store = require('./store');
const DEFAULTS = { hours: 6, diskPct: 10, memPct: 90, uptimeDays: 7 };
const LIMITS = { hours: [1, 24], diskPct: [3, 40], memPct: [60, 99], uptimeDays: [1, 60] };
const settings = () => Object.assign({}, DEFAULTS, store.read('alerts-settings.json', {}));
function save(p) { const s = settings(); for (const k in LIMITS) if (p[k] != null) { const n = Math.round(+p[k]); if (!(n >= LIMITS[k][0] && n <= LIMITS[k][1])) throw new Error(`Enter a value from ${LIMITS[k][0]} to ${LIMITS[k][1]}.`); s[k] = n; } store.write('alerts-settings.json', s); return s; }
async function check(o, hw, samples = 5) {
  const s = settings(), items = []; let mem = 0;
  for (let i = 0; i < samples; i++) { if (i) await new Promise(r => setTimeout(r, 2000)); mem += 100 * (1 - os.freemem() / os.totalmem()) / samples; }
  for (const v of o.volumes) { const p = 100 * v.free / v.size; if (p < s.diskPct) items.push({ key: 'disk-' + v.letter, days: 1, title: `Drive ${v.letter}: is almost full (${p.toFixed(0)}% free)`, page: 'clean' }); }
  if (mem >= s.memPct) items.push({ key: 'mem', days: 1, title: `Memory is ${Math.round(mem)}% full`, page: 'procs' });
  for (const d of o.disks) if (d.health && d.health !== 'Healthy') items.push({ key: 'ssd', days: 1, title: `Disk problem: ${d.name} reports ${d.health}. Back up your files`, page: 'hw' });
  for (const d of hw ? hw.ssd : []) if (d.wear >= 90) items.push({ key: 'wear', days: 7, title: `${d.name} has used ${d.wear}% of its rated life`, page: 'hw' });
  if (o.uptimeSec > s.uptimeDays * 86400) items.push({ key: 'up', days: 3, title: `Not restarted for ${Math.floor(o.uptimeSec / 86400)} days`, page: 'dash' });
  const b = hw && hw.battery; if (b && b.design && b.full / b.design < .4) items.push({ key: 'bat', days: 30, title: `Battery holds only ${Math.round(100 * b.full / b.design)}% of its original capacity`, page: 'hw' });
  return items;
}
async function run(o, hw, notify, samples) {
  const items = await check(o, hw, samples), st = store.read('alerts-state.json', { sent: {} }), now = Date.now();
  // Don't repeat the same warning until its own waiting time has passed.
  const due = notify ? items.filter(i => now - (st.sent[i.key] || 0) > i.days * 864e5 - 36e5) : [];
  if (due.length) { await notify(due.length === 1 ? due[0].title : `${due.length} things need attention`, due.length === 1 ? 'Open Laptop Doctor to see what to do.' : due.map(i => i.title).join('\n')); for (const i of due) st.sent[i.key] = now; }
  for (const k in st.sent) if (!items.some(i => i.key === k)) delete st.sent[k];
  st.last = { at: now, items, notified: due.length }; store.write('alerts-state.json', st);
  return st.last;
}
module.exports = { settings, save, run, last: () => store.read('alerts-state.json', {}).last || null };

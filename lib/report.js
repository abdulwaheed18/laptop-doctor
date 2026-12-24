'use strict';
// PDF health report. Leaves out the service tag, user name, PC name and folder paths so it can be shared.
const fs = require('fs'), path = require('path'), os = require('os'), { execFile } = require('child_process');
const store = require('./store');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const edge = () => [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean).map(p => path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find(p => fs.existsSync(p));
function html({ o, hw, score, recs, fmt, updates }) {
  const row = (a, b) => `<tr><td>${esc(a)}</td><td>${esc(b)}</td></tr>`;
  const b = hw && hw.battery, sev = { bad: 'Fix soon', warn: 'Improve', info: 'Optional', good: 'Good' };
  return `<!doctype html><meta charset="utf-8"><title>Laptop health report</title><style>
  @page{size:A4;margin:16mm}body{font:13px "Segoe UI",sans-serif;color:#17203a;margin:0}h1{margin:0;font-size:25px}h2{font-size:15px;margin:22px 0 8px;color:#2350b8}
  .top{display:flex;justify-content:space-between;align-items:center;border-bottom:3px solid #3f6bff;padding-bottom:14px}.score{font-size:42px;font-weight:700;color:#2350b8}.score small{font-size:14px;color:#5a6480}
  table{width:100%;border-collapse:collapse}td{padding:6px 8px;border-bottom:1px solid #dfe4f2;vertical-align:top}td:first-child{width:34%;color:#4c587c}
  .r{border:1px solid #dfe4f2;border-left:4px solid #3f6bff;border-radius:6px;padding:8px 12px;margin-bottom:7px;break-inside:avoid}.r.bad{border-left-color:#d2313f}.r.warn{border-left-color:#d9770a}.r.good{border-left-color:#12905a}
  .r b{display:block}.r span{color:#4c587c}.r i{float:right;font-style:normal;font-size:11px;color:#5a6480}footer{margin-top:22px;font-size:11px;color:#5a6480}</style>
  <div class="top"><div><h1>Laptop health report</h1><div>${esc(o.model)} · ${esc(new Date().toLocaleString())}</div></div><div class="score">${esc(score)} <small>/ 100</small></div></div>
  <h2>What to improve</h2>${recs.map(r => `<div class="r ${esc(r.sev)}"><i>${sev[r.sev] || ''}</i><b>${esc(r.title)}</b><span>${esc(r.detail)}</span></div>`).join('')}
  <h2>System</h2><table>${row('Windows', `${o.os} (build ${o.build})`)}${row('Processor', o.cpu)}${row('Memory', fmt(o.ramTotal))}${row('Running since last restart', `${(o.uptimeSec / 86400).toFixed(1)} days`)}${updates ? row('App updates available', updates.items) : ''}</table>
  <h2>Storage</h2><table>${o.volumes.map(v => row(`Drive ${v.letter}:`, `${fmt(v.free)} free of ${fmt(v.size)} (${Math.round(100 * v.free / v.size)}%)`)).join('')}${(hw ? hw.ssd : o.disks).map(d => row(d.name, `${d.health}${d.wear != null ? ` · ${d.wear}% of rated life used` : ''}${d.temp ? ` · ${d.temp} °C` : ''}${d.hours ? ` · ${d.hours} hours on` : ''}`)).join('')}</table>
  ${b && b.design ? `<h2>Battery</h2><table>${row('Capacity now', `${(b.full / 1000).toFixed(1)} Wh of ${(b.design / 1000).toFixed(1)} Wh when new (${Math.round(100 * b.full / b.design)}%)`)}${b.cycles ? row('Charge cycles', b.cycles) : ''}</table>` : ''}
  <footer>Made with Laptop Doctor. Advice comes from built-in rules. No service tag, user name or folder paths are included.</footer>`;
}
async function make(data) {
  const exe = edge(); if (!exe) throw new Error('Microsoft Edge is needed to create the PDF and was not found.');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-report-'));
  try {
    const src = path.join(work, 'report.html'), tmp = path.join(work, 'report.pdf'); fs.writeFileSync(src, html(data));
    await new Promise(res => execFile(exe, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', `--user-data-dir=${path.join(work, 'profile')}`, '--no-pdf-header-footer', `--print-to-pdf=${tmp}`, 'file:///' + src.replace(/\\/g, '/')], { timeout: 60000, windowsHide: true }, () => res()));
    if (!fs.existsSync(tmp)) throw new Error('Edge could not create the PDF. Try again.');
    let dir = process.env.LD_REPORTS || path.join(os.homedir(), 'Downloads'); if (!fs.existsSync(dir)) dir = store.DATA;
    const n = new Date(), base = `Laptop health report ${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
    for (let i = 1; ; i++) { const out = path.join(dir, base + (i > 1 ? ` (${i})` : '') + '.pdf'); try { fs.copyFileSync(tmp, out, fs.constants.COPYFILE_EXCL); return out; } catch (e) { if (e.code !== 'EEXIST') throw e; } }
  } finally { fs.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }, () => {}); }
}
module.exports = { make };

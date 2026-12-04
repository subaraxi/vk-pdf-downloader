// Builds "Failed downloads.md" from the download state (S.dl).
// Per folder: tried / downloaded / failed, then each failed file with its size and reason.
// Used by background.js (importScripts) and by the node tests.

function reportWhy(msg) {
  msg = String(msg || '');
  if (msg.includes('SERVER_FAILED')) return "VK's file server refuses it (HTTP 504). Broken on VK";
  if (msg.includes('text/html')) return 'Deleted on VK ("file not available or deleted")';
  if (msg.includes('NETWORK')) return 'Network dropped. Press Retry failed';
  return msg;
}

function reportSeries(path, root = 'VK-Downloads') {
  path = String(path || '').replace(/\\/g, '/');
  const i = path.indexOf(root + '/');
  if (i < 0) return ['Uncategorized', path.split('/').pop() || ''];
  const rel = path.slice(i + root.length + 1);
  const cut = rel.lastIndexOf('/');
  return cut < 0 ? ['Uncategorized', rel] : [rel.slice(0, cut), rel.slice(cut + 1)];
}

function buildFailedReport(dl, now = new Date(), root = 'VK-Downloads') {
  const ok = {}, bad = {};
  for (const d of Object.values(dl.done || {})) {
    const s = reportSeries(d.path, root)[0];
    ok[s] = (ok[s] || 0) + 1;
  }
  for (const f of Object.values(dl.failed || {})) {
    const [s, name] = reportSeries(f.item && f.item.path, root);
    const mirrors = (f.item && Array.isArray(f.item.mirrors)) ? f.item.mirrors : [];
    (bad[s] = bad[s] || []).push([name, (f.item && f.item.size) || 0, reportWhy(f.msg), mirrors]);
  }
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const series = Object.keys(bad).sort(cmp);
  const nOk = Object.values(ok).reduce((a, b) => a + b, 0);
  const nBad = series.reduce((a, s) => a + bad[s].length, 0);
  const pad = (n) => String(n).padStart(2, '0');
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][now.getMonth()];
  const when = `${pad(now.getDate())} ${mon} ${now.getFullYear()} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const L = ['# Failed downloads', '',
    `Written ${when} by the PDF Downloader for VK Topics extension, each time the download queue finishes.`, '',
    `**${nOk} downloaded, ${nBad} failed, in ${series.length} folders.** ` +
    'Only folders with at least one failed file are listed. "Tried" counts only files you ticked and downloaded.', '',
    `| Folder (in \`${root}/\`) | Tried | Downloaded | Failed |`, '|---|---|---|---|'];
  for (const s of series) L.push(`| ${s} | ${(ok[s] || 0) + bad[s].length} | ${ok[s] || 0} | ${bad[s].length} |`);
  L.push('');
  for (const s of series) {
    L.push(`## ${s}`);
    L.push(`${(ok[s] || 0) + bad[s].length} tried · ${ok[s] || 0} downloaded · ${bad[s].length} failed`);
    L.push('');
    for (const [name, size, why, mirrors] of bad[s].sort((a, b) => cmp(a[0], b[0]) || a[1] - b[1] || cmp(a[2], b[2]))) {
      L.push(`- ✗ \`${name}\` (${Math.round(size / 1e6)} MB): ${why}`);
      for (const m of mirrors) L.push(`  - Mirror: ${m}`);
    }
    L.push('');
  }
  return { text: L.join('\n'), nOk, nBad, nSeries: series.length };
}

if (typeof module !== 'undefined') module.exports = { buildFailedReport, reportSeries, reportWhy };

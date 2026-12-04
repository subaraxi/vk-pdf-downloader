// Side panel: shows the scanned tree with checkboxes, sends commands to background.js.
const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);
const ROOT_FOLDER = 'VK-Downloads'; // keep in sync with background.js
const EMPTY_HTML = `<div class="empty">
  <p><b>How to use</b></p>
  <ol>
    <li>Open a VK discussion topic (an address like <code>vk.com/topic-123_456</code>).</li>
    <li>Choose how many levels of linked topics to follow, then press <b>Scan this page</b>.</li>
    <li>Tick the files you want and press <b>Download selected</b>.</li>
  </ol>
  <p class="small">Files are saved in your Downloads folder under <code>${ROOT_FOLDER}/</code>, in sub-folders that match the topics.</p>
</div>`;

function loadOpenSet() {
  try {
    const parsed = JSON.parse(localStorage.getItem('open') || '[]');
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

let S = { nodes: {}, roots: [], scan: {}, dl: { queue: [], active: {}, done: {}, failed: {} } };
const selected = new Set();       // docKeys ticked by you
const open = loadOpenSet();       // expanded topics
let progress = {};                // downloadId -> {received,total}
let tabUrl = '';
let filterQ = '';
let filterExt = '';
let filterState = '';

// ---------- formatting ----------
function gb(bytes) {
  if (!bytes) return '0 MB';
  return bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(1) + ' GB' : Math.round(bytes / 1024 ** 2) + ' MB';
}
function esc(s) { return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// ---------- tree helpers ----------
// Caches rebuilt once per redraw (so big trees stay cheap).
let subCache = new Map();   // topic key -> all PDFs under it
let statusMap = new Map();  // docKey -> 'done' | 'fail' | 'run' | 'queued'
let activeByDoc = new Map(); // docKey -> download id
let doneFingerprints = new Set(); // normalized "name::size" for cross-topic duplicate radar

function fingerprint(name, size) {
  const sz = Number(size) || 0;
  if (!sz) return '';
  return `${String(name || '').toLowerCase().replace(/\s+/g, ' ').trim()}::${sz}`;
}

function detectGaps(files) {
  const primaryRe = /(?:^|[\s._\-(\[])(?:tome|vol(?:ume)?|t|#|n[°o]?)\.?\s*0*(\d+)(?=$|[\s._\-)\]])/i;
  const fallbackRe = /(?:^|[\s._\-(\[])v\.?\s*0*(\d+)(?!\.\d{1,2}(?=$|[\s._\-)\]]))(?=$|[\s._\-)\]])/i;
  const nums = new Set();
  for (const f of files || []) {
    const raw = typeof f === 'string' ? f : (f && f.name) || '';
    const cleaned = raw
      .replace(/\.(?:pdf|cbz|cbr|epub|djvu|zip|rar)$/i, '')
      .replace(/(?<!\d)(?:480|576|720|1080|1440|2160|4320)[pi](?=$|[\s._\-)\]])/gi, ' ')
      .replace(/(?<!\d)\d{3,4}\s*x\s*\d{3,4}(?=$|[\s._\-)\]])/gi, ' ')
      .replace(/(?<!\d)\d{2,4}\s*(?:dpi|px)(?=$|[\s._\-)\]])/gi, ' ')
      .replace(/(?:^|[\s._\-(\[])(?:2|4|8)k(?=$|[\s._\-)\]])/gi, ' ')
      .replace(/(?:^|[\s._\-(\[])(?:19|20)\d{2}(?=$|[\s._\-)\]])/g, ' ');
    const m = cleaned.match(primaryRe) || cleaned.match(fallbackRe);
    if (!m) continue;
    const n = Number(m[1]);
    if (Number.isInteger(n) && n > 0 && n <= 999 && !(n >= 1900 && n <= 2099)) nums.add(n);
  }
  if (nums.size < 2) return [];
  let min = Infinity, max = -Infinity;
  for (const n of nums) {
    if (n < min) min = n;
    if (n > max) max = n;
  }
  if (max - min > 100) return [];
  const start = min <= 3 ? 1 : min;
  const missing = [];
  for (let i = start; i <= max; i++) {
    if (!nums.has(i)) missing.push(i);
  }
  return missing;
}

function rebuildCaches() {
  subCache = new Map();
  statusMap = new Map();
  activeByDoc = new Map();
  doneFingerprints = new Set();
  for (const q of S.dl.queue) statusMap.set(q.docKey, 'queued');
  for (const [id, a] of Object.entries(S.dl.active)) { statusMap.set(a.docKey, 'run'); activeByDoc.set(a.docKey, id); }
  for (const k of Object.keys(S.dl.failed)) statusMap.set(k, 'fail');
  for (const [k, d] of Object.entries(S.dl.done)) {
    statusMap.set(k, 'done');
    const fp = fingerprint(d && d.name, d && d.size);
    if (fp) doneFingerprints.add(fp);
  }
  for (const n of Object.values(S.nodes)) {
    for (const p of n.pdfs || []) {
      if (S.dl.done[p.docKey]) {
        const fp = fingerprint(p.name, p.size);
        if (fp) doneFingerprints.add(fp);
      }
    }
  }
}
function subtreePdfs(key, guard = new Set()) {
  if (subCache.has(key)) return subCache.get(key);
  const n = S.nodes[key];
  if (!n || guard.has(key)) return [];
  guard.add(key);
  const out = [...(n.pdfs || [])];
  for (const c of n.children || []) out.push(...subtreePdfs(c, guard));
  subCache.set(key, out);
  return out;
}
function statusOf(docKey) { return statusMap.get(docKey) || ''; }
function isDup(p) {
  return statusOf(p.docKey) !== 'done' && p.size > 0 && doneFingerprints.has(fingerprint(p.name, p.size));
}
function pruneSelected() {
  if (!selected.size) return;
  const selectable = new Set();
  for (const rootKey of S.roots) {
    for (const p of subtreePdfs(rootKey)) {
      if (statusOf(p.docKey) !== 'done' && !isDup(p)) selectable.add(p.docKey);
    }
  }
  for (const docKey of [...selected]) {
    if (!selectable.has(docKey)) selected.delete(docKey);
  }
}
function activeIdOf(docKey) { return activeByDoc.get(docKey); }
function isFiltering() { return Boolean(filterQ || filterExt || filterState); }
function matchesFilter(p) {
  if (filterQ && !String(p.name || '').toLowerCase().includes(filterQ)) return false;
  if (filterExt && (p.ext || 'pdf').toLowerCase() !== filterExt) return false;
  if (filterState) {
    const st = statusOf(p.docKey);
    if (filterState === 'new' && !p.isNew) return false;
    if (filterState === 'todo' && (st === 'done' || isDup(p))) return false;
    if (filterState === 'fail' && st !== 'fail') return false;
  }
  return true;
}

// ---------- render ----------
function renderNode(key, guard) {
  const n = S.nodes[key];
  if (!n || guard.has(key)) return '';
  guard.add(key);
  const filtering = isFiltering();
  const allSub = subtreePdfs(key);
  const pdfs = filtering ? allSub.filter(matchesFilter) : allSub;
  if (filtering && !pdfs.length) return '';
  const localPdfs = filtering ? (n.pdfs || []).filter(matchesFilter) : (n.pdfs || []);
  const want = pdfs.filter((p) => statusOf(p.docKey) !== 'done' && !isDup(p));
  const have = pdfs.length - want.length;
  const sel = want.filter((p) => selected.has(p.docKey)).length;
  const isOpen = filtering || open.has(key);
  const hasKids = (n.children || []).length || localPdfs.length;
  const name = n.parent ? (n.label || n.title || key) : (n.title || n.label || key);
  const gaps = detectGaps(n.pdfs || []);
  const gapBadge = gaps.length
    ? ` · <span class="badge-gap" title="Missing: ${gaps.join(', ')}">Missing: ${gaps.length > 5 ? `${gaps.slice(0, 5).join(', ')} +${gaps.length - 5}` : gaps.join(', ')}</span>`
    : '';
  const meta = n.scanned
    ? `${pdfs.length} file${pdfs.length === 1 ? '' : 's'} · ${gb(pdfs.reduce((s, p) => s + (p.size || 0), 0))}${have ? ` · ✓ ${have}` : ''}${gapBadge}`
    : 'not scanned';
  let h = `<div class="node" data-key="${esc(key)}"><div class="line">
    <span class="tog" data-tog="${esc(key)}">${hasKids ? (isOpen ? '▾' : '▸') : ''}</span>
    <input type="checkbox" data-node="${esc(key)}" ${want.length && sel === want.length ? 'checked' : ''} ${want.length ? '' : 'disabled'}>
    <span class="name" data-tog="${esc(key)}" title="${esc(n.title || '')}">${esc(name)}</span>
    <span class="meta">${meta}</span>
    ${have > 0 ? `<button class="forget-btn" data-forget-node="${esc(key)}" title="Forget downloaded status for all files in this topic">↺</button>` : ''}
    ${n.parent ? '' : `<button class="x" data-remove="${esc(key)}" title="Remove from list">✕</button>`}
  </div>`;
  if (n.error) h += `<div class="err">${esc(n.error)}</div>`;
  if (isOpen) {
    h += '<div class="kids">';
    for (const c of n.children || []) h += renderNode(c, guard);
    for (const p of localPdfs) {
      const st = statusOf(p.docKey);
      const dup = isDup(p);
      let badge = '';
      if (st === 'done') badge = `<span class="st-done">✓ have</span> <button class="forget-btn" data-forget-doc="${esc(p.docKey)}" title="Forget downloaded status so you can re-download">↺</button>`;
      else if (dup) badge = '<span class="badge-dup" title="Already downloaded from another topic">≈ dup</span>';
      else if (st === 'fail') {
        const failMsg = (S.dl.failed[p.docKey] && S.dl.failed[p.docKey].msg) || '';
        badge = `<span class="st-fail" title="${esc(failMsg)}">✗ failed</span>`;
        const rawMirrors = (p.mirrors && p.mirrors.length)
          ? p.mirrors
          : ((S.dl.failed[p.docKey] && S.dl.failed[p.docKey].item && S.dl.failed[p.docKey].item.mirrors) || []);
        const mirrors = rawMirrors.filter((m) => /^https?:\/\//i.test(m));
        if (mirrors.length) {
          badge += mirrors.map((m, i) => ` <a class="mirror-link" href="${esc(m)}" target="_blank" rel="noopener">${mirrors.length > 1 ? `mirror ${i + 1}` : 'mirror'}</a>`).join('');
        }
      }
      else if (st === 'queued') badge = '<span class="meta">queued</span>';
      else if (st === 'run') {
        const pr = progress[activeIdOf(p.docKey)];
        badge = `<span class="st-run">⬇ ${pr && pr.total ? Math.floor((100 * pr.received) / pr.total) + '%' : '…'}</span>`;
      }
      const newBadge = p.isNew ? '<span class="st-new">NEW</span>' : '';
      const extBadge = p.ext && p.ext !== 'pdf' ? `<span class="badge-ext">${esc(p.ext)}</span>` : '';
      h += `<div class="pdf">
        <span class="tog"></span>
        <input type="checkbox" data-doc="${esc(p.docKey)}" ${selected.has(p.docKey) ? 'checked' : ''} ${st === 'done' || dup ? 'disabled' : ''}>
        <span class="name" title="${esc(p.name)}">${esc(p.name)}</span>
        ${newBadge}${extBadge}<span class="meta">${gb(p.size)}</span> ${badge}
      </div>`;
    }
    h += '</div>';
  }
  return h + '</div>';
}

function render() {
  rebuildCaches();
  pruneSelected();
  const tree = $('tree');
  const scroll = tree.scrollTop;
  if (!S.roots.length) {
    tree.innerHTML = EMPTY_HTML;
  } else {
    const guard = new Set();
    const html = S.roots.map((k) => renderNode(k, guard)).join('');
    tree.innerHTML = html || '<p class="empty">No matching files.</p>';
    // indeterminate state for partly-ticked topics
    const filtering = isFiltering();
    for (const cb of tree.querySelectorAll('input[data-node]')) {
      const allSub = subtreePdfs(cb.dataset.node);
      const visible = filtering ? allSub.filter(matchesFilter) : allSub;
      const want = visible.filter((p) => statusOf(p.docKey) !== 'done' && !isDup(p));
      const sel = want.filter((p) => selected.has(p.docKey)).length;
      cb.indeterminate = sel > 0 && sel < want.length;
    }
  }
  tree.scrollTop = scroll;

  // scan status
  const sc = S.scan || {};
  const total = (sc.done || 0) + (sc.queue ? sc.queue.length : 0);
  const allPdfs = S.roots.flatMap((k) => subtreePdfs(k));
  $('scanStatus').textContent = sc.running
    ? `Scanning ${sc.done + 1}/${total}: ${sc.current || ''} · found ${allPdfs.length} files (${gb(allPdfs.reduce((s, p) => s + (p.size || 0), 0))})`
    : sc.message || '';
  $('stopBtn').hidden = !sc.running;
  $('continueBtn').hidden = sc.running || !(sc.queue && sc.queue.length);

  // selection
  let bytes = 0;
  const sizeOf = new Map(allPdfs.map((p) => [p.docKey, p.size]));
  for (const k of selected) bytes += sizeOf.get(k) || 0;
  $('selInfo').textContent = selected.size ? `Selected: ${selected.size} files · ${gb(bytes)}` : 'Nothing selected';
  $('dlBtn').disabled = !selected.size;

  // downloads
  const d = S.dl;
  const nActive = Object.keys(d.active).length;
  const nFail = Object.keys(d.failed).length;
  const queuedBytes = d.queue.reduce((s, q) => s + (q.size || 0), 0);
  $('dlInfo').textContent =
    `Downloading ${nActive} · queued ${d.queue.length} (${gb(queuedBytes)}) · done ${Object.keys(d.done).length}` +
    (nFail ? ` · failed ${nFail}` : '') + (d.paused ? ' · PAUSED' : '');
  $('pauseBtn').textContent = d.paused ? 'Resume' : 'Pause';
  $('retryBtn').hidden = !nFail;
  $('retryBtn').textContent = `Retry failed (${nFail})`;
}

let renderTimer = null;
// Background changes redraw at most every 2 s; your own clicks redraw at once.
function scheduleRender() { if (!renderTimer) renderTimer = setTimeout(() => { renderTimer = null; render(); }, 2000); }

// ---------- data ----------
function apply(got) {
  let stateChanged = false;
  if ('nodes' in got) { S.nodes = got.nodes || {}; stateChanged = true; }
  if ('roots' in got) { S.roots = got.roots || []; stateChanged = true; }
  if ('scan' in got) S.scan = got.scan || {};
  if ('dl' in got) {
    S.dl = Object.assign({ queue: [], active: {}, done: {}, failed: {}, paused: false }, got.dl || {});
    stateChanged = true;
  }
  if (stateChanged) {
    rebuildCaches();
    pruneSelected();
  }
}
async function reload() {
  apply(await chrome.storage.local.get(['nodes', 'roots', 'scan', 'dl']));
  render();
}
// only the keys that changed, taken straight from the change event (no re-read of the whole tree)
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  const got = {};
  for (const [k, v] of Object.entries(changes)) got[k] = v.newValue;
  apply(got);
  scheduleRender();
});

async function pollProgress() {
  const ids = Object.keys(S.dl.active).map(Number);
  if (ids.length) {
    const next = {};
    for (const id of ids) {
      const [d] = await chrome.downloads.search({ id });
      if (d) next[id] = { received: d.bytesReceived, total: d.totalBytes || d.fileSize };
    }
    progress = next;
    scheduleRender();
  } else if (Object.keys(progress).length) {
    progress = {};
  }
}
setInterval(pollProgress, 1000);
setInterval(() => send({ cmd: 'wake' }).catch(() => {}), 20000); // keeps background awake while panel is open

async function updateTab() {
  const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  tabUrl = (t && t.url) || '';
  const ok = /vk\.(com|ru)\/topic-?\d+_\d+/.test(tabUrl);
  $('scanBtn').disabled = !ok;
  $('tabInfo').textContent = ok
    ? `This tab: ${(t.title || '').split('|')[0].trim()}`
    : 'Open a VK discussion topic (vk.com/topic-…) to scan it.';
}
chrome.tabs.onActivated.addListener(updateTab);
// No "tabs" permission: URL/title are only visible for VK tabs, so refresh on any change.
chrome.tabs.onUpdated.addListener((_id, info) => { if (info.url || info.title || info.status) updateTab(); });
chrome.windows.onFocusChanged.addListener(() => updateTab());

// ---------- events ----------
$('tree').addEventListener('click', async (e) => {
  const t = e.target;
  if (t.dataset.tog) {
    open.has(t.dataset.tog) ? open.delete(t.dataset.tog) : open.add(t.dataset.tog);
    localStorage.setItem('open', JSON.stringify([...open]));
    render();
  } else if (t.dataset.remove) {
    const key = t.dataset.remove;
    const r = await send({ cmd: 'removeRoot', key });
    if (r && r.ok) {
      S.roots = S.roots.filter((k) => k !== key);
      render();
    } else showError(r);
  } else if (t.dataset.forgetDoc) {
    const r = await send({ cmd: 'forgetDone', docKeys: [t.dataset.forgetDoc] });
    if (r && r.ok) {
      delete S.dl.done[t.dataset.forgetDoc];
      render();
    } else showError(r);
  } else if (t.dataset.forgetNode) {
    const keys = [...new Set(
      subtreePdfs(t.dataset.forgetNode)
        .filter((p) => statusOf(p.docKey) === 'done')
        .map((p) => p.docKey)
    )];
    if (keys.length && confirm('Forget downloaded status for ' + keys.length + ' file(s) in this topic?')) {
      const r = await send({ cmd: 'forgetDone', docKeys: keys });
      if (r && r.ok) {
        for (const k of keys) delete S.dl.done[k];
        render();
      } else showError(r);
    }
  }
});
$('tree').addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.doc) {
    t.checked ? selected.add(t.dataset.doc) : selected.delete(t.dataset.doc);
  } else if (t.dataset.node) {
    const allSub = subtreePdfs(t.dataset.node);
    const list = isFiltering() ? allSub.filter(matchesFilter) : allSub;
    for (const p of list) {
      if (statusOf(p.docKey) === 'done' || isDup(p)) continue;
      t.checked ? selected.add(p.docKey) : selected.delete(p.docKey);
    }
  }
  render();
});

$('searchInput').oninput = () => { filterQ = $('searchInput').value.trim().toLowerCase(); render(); };
$('extFilter').onchange = () => { filterExt = $('extFilter').value; render(); };
$('stateFilter').onchange = () => { filterState = $('stateFilter').value; render(); };

function showError(r) { if (r && !r.ok && r.error) alert(r.error); }

$('scanBtn').onclick = async () => {
  const r = await send({ cmd: 'scan', url: tabUrl, maxDepth: Number($('depth').value) });
  showError(r);
  const key = (tabUrl.match(/topic(-?\d+_\d+)/) || [])[1];
  if (key) { open.add(key); localStorage.setItem('open', JSON.stringify([...open])); }
};
$('stopBtn').onclick = () => send({ cmd: 'stopScan' });
$('continueBtn').onclick = async () => showError(await send({ cmd: 'continueScan' }));
$('dlBtn').onclick = async () => {
  const r = await send({ cmd: 'download', docKeys: [...selected], saveInfo: Boolean($('saveInfoCb') && $('saveInfoCb').checked) });
  showError(r);
  selected.clear();
  render();
};
$('pauseBtn').onclick = () => send({ cmd: S.dl.paused ? 'resume' : 'pause' });
$('retryBtn').onclick = () => send({ cmd: 'retryFailed' });
$('cancelBtn').onclick = () => { if (confirm('Stop running downloads and empty the queue? Finished files stay.')) send({ cmd: 'cancelAll' }); };
$('folderBtn').onclick = () => chrome.downloads.showDefaultFolder();
$('clearBtn').onclick = async () => {
  if (!confirm('Delete everything this extension has stored (scanned topics, download history, settings)?\nFiles already downloaded stay on your computer.')) return;
  const r = await send({ cmd: 'clearAll' });
  if (!r || !r.ok) { showError(r); return; }
  selected.clear(); open.clear(); localStorage.clear();
  if (saveInfoCb) saveInfoCb.checked = false;
  await reload();
};

$('csvBtn').onclick = async () => {
  const rows = [['root', 'folder', 'file', 'size_MB', 'date', 'status', 'link']];
  const guard = new Set();
  const walk = (key, path, rootName) => {
    const n = S.nodes[key];
    if (!n || guard.has(key)) return;
    guard.add(key);
    const name = n.parent ? (n.label || n.title) : (n.title || n.label);
    const here = [...path, name];
    for (const p of n.pdfs || []) {
      rows.push([rootName || name, here.join(' / '), p.name, ((p.size || 0) / 1024 ** 2).toFixed(1), p.date, ({ done: 'downloaded', fail: 'failed', run: 'downloading', queued: 'queued' }[statusOf(p.docKey)] || 'not downloaded'), p.href]);
    }
    for (const c of n.children || []) walk(c, here, rootName || name);
  };
  for (const r of S.roots) walk(r, [], '');
  const csv = '\uFEFF' + rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  try {
    await chrome.downloads.download({ url, filename: `${ROOT_FOLDER}/catalog.csv`, conflictAction: 'overwrite', saveAs: false });
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
};

$('ariaBtn').onclick = async () => {
  let docKeys;
  if (selected.size > 0) {
    docKeys = [...selected];
  } else {
    const seen = new Set();
    docKeys = [];
    const filtering = isFiltering();
    for (const r of S.roots) {
      const allSub = subtreePdfs(r);
      const list = filtering ? allSub.filter(matchesFilter) : allSub;
      for (const p of list) {
        if (statusOf(p.docKey) === 'done' || isDup(p) || seen.has(p.docKey)) continue;
        seen.add(p.docKey);
        docKeys.push(p.docKey);
      }
    }
  }
  if (!docKeys.length) { alert('No files to export.'); return; }
  const r = await send({ cmd: 'buildAria2', docKeys });
  if (!r || !r.ok) { showError(r); return; }
  if (!r.count) { alert('No files to export.'); return; }
  const url = URL.createObjectURL(new Blob([r.text], { type: 'text/plain;charset=utf-8' }));
  try {
    await chrome.downloads.download({ url, filename: `${ROOT_FOLDER}/aria2c-queue.txt`, conflictAction: 'overwrite', saveAs: false });
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
};

const saveInfoCb = $('saveInfoCb');
if (saveInfoCb) {
  saveInfoCb.checked = localStorage.getItem('saveInfo') === '1';
  saveInfoCb.onchange = () => localStorage.setItem('saveInfo', saveInfoCb.checked ? '1' : '0');
}

updateTab();
reload();
send({ cmd: 'wake' }).catch(() => {});

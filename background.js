// PDF Downloader for VK Topics — background service worker.
// Two jobs:
//   1. SCAN: fetch topic pages one by one (no tab), read them with vkparse.js,
//      follow links to other topics (up to the chosen depth), and store the tree.
//   2. DOWNLOAD: a queue that runs 2 downloads at a time through chrome.downloads and
//      saves each file under  VK-Downloads/<Topic>/<Sub-topic>/…/<file>.pdf
// Everything is kept in chrome.storage.local on this device (survives a browser restart).
// Nothing is ever sent anywhere except the VK pages and files you ask for.

const PAGE_SIZE = 20;          // VK shows 20 posts per topic page (?offset=0,20,40…)
const MAX_PAGES = 200;         // safety stop per topic
const PARALLEL_DOWNLOADS = 2;
const ROOT_FOLDER = 'VK-Downloads';

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// ---------- state ----------
let S = null; // { nodes, roots, scan, dl }
let loadPromise = null;

const EMPTY = () => ({
  nodes: {},
  roots: [],
  scan: { running: false, queue: [], done: 0, current: '', message: '', maxDepth: 2, host: 'vk.ru' },
  dl: { queue: [], active: {}, done: {}, failed: {}, paused: false },
});

async function load() {
  if (S) return S;
  if (!loadPromise) {
    loadPromise = chrome.storage.local.get(['nodes', 'roots', 'scan', 'dl']).then((got) => {
      const base = EMPTY();
      S = {
        nodes: (got && got.nodes) || base.nodes,
        roots: Array.isArray(got && got.roots) ? got.roots : base.roots,
        scan: Object.assign(base.scan, (got && got.scan) || {}),
        dl: Object.assign(base.dl, (got && got.dl) || {}),
      };
      return S;
    }).catch((e) => {
      loadPromise = null;
      throw e;
    });
  }
  return loadPromise;
}
async function save(...keys) {
  const out = {};
  for (const k of keys.length ? keys : ['nodes', 'roots', 'scan', 'dl']) out[k] = S[k];
  await chrome.storage.local.set(out);
}

// ---------- helpers ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function topicKeyFromUrl(url) {
  const m = String(url).match(/vk\.(?:com|ru)\/topic(-?\d+)_(\d+)/);
  return m ? `${m[1]}_${m[2]}` : null;
}

function hostFromUrl(url) {
  const m = String(url || '').match(/\b(vk\.(?:com|ru))\b/i);
  return m ? m[1].toLowerCase() : 'vk.ru';
}

// Names must be valid on Windows, macOS and Linux. Windows is the strictest:
// no <>:"/\|?*, no trailing dot/space, no reserved device names, and paths over
// ~260 characters fail (the user's Downloads folder itself takes ~30-60 of those).
const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i;
const MAX_DIR = 120;   // VK-Downloads/<topic>/<sub-topic>/... (relative to Downloads)
const MAX_PATH = 180;  // dir + "/" + file name

function cut(s, max) {
  // Count and cut by UTF-16 units (what Windows counts) without splitting an emoji in half.
  if (s.length <= max) return s;
  let out = '';
  for (const ch of s) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

function clean(s, max = 80) {
  const strip = (x) => x.replace(/\s+/g, ' ').trim().replace(/^[.\s]+|[.\s]+$/g, '');
  s = strip(String(s || '')
    .normalize('NFC')
    .replace(/[\/\\]/g, ' - ')
    .replace(/[<>:"|?*~\x00-\x1f\x7f]/g, '_'));
  s = strip(cut(s, max));
  if (WIN_RESERVED.test(s)) s = '_' + s;
  return s || '_';
}
function cleanFile(name, ext = 'pdf', max = 150) {
  const safeExt = String(ext || 'pdf').toLowerCase().replace(/[^a-z0-9]/g, '') || 'pdf';
  const base = String(name).replace(new RegExp(`\\.${safeExt}$`, 'i'), '');
  return clean(base, Math.max(20, max - safeExt.length - 1)) + '.' + safeExt;
}

function folderChain(nodeKey) {
  const chain = [];
  let k = nodeKey;
  const guard = new Set();
  while (k && S.nodes[k] && !guard.has(k)) {
    guard.add(k);
    const n = S.nodes[k];
    chain.unshift(n.parent ? (n.label || n.title) : (n.title || n.label));
    k = n.parent;
  }
  // Shorten every folder name evenly until the whole chain fits in MAX_DIR. This depends
  // only on the topic chain, so all files of one topic always land in the same folder.
  let max = 80;
  let parts = chain.map((c) => clean(c, max));
  const len = (p) => [ROOT_FOLDER, ...p].join('/').length;
  while (len(parts) > MAX_DIR && max > 12) {
    max -= 4;
    parts = chain.map((c) => clean(c, max));
  }
  return parts;
}

function pdfTarget(nodeKey, pdf) {
  const ext = pdf.ext || 'pdf';
  const dir = [ROOT_FOLDER, ...folderChain(nodeKey)].join('/');
  const out = cleanFile(pdf.name, ext, Math.min(150, MAX_PATH - dir.length - 1));
  return { ext, dir, out, path: `${dir}/${out}` };
}

function findPdf(docKey) {
  for (const n of Object.values(S.nodes)) {
    const p = (n.pdfs || []).find((x) => x.docKey === docKey);
    if (p) return { node: n, pdf: p };
  }
  return null;
}

function fileFingerprint(name, size) {
  const sz = Number(size) || 0;
  if (!sz) return '';
  return `${String(name || '').toLowerCase().replace(/\s+/g, ' ').trim()}::${sz}`;
}

// Keep the service worker awake while a scan is running.
let heartbeat = null;
function keepAlive(on) {
  if (on && !heartbeat) heartbeat = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  if (!on && heartbeat) { clearInterval(heartbeat); heartbeat = null; }
}

// ---------- scanning ----------
// No tab is opened: each topic page is fetched as plain HTML and read with vkparse.js.
importScripts('vkparse.js', 'report.js');
let crawling = false;
const fetchDelay = () => 1200 + Math.floor(Math.random() * 900); // 1.2–2.1 s jitter
let topicsSinceSave = 0;

async function fetchTopicPage(key, offset, host) {
  const h = host || (S.nodes[key] && S.nodes[key].host) || S.scan.host || 'vk.ru';
  const url = `https://${h}/topic${key}?offset=${offset}`;
  let html = '';
  try {
    const res = await fetch(url, { credentials: 'include' });
    html = await res.text();
  } catch (e) {
    throw new Error(`Network error on ${url} (${e.message || e}). Press Continue scan to try again.`);
  }
  const r = vkParseTopicHtml(html, key);
  if (r.error) {
    throw new Error(`VK did not send the topic data for ${url}. Open that address in a normal tab (VK may want a captcha or a login), then press Continue scan.`);
  }
  return r;
}

async function refreshDocUrl(nodeKey, docKey) {
  const node = S.nodes[nodeKey];
  if (!node) return null;
  const host = node.host || S.scan.host || 'vk.ru';
  let count = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = await fetchTopicPage(nodeKey, page * PAGE_SIZE, host);
    count = Math.max(count, r.count);
    const hit = r.pdfs.find((p) => p.docKey === docKey);
    if (hit && hit.href) {
      const stored = (node.pdfs || []).find((p) => p.docKey === docKey);
      if (stored) stored.href = hit.href;
      await save('nodes');
      return hit.href;
    }
    if ((page + 1) * PAGE_SIZE >= count) break;
    await sleep(fetchDelay());
  }
  return null;
}

async function scanTopic(key, depth) {
  const node = S.nodes[key];
  if (!node) return;
  const host = S.scan.host || node.host || 'vk.ru';
  const prevCount = node.postCount || 0;
  const isIncremental = prevCount > 0 && Array.isArray(node.pdfs);
  const pdfs = new Map();
  const existingKeys = new Set();
  if (isIncremental) {
    for (const p of node.pdfs) {
      existingKeys.add(p.docKey);
      pdfs.set(p.docKey, { ...p, isNew: false });
    }
  }
  const links = new Map();
  let title = node.title;
  let count = 0;

  if (!S.scan.running) return;
  S.scan.current = `${node.label || node.title || key} — page 1`;
  await save('scan');
  const r0 = await fetchTopicPage(key, 0, host);
  if (r0.title) title = r0.title;
  const firstPost = r0.firstPost || '';
  count = Math.max(count, r0.count);
  for (const l of r0.links) if (!links.has(l.key)) links.set(l.key, l);
  for (const p of r0.pdfs) {
    if (existingKeys.has(p.docKey)) pdfs.set(p.docKey, { ...pdfs.get(p.docKey), ...p, isNew: false });
    else if (!pdfs.has(p.docKey)) pdfs.set(p.docKey, isIncremental ? { ...p, isNew: true } : p);
  }

  const shouldPaginate = isIncremental ? count > prevCount : count > PAGE_SIZE;
  if (shouldPaginate) {
    const startPage = isIncremental ? Math.max(1, Math.floor(prevCount / PAGE_SIZE)) : 1;
    if (startPage * PAGE_SIZE < count) {
      await sleep(fetchDelay());
      for (let page = startPage; page < MAX_PAGES; page++) {
        if (!S.scan.running) return;
        S.scan.current = `${node.label || node.title || key} — page ${page + 1}`;
        await save('scan');
        const r = await fetchTopicPage(key, page * PAGE_SIZE, host);
        count = Math.max(count, r.count);
        for (const l of r.links) if (!links.has(l.key)) links.set(l.key, l);
        for (const p of r.pdfs) {
          if (existingKeys.has(p.docKey)) pdfs.set(p.docKey, { ...pdfs.get(p.docKey), ...p, isNew: false });
          else if (!pdfs.has(p.docKey)) pdfs.set(p.docKey, isIncremental ? { ...p, isNew: true } : p);
        }
        if ((page + 1) * PAGE_SIZE >= count) break;
        await sleep(fetchDelay());
      }
    }
  }

  if (!S.nodes[key] || !S.scan.running) return;
  node.title = title;
  if (firstPost) node.firstPost = firstPost;
  node.host = host;
  node.postCount = count;
  node.pdfs = [...pdfs.values()];
  node.scanned = true;
  node.error = '';

  const childSet = new Set(isIncremental ? (node.children || []) : []);
  if (!isIncremental) node.children = [];
  else if (!Array.isArray(node.children)) node.children = [];

  const ancestors = new Set();
  for (let a = key; a && S.nodes[a] && !ancestors.has(a); a = S.nodes[a].parent) ancestors.add(a);
  for (const l of links.values()) {
    if (!S.nodes[l.key]) {
      S.nodes[l.key] = { key: l.key, label: l.label, title: '', parent: key, depth: depth + 1, children: [], pdfs: [], scanned: false, host };
    } else if (S.nodes[l.key].parent === null && !ancestors.has(l.key)) {
      // a topic you scanned on its own earlier now moves under its real parent
      Object.assign(S.nodes[l.key], { parent: key, label: l.label, depth: depth + 1 });
      S.roots = S.roots.filter((r) => r !== l.key);
    }
    if (S.nodes[l.key].parent === key && !childSet.has(l.key)) {
      childSet.add(l.key);
      node.children.push(l.key);
    }
  }

  if (depth < S.scan.maxDepth) {
    const queuedKeys = new Set(S.scan.queue.map((q) => q.key));
    for (const childKey of node.children) {
      if (S.nodes[childKey] && !S.nodes[childKey].scanned && !queuedKeys.has(childKey)) {
        queuedKeys.add(childKey);
        S.scan.queue.push({ key: childKey, depth: depth + 1 });
      }
    }
  }
}

async function crawl() {
  if (crawling) return;
  crawling = true;
  keepAlive(true);
  try {
    while (S.scan.running && S.scan.queue.length) {
      const { key, depth } = S.scan.queue[0];
      const node = S.nodes[key];
      if (node && !node.scanned) {
        try {
          await scanTopic(key, depth);
        } catch (e) {
          node.error = String(e.message || e);
          S.scan.running = false;
          S.scan.message = `Stopped at "${node.label || node.title || key}": ${node.error} `;
          await save();
          break;
        }
        if (!S.scan.running) break; // stopped mid-topic: keep it in the queue
      }
      if (S.scan.queue.length && S.scan.queue[0].key === key) {
        S.scan.queue.shift();
        S.scan.done++;
      }
      if (++topicsSinceSave >= 10) { topicsSinceSave = 0; await save(); } else await save('scan');
      await sleep(fetchDelay());
    }
    if (!S.scan.queue.length) {
      S.scan.running = false;
      S.scan.current = '';
      S.scan.message = 'Scan finished.';
      await save();
    }
  } finally {
    crawling = false;
    keepAlive(false);
  }
}

async function startScan(url, maxDepth) {
  const key = topicKeyFromUrl(url);
  if (!key) throw new Error('This tab is not a VK topic page (…/topic-123_456).');
  const host = hostFromUrl(url);
  S.scan.host = host;
  S.scan.maxDepth = Number.isInteger(maxDepth) ? maxDepth : 2;
  if (!S.nodes[key]) S.nodes[key] = { key, label: '', title: '', parent: null, depth: 0, children: [], pdfs: [], scanned: false, host };
  const n = S.nodes[key];
  // a re-scan of a known root refreshes it and everything under it
  // (only down to the chosen depth; deeper topics keep what they already have)
  const stack = [[key, 0]];
  const seen = new Set();
  while (stack.length) {
    const [k, d] = stack.pop();
    if (!S.nodes[k] || seen.has(k) || d > S.scan.maxDepth) continue;
    seen.add(k);
    S.nodes[k].scanned = false;
    S.nodes[k].host = host;
    for (const c of S.nodes[k].children || []) stack.push([c, d + 1]);
  }
  if (n.parent && S.nodes[n.parent]) {
    S.nodes[n.parent].children = (S.nodes[n.parent].children || []).filter((c) => c !== key);
  }
  n.parent = null; n.depth = 0;
  if (!S.roots.includes(key)) S.roots.push(key);
  S.scan.queue = [{ key, depth: 0 }];
  S.scan.done = 0;
  S.scan.running = true;
  S.scan.message = '';
  await save();
  crawl();
}

// ---------- downloading ----------
// Other extensions listening to onDeterminingFilename can cause the browser to ignore the
// `filename` we pass to chrome.downloads.download(), saving the file directly in ~/Downloads
// under the server's name. So we also answer onDeterminingFilename, for OUR downloads only.
const pendingByUrl = new Map(); // url -> path, set just before chrome.downloads.download()

async function writeTopicInfo(node) {
  if (!node || !node.firstPost || node.infoWritten) return false;
  const title = node.title || node.label || node.key;
  const host = node.host || S.scan.host || 'vk.ru';
  const md = `# ${title}\nSource: https://${host}/topic${node.key}\n\n${node.firstPost}\n`;
  const url = 'data:text/markdown;charset=utf-8,' + encodeURIComponent(md);
  const path = [ROOT_FOLDER, ...folderChain(node.key), '_info.md'].join('/');
  pendingByUrl.set(url, path);
  try {
    await chrome.downloads.download({ url, filename: path, conflictAction: 'overwrite', saveAs: false });
    node.infoWritten = true;
    return true;
  } catch (e) {
    pendingByUrl.delete(url);
    console.warn('_info.md not written:', node.key, e);
    return false;
  } finally {
    setTimeout(() => pendingByUrl.delete(url), 60000);
  }
}

async function enqueue(docKeys, saveInfo = false) {
  let added = 0;
  const queued = new Set(S.dl.queue.map((q) => q.docKey));
  const active = new Set(Object.values(S.dl.active).map((a) => a.docKey));
  const doneFingerprints = new Set();
  for (const [doneKey, d] of Object.entries(S.dl.done)) {
    let name = d && d.name;
    let size = d && d.size;
    if (!name || !size) {
      const found = findPdf(doneKey);
      if (found) { name = found.pdf.name; size = found.pdf.size; }
    }
    const fp = fileFingerprint(name, size);
    if (fp) doneFingerprints.add(fp);
  }
  const enqueuedNodeKeys = new Set();
  for (const docKey of docKeys) {
    if (S.dl.done[docKey] || queued.has(docKey) || active.has(docKey)) continue;
    const f = findPdf(docKey);
    if (!f) continue;
    const fp = fileFingerprint(f.pdf.name, f.pdf.size);
    if (fp && doneFingerprints.has(fp)) continue;
    if (fp) doneFingerprints.add(fp);
    const { ext, path } = pdfTarget(f.node.key, f.pdf);
    S.dl.queue.push({
      docKey,
      nodeKey: f.node.key,
      ext,
      refreshed: false,
      url: f.pdf.href,
      path,
      size: f.pdf.size,
      name: f.pdf.name,
      mirrors: f.pdf.mirrors || [],
    });
    enqueuedNodeKeys.add(f.node.key);
    delete S.dl.failed[docKey];
    added++;
  }
  if (saveInfo && enqueuedNodeKeys.size) {
    let wroteInfo = false;
    for (const nodeKey of enqueuedNodeKeys) {
      if (await writeTopicInfo(S.nodes[nodeKey])) wroteInfo = true;
    }
    if (wroteInfo) await save('nodes');
  }
  await save('dl');
  pump();
  return added;
}

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  if (item.byExtensionId !== chrome.runtime.id) return; // not ours: leave it alone
  (async () => {
    try {
      await load();
      const itemUrl = item.url || '';
      const a = S.dl.active[item.id];
      let path = a && a.path;
      if (a && a.url) pendingByUrl.delete(a.url);
      if (pendingByUrl.has(itemUrl)) {
        if (!path) path = pendingByUrl.get(itemUrl);
        pendingByUrl.delete(itemUrl);
      }
      let conflictAction = 'uniquify';
      if (path && (path.endsWith('/_info.md') || path === `${ROOT_FOLDER}/Failed downloads.md`)) {
        conflictAction = 'overwrite';
      }
      if (!path && (/^data:text\/markdown/.test(itemUrl) || /markdown/.test(item.mime || ''))) {
        path = `${ROOT_FOLDER}/Failed downloads.md`; // written by writeFailedReport()
        conflictAction = 'overwrite';
      }
      if (!path && itemUrl.startsWith('blob:') && /csv/.test(item.mime || '')) {
        path = `${ROOT_FOLDER}/catalog.csv`;
        conflictAction = 'overwrite';
      }
      if (!path && itemUrl.startsWith('blob:') && /text\/plain/.test(item.mime || '')) {
        path = `${ROOT_FOLDER}/aria2c-queue.txt`;
        conflictAction = 'overwrite';
      }
      if (path) suggest({ filename: path, conflictAction });
      else suggest();
    } catch (e) {
      console.warn('onDeterminingFilename error:', e);
      suggest();
    }
  })();
  return true; // we answer asynchronously
});

const TEXT_EXTS = new Set(['txt', 'md', 'csv', 'json', 'html', 'htm']);
function isInvalidMime(mime, ext) {
  const m = String(mime || '').toLowerCase().split(';')[0].trim();
  const e = String(ext || 'pdf').toLowerCase();
  if (TEXT_EXTS.has(e)) return false;
  return m === 'text/html' || m === 'application/json' || m === 'text/plain';
}

let pumping = false;
let pumpAgain = false;
async function pump() {
  if (pumping) { pumpAgain = true; return; }
  pumping = true;
  try {
    do {
      pumpAgain = false;
      while (!S.dl.paused && Object.keys(S.dl.active).length < PARALLEL_DOWNLOADS && S.dl.queue.length) {
        const item = S.dl.queue.shift();
        if (S.dl.done[item.docKey]) continue;
        try {
          pendingByUrl.set(item.url, item.path);
          const id = await chrome.downloads.download({ url: item.url, filename: item.path, conflictAction: 'uniquify', saveAs: false });
          S.dl.active[id] = item;
        } catch (e) {
          pendingByUrl.delete(item.url);
          S.dl.failed[item.docKey] = { msg: String(e.message || e), item };
        }
        await save('dl');
      }
    } while (pumpAgain);
  } finally {
    pumping = false;
  }
}

async function finish(id, state, error) {
  const item = S.dl.active[id];
  if (!item) return;
  delete S.dl.active[id];
  pendingByUrl.delete(item.url);
  if (state === 'complete') {
    const [d] = await chrome.downloads.search({ id: Number(id) });
    const mime = (d && d.mime) || '';
    if (isInvalidMime(mime, item.ext)) {
      await removeLeftover(id, 'complete'); // the saved VK error/API response
      if (!item.refreshed && item.nodeKey) {
        try {
          const freshUrl = await refreshDocUrl(item.nodeKey, item.docKey);
          if (freshUrl && freshUrl !== item.url) {
            item.url = freshUrl;
            item.refreshed = true;
            S.dl.queue.unshift(item);
            await save('dl');
            pump();
            return;
          }
        } catch (e) {
          console.warn('JIT URL refresh failed', item.docKey, e);
        }
      }
      S.dl.failed[item.docKey] = { msg: `VK sent "${mime}", not a document (logged out, or the link expired). Re-scan the topic, then retry.`, item };
    } else {
      S.dl.done[item.docKey] = { path: (d && d.filename) || item.path, at: Date.now(), name: item.name, size: item.size };
    }
  } else {
    const why = {
      SERVER_FAILED: "VK's file server refused this file (some old uploads are broken). Retry later; if it keeps failing, the file is gone on VK.",
      NETWORK_FAILED: 'Network dropped. Press Retry failed.',
      NETWORK_TIMEOUT: 'Network timed out. Press Retry failed.',
      NETWORK_DISCONNECTED: 'Network dropped. Press Retry failed.',
      FILE_NO_SPACE: 'Disk is full.',
      USER_CANCELED: 'Cancelled.',
    }[error];
    S.dl.failed[item.docKey] = { msg: why ? `${why} (${error})` : error || 'interrupted', item };
    await removeLeftover(id, 'interrupted'); // the partial "Unconfirmed NNN.crdownload"
  }
  await save('dl');
  pump();
  if (!S.dl.queue.length && !Object.keys(S.dl.active).length) scheduleFailedReport();
}

// A failed download leaves a file behind: VK's error page saved as .html (complete, wrong type),
// or a partial "Unconfirmed NNN.crdownload" (interrupted). Delete it; Retry failed downloads from scratch anyway.
async function removeLeftover(id, state) {
  id = Number(id);
  try {
    if (state === 'complete') await chrome.downloads.removeFile(id);
    else await chrome.downloads.cancel(id); // cancelling an interrupted download deletes its partial file
  } catch (e) {
    console.warn('leftover not removed', id, e);
  }
  chrome.downloads.erase({ id }).catch(() => {}); // and drop it from the browser's downloads list
}

// When the queue has finished: write VK-Downloads/Failed downloads.md (per folder: tried, downloaded, failed + why).
// Waits 3 s so several downloads ending together write it once.
let reportTimer = null;
function scheduleFailedReport() {
  clearTimeout(reportTimer);
  reportTimer = setTimeout(writeFailedReport, 3000);
}
async function writeFailedReport() {
  await load();
  if (S.dl.queue.length || Object.keys(S.dl.active).length) return; // started again meanwhile
  const { text } = buildFailedReport(S.dl, new Date(), ROOT_FOLDER);
  const url = 'data:text/markdown;charset=utf-8,' + encodeURIComponent(text);
  const path = `${ROOT_FOLDER}/Failed downloads.md`;
  try {
    await chrome.downloads.download({ url, filename: path, conflictAction: 'overwrite', saveAs: false });
  } catch (e) {
    console.warn('Failed downloads.md not written:', e);
  }
}

chrome.downloads.onChanged.addListener(async (delta) => {
  await load();
  if (!S.dl.active[delta.id]) return;
  if (delta.state && delta.state.current === 'complete') finish(delta.id, 'complete');
  else if (delta.state && delta.state.current === 'interrupted') finish(delta.id, 'interrupted', delta.error && delta.error.current);
});

// After a restart: check the downloads we thought were running.
let reconciling = false;
async function reconcile() {
  if (reconciling) return;
  reconciling = true;
  try {
    await load();
    for (const id of Object.keys(S.dl.active)) {
      const [d] = await chrome.downloads.search({ id: Number(id) });
      if (!d) {
        if (S.dl.active[id]) {
          S.dl.queue.unshift(S.dl.active[id]);
          delete S.dl.active[id];
        }
      }
      else if (d.state === 'complete') await finish(id, 'complete');
      else if (d.state === 'interrupted') await finish(id, 'interrupted', d.error);
    }
    await save('dl');
    pump();
    if (S.scan.running) crawl();
  } finally {
    reconciling = false;
  }
}

function pruneOrphanedNodes() {
  const reachable = new Set();
  const stack = [...S.roots];
  while (stack.length) {
    const k = stack.pop();
    if (!k || reachable.has(k) || !S.nodes[k]) continue;
    reachable.add(k);
    for (const c of S.nodes[k].children || []) stack.push(c);
  }
  for (const k of Object.keys(S.nodes)) {
    if (!reachable.has(k)) delete S.nodes[k];
  }
  if (Array.isArray(S.scan.queue) && S.scan.queue.length) {
    S.scan.queue = S.scan.queue.filter((q) => reachable.has(q.key));
    if (!S.scan.queue.length && S.scan.running) {
      S.scan.running = false;
      S.scan.current = '';
    }
  }
}
chrome.runtime.onStartup.addListener(reconcile);
chrome.runtime.onInstalled.addListener(reconcile);

// ---------- messages from the side panel ----------
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  (async () => {
    await load();
    switch (msg.cmd) {
      case 'wake':
        if (S.scan.running && !crawling) crawl();
        pump();
        return { ok: true };
      case 'scan':
        await startScan(msg.url, msg.maxDepth);
        return { ok: true };
      case 'stopScan':
        S.scan.running = false;
        S.scan.message = 'Scan stopped. Press Continue scan to go on.';
        await save();
        return { ok: true };
      case 'continueScan':
        if (!S.scan.queue.length) return { ok: false, error: 'Nothing left to scan.' };
        S.scan.running = true; S.scan.message = '';
        for (const q of S.scan.queue) if (S.nodes[q.key]) S.nodes[q.key].error = '';
        await save();
        crawl();
        return { ok: true };
      case 'download':
        return { ok: true, added: await enqueue(msg.docKeys || [], Boolean(msg.saveInfo)) };
      case 'pause':
        S.dl.paused = true;
        for (const id of Object.keys(S.dl.active)) await chrome.downloads.pause(Number(id)).catch(() => {});
        await save('dl');
        return { ok: true };
      case 'resume':
        S.dl.paused = false;
        for (const id of Object.keys(S.dl.active)) await chrome.downloads.resume(Number(id)).catch(() => {});
        await save('dl');
        pump();
        return { ok: true };
      case 'cancelAll':
        for (const id of Object.keys(S.dl.active)) await chrome.downloads.cancel(Number(id)).catch(() => {});
        S.dl.active = {}; S.dl.queue = [];
        pendingByUrl.clear();
        await save('dl');
        return { ok: true };
      case 'retryFailed': {
        const keys = Object.keys(S.dl.failed);
        S.dl.failed = {};
        return { ok: true, added: await enqueue(keys) };
      }
      case 'removeRoot': {
        S.roots = S.roots.filter((k) => k !== msg.key);
        pruneOrphanedNodes();
        // Last tree removed: drop the stale "Scan finished." line above the empty panel.
        if (!S.roots.length && !S.scan.running) S.scan.message = '';
        await save('roots', 'nodes', 'scan');
        return { ok: true };
      }
      case 'clearAll': {
        // Privacy: wipe everything this extension stored. Files already on disk are not touched.
        S.scan.running = false;
        for (const id of Object.keys(S.dl.active)) await chrome.downloads.cancel(Number(id)).catch(() => {});
        pendingByUrl.clear();
        S = EMPTY();
        await chrome.storage.local.clear();
        await save();
        return { ok: true };
      }
      case 'forgetDone': {
        for (const k of msg.docKeys || []) delete S.dl.done[k];
        await save('dl');
        return { ok: true };
      }
      case 'buildAria2': {
        const header = [
          '# Run from ~/Downloads:',
          `# aria2c -i ${ROOT_FOLDER}/aria2c-queue.txt -j 4 -x 4 -c --auto-file-renaming=false`,
        ].join('\n');
        const blocks = [];
        const seen = new Set();
        for (const docKey of msg.docKeys || []) {
          if (seen.has(docKey)) continue;
          seen.add(docKey);
          const f = findPdf(docKey);
          if (!f || !f.pdf.href) continue;
          const { dir, out } = pdfTarget(f.node.key, f.pdf);
          blocks.push(`${f.pdf.href}\n  dir=${dir}\n  out=${out}`);
        }
        const text = blocks.length ? `${header}\n\n${blocks.join('\n\n')}\n` : `${header}\n`;
        return { ok: true, text, count: blocks.length };
      }
      default:
        return { ok: false, error: 'unknown command' };
    }
  })().then(reply, (e) => reply({ ok: false, error: String(e.message || e) }));
  return true;
});

load().then(reconcile);

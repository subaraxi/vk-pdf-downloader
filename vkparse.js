// Reads a VK topic page's raw HTML (no tab, no images, no VK JavaScript run).
// VK puts its own API answers in the page:  window.cur.apiPrefetchCache = [ {method, request, response}, … ]
//   board.getTopics   -> the topic title
//   board.getComments -> the posts on this page (text + attachments) and the total post count
// Used by background.js (importScripts) and by the node tests.

function vkFindPrefetch(html) {
  // the name also appears inside VK's own code, so look for the assignment "= ["
  const m = /window\.cur\.apiPrefetchCache\s*=\s*\[/.exec(html);
  if (!m) return null;
  const start = m.index + m[0].length - 1;
  // walk to the matching ] while skipping strings
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(html.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

// VK's API text is HTML-escaped ("N&amp;B" means "N&B")
function vkDecode(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (m, n) => {
      const cp = Number(n);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10FFFF ? String.fromCodePoint(cp) : m;
    })
    .replace(/&#x([0-9a-f]+);/gi, (m, n) => {
      const cp = parseInt(n, 16);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10FFFF ? String.fromCodePoint(cp) : m;
    })
    .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function vkCleanLabel(s) {
  return String(s)
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^[^\p{L}\p{N}("'«]+/u, '')   // leading ♥, bullets, dashes, spaces
    .replace(/[\s:\-–—]+$/, '')
    .trim();
}

function vkTopicLinks(text, groupId, selfKey, out, seen) {
  // [https://vk.com/topic-1_2|Label]  or  [topic-1_2|Label]
  const wiki = /\[(?:https?:\/\/(?:m\.)?vk\.(?:com|ru)\/)?topic(-?\d+)_(\d+)[^|\]]*\|([^\]]+)\]/g;
  let m;
  while ((m = wiki.exec(text))) add(m[1], m[2], m[3]);
  // plain URLs, label = rest of the line
  for (const line of String(text).split('\n')) {
    const re = /(?:https?:\/\/)?(?:m\.)?vk\.(?:com|ru)\/topic(-?\d+)_(\d+)\S*/g;
    let u;
    while ((u = re.exec(line))) add(u[1], u[2], line.replace(u[0], ''));
  }
  function add(g, id, label) {
    if (g !== groupId) return;
    const key = `${g}_${id}`;
    if (key === selfKey || seen.has(key)) return;
    seen.add(key);
    out.push({ key, label: vkCleanLabel(label) });
  }
}

const ALLOWED_EXTS = new Set(['pdf', 'cbz', 'cbr', 'epub', 'djvu', 'zip', 'rar']);

const MIRROR_RE = /https?:\/\/(?:www\.)?(?:disk\.yandex\.(?:ru|com)|yadi\.sk|cloud\.mail\.ru|mega\.nz|mediafire\.com|drive\.google\.com)(?:\/[^\s<>'"\]|]*)?/gi;

function vkExtractMirrors(text) {
  const out = [];
  const seen = new Set();
  const str = String(text || '');
  MIRROR_RE.lastIndex = 0;
  let m;
  while ((m = MIRROR_RE.exec(str))) {
    const url = m[0].replace(/[.,;:)\]}]+$/, '');
    if (url && !seen.has(url)) {
      seen.add(url);
      out.push(url);
    }
  }
  return out;
}

// -> { title, count, links:[{key,label}], pdfs:[{docKey,href,name,ext,size,date,mirrors?}], firstPost }  or  { error }
function vkParseTopicHtml(html, topicKey) {
  const cache = vkFindPrefetch(html);
  if (!cache) return { error: 'no-data' };
  const groupId = topicKey.split('_')[0];
  const topics = cache.find((c) => c.method === 'board.getTopics');
  const comments = cache.find((c) => c.method === 'board.getComments');
  if (!comments || !comments.response) return { error: 'no-comments' };
  const title = topics && topics.response && topics.response.items && topics.response.items[0]
    ? vkDecode(topics.response.items[0].title) : '';
  const items = comments.response.items || [];
  const firstPost = items.length ? vkDecode(items[0].text).trim().slice(0, 4000) : '';
  const links = [], seen = new Set(), pdfs = [], seenDocs = new Set();
  for (const post of items) {
    const decodedText = vkDecode(post.text);
    vkTopicLinks(decodedText, groupId, topicKey, links, seen);
    const postMirrors = vkExtractMirrors(decodedText);
    for (const a of post.attachments || []) {
      const d = a.type === 'doc' && a.doc;
      if (!d) continue;
      const ext = String(d.ext || '').toLowerCase();
      if (!ALLOWED_EXTS.has(ext)) continue;
      const docKey = `${d.owner_id}_${d.id}`;
      if (seenDocs.has(docKey)) continue;
      seenDocs.add(docKey);
      const entry = {
        docKey,
        href: d.url,
        name: vkDecode(d.title).replace(/\s+/g, ' ').trim(),
        ext,
        size: d.size || 0,
        date: Number.isFinite(d.date) && d.date > 0 ? new Date(d.date * 1000).toISOString().slice(0, 10) : '',
      };
      if (postMirrors.length) entry.mirrors = [...postMirrors];
      pdfs.push(entry);
    }
  }
  return { title, count: comments.response.count || 0, links, pdfs, firstPost };
}

if (typeof module !== 'undefined') module.exports = { vkParseTopicHtml, vkFindPrefetch, vkCleanLabel, vkExtractMirrors, ALLOWED_EXTS };

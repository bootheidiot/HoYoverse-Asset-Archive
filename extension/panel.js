const MAX = 150 * 1024 * 1024, $ = s => document.querySelector(s);
const H = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const files = new Map(), seen = new Map(), failed = new Map(), queue = [], feed = [], known = new Set(), sel = new Map();
let rec = null, rigs = [], sheets = [], active = 0, bytes = 0, scanning = false, st = null, dirty = false;
const log = m => { const l = $('#log'); l.textContent = (l.textContent + m + '\n').split('\n').slice(-60).join('\n'); l.scrollTop = l.scrollHeight; };
const say = m => { $('#msg').textContent = m; };
const complete = g => g.main && g.atlas && g.pages.every(p => p.blob);

// ---------- remembered settings (kept between sessions) ----------
const PREF_KEY = 'spineStudioPanelPrefs', PREF_DEFAULTS = { auto: false, deep: true, crlf: true };
const prefs = (() => { try { return { ...PREF_DEFAULTS, ...JSON.parse(localStorage.getItem(PREF_KEY) || '{}') }; } catch { return { ...PREF_DEFAULTS }; } })();
for (const id of Object.keys(PREF_DEFAULTS)) {
  const el = document.getElementById(id); el.checked = !!prefs[id];
  el.addEventListener('change', () => { prefs[id] = el.checked; try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch {} });
}


// ---------- Wayback Machine support ----------
// An archived page rewrites every URL to web.archive.org/web/<timestamp>/<original>. Each URL is archived WITH its query string,
// and the timestamps differ per file, so plain lookups often 404 even though an archived variant exists.
const WB = /^https:\/\/web\.archive\.org\/web\/(\d+)[a-z_]*\/(https?:\/\/.+)$/;
const norm = u => { const m = WB.exec(u); return (m ? m[2] : u).split(/[?#]/)[0]; };   // original URL, no query
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function fetchRetry(u, o) {   // the archive rate-limits (429/503): back off and retry
  for (let i = 0; ; i++) {
    let r; try { r = await fetch(u, o); } catch (e) { if (i >= 3) throw e; await sleep(1500 * 2 ** i); continue; }
    if ((r.status === 429 || r.status === 503) && i < 3) { await sleep(1500 * 2 ** i); continue; }
    return r;
  }
}
const cdxCache = new Map();
function wbIndex(dir) {   // every archived 200-response under a directory (any query string), in one request
  if (!cdxCache.has(dir)) cdxCache.set(dir, (async () => {
    const map = new Map();
    try {
      const r = await fetchRetry(`https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(dir)}&matchType=prefix&output=json&fl=timestamp,original,statuscode&filter=statuscode:200&limit=20000`);
      for (const [ts, original] of (await r.json()).slice(1)) { const k = original.split('?')[0]; if (!map.has(k)) map.set(k, { ts, original }); }
    } catch {}
    return map;
  })());
  return cdxCache.get(dir);
}
async function fetchWithFallback(u) {
  const m = WB.exec(u); let r = await fetchRetry(u, { credentials: 'include' });
  if (r.ok) return r;
  if (!m || r.status !== 404) throw new Error('HTTP ' + r.status);
  const orig = m[2].split('?')[0], hit = (await wbIndex(orig.slice(0, orig.lastIndexOf('/') + 1))).get(orig);
  if (!hit) throw new Error('HTTP 404 (not in the archive)');
  r = await fetchRetry(`https://web.archive.org/web/${hit.ts}id_/${hit.original}`);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  log('↺ found an archived variant of ' + base(hit.original).slice(0, 40)); return r;
}

// ---------- recording ----------
chrome.webRequest.onCompleted.addListener(d => onReq(d), { urls: ['<all_urls>'] });
function stat() {
  $('#stats').textContent = `${rec ? 'Recording — ' : ''}${seen.size} files found · ${files.size} saved · ${failed.size} unavailable · ${(bytes / 1048576).toFixed(1)} MB`;
  $('#live').className = rec ? 'on' : ''; $('#rt').hidden = !failed.size;
  $('#go').textContent = rec ? '■ Stop recording' : '● Start recording';   // one button: Start <-> Stop
}
function onReq(d) {
  if (!rec || d.tabId !== rec.tabId) return;   // one permanent listener; adding/removing filtered listeners proved fragile
  if (d.type === 'main_frame' && d.statusCode < 400 && $('#auto').checked) setTimeout(runScroll, 2500);   // page just (re)loaded: give it a moment, then scroll
  if (d.statusCode >= 400 || !/^https?:/.test(d.url) || seen.has(d.url)) return;
  seen.set(d.url, d.type); queue.push(d.url); pump(); stat();
}
function pump() { while (active < (queue.some(u => WB.test(u)) || [...seen.keys()].some(u => WB.test(u)) ? 3 : 6) && queue.length) { const u = queue.shift(); active++; get(u).finally(() => { active--; pump(); stat(); }); } }
async function get(u) {
  try {
    const r = await fetchWithFallback(u);
    const b = await r.blob(); if (b.size > (/^(video|audio)\//.test(r.headers.get('content-type') || '') ? 7 * MAX : MAX)) throw new Error('over size limit');
    files.set(u, { path: u.split(/[?#]/)[0], blob: b, ct: r.headers.get('content-type') || '', type: seen.get(u) });
    bytes += b.size; failed.delete(u); feedAdd(u, b.size); dirty = true; sched();
  } catch (e) { failed.set(u, String(e.message || e)); }
}
function stopRec() { if (!rec) return; rec = null; stat(); say('Stopped. Download below, or press Start to record more.'); sched(); }
$('#go').onclick = async () => {
  if (rec) return stopRec(); const url = $('#url').value.trim(); let tabId;
  if (url) tabId = (await chrome.tabs.create({ url: 'about:blank' })).id;
  else { const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }); if (!t) return say('No tab to record.'); tabId = t.id; }
  rec = { tabId }; stat(); say('Recording. Click around the page new files will appear in the live feed.');
  if (url) chrome.tabs.update(tabId, { url }); else chrome.tabs.reload(tabId, { bypassCache: true });
};
$('#rt').onclick = () => { for (const u of failed.keys()) queue.push(u); failed.clear(); pump(); };
$('#clr').onclick = () => { stopRec(); files.clear(); seen.clear(); failed.clear(); feed.length = 0; known.clear(); sel.clear(); deepCount = 0; rigs = []; bytes = 0; queue.length = 0;
  $('#feed').innerHTML = ''; renderRigs(); stat(); say('Reset.'); if (assetsOpen) pushAssets(); };

// ---------- auto-scroll (runs inside the page; must be self-contained) ----------
async function pageScroll() {
  const sl = ms => new Promise(r => setTimeout(r, ms));
  window.__ssStop = false;
  // Count only NEW file addresses, ignoring analytics beacons and repeated polling of the same URL.
  const names = new Set(); let res = 0, po = null;
  try {
    po = new PerformanceObserver(l => { for (const e of l.getEntries()) {
      if (e.initiatorType === 'beacon' || /log-upload|collect|track|telemetry|analytics|report/i.test(e.name) || names.has(e.name)) continue;
      names.add(e.name); res++; } });
    po.observe({ type: 'resource' });
  } catch (e) {}
  const scrollers = () => {   // inner containers too — many sites lock body/html and scroll a <div>
    const out = [], de = document.scrollingElement;
    if (de && de.scrollHeight > de.clientHeight + 10) out.push(de);
    for (const el of document.querySelectorAll('*')) {
      if (el === de || el === document.body || el.clientHeight < 120 || el.scrollHeight <= el.clientHeight + 60) continue;
      const oy = getComputedStyle(el).overflowY; if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') out.push(el);
    }
    return out;
  };
  let moved = 0, quiet = 0, lastRes = 0, steps = 0;
  for (; steps < 120 && quiet < 8 && !window.__ssStop; steps++) {
    const sc = scrollers(); let progressed = false;
    for (const el of sc) { const b = el.scrollTop; el.scrollTop = b + Math.max(300, el.clientHeight * 0.8); if (el.scrollTop !== b) { progressed = true; moved += el.scrollTop - b; } }
    if (!progressed) {   // slide/fullpage sites page on wheel or keys, usually with an animation lock
      const x = innerWidth / 2, y = innerHeight / 2, t = document.elementFromPoint(x, y) || document.body;
      t.dispatchEvent(new WheelEvent('wheel', { deltaY: Math.max(300, innerHeight * 0.8), bubbles: true, cancelable: true, clientX: x, clientY: y }));
      for (const k of ['PageDown', 'ArrowDown']) document.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true }));
    }
    await sl(900);
    // "Nothing happening" = no scrolling and no new files requested. DOM churn is ignored on purpose:
    // carousels, tickers and canvas pages never stop changing, which is why the old rule never finished.
    quiet = !progressed && res === lastRes ? quiet + 1 : 0; lastRes = res;
  }
  if (po) po.disconnect();
  for (const el of scrollers()) el.scrollTop = 0; window.scrollTo(0, 0);
  return { moved, steps, resources: res, stopped: !!window.__ssStop };
}
const scrolling = new Set();   // per tab, so a scroll still running elsewhere never blocks the tab you're recording now
const scrLabel = () => { $('#scr').textContent = scrolling.size ? 'Stop scrolling' : 'Scroll now'; };   // follows what is scrolling, not whether we are recording
async function runScroll(tabId = rec && rec.tabId) {
  if (tabId == null) return; if (scrolling.has(tabId)) { if (rec && rec.tabId === tabId) rec.again = true; return; } scrolling.add(tabId); say('Auto-scrolling… (keep this panel open)'); scrLabel();
  try {
    const res = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: pageScroll });
    const r = res.map(x => x.result || {}), stopped = r.some(x => x.stopped); const moved = r.reduce((a, x) => a + (x.moved || 0), 0), steps = Math.max(0, ...r.map(x => x.steps || 0)), net = r.reduce((a, x) => a + (x.resources || 0), 0);
    say(`Auto-scroll ${stopped ? 'stopped' : 'finished'}: ${Math.round(moved)} px scrolled, ${steps} steps, ${net} new files triggered. Keep clicking around.`);
  } catch (e) { say('Auto-scroll can’t run on this page (' + e.message + '). Scroll by hand.'); }
  scrolling.delete(tabId); scrLabel();
  if (rec && rec.tabId === tabId && rec.again) { rec.again = false; setTimeout(runScroll, 800); }
}
// Always clickable. While anything is scrolling it stops that (even after the recording was stopped); otherwise it scrolls the recorded tab, or the current tab when not recording.
$('#scr').onclick = async () => {
  if (scrolling.size) {
    for (const tabId of scrolling) { try { await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => { window.__ssStop = true; } }); } catch {} }
    return;
  }
  let tabId = rec && rec.tabId;
  if (tabId == null) { const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }); if (!t) return say('No tab to scroll.'); tabId = t.id; }
  runScroll(tabId);
};
// Auto-scroll is started from onReq() when the recorded tab's main page request completes (see above).


// ---------- live feed ----------
function feedAdd(u, size) {
  feed.unshift({ u, size }); feed.length = Math.min(feed.length, 14);
  $('#feed').innerHTML = feed.map(f => {
    let n = f.u.split(/[?#]/)[0].split('/').pop() || f.u; try { n = decodeURIComponent(n); } catch {}
    const hot = /\.(json|atlas|skel)$/i.test(f.u.split(/[?#]/)[0]), img = /\.(png|jpe?g|webp|gif)$/i.test(f.u.split(/[?#]/)[0]);
    return `<div class="${hot ? 'hot' : ''}" title="${H(f.u)}">${hot ? '🎬' : img ? '🖼' : '📄'} ${H(n)} <span class="mu">${(f.size / 1024).toFixed(0)} KB</span></div>`;
  }).join('');
}

// ---------- deep scan: download everything the captured scripts/styles/configs link to ----------
// Webpack builds lazy-chunk file names at runtime ({id:"hash"} maps), so they never appear as full URLs in the code.
function chunkUrls(t, scriptUrl) {
  const out = [], pp = (t.match(/\.p="([^"]*)"/) || [])[1] || '';
  let base; try { base = /^https?:/.test(pp) ? pp : pp.startsWith('/') ? new URL(pp, scriptUrl).href : new URL('./' + pp, scriptUrl).href; } catch { return out; }
  for (const [kw, ext] of [['.u=function', '.js'], ['.miniCssF=function', '.css']]) {
    for (let i = t.indexOf(kw); i >= 0; i = t.indexOf(kw, i + 1)) {
      const j = t.indexOf('{', i), k = j < 0 ? -1 : bracket(t, j, '{', '}'); if (k < 0) continue;
      const lits = [...t.slice(j + 1, k).matchAll(/\{[^{}]*\}/g)].map(m => m[0]); if (!lits.length) continue;
      const pairs = s => [...s.matchAll(/["']?([\w.\-]+)["']?\s*:\s*"([^"]*)"/g)].map(m => [m[1], m[2]]);
      const hashes = Object.fromEntries(pairs(lits[lits.length - 1])), names = lits.length > 1 ? Object.fromEntries(pairs(lits[0])) : {};
      for (const id in hashes) out.push(base + (names[id] || id) + '.' + hashes[id] + ext);
    }
  }
  return out;
}
// Bundlers also reference their own files RELATIVE to a public path: webpack's `n.p+"images/kv.1a2b3c4d.png"` (the same for fonts, media, json ...).
// Those never appear as full URLs, so files the page only loads later (another screen, a lazy scene) are missed. Resolved the way the bundler does it:
// a literal public path (n.p="..." / "/x/" / "https://cdn/") is relative to the PAGE; without one (auto public path) it is the script's own folder.
// Archived pages work as-is: the page/script URL is the Wayback one, so the result is an archived URL too (and a miss goes through the usual Wayback fallback).
const ASSET_EXT = 'png|jpe?g|webp|gif|svg|json|atlas|skel|mp3|mp4|webm|ogg|wav|m4a|avif|woff2?|ttf|otf';
function publicAssetUrls(t, scriptUrl, pages, pageLits = []) {
  const rel = [...new Set([...t.matchAll(new RegExp(`\\.p\\s*\\+\\s*["'\`]([\\w\\-./@%]+?\\.(?:${ASSET_EXT}))["'\`]`, 'gi'))].map(m => m[1]))];
  if (!rel.length) return [];
  const lits = [...pubLits(t), ...pageLits], pp = lits.find(x => x) ?? (lits.length ? '' : null), bases = new Set();
  const add = (u, b) => { try { bases.add(new URL(u, b).href); } catch {} };
  if (pp != null && /^https?:/.test(pp)) bases.add(pp.endsWith('/') ? pp : pp + '/');
  else if (pp != null) for (const pg of pages.length ? pages : [scriptUrl]) add(pp.startsWith('/') ? pp : './' + pp, pg);
  else add('./', scriptUrl);
  const out = []; for (const b of bases) for (const r of rel) { try { out.push(new URL(r.replace(/^\.?\//, ''), b).href); } catch {} }
  return out;
}
const pubLits = t => [...t.matchAll(/[A-Za-z_$][\w$]*\.p\s*=\s*"([^"]*)"/g)].map(m => m[1]);   // webpack's runtime often sits in the page's own HTML
const scannedText = new WeakSet(); let deepCount = 0;
const FAM = h => h.split('.').slice(-2).join('.');
const URLRE = /https?:\/\/[A-Za-z0-9.\-]+(?::\d+)?\/[^\s"'\\)<>,;`]+?\.(?:png|jpe?g|webp|gif|svg|json|atlas|skel|mp3|mp4|webm|ogg|wav|m4a|m4v|mov|aac|flac|opus|avif|woff2?|ttf|otf|css|js)(?=[?"'\s\\)<>,;`#]|$)(?:\?[^\s"'\\)<>,;`#]*)?/gi;
async function deepScan() {
  if (!$('#deep').checked) return;
  const fams = new Set([...files.keys()].filter(k => /^https?:/.test(k)).map(k => FAM(new URL(norm(k)).hostname)).filter(f => f !== 'archive.org'));
  const have = new Set([...seen.keys()].map(norm)); let added = 0;
  const pages = [...seen].filter(([u, ty]) => ty === 'main_frame' && /^https?:/.test(u)).map(([u]) => u);   // documents the page's relative paths resolve against
  const pageLits = []; for (const pg of pages) { const f = files.get(pg); if (f) pageLits.push(...pubLits(await txt(f.blob))); }
  for (const [u, f] of files) {
    if (scannedText.has(f.blob) || !/\.(js|json|html?|css|atlas)$/i.test(f.path) || f.blob.size > 40e6) continue;
    scannedText.add(f.blob); const t = (await txt(f.blob)).replace(/\\\//g, '/'), found = new Set();   // JSON often escapes its slashes
    for (const m of t.matchAll(URLRE)) found.add(m[0]);
    if (/\.js$/i.test(f.path) && /^https?:/.test(u) && t.includes('.u=function')) for (const c of chunkUrls(t, u)) found.add(c);
    if (/\.js$/i.test(f.path) && /^https?:/.test(u) && /\.p\s*\+\s*["'`]/.test(t)) for (const c of publicAssetUrls(t, u, pages, pageLits)) found.add(c);
    if (/\.css$/i.test(f.path) && /^https?:/.test(u)) for (const m of t.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) { try { const a = new URL(m[1], u); if (/^https?:$/.test(a.protocol)) found.add(a.href); } catch {} }
    for (const c of found) {
      if (deepCount >= 3000) break; let h; try { h = new URL(c); } catch { continue; }
      const k = norm(c); let oh; try { oh = new URL(k).hostname; } catch { continue; }
      if (have.has(k) || !fams.has(FAM(oh))) continue;   // same site family only: skips trackers/ads; archived URLs judged by their original host
      have.add(k); seen.set(c, 'deep'); queue.push(c); deepCount++; added++;
    }
  }
  if (added) { log(`Deep scan: found ${added} more file(s) referenced by the page’s code — downloading`); pump(); stat(); }
}
$('#deep').onchange = () => sched();

// ---------- live scanning ----------
function sched() { clearTimeout(st); st = setTimeout(scan, 1500); }
async function scan() {
  if (scanning) { sched(); return; } scanning = true; dirty = false;
  try {
    const r = await analyze([...files.values()].map(f => ({ path: f.path, blob: f.blob })), () => {});
    rigs = r.rigs; await sizeMatch(r.imgs); sheets = r.sheets || []; await resolveSheets(r.imgs); await deepScan();
    if (rigs.some(g => (g.pages || []).some(p => !p.blob))) await inlinePages();
    for (const g of rigs) if (!known.has(g.name)) { known.add(g.name); log(`🎬 New animation set: ${g.name} (${g.anims.length} animations)`); }
    renderRigs(); if (assetsOpen) { clearTimeout(assetT); assetT = setTimeout(pushAssets, 2000); }
    if (studioOpen) { clearTimeout(pushT); pushT = setTimeout(pushStudio, 1500); }
  } catch (e) { log('Scan error: ' + e.message); }
  scanning = false; if (dirty) sched();
}
// Atlas pages with no matching filename (hashed CDN names): pair by exact pixel size when only one image fits
const dims = new WeakMap();
async function dim(b) { if (!dims.has(b)) { try { const i = await createImageBitmap(b); dims.set(b, [i.width, i.height]); } catch { dims.set(b, null); } } return dims.get(b); }
async function sizeMatch(imgs) {
  const claimed = new Set(); for (const g of rigs) for (const p of g.pages) if (p.blob) claimed.add(p.blob);
  for (const g of rigs) for (const p of g.pages) if (!p.blob && p.size) {
    const hit = []; for (const i of imgs) { if (claimed.has(i.blob)) continue; const d = await dim(i.blob); if (d && d[0] === p.size[0] && d[1] === p.size[1]) hit.push(i); }
    if (hit.length === 1) { p.blob = hit[0].blob; claimed.add(p.blob); log(`≈ ${g.name}/${p.name} matched by size`); }
  }
}

// Frame-by-frame sprite sheets ({file,w,h,frames:[{x,y,width,height}]}): find the image by exact pixel size, preferring the same folder
const dirOf = k => k.slice(0, k.lastIndexOf('/'));
async function resolveSheets(imgs) {
  for (const s of sheets) {
    s.name = (stem(base(s.file || 'sheet')) || 'sheet') + '_' + base(s.src).slice(0, 6);
    const near = imgs.filter(i => dirOf(key(i.path)) === dirOf(key(s.src))), pick = [];
    for (const pool of [near, imgs]) { if (pick.length) break; for (const i of pool) { const d = await dim(i.blob); if (d && d[0] === s.w && d[1] === s.h) pick.push(i); } }
    const byName = pick.find(i => base(i.path).toLowerCase() === base(s.file || '').toLowerCase());
    s.img = byName ? byName.blob : pick.length === 1 ? pick[0].blob : null;
  }
}
const mb = g => g.pages.reduce((a, p) => a + (p.blob ? p.blob.size : 0), 0) / 1048576;
function renderRigs() {
  const c = rigs.filter(complete).length;
  $('#rsum').textContent = rigs.length || sheets.length ? `${rigs.length} Spine set(s) · ${c} complete${sheets.length ? ' · ' + sheets.length + ' sprite sheet(s)' : ''}` : 'No Spine animations found yet';
  $('#rlist').innerHTML = rigs.map(g => {
    const on = sel.has(g.name) ? sel.get(g.name) : complete(g);
    return `<label class="rig ${known.has('~' + g.name) ? '' : 'flash'}"><input type="checkbox" data-n="${H(g.name)}" ${on ? 'checked' : ''}><span><b>${H(g.name)}</b> <span class="mu">${g.anims.length} animations · Spine ${H(g.spine)}</span><br>` +
      (first => first && mb(g) > 0 && mb(first) > 0 ? `<span class="mu">same skeleton as ${H(first.name)}, textures ${mb(g).toFixed(1)} MB vs ${mb(first).toFixed(1)} MB</span><br>` : '')(typeof g.main === 'string' ? rigs.find(o => o !== g && o.main === g.main && rigs.indexOf(o) < rigs.indexOf(g)) : null) +
      g.pages.map(p => `<span class="chip ${p.blob ? 'ok' : 'bad'}">${H(p.name)}${p.blob ? '' : ' missing'}</span>`).join('') +
      (g.main ? '' : '<span class="chip bad">no skeleton</span>') + (g.atlas ? '' : '<span class="chip bad">no atlas</span>') + '</span></label>';
  }).join('');
  rigs.forEach(g => known.add('~' + g.name));
  $('#slist').innerHTML = sheets.map(s => { const on = sel.has('sheet:' + s.name) ? sel.get('sheet:' + s.name) : !!s.img;
    return `<label class="rig"><input type="checkbox" data-n="sheet:${H(s.name)}" ${on ? 'checked' : ''}><span><b>${H(s.name)}</b> <span class="mu">sprite sheet · ${s.frames} frames · ${s.w}×${s.h}</span><br><span class="chip ${s.img ? 'ok' : 'bad'}">${H(base(s.file || 'image'))}${s.img ? '' : ' missing'}</span></span></label>`; }).join('');
}
$('#rlist').onchange = e => { if (e.target.dataset.n) sel.set(e.target.dataset.n, e.target.checked); };

// ---------- downloads ----------
async function save(z, name) {
  const blob = await z.generateAsync({ type: 'blob', compression: 'STORE' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); log('Saved ' + name + ' (' + (blob.size / 1048576).toFixed(1) + ' MB)');
}
$('#dlr').onclick = async () => {
  const z = new JSZip(), eol = $('#crlf').checked; let n = 0;
  for (const g of rigs) {
    if (!(sel.has(g.name) ? sel.get(g.name) : complete(g))) continue; n++;
    const d = (complete(g) ? '' : '_INCOMPLETE_missing_texture/') + g.name + '/';
    if (g.main) z.file(d + g.name + '.' + g.ext, g.main);
    if (g.atlas) z.file(d + g.name + '.atlas', eol ? g.atlas.replace(/\r?\n/g, '\r\n') : g.atlas);
    g.pages.forEach(p => p.blob && z.file(d + p.name, p.blob));
  }
  for (const s of sheets) { if (!(sel.has('sheet:' + s.name) ? sel.get('sheet:' + s.name) : !!s.img)) continue; n++;
    z.file(s.name + '/' + s.name + '.json', s.text); if (s.img) z.file(s.name + '/' + (base(s.file) || s.name + '.png'), s.img); }
  if (!n) return say('Tick at least one animation set first.'); await save(z, 'spine_animations.zip');
};
const EXT = { 'text/html': '.html', 'application/json': '.json', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'application/javascript': '.js', 'text/javascript': '.js', 'text/css': '.css', 'video/mp4': '.mp4', 'image/svg+xml': '.svg' };
const used = new Set();
function pathFor(u, ct) {
  const wm = WB.exec(u); if (wm) u = wm[2] + (u.includes('?') && !wm[2].includes('?') ? '' : '');
  const x = new URL(u); let p = decodeURIComponent(x.pathname); if (p.endsWith('/')) p += 'index';
  const parts = p.split('/').filter(Boolean).map(s => s.replace(/[<>:"\\|?*\x00-\x1f]/g, '_')); let f = parts.pop() || 'index';
  if (x.search) { const h = [...x.search].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36); f = /\.[^.]+$/.test(f) ? f.replace(/(\.[^.]+)$/, '__' + h + '$1') : f + '__' + h; }
  if (!/\.[A-Za-z0-9]{1,6}$/.test(f)) f += EXT[(ct || '').split(';')[0].trim()] || '';
  let full = [x.host, ...parts, f].join('/'), n = 1;
  while (used.has(full)) full = [x.host, ...parts, f.replace(/(\.[^.]+)?$/, '_' + (++n) + '$1')].join('/');
  used.add(full); return full;
}
$('#dlf').onclick = async () => {
  used.clear(); const z = new JSZip(), man = [];
  for (const [u, f] of files) { if (u.startsWith('local:')) continue; const p = pathFor(u, f.ct); z.file(p, f.blob); man.push({ url: u, file: p, type: f.type, bytes: f.blob.size }); }
  for (const [u, e] of failed) man.push({ url: u, error: e });
  z.file('_manifest.json', JSON.stringify(man, null, 1)); await save(z, 'site_capture.zip');
};

stat();

// ---------- hand-off to Studio ----------
let studioOpen = false, pushT = null;
let lastImgPush = -1, layoutCache = null, lastLayoutN = -1;
async function ensureLayouts() { if (files.size !== lastLayoutN) { try { layoutCache = await findLayouts([...files.values()].map(f => ({ path: f.path, blob: f.blob }))); } catch { layoutCache = null; } lastLayoutN = files.size; } return layoutCache; }
// An atlas page the page inlined into its scripts as a data URI has no file: take it from the images recovered from the page's asset manifest (same as Studio does).
async function inlinePages() {
  const L = await ensureLayouts(), inl = (L && L.inlineImgs) || []; if (!inl.length) return;
  for (const g of rigs) for (const p of g.pages || []) {
    if (p.blob) continue; const stem = p.name.replace(/\.[^.]+$/, '').toLowerCase(), im = inl.find(i => i.id.toLowerCase() === stem); if (!im) continue;
    const bin = atob(im.b64), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); p.blob = new Blob([u8], { type: im.mime });
  }
}
// every image the page loaded (not just Spine textures), so static pieces can be placed in a Studio scene or downloaded
function collectImages() {
  const list = [];
  for (const [u, f] of files) {
    const p = (f.path || u).split(/[?#]/)[0]; if (!/\.(png|jpe?g|webp|gif)$/i.test(p) || f.blob.size < 200) continue;
    let name = p.split('/').pop() || 'image'; try { name = decodeURIComponent(name); } catch {}
    list.push({ key: u, name, url: u.startsWith('local:') ? '' : u, bytes: f.blob.size, blob: f.blob });
  }
  return list;
}
async function pushStudio() {
  await SS.put('session', { ts: Date.now(), rigs: rigs.filter(g => g.main && g.atlas).map(SS.toRig) });
  const imgs = collectImages();
  if (imgs.length !== lastImgPush) { await SS.put('images', { ts: Date.now(), images: imgs }); lastImgPush = imgs.length; }   // only rewritten when the set changed
  await ensureLayouts();
  if (layoutCache) await SS.put('layouts', layoutCache); else if (!files.size) await SS.put('layouts', { scenes: [], geo: {}, anim: {} });   // the page's own scene graph, if it has one
  SS.channel().postMessage('updated');
}
$('#studio').onclick = async () => {
  if (!rigs.some(g => g.main && g.atlas)) say('Nothing recorded yet. Studio is open: use Import there to scan your own folders, zips or files.');
  await pushStudio(); studioOpen = true; chrome.tabs.create({ url: chrome.runtime.getURL('studio.html') });
};

// ---------- media linked from the page itself (also catches files served from cache or still streaming) ----------
function pageMedia() {   // runs inside the page; must be self-contained
  const out = new Set(), add = u => { if (!u) return; try { const a = new URL(u, document.baseURI); if (/^https?:$/.test(a.protocol)) out.add(a.href); } catch {} };
  for (const e of document.querySelectorAll('video, audio, source, img')) {
    for (const k of ['src', 'data-src', 'poster']) add(e.getAttribute(k));
    add(e.currentSrc);
    for (const c of (e.getAttribute('srcset') || '').split(/,\s+/)) add(c.trim().split(/\s+/)[0]);
  }
  for (const a of document.querySelectorAll('a[href]')) if (/\.(mp4|webm|mov|m4v|mp3|m4a|wav|ogg|flac|aac|opus|png|jpe?g|gif|webp|avif|svg)([?#]|$)/i.test(a.href)) add(a.href);
  for (const e of document.querySelectorAll('[style*="url("]')) for (const m of e.getAttribute('style').matchAll(/url\(["']?([^"')]+)/g)) add(m[1]);
  return [...out];
}
setInterval(async () => {
  if (!rec) return;
  try {
    const res = await chrome.scripting.executeScript({ target: { tabId: rec.tabId, allFrames: true }, func: pageMedia });
    if (!rec) return;
    for (const u of res.flatMap(x => x.result || [])) if (!seen.has(u)) { seen.set(u, 'page'); queue.push(u); }
    pump(); stat();
  } catch {}   // pages that don't allow scripts still get network capture
}, 2000);

// ---------- hand-off to the asset viewer ----------
let assetsOpen = false, assetT = null, assetSig = '';
const KINDS = { video: /\.(mp4|webm|mov|m4v|ogv|mkv)$/i, audio: /\.(mp3|m4a|wav|ogg|oga|flac|aac|opus)$/i, image: /\.(png|jpe?g|gif|webp|avif|svg|bmp|ico)$/i };
function collectAssets() {
  const list = [];
  for (const [u, f] of files) {
    const path = norm(f.path || u), ct = f.ct.split(';')[0];
    if (/\.(ts|m4s)$/i.test(path) || ct === 'video/mp2t') continue;   // streaming fragments aren't playable files
    const kind = (/^(video|audio|image)\//.exec(ct) || [])[1] || Object.keys(KINDS).find(k => KINDS[k].test(path));
    if (!kind || f.blob.size < 200) continue;
    let name = path.split('/').pop() || kind; try { name = decodeURIComponent(name); } catch {}
    name = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(-120);
    if (!KINDS[kind].test(name)) name += '.' + (ct.split('/')[1] || 'bin').replace('+xml', '').replace('jpeg', 'jpg').replace('mpeg', 'mp3');
    list.push({ kind, name, url: u, blob: f.blob.type || !ct ? f.blob : new Blob([f.blob], { type: ct }) });
  }
  return list;
}
async function pushAssets() {
  const sig = files.size + ':' + bytes; if (sig === assetSig) return;
  try { await SS.put('assets', { ts: Date.now(), items: collectAssets() }); assetSig = sig; new BroadcastChannel('spine-assets').postMessage('updated'); }
  catch (e) { log('Could not hand assets to the viewer: ' + (e && e.message)); }
}
$('#assets').onclick = async () => {
  assetsOpen = true;
  if (files.size) { assetSig = ''; await pushAssets(); await pushStudio(); studioOpen = true; }   // an empty panel keeps the last capture viewable
  chrome.tabs.create({ url: chrome.runtime.getURL('assets.html') });
};

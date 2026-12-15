'use strict';
const $ = s => document.querySelector(s);
const E = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// Both popups (the timeline editor under the timeline bar, the log under its button) open inside the dock; the dock is pulled up by their height so the stage never resizes.
const fitDock = () => { const h = id => { const e = document.getElementById(id); return e && e.offsetParent ? e.offsetHeight : 0; }; $('#dock').style.marginTop = -(h('status') + h('tlEd')) + 'px'; };
addEventListener('resize', fitDock);
if (typeof ResizeObserver === 'function') { const ro = new ResizeObserver(fitDock); ro.observe($('#status')); ro.observe($('#tlEd')); }   // content that grows or wraps (cue buttons, cut list) re-fits by itself
const say = m => { $('#status').textContent = m; $('#logLast').textContent = String(m).split('\n')[0]; const x = $('#xDlg'); if (x.open) $('#xMsg').textContent = m; fitDock(); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
// The log (the status line under the stage) starts collapsed: a one-line preview of the latest message stays visible, the toggle opens the full text.
$('#logToggle').onclick = () => { const open = $('#status').hidden; $('#status').hidden = !open; $('#logToggle').setAttribute('aria-expanded', open); $('#logToggle').textContent = open ? '▾ Log' : '▸ Log'; $('#logBar').classList.toggle('open', open); fitDock(); };
const playable = r => r.pages.length > 0 && r.pages.every(p => p.blob);
function dl(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000); }
const toBlob = (cv, type = 'image/png') => new Promise(r => cv.toBlob(r, type));

// ---------------------------------------------------------------- state
let cur = null, viewer = null, xv = null, tv = null, scn = null;
const sel = new Set(); let busy = false, dragging = false, last = performance.now();
// ---------------------------------------------------------------- gallery
const thumbs = new Map(), thumbQ = [];
function renderGallery() { if (tab === 'img') renderImgGallery(); else if (tab === 'anim') renderAnimGallery(); }
function renderAnimGallery() {
  const q = $('#q').value.trim().toLowerCase(), f = $('#flt').value;
  const list = rigs.filter(r => (!q || r.name.toLowerCase().includes(q)) && (f === 'all' || playable(r)));
  $('#count').textContent = `${list.length} of ${rigs.length} · ${sel.size} selected`;
  $('#gal').innerHTML = list.length ? list.map(r => `<div class="card ${playable(r) ? '' : 'bad'} ${cur && cur.name === r.name ? 'on' : ''}" data-n="${E(r.name)}">
    <input type="checkbox" class="ck" ${sel.has(r.name) ? 'checked' : ''}><button class="add" title="Add to scene">＋</button><div class="th">${thumbs.has(r.name) ? `<img src="${thumbs.get(r.name)}">` : '<span>…</span>'}</div>
    <div class="nm" title="${E(r.name)}">${E(r.name)}</div><div class="mu">${r.anims.length} anim · ${E(String(r.spine).slice(0, 10))} ${playable(r) ? '' : '<span class="chip">missing texture</span>'}</div></div>`).join('')
    : '<div class="mu" style="grid-column:1/-1;padding:20px">No animation sets yet.<br>Record a page in the side panel and press “Open Spine Studio”, or load files above.</div>';
  for (const r of list) if (playable(r) && !thumbs.has(r.name) && !thumbQ.includes(r.name)) thumbQ.push(r.name);
  runThumbs();
}
let thumbRunning = false;
async function runThumbs() {
  if (thumbRunning) return; thumbRunning = true;
  try {
    tv = tv || makeViewer(256, 256); tv.pma = PMA;
    while (thumbQ.length) {
      const n = thumbQ.shift(), r = rigs.find(x => x.name === n); if (!r || thumbs.has(n)) continue;
      try {
        await tv.load(r); const names = tv.data.animations.map(a => a.name); const nm = names.find(x => /idle|loop|^a0$/i.test(x)) || names[0];
        tv.setSize(256, 256);
        if (nm) { tv.frame(tv.animBounds(nm, 6)); tv.play(nm, true); tv.st.update(0); tv.st.update(Math.min(durOf(tv, nm) * 0.3, 1.2)); } else tv.frame(tv.setupBounds);
        tv.pose(); tv.draw(); thumbs.set(n, tv.canvas.toDataURL('image/png'));
        const img = document.querySelector(`.card[data-n="${CSS.escape(n)}"] .th`); if (img) img.innerHTML = `<img src="${thumbs.get(n)}">`;
      } catch (e) { thumbs.set(n, ''); const t = document.querySelector(`.card[data-n="${CSS.escape(n)}"] .th`); if (t) t.innerHTML = '<span>no preview</span>'; }
      tv.dispose(); await sleep(0);
    }
  } finally { thumbRunning = false; }
}
function makeViewer(w, h, hostEl) { const c = document.createElement('canvas'); c.width = w; c.height = h; if (hostEl) hostEl.appendChild(c); const v = new Viewer(c); v.pma = PMA; return v; }
$('#gal').addEventListener('click', e => {
  const card = e.target.closest('.card'); if (!card) return; const n = card.dataset.n, add = e.target.classList.contains('add');
  const cnt = () => { $('#count').textContent = $('#count').textContent.replace(/\d+ selected/, (tab === 'img' ? selImg.size : sel.size) + ' selected'); };
  if (tab === 'img') { if (add) { addImageLayer(n).then(l => l && setMode('scene')); return; } selImg.has(n) ? selImg.delete(n) : selImg.add(n); card.classList.toggle('on', selImg.has(n)); cnt(); return; }
  if (add) { addRigLayer(n).then(l => l && setMode('scene')); return; }
  if (e.target.classList.contains('ck')) { e.target.checked ? sel.add(n) : sel.delete(n); cnt(); return; }
  if (mode !== 'view') setMode('view'); openRig(n);
});
$('#q').oninput = $('#flt').onchange = renderGallery;
// one button: "Select all" until every card shown is ticked, then "Deselect all" (kept in step with the count line, which every render and click already updates)
const selSet = () => tab === 'img' ? selImg : sel;
function syncSelBtn() { const cards = [...document.querySelectorAll('.card')], set = selSet(), all = cards.length > 0 && cards.every(c => set.has(c.dataset.n)); $('#selAll').textContent = all ? 'Deselect all' : 'Select all'; $('#selAll').dataset.all = all ? '1' : ''; }
new MutationObserver(syncSelBtn).observe($('#count'), { childList: true, characterData: true, subtree: true });
$('#selAll').onclick = () => { if ($('#selAll').dataset.all) selSet().clear(); else document.querySelectorAll('.card').forEach(c => selSet().add(c.dataset.n)); renderGallery(); };

// ---------------------------------------------------------------- opening a rig in the main viewer
async function openRig(name) {
  const rig = rigs.find(r => r.name === name); if (!rig) return; cur = rig;
  document.querySelectorAll('.card').forEach(c => c.classList.toggle('on', c.dataset.n === name));
  if (!playable(rig)) { say(`“${name}” is missing texture file(s): ${rig.pages.filter(p => !p.blob).map(p => p.name).join(', ')} — it can be exported as data only.`); setControls(false); return; }
  try {
    say('Loading ' + name + '…'); await viewer.load(rig); resize();
    const names = viewer.data.animations.map(a => a.name);
    $('#anim').innerHTML = names.map(n => `<option>${E(n)}</option>`).join('');
    $('#skin').innerHTML = viewer.data.skins.map(s => `<option>${E(s.name)}</option>`).join(''); $('#skin').style.display = viewer.data.skins.length > 1 ? '' : 'none';
    const first = names.find(n => /idle/i.test(n)) || names[0]; $('#anim').value = first || '';
    pc = null; $('#slots').innerHTML = viewer.sk.slots.map((s, i) => `<label><input type="checkbox" data-i="${i}" checked> ${E(s.data.name)}</label>`).join('');
    $('#empty').style.display = 'none'; viewer.paused = false; $('#play').textContent = '⏸';
    if (first) playAnim(first); else say(name + ' has no animations (static pose).');
    fpsTouched = false; const rf = rigFps(viewer.data); $('#fps').value = rf || DEFAULT_FPS; $('#fpsNote').textContent = rf ? '(rig fps)' : '(rig has no fps; page runs at display refresh)';
    const v = String(rig.spine); setControls(true);
    $('#info').innerHTML = `Version <b>${E(v)}</b><br>${viewer.data.bones.length} bones · ${viewer.data.slots.length} slots<br>${rig.pages.length} texture page(s)<br>${viewer.data.animations.length} animation(s)`;
    if (!/^4\.[0-2](?!\d)/.test(v) && v !== '—') say(`Loaded ${name}. Note: this viewer uses the Spine 4.2 runtime and this data says “${v}”; if it looks wrong, that mismatch is why.`);
  } catch (e) { say('Could not preview “' + name + '”: ' + e.message + (/version|Unknown|undefined/i.test(e.message) ? '  (this viewer uses the Spine 4.2 runtime)' : '')); setControls(false); }
}
let viewOk = false, cancelExport = false;
function setControls(on) { viewOk = on && !!viewer.sk; ['anim', 'skin', 'play', 'restart', 'scrub'].forEach(i => $('#' + i).disabled = !viewOk); }
function playAnim(n) {
  viewer.play(n, $('#loop').checked); const d = viewer.data.animations; const total = durOf(viewer, n);
  $('#anims').innerHTML = d.map(a => `<div data-n="${E(a.name)}" class="${a.name === n ? 'on' : ''}"><span>${E(a.name)}</span><span class="mu">${a.duration.toFixed(2)}s</span></div>`).join('');
  $('#anim').value = n; updateOrig(); say(`${cur.name} · ${n} · ${total.toFixed(2)}s`);
}
$('#anim').onchange = () => playAnim($('#anim').value);
$('#anims').onclick = e => { const d = e.target.closest('div[data-n]'); if (d && viewer.sk) playAnim(d.dataset.n); };
$('#skin').onchange = () => viewer.sk && viewer.setSkin($('#skin').value);
$('#loop').onchange = () => viewer.sk && viewer.name && playAnim(viewer.name);
$('#fps').oninput = () => { fpsTouched = true; $('#fpsNote').textContent = ''; };
$('#spd').oninput = () => { viewer.speed = Math.max(0.05, parseFloat($('#spd').value) || 1); };
$('#play').onclick = () => { viewer.paused = !viewer.paused; $('#play').textContent = viewer.paused ? '▶' : '⏸'; };
$('#restart').onclick = () => viewer.name && playAnim(viewer.name);
$('#pma').onchange = () => {
  PMA = $('#pma').checked; try { localStorage.setItem('pma', PMA ? '1' : '0'); } catch {}
  [viewer, xv, tv, scn].forEach(v => { if (v) v.pma = PMA; }); thumbs.clear(); renderGallery();   // thumbnails are re-rendered with the new setting
  say('Premultiplied alpha ' + (PMA ? 'ON' : 'OFF') + ' — the viewer, thumbnails and exports all follow this setting.');
};
// Bg color: blank = the checker; a chosen colour replaces the checker in the preview (and is the MP4 background)
let bgColor = '';
function applyBg() {
  $('#wrap').style.background = bgColor;
  document.querySelectorAll('.bgc').forEach(i => { i.classList.toggle('empty', !bgColor); if (bgColor) i.value = bgColor; });
  document.querySelectorAll('.bgx').forEach(b => { b.hidden = !bgColor; });
}
document.querySelectorAll('.bgc').forEach(i => { i.oninput = () => { bgColor = i.value; applyBg(); }; });
document.querySelectorAll('.bgx').forEach(b => { b.onclick = () => { bgColor = ''; applyBg(); }; });
applyBg();
$('#fit').onclick = () => viewer.sk && viewer.frame(viewer.name ? viewer.animBounds(viewer.name) : viewer.setupBounds);
$('#slots').onchange = e => { const i = +e.target.dataset.i; e.target.checked ? viewer.hidden.delete(i) : viewer.hidden.add(i); };
$('#slAll').onclick = () => { viewer.hidden.clear(); document.querySelectorAll('#slots input').forEach(c => c.checked = true); };
$('#slNone').onclick = () => { if (!viewer.sk) return; viewer.sk.slots.forEach((_, i) => viewer.hidden.add(i)); document.querySelectorAll('#slots input').forEach(c => c.checked = false); };
const sc = $('#scrub'); sc.onpointerdown = () => { dragging = true; }; window.addEventListener('pointerup', () => { dragging = false; });
sc.oninput = () => { if (!viewer.entry) return; const d = durOf(viewer, viewer.name) || 1, a = viewer.data.findAnimation(viewer.name); if (a && a.duration > 0) viewer.entry.trackTime = sc.value / 1000 * d; else viewer.swayT = sc.value / 1000 * d; };

// pan / zoom
const cv = $('#cv'); let pan = null;
cv.onpointerdown = e => { pan = { x: e.clientX, y: e.clientY }; cv.setPointerCapture(e.pointerId); cv.style.cursor = 'grabbing'; };
cv.onpointerup = () => { pan = null; cv.style.cursor = 'grab'; };
cv.onpointermove = e => { if (!pan || !viewer.sk) return; const k = viewer.cam.w / cv.clientWidth; viewer.cam.x -= (e.clientX - pan.x) * k; viewer.cam.y += (e.clientY - pan.y) * k; pan = { x: e.clientX, y: e.clientY }; };
cv.onwheel = e => { e.preventDefault(); if (!viewer.sk) return; const z = Math.pow(1.0015, e.deltaY); viewer.cam.w *= z; viewer.cam.h *= z; };

function resize() { const w = $('#wrap'), d = window.devicePixelRatio || 1; viewer.setSize(Math.max(2, Math.round(w.clientWidth * d)), Math.max(2, Math.round(w.clientHeight * d))); if (viewer.sk) viewer.frame(viewer.name ? viewer.animBounds(viewer.name) : viewer.setupBounds); }
window.addEventListener('resize', () => { if (xm) xmLayout(); else if (mode === 'scene') resizeScene(); else if (viewer && viewer.sk) resize(); });
// The stage also changes size when a panel opens or closes (the timeline editor, ...) without any window resize: re-fit the canvas and camera to it, and keep the scene frame in view if it was.
{ let raf = 0; new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => {
  if (xm) return xmLayout();
  if (mode === 'scene') { if (!scn) return; const fits = () => { const f = sceneFrame(); return f.w <= scn.cam.w * 1.001 && f.h <= scn.cam.h * 1.001; }, was = fits(); resizeScene(); if (was && !fits()) fitScene(); }
  else if (viewer && viewer.sk) resize();
}); }).observe($('#wrap')); }
const tlBox = $('#sTlBox'), tlSl = $('#sTl'); let tlDrag = false;
tlSl.onpointerdown = () => { tlDrag = true; }; window.addEventListener('pointerup', () => { tlDrag = false; });
tlSl.oninput = () => { if (scn && scene.timeline) { const ed = scene.tlEdit, total = tlEditActive(ed) ? tlEditTotal(ed, scene.timeline.end) : scene.timeline.end; scn.t = tlSl.value / 1000 * total / TL_FPS; } };
// ---- Timeline editor: playback edits laid over the page's timeline (scene.tlEdit); the timeline data itself is never changed ----
const edOf = () => scene.tlEdit || (scene.tlEdit = { in: 0, out: null, mode: 'hold', cuts: [] }), $te = id => document.getElementById(id);
const seekFrame = g => { if (!scn || !scene.timeline) return; scn.t = (tlEditActive(scene.tlEdit) ? tlEditSeek(scene.tlEdit, scene.timeline.end, g) : g) / TL_FPS; };
// One frame at a time (Left / Right when the timeline is the active thing or no layer is selected; the , and . keys always): moves the edited playback position, pausing first.
function stepFrame(dir, n) {
  const tl = scene.timeline; if (!tl || !scn) return;
  const ed = scene.tlEdit, edited = tlEditActive(ed), total = Math.round(edited ? tlEditTotal(ed, tl.end) : tl.end), loop = edited && ed.mode === 'loop' && total > 0;
  let f = Math.min(Math.round(scn.t * TL_FPS), total) + dir * n; f = loop ? ((f % total) + total) % total : Math.max(0, Math.min(total, f));
  scn.paused = true; $('#sPlay').textContent = '▶'; scn.t = f / TL_FPS; say(`Frame ${f} / ${total}`);
}
function edUi() {
  const tl = scene.timeline, ed = scene.tlEdit || { in: 0, out: null, mode: 'hold', cuts: [] }; $te('sTlEd').hidden = !tl || !scn; if (!tl) { $te('tlEd').hidden = true; fitDock(); return; }
  $te('teIn').value = ed.in || 0; $te('teOut').value = ed.out == null ? '' : ed.out; $te('teMode').value = ed.mode === 'loop' ? 'loop' : 'hold'; $te('teOut').placeholder = String(tlEditLimit(ed, tl.end));
  const cues = $te('teCues'); cues.textContent = ''; const list = (tl.cues || []).slice().sort((a, b) => a.frame - b.frame);
  if (!list.length) cues.textContent = '(none in this timeline)';
  for (const c of list) { const b = document.createElement('button'); b.textContent = c.frame + (c.method ? ' · ' + (c.method.length > 16 ? c.method.slice(0, 16) + '…' : c.method) : ''); b.title = `${c.method || '(no comment)'} — click to jump here`; b.onclick = () => { seekFrame(c.frame); }; cues.append(b, ' '); }
  const cuts = $te('teCuts'); cuts.textContent = ''; (ed.cuts || []).forEach((r, i) => { const b = document.createElement('button'); b.textContent = `${r[0]}–${r[1]} ✕`; b.title = 'Put these frames back'; b.onclick = () => { ed.cuts.splice(i, 1); edChanged(true); }; cuts.append(b, ' '); });
}
function edChanged(restart) {
  const ed = scene.tlEdit;
  // nothing left to apply (hold is the default): drop the overlay
  if (ed && !tlEditActive(ed)) scene.tlEdit = null;
  edUi(); saveSceneSoon(); if (restart && scn) scn.restart();
}
$te('sTlEd').onclick = () => { $te('tlEd').hidden = !$te('tlEd').hidden; $te('sTlEd').setAttribute('aria-expanded', !$te('tlEd').hidden); edUi(); fitDock(); };
$te('teIn').onchange = () => { const v = Math.max(0, Math.round(+$te('teIn').value) || 0); edOf().in = v; edChanged(true); $te('teIn').blur(); };
$te('teOut').onchange = () => { const raw = $te('teOut').value.trim(), v = raw === '' ? null : Math.max(0, Math.round(+raw) || 0); edOf().out = v; edChanged(true); $te('teOut').blur(); };
$te('teMode').onchange = () => { edOf().mode = $te('teMode').value === 'loop' ? 'loop' : 'hold'; edChanged(true); };
$te('teInSet').onclick = () => { edOf().in = Math.max(0, Math.round(scn ? scn.tlFrame || 0 : 0)); edChanged(true); };
$te('teOutSet').onclick = () => { edOf().out = Math.max(0, Math.round(scn ? scn.tlFrame || 0 : 0)); edChanged(true); };
$te('teCutAdd').onclick = () => { const a = Math.round(+$te('teCutA').value), b = Math.round(+$te('teCutB').value); if (!(b > a) || a < 0) { say('Enter the first and last frame to cut (the last must be after the first).'); return; } edOf().cuts.push([a, b]); $te('teCutA').value = $te('teCutB').value = ''; edChanged(true); };
$te('teReset').onclick = () => { scene.tlEdit = null; edChanged(true); };
let edSeen = null;
function syncTimelineUi() {
  const tl = scene.timeline; tlBox.hidden = !tl || !scn; if (edSeen !== tl) { edSeen = tl; edUi(); } if (!tl || !scn) return;
  const ed = scene.tlEdit, edited = tlEditActive(ed), total = edited ? tlEditTotal(ed, tl.end) : tl.end, raw = scn.t * TL_FPS;
  const pos = edited ? (ed.mode === 'loop' && total > 0 ? raw % total : Math.min(raw, total)) : Math.min(scn.tlFrame != null ? scn.tlFrame : raw, tl.end);
  if (!tlDrag) tlSl.value = pos / Math.max(1, total) * 1000;
  $('#sTlT').textContent = `${Math.round(pos)} / ${Math.round(total)}` + (edited && scn.tlFrame != null && Math.abs(scn.tlFrame - pos) >= 0.5 ? ` · page frame ${Math.round(scn.tlFrame)}` : '');
}
const tmEl = $('#tm'); let lastTm = '';
function loop(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  if (xm) xmTick(dt);
  else if (mode === 'scene') { if (scn) { scn.step(dt); scn.render(scene.layers, scn.cam); overlays(); syncTimelineUi(); } }
  else if (viewer && viewer.sk) {
    viewer.tick(dt);
    if (viewer.entry && !dragging) { const d = durOf(viewer, viewer.name) || 1, t = viewTime(viewer); sc.value = Math.min(1000, (t % d) / d * 1000); const tx = `${(t % d).toFixed(2)} / ${d.toFixed(2)} s`; if (tx !== lastTm) { lastTm = tx; tmEl.textContent = tx; } }
  }
  if (!xm) pieceBox();
  requestAnimationFrame(loop);
}

// ---------------------------------------------------------------- exporting
function addSpineFiles(zip, rig, dir) {
  zip.file(dir + rig.name + '.' + (rig.ext || 'json'), rig.main); zip.file(dir + rig.name + '.atlas', rig.atlas);
  rig.pages.forEach(p => p.blob && zip.file(dir + p.name, p.blob));
}
async function frameData(blob) { const b = await createImageBitmap(blob), o = new OffscreenCanvas(b.width, b.height), c = o.getContext('2d'); c.drawImage(b, 0, 0); return c.getImageData(0, 0, b.width, b.height).data; }
// Output size for an animation's union bounds. scale>0: that many pixels per Spine unit (1 = the animation's original size);
// otherwise fit the longest side to `side` px. Always even-sized (video needs it), capped at 4096.
function outSize(b, o) {
  const bw = b.w * 1.02, bh = b.h * 1.02, m = 2;   // 2% safety + 2 px margin so nothing touches the edge
  let k = o.scale || o.side / Math.max(bw, bh), W = Math.ceil(bw * k) + 2 * m, H = Math.ceil(bh * k) + 2 * m; const big = Math.max(W, H);
  if (big > 4096) { k *= 4096 / big; W = Math.ceil(bw * k) + 2 * m; H = Math.ceil(bh * k) + 2 * m; }
  return { k, W: W + (W & 1), H: H + (H & 1) };
}
const DEFAULT_FPS = 60;   // Spine's skeleton.fps is editor-only metadata and is usually absent; pages animate on every display refresh
const rigFps = d => { const f = Math.round(d && d.fps); return f > 0 ? f : 0; };
let fpsTouched = false;
const fpsFor = v => fpsTouched ? Math.max(1, Math.min(120, +$('#fps').value || 30)) : (rigFps(v.data) || DEFAULT_FPS);   // default: the rig's own frame rate
const opts = v => { const s = $('#side2').value; return { fps: fpsFor(v), scale: s[0] === 's' ? +s.slice(1) : 0, side: s[0] === 's' ? 0 : +s }; };
function updateOrig() { try { const z = outSize(viewer.animBounds(viewer.name, 15), { scale: 1 }); $('#side2').options[0].textContent = `Original size (${z.W}×${z.H})`; } catch {} }

// ---------------------------------------------------------------- frame pipeline
// Each rendered frame goes straight from the WebGL canvas into every encoder that wants it: no PNG encode + decode round trip, several
// frame encodes run at once on the browser's thread pool, and streaming encoders (MP4, WebM, GIF) never hold the raw frames, so there is no
// limit on how long an animation can be.
const POOL = Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 4) >> 1));
class Pool {   // keeps up to n async jobs in flight; add() only waits when the pool is full
  constructor(n) { this.n = n; this.q = new Set(); this.err = null; }
  async add(p) {
    this.q.add(p); p.then(() => this.q.delete(p), e => { this.err = this.err || e; this.q.delete(p); });
    while (this.q.size >= this.n && !this.err) await Promise.race(this.q).catch(() => {});
    if (this.err) throw this.err;
  }
  async drain() { await Promise.allSettled([...this.q]); if (this.err) throw this.err; }
}
const yieldUI = () => new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });   // not throttled in background tabs, unlike setTimeout
const GIF_MAX_FPS = 50;   // GIF delays are in 1/100 s and browsers play anything under 20 ms as slow, so 50 fps is the ceiling
// per-frame durations in whole units that add up to the true running time (30 fps -> 33,33,34 ms) instead of drifting by rounding every frame
const frameDurs = (n, fps, unit) => Array.from({ length: n }, (_, i) => Math.round((i + 1) * unit / fps) - Math.round(i * unit / fps));

const sinkPng = () => { const pool = new Pool(POOL), out = [];
  return { async init() {}, async add(cv, i) { await pool.add(toBlob(cv).then(b => { if (!b) throw new Error('could not read a frame back from the canvas'); out[i] = b; })); }, async finish() { await pool.drain(); return out; } }; };
const sinkWebp = () => { let oc, cx, w, h, fps; const pool = new Pool(POOL), out = [], q = parseFloat($('#wq').value) || 1;
  return {
    async init(W, H, F) { w = W; h = H; fps = F; oc = new OffscreenCanvas(w, h); cx = oc.getContext('2d'); cx.globalCompositeOperation = 'copy'; },
    async add(cv, i) { cx.drawImage(cv, 0, 0); await pool.add(oc.convertToBlob({ type: 'image/webp', quality: q }).then(b => b.arrayBuffer()).then(a => { out[i] = new Uint8Array(a); })); },
    async finish() { await pool.drain(); const blob = new Blob([muxWebp(out, w, h, frameDurs(out.length, fps, 1000))], { type: 'image/webp' }); return (await webpOk(blob, out.length)) ? blob : null; } }; };
const sinkWebpLegacy = () => { let oc, cx, w, h, fps; const frames = [];   // fallback only, used when the lossless WebP fails its self-check
  return { async init(W, H, F) { w = W; h = H; fps = F; oc = new OffscreenCanvas(w, h); cx = oc.getContext('2d', { willReadFrequently: true }); cx.globalCompositeOperation = 'copy'; },
    async add(cv, i) { cx.drawImage(cv, 0, 0); frames[i] = { data: cx.getImageData(0, 0, w, h).data }; }, async finish() { return encodeWebpLegacy({ frames, w, h, fps }); } }; };

// GIF: 256 colours max by format, and only on/off transparency. One palette for the WHOLE animation (a separate palette per frame made colours shimmer between frames
// even where nothing moved): it is built in a first pass over the animation (sink.sample), then every frame is matched to it at full 8-bit precision.
// <gif-palette>
const GIF_SAMPLE_PX = 40000, GIF_SAMPLE_FRAMES = 32;   // pixels taken from each sampled frame / how many frames are sampled
function gifSamplePixels(d, out) {   // add up to GIF_SAMPLE_PX opaque pixels of one frame (RGBA bytes) to `out` (a plain array of [r, g, b, 255] flattened)
  const n = d.length / 4; let opaque = 0; for (let p = 3; p < d.length; p += 4) if (d[p] >= 128) opaque++;
  const step = Math.max(1, Math.floor(opaque / GIF_SAMPLE_PX)); let c = 0;
  for (let p = 0; p < n; p++) if (d[p * 4 + 3] >= 128 && c++ % step === 0) out.push(d[p * 4], d[p * 4 + 1], d[p * 4 + 2], 255);
}
function gifBuildPalette(samples) {   // up to 255 colours from the sampled pixels, plus the transparent entry LAST (its index is pal.length - 1)
  const px = Uint8ClampedArray.from(samples.length ? samples : [0, 0, 0, 255]), pal = gifenc.quantize(px, 255, { format: 'rgb565' }).slice(0, 255);
  pal.push([0, 0, 0]); return pal;
}
function gifIndexer(pal) {   // frame (RGBA bytes) -> palette indices; nearest colour at full 8-bit precision, remembered across frames
  const ti = pal.length - 1, lut = new Int16Array(1 << 24).fill(-1), pr = new Uint8Array(ti), pg = new Uint8Array(ti), pb = new Uint8Array(ti);
  for (let i = 0; i < ti; i++) { pr[i] = pal[i][0]; pg[i] = pal[i][1]; pb[i] = pal[i][2]; }
  return d => {
    const n = d.length / 4, idx = new Uint8Array(n);
    for (let p = 0; p < n; p++) {
      if (d[p * 4 + 3] < 128) { idx[p] = ti; continue; }
      const r = d[p * 4], g = d[p * 4 + 1], b = d[p * 4 + 2], key = (r << 16) | (g << 8) | b; let v = lut[key];
      if (v < 0) { let best = 1e18; v = 0; for (let i = 0; i < ti; i++) { const dr = r - pr[i], dg = g - pg[i], db = b - pb[i], e = 2 * dr * dr + 4 * dg * dg + 3 * db * db; if (e < best) { best = e; v = i; } } lut[key] = v; }
      idx[p] = v;
    }
    return idx;
  };
}
// </gif-palette>
const sinkGif = () => { let oc, cx, w, h, fps, g, samples = [], index = null, first = true, pal = null;
  const read = cv => { cx.drawImage(cv, 0, 0); return cx.getImageData(0, 0, w, h).data; };
  return {
    async init(W, H, F) { w = W; h = H; fps = F; oc = new OffscreenCanvas(w, h); cx = oc.getContext('2d', { willReadFrequently: true }); cx.globalCompositeOperation = 'copy'; g = gifenc.GIFEncoder(); },
    wantsSample: (i, n) => i % Math.max(1, Math.ceil(n / GIF_SAMPLE_FRAMES)) === 0,
    sample(cv) { gifSamplePixels(read(cv), samples); },
    async add(cv, i) {
      if (!pal) { pal = gifBuildPalette(samples); samples = []; index = gifIndexer(pal); }
      const idx = index(read(cv)), ti = pal.length - 1;
      const delay = (Math.round((i + 1) * 100 / fps) - Math.round(i * 100 / fps)) * 10;   // ms, from whole 1/100 s steps that add up to the real length
      g.writeFrame(idx, w, h, { palette: first ? pal : undefined, delay, transparent: true, transparentIndex: ti, repeat: 0, dispose: 2 }); first = false;   // later frames reuse the global colour table
    },
    async finish() { g.finish(); return new Blob([g.bytes()], { type: 'image/gif' }); } }; };

// MP4 via the browser's WebCodecs encoder (H.264, VP9 as a fallback). No transparency in MP4, so frames sit on a background colour.
const sinkMp4 = bg => { let oc, cx, w, h, fps, enc, muxer, target, key, err = null;
  return {
    async init(W, H, F) {
      if (!('VideoEncoder' in window)) throw new Error('this browser has no WebCodecs video encoder');
      w = W; h = H; fps = F; key = Math.max(1, Math.round(fps * 2)); const bitrate = Math.round(Math.min(80e6, Math.max(6e6, w * h * fps * 0.35))); let cfg = null, codec = null;
      for (const [c, name] of [['avc1.640033', 'avc'], ['avc1.64002A', 'avc'], ['avc1.4D0033', 'avc'], ['avc1.42E01F', 'avc'], ['vp09.00.51.08', 'vp9']]) {
        try { const s = await VideoEncoder.isConfigSupported({ codec: c, width: w, height: h, bitrate, framerate: fps, ...(name === 'avc' ? { avc: { format: 'avc' } } : {}) }); if (s.supported) { cfg = s.config; codec = name; break; } } catch {}
      }
      if (!cfg) throw new Error('no H.264/VP9 encoder is available for ' + w + '×' + h + ' in this browser');
      target = new Mp4Muxer.ArrayBufferTarget(); muxer = new Mp4Muxer.Muxer({ target, video: { codec, width: w, height: h, frameRate: fps }, fastStart: 'in-memory' });
      enc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: e => { err = e; } }); enc.configure(cfg);
      oc = new OffscreenCanvas(w, h); cx = oc.getContext('2d');
    },
    async add(cv, i) {
      if (err) throw err; cx.fillStyle = bg; cx.fillRect(0, 0, w, h); cx.drawImage(cv, 0, 0);
      const vf = new VideoFrame(oc, { timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps) }); enc.encode(vf, { keyFrame: i % key === 0 }); vf.close();
      while (enc.encodeQueueSize > 8 && !err) await new Promise(r => { enc.addEventListener('dequeue', r, { once: true }); setTimeout(r, 50); });
    },
    async finish() { await enc.flush(); if (err) throw err; muxer.finalize(); return new Blob([target.buffer], { type: 'video/mp4' }); } }; };
// WebM via WebCodecs (VP9, VP8 as a fallback). A blank Bg color keeps transparency; a chosen one is painted behind the frames.
// The browser's encoder drops alpha, so a second encoder gets the alpha values as the luma of a grey video, and webm.js pairs the two.
const sinkWebm = bg => { let oc, cx, w, h, fps, key, codec, color, mask, err = null; const colorOut = [], maskOut = [];
  const encoder = async (cfg, out) => { const e = new VideoEncoder({ output: c => { const data = new Uint8Array(c.byteLength); c.copyTo(data); out.push({ data, key: c.type === 'key', ms: Math.round(c.timestamp / 1000) }); }, error: x => { err = x; } }); e.configure(cfg); return e; };
  const room = async e => { while (e.encodeQueueSize > 8 && !err) await new Promise(r => { e.addEventListener('dequeue', r, { once: true }); setTimeout(r, 50); }); };
  const encode = (e, data, format, i) => { const vf = new VideoFrame(data, { format, codedWidth: w, codedHeight: h, timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps) }); e.encode(vf, { keyFrame: i % key === 0 }); vf.close(); };
  return {
    async init(W, H, F) {
      if (!('VideoEncoder' in window)) throw new Error('this browser has no WebCodecs video encoder');
      w = W; h = H; fps = F; key = Math.max(1, Math.round(fps * 2)); const bitrate = Math.round(Math.min(80e6, Math.max(4e6, w * h * fps * 0.25))); let cfg = null;
      for (const c of ['vp09.00.51.08', 'vp09.00.61.08', 'vp8']) {
        try { const s = await VideoEncoder.isConfigSupported({ codec: c, width: w, height: h, bitrate, framerate: fps }); if (s.supported) { cfg = s.config; codec = c === 'vp8' ? 'vp8' : 'vp9'; break; } } catch {}
      }
      if (!cfg) throw new Error('no VP9/VP8 encoder is available for ' + w + '×' + h + ' in this browser');
      color = await encoder(cfg, colorOut); if (!bg) mask = await encoder(cfg, maskOut);
      oc = new OffscreenCanvas(w, h); cx = oc.getContext('2d', { willReadFrequently: true });
    },
    async add(cv, i) {
      if (err) throw err;
      cx.clearRect(0, 0, w, h); if (bg) { cx.fillStyle = bg; cx.fillRect(0, 0, w, h); } cx.drawImage(cv, 0, 0);
      const rgba = cx.getImageData(0, 0, w, h).data;   // straight (not premultiplied) colour
      encode(color, rgba, 'RGBX', i);
      if (mask) {
        const n = w * h, yuv = new Uint8Array(n * 3 / 2).fill(128, n);   // I420 (sides are even): alpha as Y, neutral chroma
        for (let p = 0; p < n; p++) yuv[p] = rgba[p * 4 + 3];
        encode(mask, yuv, 'I420', i);
      }
      await room(color); if (mask) await room(mask);
    },
    async finish() {
      await color.flush(); if (mask) await mask.flush(); if (err) throw err; color.close(); if (mask) mask.close();
      if (mask) { if (maskOut.length !== colorOut.length) throw new Error('the alpha stream lost frames'); colorOut.forEach((f, i) => { f.alpha = maskOut[i].data; }); }
      return WebmMux.mux({ frames: colorOut, width: w, height: h, fps, codec });
    } }; };
// MOV with real transparency: lossless Apple Animation (QuickTime RLE, 32-bit RGBA), written by movmux.js. A blank Bg color keeps transparency.
// Files are large (lossless); Premiere, After Effects, Final Cut, DaVinci Resolve and QuickTime Player all open this codec.
const sinkMov = bg => { let oc, cx, w, h, mux;
  return {
    async init(W, H, F) { w = W; h = H; oc = new OffscreenCanvas(w, h); cx = oc.getContext('2d', { willReadFrequently: true }); mux = MovMux.create({ width: w, height: h, fps: F }); },
    async add(cv) { cx.clearRect(0, 0, w, h); if (bg) { cx.fillStyle = bg; cx.fillRect(0, 0, w, h); } cx.drawImage(cv, 0, 0); mux.addFrame(cx.getImageData(0, 0, w, h).data); },   // straight (not premultiplied) colour
    async finish() { return mux.finish(); } }; };
const SINKS = { seq: sinkPng, png: sinkPng, webp: sinkWebp, webpLegacy: sinkWebpLegacy, gif: sinkGif, mp4: () => sinkMp4(bgColor || '#000000'), webm: () => sinkWebm(bgColor), mov: () => sinkMov(bgColor) };

// Render `plan` (nOf(fps) frames; start(); draw(i, fps)) once per distinct frame rate and feed every frame to the sinks for `kinds`.
// Returns { [kind]: { out, fps, n } | { err } }. A sink that fails (no MP4 encoder, say) drops out without stopping the others.
async function runSinks(kinds, plan, canvas, w, h, fps, prog) {
  const groups = new Map(), res = {};
  for (const k of kinds) { const f = k === 'gif' ? Math.min(fps, GIF_MAX_FPS) : fps; if (!groups.has(f)) groups.set(f, []); groups.get(f).push(k); }
  for (const [f, ks] of groups) {
    const n = plan.nOf(f), live = ks.map(k => ({ k, s: SINKS[k]() }));
    for (const x of live) { try { await x.s.init(w, h, f); } catch (e) { x.err = e; } }
    const scouts = live.filter(x => !x.err && x.s.sample);
    if (scouts.length) {   // first pass: sinks that need to see the animation before encoding (the GIF's shared palette). Every frame is stepped, only some are read back
      plan.start();
      for (let i = 0; i < n; i++) {
        if (cancelExport) throw new Error('cancelled');
        plan.draw(i, f);
        for (const x of scouts) if (x.s.wantsSample(i, n)) { try { x.s.sample(canvas, i); } catch (e) { x.err = e; } }
        if ((i & 15) === 15) await yieldUI();
      }
    }
    if (live.some(x => !x.err)) {
      plan.start();
      for (let i = 0; i < n; i++) {
        if (cancelExport) throw new Error('cancelled');
        plan.draw(i, f);
        for (const x of live) if (!x.err) { try { await x.s.add(canvas, i); } catch (e) { x.err = e; } }
        if (prog) prog(i + 1, n, f);
        if ((i & 7) === 7) await yieldUI();
      }
    }
    for (const x of live) { if (x.err) { res[x.k] = { err: x.err }; continue; } try { res[x.k] = { out: await x.s.finish(), fps: f, n }; } catch (e) { res[x.k] = { err: e }; } }
  }
  if (res.webp && !res.webp.err && res.webp.out === null) {
    say('The lossless WebP failed its self-check, so the built-in (lossy) encoder was used instead.');
    const r2 = await runSinks(['webpLegacy'], plan, canvas, w, h, fps, prog); res.webp = r2.webpLegacy;
  }
  return res;
}

// Render an animation deterministically on a hidden canvas, one pass per frame rate needed, into the sinks for `kinds`
async function captureKinds(v, anim, o, kinds, prog) {
  v.pma = PMA;
  const dur = durOf(v, anim) || 1, fps = o.fps, b = v.animBounds(anim, Math.min(fps, 30)), z = outSize(b, o);
  v.setSize(z.W, z.H); Object.assign(v.cam, { x: b.x + b.w / 2, y: b.y + b.h / 2, w: z.W / z.k, h: z.H / z.k });
  const plan = { nOf: f => Math.max(1, Math.round(dur * f)), start() { v.play(anim, true); v.paused = false; }, draw(i, f) { v.st.update(i ? 1 / f : 0); v.pose(); v.draw(); } };
  return { res: await runSinks(kinds, plan, v.canvas, z.W, z.H, fps, prog), w: z.W, h: z.H, fps };
}
const gifNote = (r, fps) => r && r.fps < fps ? ` GIF can't go above ${GIF_MAX_FPS} fps (browsers play delays under 20 ms slow), so the GIF was exported at ${r.fps} fps; WebP, WebM or MP4 keep ${fps} fps.` : '';
async function deliver(kind, r, base) {   // save one result
  if (r.err) throw r.err;
  if (kind === 'png') return dl(r.out[0], base + '.png');
  if (kind === 'seq') { const z = new JSZip(); r.out.forEach((b, i) => z.file(`${base}_${String(i).padStart(4, '0')}.png`, b)); return dl(await z.generateAsync({ type: 'blob', compression: 'STORE' }), base + '_frames.zip'); }
  dl(r.out, base + '.' + kind);
}

// ---- Animated WebP, lossless by default: each frame is encoded by the browser's own WebP encoder, then assembled into an
// animated WebP container here (the bundled wasm encoder could only do lossy quality 75).
const tag4 = s => [...s].map(c => c.charCodeAt(0)), le = (v, n) => Array.from({ length: n }, (_, i) => (v >>> (8 * i)) & 255);
function riffParts(u8) {   // the image-data chunks (ALPH + VP8/VP8L) of a still WebP
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), t = o => String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]), parts = [];
  if (t(0) !== 'RIFF' || t(8) !== 'WEBP') throw new Error('not a WebP');
  for (let o = 12; o + 8 <= u8.length;) { const ty = t(o), sz = dv.getUint32(o + 4, true), end = o + 8 + sz; if (ty === 'ALPH' || ty === 'VP8 ' || ty === 'VP8L') parts.push(u8.subarray(o, Math.min(u8.length, end + (sz & 1)))); o = end + (sz & 1); }
  if (!parts.length) throw new Error('WebP frame has no image data'); return parts;
}
function muxWebp(frames, w, h, ms) {   // ms: one duration for every frame, or an array with one per frame
  const anmf = frames.map((f, fi) => { const ps = riffParts(f), len = ps.reduce((a, p) => a + p.length, 0), size = 16 + len, o = new Uint8Array(8 + size);
    o.set(tag4('ANMF')); o.set(le(size, 4), 4);
    o.set([...le(0, 3), ...le(0, 3), ...le(w - 1, 3), ...le(h - 1, 3), ...le(Array.isArray(ms) ? ms[fi] : ms, 3), 0x02], 8);   // x, y, size, duration, flags: do not blend (each frame replaces the last)
    let p = 24; for (const c of ps) { o.set(c, p); p += c.length; } return o; });
  const head = new Uint8Array(44);
  head.set(tag4('RIFF')); head.set(tag4('WEBP'), 8);
  head.set(tag4('VP8X'), 12); head.set(le(10, 4), 16); head.set([0x12, 0, 0, 0, ...le(w - 1, 3), ...le(h - 1, 3)], 20);   // animation + alpha flags, canvas size
  head.set(tag4('ANIM'), 30); head.set(le(6, 4), 34); head.set([0, 0, 0, 0, 0, 0], 38);                                // background colour, loop forever
  const total = head.length + anmf.reduce((a, c) => a + c.length, 0), out = new Uint8Array(total); out.set(head); let p = head.length;
  for (const c of anmf) { out.set(c, p); p += c.length; } out.set(le(total - 8, 4), 4); return out;
}
async function webpOk(blob, n) {   // decode it back and check the frame count
  if (!('ImageDecoder' in window)) return true;
  try { const d = new ImageDecoder({ data: await blob.arrayBuffer(), type: 'image/webp' }); await d.tracks.ready; const ok = d.tracks.selectedTrack.frameCount === n; d.close(); return ok; } catch { return false; }
}
let webpMux = null;
async function encodeWebpLegacy(cap) {   // fallback only: lossy wasm encoder
  if (!webpMux) { const f = window.WebPXMux.default || window.WebPXMux; webpMux = f(chrome.runtime.getURL('lib/webpxmux.wasm')); await webpMux.waitRuntime(); }
  for (const fr of cap.frames) if (!fr.data) fr.data = await frameData(fr.blob);
  const frames = cap.frames.map(fr => { const d = fr.data, rgba = new Uint32Array(cap.w * cap.h); for (let p = 0; p < rgba.length; p++) rgba[p] = ((d[p * 4] << 24) | (d[p * 4 + 1] << 16) | (d[p * 4 + 2] << 8) | d[p * 4 + 3]) >>> 0; return { duration: Math.round(1000 / cap.fps), isKeyframe: false, rgba }; });
  return new Blob([await webpMux.encodeFrames({ frameCount: frames.length, width: cap.w, height: cap.h, loopCount: 0, bgColor: 0, frames })], { type: 'image/webp' });
}
function lock(on) { busy = on; const m = $('#xDlg').open; ['xGo', 'xName', 'xFmt', 'side2', 'fps', 'wq'].forEach(i => { $('#' + i).disabled = on; }); $('#xClose').textContent = on ? 'Cancel export' : 'Close'; $('#prog').hidden = !(on && m); $('#wprog').hidden = !(on && !m); if (on) { $('#prog').value = 0; $('#wprog').value = 0; } }
const fileBase = d => ($('#xName').value.trim() || d).replace(/[\\/:*?"<>|]/g, '_');
async function exportOne(kind) {
  if (mode === 'scene') return exportScene(kind);
  if (!cur || !viewer.sk) return; const anim = viewer.name, base = fileBase(`${cur.name}_${anim}`);
  cancelExport = false; lock(true);
  try {
    xv = xv || makeViewer(512, 512); await xv.load(cur); xv.hidden = new Set(viewer.hidden); xv.pma = PMA; if ($('#skin').value) xv.setSkin($('#skin').value);
    const o = opts(xv), t0 = performance.now();
    const { res, w, h } = await captureKinds(xv, anim, o, [kind], (i, n) => { $('#prog').value = i / n; say(`Rendering ${anim}: frame ${i}/${n}`); });
    const r = res[kind]; if (cancelExport) throw new Error('cancelled'); say('Saving…'); await deliver(kind, r, base);
    say(`Exported ${base}: ${r.n} frames, ${w}×${h}, ${r.fps} fps, ${((performance.now() - t0) / 1000).toFixed(1)} s.` + (kind === 'gif' ? gifNote(r, o.fps) + ' (GIF is limited to 256 colours — WebP, WebM or MP4 look better.)' : '')); xv.dispose();
  } catch (e) { say(cancelExport ? 'Export cancelled.' : 'Export failed: ' + e.message); if (!cancelExport) console.error(e); }
  lock(false);
}
// ---------------------------------------------------------------- bulk export
let cancelBulk = false;
$('#bulk').onclick = () => {
  const list = rigs.filter(r => sel.has(r.name)); const use = list.length ? list : cur ? [cur] : [];
  $('#dlgInfo').textContent = use.length ? `${use.length} animation set(s): ${use.slice(0, 6).map(r => r.name).join(', ')}${use.length > 6 ? '…' : ''}` : 'Select sets in the gallery first (tick the boxes).';
  $('#bulkVset').appendChild($('#vset')); $('#wqRow').hidden = false; $('#side2').options[0].textContent = 'Original size'; if (!fpsTouched) { $('#fps').value = ''; $('#fps').placeholder = 'Auto'; $('#fpsNote').textContent = ''; }
  $('#bgo').disabled = !use.length; $('#bprog').hidden = true; $('#bmsg').textContent = ''; $('#dlg').showModal();
};
$('#bcancel').onclick = () => { cancelBulk = true; $('#dlg').close(); };
$('#bgo').onclick = async () => {
  const chosen = rigs.filter(r => sel.has(r.name)), use = (chosen.length ? chosen : cur ? [cur] : []).filter(r => $('#oBad').checked || playable(r));
  const wantR = ['oWebp', 'oGif', 'oMp4', 'oWebm', 'oMov', 'oSeq'].some(i => $('#' + i).checked); if (!use.length) { $('#bmsg').textContent = 'Nothing exportable in that selection.'; return; }
  cancelBulk = false; cancelExport = false; $('#bgo').disabled = true; $('#bprog').hidden = false; const z = new JSZip(); let done = 0, gifWarned = false; const notes = [];
  try {
    xv = xv || makeViewer(512, 512);
    for (const r of use) {
      if (cancelBulk) break; const dir = r.name + '/'; $('#bmsg').textContent = `${r.name} (${done + 1}/${use.length})`;
      if ($('#oSpine').checked) addSpineFiles(z, r, playable(r) ? dir : '_INCOMPLETE_missing_texture/' + dir);
      if (playable(r) && ($('#oThumb').checked || wantR)) {
        await xv.load(r); xv.hidden = new Set(); xv.pma = PMA;
        if ($('#oThumb').checked) { const nm = xv.data.animations.map(a => a.name), a0 = nm.find(x => /idle/i.test(x)) || nm[0]; xv.setSize(512, 512);
          if (a0) { xv.frame(xv.animBounds(a0)); xv.play(a0, true); xv.st.update(0); xv.st.update(Math.min(durOf(xv, a0) * 0.3, 1.2)); } else xv.frame(xv.setupBounds); xv.pose(); xv.draw(); z.file(dir + 'preview.png', await toBlob(xv.canvas)); }
        if (wantR) for (const a of xv.data.animations) {
          if (cancelBulk) break; const safe = a.name.replace(/[\\/:*?"<>|]/g, '_'), o = opts(xv);   // each set uses its own frame rate unless you changed FPS
          const kinds = [['oWebp', 'webp'], ['oGif', 'gif'], ['oMp4', 'mp4'], ['oWebm', 'webm'], ['oMov', 'mov'], ['oSeq', 'seq']].filter(([id]) => $('#' + id).checked).map(x => x[1]);
          const { res } = await captureKinds(xv, a.name, o, kinds, (i, n) => { $('#bmsg').textContent = `${r.name} · ${a.name} (${i}/${n})`; });   // one render pass feeds every chosen format
          for (const k of kinds) {
            const x = res[k]; if (x.err) { notes.push(`${r.name} · ${a.name}: ${k.toUpperCase()} skipped (${x.err.message})`); continue; }
            if (k === 'seq') x.out.forEach((b, i) => z.file(`${dir}frames/${safe}/${String(i).padStart(4, '0')}.png`, b)); else z.file(`${dir}previews/${safe}.${k}`, x.out);
          }
          if (res.gif && !res.gif.err && res.gif.fps < o.fps && !gifWarned) { gifWarned = true; notes.push(`GIFs were exported at ${res.gif.fps} fps (the GIF maximum); WebP/WebM/MP4 use ${o.fps} fps`); }
          await sleep(0);
        }
        xv.dispose();
      }
      $('#bprog').value = ++done / use.length;
    }
    if (!cancelBulk) { $('#bmsg').textContent = 'Building zip…'; dl(await z.generateAsync({ type: 'blob', compression: 'STORE' }), 'spine_studio_export.zip'); $('#bmsg').textContent = `Done — ${done} set(s) exported.` + (notes.length ? '\n' + notes.join('\n') : ''); }
  } catch (e) { $('#bmsg').textContent = 'Export failed: ' + e.message; console.error(e); }
  $('#bgo').disabled = false;
};

// ---------------------------------------------------------------- loading rigs: from the recorder (IndexedDB) or from files
function setRigs(list, keep) {
  rigs = list.sort((a, b) => a.name.localeCompare(b.name)); for (const n of [...sel]) if (!rigs.some(r => r.name === n)) sel.delete(n);
  for (const n of [...thumbs.keys()]) { const r = rigs.find(x => x.name === n); if (!r) thumbs.delete(n); }
  if (cur) cur = rigs.find(r => r.name === cur.name) || cur; renderGallery();
}
async function fromRecorder() {
  const s = await SS.get('session'), im = await SS.get('images'), lay = await SS.get('layouts'); layouts = lay && lay.scenes ? lay : { scenes: [], geo: {}, anim: {} }; imgAlias = layouts.locImgs || {};
  if (im && im.images) { imgLib = im.images; for (const k of [...selImg]) if (!imgLib.some(i => i.key === k)) selImg.delete(k); }
  addInlineImgs();
  if (s && s.rigs) { setRigs(s.rigs); addInlineImgs(); say(`${s.rigs.length} animation set(s) and ${imgLib.length} image(s) from the recorder.`); } else say('The recorder has not handed over anything yet.');
  if (s && s.rigs && !s.rigs.length && !imgLib.length) say('Nothing recorded yet. Press Import to scan a folder, zips or files.');
  if (tab === 'img') renderGallery();
}
async function fromFiles(fl) {
  say('Reading ' + fl.length + ' file(s)…'); const arr = [...fl].map(f => ({ path: f.webkitRelativePath || f.name, blob: f })), r = await analyze(arr);
  try { layouts = await findLayouts(await expand(arr)); } catch { layouts = { scenes: [], geo: {}, anim: {} }; } imgAlias = layouts.locImgs || {};
  const found = r.rigs.filter(g => g.main && g.atlas).map(SS.toRig); thumbs.clear(); setRigs(found);
  imgLib = r.imgs.filter(i => i.blob.size >= 200).map(i => ({ key: 'file:' + i.path, name: i.path.split(/[\\/]/).pop(), url: '', bytes: i.blob.size, blob: i.blob })); selImg.clear(); addInlineImgs(); renderGallery();
  say(`Found ${found.length} animation set(s) and ${imgLib.length} image(s) in ${fl.length} file(s).`);
}
$('#files').onchange = e => { $('#importDlg').close(); fromFiles(e.target.files); }; $('#files2').onchange = e => { $('#importDlg').close(); fromFiles(e.target.files); }; $('#refresh').onclick = fromRecorder;
$('#import').onclick = () => $('#importDlg').showModal(); $('#importClose').onclick = () => $('#importDlg').close();
SS.channel().onmessage = () => fromRecorder();
addEventListener('dragover', e => e.preventDefault()); addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files.length && !document.querySelector('dialog[open]')) fromFiles(e.dataTransfer.files); });

// ================================================================ Image library: every image the recorder captured (static pieces)
// Small images the page inlines as data URIs have no file in a capture; particles.js names them from the page's asset manifest, and they join the library here.
function addInlineImgs() {
  for (const im of (layouts && layouts.inlineImgs) || []) {
    if (imgLib.some(i => imgIdOf(i.name).toLowerCase() === im.id.toLowerCase())) continue;
    const bin = atob(im.b64), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    imgLib.push({ key: 'inline:' + im.id, name: im.id + (/png/.test(im.mime) ? '.png' : '.jpg'), url: '', bytes: u8.length, blob: new Blob([u8], { type: im.mime }) });
  }
  // A Spine atlas page the page inlined as a data URI has no file either, so its rig would read "missing texture": give it the recovered image.
  for (const r of rigs) for (const p of r.pages || []) {
    if (p.blob) continue; const stem = p.name.replace(/\.[^.]+$/, '').toLowerCase(), im = imgLib.find(i => i.key.startsWith('inline:') && imgIdOf(i.name).toLowerCase() === stem); if (im) p.blob = im.blob;
  }
}
let tab = 'anim'; const selImg = new Set(), imgUrls = new Map();
const imgUrl = im => { if (!imgUrls.has(im.key)) imgUrls.set(im.key, URL.createObjectURL(im.blob)); return imgUrls.get(im.key); };
function renderImgGallery() {
  const q = $('#q').value.trim().toLowerCase(), list = imgLib.filter(i => !q || i.name.toLowerCase().includes(q));
  $('#count').textContent = `${list.length} of ${imgLib.length} images · ${selImg.size} selected`;
  $('#gal').innerHTML = list.length ? list.map(i => `<div class="card imgc ${selImg.has(i.key) ? 'on' : ''}" data-n="${E(i.key)}"><button class="add" title="Add to scene">＋</button><div class="th"><img loading="lazy" src="${imgUrl(i)}"></div><div class="nm" title="${E(i.name)}">${E(i.name)}</div><div class="mu">${(i.bytes / 1024).toFixed(0)} KB</div></div>`).join('')
    : '<div class="mu" style="grid-column:1/-1;padding:20px">No images yet.<br>The recorder collects every image a page loads — record a page and press “Open Spine Studio”, or load files above.</div>';
}
function setTab(t) {
  tab = t;
  $('#tabAnim').classList.toggle('on', t === 'anim'); $('#tabImg').classList.toggle('on', t === 'img'); 
  $('#dlImgs').hidden = t !== 'img'; $('#flt').hidden = t !== 'anim';
  $('#q').placeholder = t === 'img' ? 'Search images…' : 'Search animations…';
  renderGallery();
}
$('#tabAnim').onclick = () => setTab('anim'); $('#tabImg').onclick = () => setTab('img'); 
$('#dlImgs').onclick = async () => {
  const list = selImg.size ? imgLib.filter(i => selImg.has(i.key)) : imgLib; if (!list.length) return say('No images to download.');
  say(`Zipping ${list.length} image(s)…`); const z = new JSZip(), used = new Set();
  for (const i of list) { let n = i.name || 'image', k = 1; while (used.has(n)) n = n.replace(/(\.[^.]+)?$/, '_' + (++k) + '$1'); used.add(n); z.file(n, i.blob); }
  dl(await z.generateAsync({ type: 'blob', compression: 'STORE' }), 'images.zip'); say(`Downloaded ${list.length} image(s).`);
};

// Size a layer relative to the scene frame (fit = contain, fill = cover, stretch = exact) or to another layer, and centre it there
function fitLayer(l, how, M) {
  const B = scn.baseBounds(l), W = sceneFrame().w, H = sceneFrame().h, fx = l.flip ? -1 : 1; if (!(B.w > 0 && B.h > 0)) return; let s = 1, sy = 1, cx = 0, cy = 0;
  if (how === 'fit') s = Math.min(W / B.w, H / B.h); else if (how === 'fill') s = Math.max(W / B.w, H / B.h);
  else if (how === 'stretch') { s = W / B.w; sy = (H / B.h) / s; }
  else if (how === 'match') { const T = scn.bounds(M); if (!T) return; s = T.w / B.w; sy = (T.h / B.h) / s; cx = T.x + T.w / 2; cy = T.y + T.h / 2; }
  edit(l, () => { l.s = s; l.sy = sy; l.x = cx - s * fx * (B.x + B.w / 2); l.y = cy - s * sy * (B.y + B.h / 2); }); delete l.uni; renderLayers(); saveSceneSoon();
}
const sceneFps = inst => Math.max(1, ...[...inst.rt.values()].filter(o => o.v).map(o => rigFps(o.v.data) || DEFAULT_FPS), 0) || 30;
async function ensureScn() { if (!scn) scn = new Scene($('#cv2')); return scn; }

// ---- mode switching
function setMode(m) {
  mode = m; const sc = m === 'scene';
  $('#mView').classList.toggle('pri', !sc); $('#mScene').classList.toggle('pri', sc);
  $('#bar').hidden = $('#vplay').hidden = sc; $('#sbar').hidden = $('#stools').hidden = $('#splay').hidden = !sc; $('#cv').hidden = sc; $('#cv2').hidden = !sc; $('#sideView').hidden = sc; $('#sideScene').hidden = !sc;
  $('#frameBox').hidden = !sc || !$('#sFrame').checked; $('#selBox').hidden = true; $('#empty').hidden = sc; $('#sEmpty').hidden = !sc || scene.layers.length > 0;
  if (sc) {
    ensureScn().then(() => { resizeScene(); fitScene(); return scn.sync(scene.layers); }).then(() => { renderLayers(); updateOrigScene(); updateSceneFps(); }).catch(e => say('Scene: ' + e.message));
    say('Scene view — drag layers to position them, reorder them in the list on the right.');
  } else { if (viewer && viewer.sk) resize(); updateOrig(); if (cur && viewer.sk) setControls(playable(cur)); }
}
$('#mView').onclick = () => setMode('view'); $('#mScene').onclick = () => setMode('scene');
function refreshExport() { if (!$('#exMenu').hidden) syncMenu(); }
function updateOrigScene() { if (mode === 'scene') $('#side2').options[0].textContent = `Original size (${scene.w}×${scene.h})`; }
function updateSceneFps() { if (mode === 'scene' && scn && !fpsTouched) { $('#fps').value = sceneFps(scn); $('#fpsNote').textContent = [...scn.rt.values()].some(o => o.v && rigFps(o.v.data)) ? '(rig fps)' : '(rig has no fps; page runs at display refresh)'; } }
function resizeScene() { if (!scn) return; const w = $('#wrap'), d = window.devicePixelRatio || 1; scn.setSize(Math.max(2, Math.round(w.clientWidth * d)), Math.max(2, Math.round(w.clientHeight * d))); scn.cam.h = scn.cam.w * scn.canvas.height / scn.canvas.width * squash(); }
function fitScene() { if (!scn) return; const ar = scn.canvas.width / scn.canvas.height; let w = scene.w * 1.12, h = scene.h * 1.12; if (w / h > ar) h = w / ar; else w = h * ar; const f = sceneFrame(); Object.assign(scn.cam, { x: 0, y: 0, w: w * f.w / scene.w, h: h * f.h / scene.h }); }

// ---- scene toolbar
$('#sPlay').onclick = () => { if (!scn) return; scn.paused = !scn.paused; $('#sPlay').textContent = scn.paused ? '▶' : '⏸'; };
$('#sRestart').onclick = () => scn && scn.restart();
$('#sSpd').oninput = () => { if (scn) scn.speed = Math.max(0.05, parseFloat($('#sSpd').value) || 1); };
$('#sWig').onchange = () => { scene.noWiggle = !$('#sWig').checked; saveSceneSoon(); };
$('#sDim').onchange = () => $('#frameBox').classList.toggle('dim', $('#sDim').checked); $('#frameBox').classList.add('dim');
$('#sFit').onclick = fitScene; $('#sFrame').onchange = () => { $('#frameBox').hidden = mode !== 'scene' || !$('#sFrame').checked; };
function sizeChanged() { updateOrigScene(); fitScene(); saveSceneSoon(); }
$('#sW').onchange = $('#sH').onchange = () => {
  scene.design = scene.design || { w: scene.w, h: scene.h };   // the size the layers were laid out for
  scene.w = clampN(Math.round(+$('#sW').value) || 1920, 16, 8192); scene.h = clampN(Math.round(+$('#sH').value) || 1080, 16, 8192); sizeChanged();
};
$('#sScale').onchange = () => { scene.design = scene.design || { w: scene.w, h: scene.h }; scene.scale = $('#sScale').value; sizeChanged(); };
function syncSizeUi() { $('#sW').value = scene.w; $('#sH').value = scene.h; $('#sScale').value = scene.scale || 'none'; }
// The part of layer space that the output frame shows. Layers are never rewritten: scaling only changes this rectangle.
function sceneFrame() {
  const d = scene.design, m = scene.scale; let kx = 1, ky = 1;
  if (d && m && m !== 'none') { kx = scene.w / d.w; ky = scene.h / d.h; if (m === 'fit') kx = ky = Math.min(kx, ky); else if (m === 'fill') kx = ky = Math.max(kx, ky); }
  return { x: 0, y: 0, w: scene.w / kx, h: scene.h / ky };
}
const squash = () => { const f = sceneFrame(); return (scene.w / f.w) / (scene.h / f.h); };   // 1 unless stretching
$('#sClear').onclick = async () => { if (!scene.layers.length || !await ask('Remove all layers from the scene?', { ok: 'Remove', danger: true })) return; scene.layers.length = 0; scene.selId = null; scene.timeline = null; scene.design = null; scene.scale = 'none'; syncSizeUi(); if (scn) scn.dispose(); lastImport = null; refreshStateMenu(); sceneChanged(); };

// ---- adding things to the scene
async function addRigLayer(name, quiet) {
  const rig = rigs.find(r => r.name === name); if (!rig) return null;
  if (!playable(rig)) { say(`“${name}” is missing texture files, so it can't be placed in a scene.`); return null; }
  await ensureScn(); const l = { id: newId(), kind: 'spine', ref: name, name, x: 0, y: 0, s: 1, sy: 1, flip: false, op: 1, vis: true, anim: null };
  try { await scn.ensure(l); } catch (e) { say('Could not add ' + name + ': ' + e.message); return null; }
  scene.layers.unshift(l); scene.selId = l.id; if (!quiet) { sceneChanged(); say(`Added “${name}” — ${scene.layers.length} layer(s). Open the Scene view to position it.`); } return l;
}
async function addImageLayer(key, quiet) {
  const im = imgLib.find(i => i.key === key); if (!im) return null; await ensureScn();
  const l = { id: newId(), kind: 'image', ref: key, name: im.name, x: 0, y: 0, s: 1, sy: 1, flip: false, op: 1, vis: true, anim: null };
  try { await scn.ensure(l); } catch (e) { say('Could not add ' + im.name + ': ' + e.message); return null; }
  const o = scn.rt.get(l.id), same = Math.abs((o.w / o.h) / (sceneFrame().w / sceneFrame().h) - 1) < 0.04;
  if (same) fitLayer(l, 'stretch'); else l.s = Math.min(1, sceneFrame().w / o.w, sceneFrame().h / o.h);   // frame-shaped images fill the frame; others only shrink if too big
  scene.layers.unshift(l); scene.selId = l.id; if (!quiet) { sceneChanged(); say(`Added “${im.name}” — ${scene.layers.length} layer(s).` + (same ? ' It has the same shape as the frame, so it was matched to it.' : '')); } return l;
}
$('#addSel').onclick = async () => {
  const items = tab === 'img' ? [...selImg] : [...sel]; if (!items.length) return say('Tick one or more cards first (or use the ＋ on a card).');
  let n = 0; for (const k of items) { const l = tab === 'img' ? await addImageLayer(k, true) : await addRigLayer(k, true); if (l) n++; }
  if (n) { sceneChanged(); setMode('scene'); say(`Added ${n} layer(s). The last one added is on top — reorder them in the list on the right.`); }
};
function removeLayer(id) { const i = scene.layers.findIndex(l => l.id === id); if (i < 0) return; scene.layers.splice(i, 1); if (scn) scn.drop(id); if (scene.selId === id) scene.selId = null; sceneChanged(); }
function sceneChanged() { renderLayers(); refreshExport(); updateSceneFps(); saveSceneSoon(); }

// ---- multi-selection: scene.selId stays the main layer (shown in the panel); `group` holds all of them while more than one is picked
const group = new Set(); let anchor = null;
const selected = () => group.size && group.has(scene.selId) ? scene.layers.filter(l => group.has(l.id)) : selLayer() ? [selLayer()] : [];
function toggleSel(id) {
  if (!group.size && selLayer()) group.add(scene.selId);
  if (group.has(id)) { group.delete(id); if (scene.selId === id) scene.selId = [...group].pop() || null; } else { group.add(id); scene.selId = id; }
  renderLayers();
}
$('#sNone').onclick = () => { group.clear(); scene.selId = null; renderLayers(); };

// ---- layer list (drag to reorder) and properties
function renderLayers() {
  if (!group.has(scene.selId)) group.clear();
  $('#sCount').textContent = scene.layers.length ? `(${scene.layers.length})` : ''; $('#sEmpty').hidden = mode !== 'scene' || scene.layers.length > 0;
  $('#layers').innerHTML = scene.layers.length ? scene.layers.map((l, i) => `<div class="ly ${l.id === scene.selId || group.has(l.id) ? 'on' : ''}" draggable="true" data-id="${l.id}"><input type="checkbox" class="vis" ${l.vis ? 'checked' : ''} title="Show / hide"><span>${l.kind === 'spine' ? '🎬' : '🖼'}</span><span class="lnm" title="${E(l.name)}">${E(l.name)}</span><button class="mv" data-d="-1" title="Bring forward" ${i === 0 ? 'disabled' : ''}>▲</button><button class="mv" data-d="1" title="Send backward" ${i === scene.layers.length - 1 ? 'disabled' : ''}>▼</button><button class="rm" title="Remove from scene">✕</button></div>`).join('')
    : '<div class="mu" style="padding:10px">No layers yet.</div>';
  renderProps();
}
$('#layers').addEventListener('click', e => {
  const row = e.target.closest('.ly'); if (!row) return; const id = row.dataset.id, L = scene.layers, i = L.findIndex(l => l.id === id); if (i < 0) return;
  if (e.target.classList.contains('vis')) { L[i].vis = e.target.checked; refreshExport(); saveSceneSoon(); return; }
  if (e.target.classList.contains('rm')) return removeLayer(id);
  if (!e.target.classList.contains('mv')) {
    if (e.shiftKey) {   // everything from the last plainly-clicked layer to this one
      const picks = selected(), from = picks.find(l => l.id === anchor) || selLayer();
      if (from) { const a = L.indexOf(from); if (!(e.ctrlKey || e.metaKey)) group.clear(); L.slice(Math.min(a, i), Math.max(a, i) + 1).forEach(l => group.add(l.id)); anchor = from.id; scene.selId = id; return renderLayers(); }
    }
    anchor = id; if (e.ctrlKey || e.metaKey) return toggleSel(id); group.clear();
  }
  if (e.target.classList.contains('mv')) { const j = i + (+e.target.dataset.d); if (j >= 0 && j < L.length) { [L[i], L[j]] = [L[j], L[i]]; renderLayers(); saveSceneSoon(); } return; }
  scene.selId = id; renderLayers();
});
$('#layers').addEventListener('dragstart', e => { const r = e.target.closest('.ly'); if (r) { e.dataTransfer.setData('text/plain', r.dataset.id); e.dataTransfer.effectAllowed = 'move'; } });
$('#layers').addEventListener('dragover', e => { e.preventDefault(); document.querySelectorAll('.ly.over').forEach(x => x.classList.remove('over')); const r = e.target.closest('.ly'); if (r) r.classList.add('over'); });
$('#layers').addEventListener('drop', e => {
  e.preventDefault(); const t = e.target.closest('.ly'), id = e.dataTransfer.getData('text/plain'); if (!t || !id || t.dataset.id === id) return renderLayers();
  const L = scene.layers, from = L.findIndex(l => l.id === id), to = L.findIndex(l => l.id === t.dataset.id); if (from < 0 || to < 0) return renderLayers();
  const [m] = L.splice(from, 1); L.splice(to, 0, m); renderLayers(); saveSceneSoon();
});
// while a page timeline plays it sets these layers' opacity itself, so the slider is a factor on top of it
const opDriven = l => !!(l.tl && scene.timeline);
function renderProps() {
  const l = selLayer(), box = $('#props'); if (!l) { box.innerHTML = '<span class="mu">Select a layer — click it in the list or in the view.</span>'; return; }
  const o = scn && scn.rt.get(l.id), anims = o && o.v ? o.v.data.animations.map(a => a.name) : [], others = scene.layers.filter(x => x.id !== l.id);
  box.innerHTML = `<div id="sizeRd" class="mu" style="margin-bottom:4px"></div><div class="grid2"><label>X <input type="number" data-k="x" value="${r1(l.x)}"></label><label>Y <input type="number" data-k="y" value="${r1(l.y)}"></label>
   <label>Opacity <input type="range" data-k="op" min="0" max="1" step="0.01" value="${opDriven(l) ? (l.tlOff && l.tlOff.op != null ? l.tlOff.op : 1) : l.op}"></label></div>
   ${scaleHtml(l)}
   ${l.kind === 'particle' ? '' : rotHtml(l)}
   <div class="row"><button data-act="fit" title="Largest size that fits inside the frame">Fit</button><button data-act="fill" title="Cover the whole frame">Fill</button><button data-act="stretch" title="Exactly the frame's size and shape">Stretch</button></div>
   <label>Match size of <select data-match><option value="">—</option>${others.map(x => `<option value="${x.id}">${E(x.name)}</option>`).join('')}</select></label>
   ${fxEffOf(l) ? `<label title="The page animates this shader (frames at 30 fps). The glitch only runs during the page's TV transitions.">Screen effect <select data-k="fxmode">${FX_MODES.map(([v, t]) => `<option value="${v}" ${(fxEffOf(l).mode || 'enter') === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label><div class="mu">${E(fxEffOf(l).material)} shader from the page${fxEffOf(l).timeline ? ' · timeline ' + E(fxEffOf(l).timeline) : ''}</div>` : ''}
   <label><input type="checkbox" data-k="flip" ${l.flip ? 'checked' : ''}> Flip horizontally</label>
   ${l.kind === 'image' ? `<label>Blend <select data-k="blend"><option value="" ${!l.blend ? 'selected' : ''}>Normal</option><option value="add" ${l.blend === 'add' ? 'selected' : ''}>Additive</option><option value="multiply" ${l.blend === 'multiply' ? 'selected' : ''}>Multiply</option></select></label>${l.scroll ? '<div class="mu">Scrolling texture (as the page\'s overlay)</div>' : ''}` : ''}
   ${l.kind === 'spine' ? `<label>Animation <select data-k="anim"><option value="" ${l.anim === '' ? 'selected' : ''}>(static pose)</option>${anims.map(a => `<option ${a === l.anim ? 'selected' : ''}>${E(a)}</option>`).join('')}</select></label>
   <label>Skin <select data-k="skin">${(o.v.data.skins || []).map(s => `<option ${s.name === (l.skin || 'default') ? 'selected' : ''}>${E(s.name)}</option>`).join('')}</select></label>` : ''}
   <div class="row"><button data-act="top">To front</button><button data-act="bottom">To back</button><button data-act="dup">Duplicate</button><button data-act="center">Centre</button></div>
   ${l.kind === 'spine' && o && o.v ? slotsHtml(l, o) : ''}`;
  updateSizeRd();
}
// ---- scale, as in Premiere: one slider while "Uniform scale" is ticked, separate height and width when not. Stored as s (width) and sy (height ÷ width).
const isUni = l => l.uni !== false;   // on unless unticked; scaling while on keeps the layer's current shape (reset restores 100 × 100)
const pct = (l, k) => +((k === 'h' ? l.s * (l.sy || 1) : l.s) * 100).toFixed(1);
function scaleHtml(l) {
  const row = (k, label) => { const v = pct(l, k); return `<div class="scl"><div class="top"><span>${label}</span><input type="number" data-sc="${k}" min="1" step="1" value="${v}" aria-label="${label} percent"><button data-act="rs" data-r="${k}" title="Reset to 100">↺</button></div><input type="range" data-sc="${k}" min="1" max="${Math.max(200, Math.ceil(v / 100) * 100)}" step="0.1" value="${v}" aria-label="${label}"></div>`; };
  return (isUni(l) ? row('u', 'Scale') : row('h', 'Scale height') + row('w', 'Scale width')) + `<label><input type="checkbox" data-uni ${isUni(l) ? 'checked' : ''}> Uniform scale</label>`;
}
function setScale(l, k, v) {
  const s = Math.max(1, v) / 100;
  if (k === 'u') l.s = s; else if (k === 'w') { const height = l.s * (l.sy || 1); l.s = s; l.sy = height / s; } else l.sy = s / l.s;
}
$('#props').addEventListener('input', e => {
  const k = e.target.dataset.sc, l = selLayer(), v = parseFloat(e.target.value); if (!k || !l || !isFinite(v)) return; edit(l, () => setScale(l, k, v));
  for (const el of $('#props').querySelectorAll(`[data-sc="${k}"]`)) if (el !== e.target) el.value = v;
  updateSizeRd(); saveSceneSoon();
});
$('#props').addEventListener('change', e => {
  const l = selLayer(); if (e.target.dataset.uni === undefined || !l) return;
    l.uni = e.target.checked; renderProps(); saveSceneSoon();
});

// ---- per-layer pieces: hide parts of an animation inside the scene (same list as the animation viewer's slots)
function slotsHtml(l, o) {
  const hs = new Set(l.hiddenSlots || []), sl = o.v.sk.slots; if (!sl.length) return '';
  return `<h3>Pieces <span id="slCount" class="mu" style="text-transform:none">${hs.size ? '· ' + hs.size + ' hidden' : ''}</span></h3><div class="row"><button data-act="slAll">Show all</button><button data-act="slNone">Hide all</button></div>
   <div id="lySlots">${sl.map((x, i) => `<label class="${pc && pc.id === l.id && pc.i === i ? 'on' : ''}"><input type="checkbox" data-slot="${i}" ${hs.has(x.data.name) ? '' : 'checked'}> ${E(x.data.name)}</label>`).join('')}</div>`;
}
function setLayerSlots(l, names) {
  l.hiddenSlots = names.length ? names : undefined; const o = scn && scn.rt.get(l.id); if (o) scn.applySlots(l, o);
  const c = $('#slCount'); if (c) c.textContent = names.length ? '· ' + names.length + ' hidden' : ''; updateSizeRd(); saveSceneSoon();
}
$('#props').addEventListener('change', e => {
  const si = e.target.dataset.slot; if (si === undefined) return; const l = selLayer(), o = l && scn && scn.rt.get(l.id); if (!o || !o.v) return;
  const nm = o.v.sk.slots[+si].data.name, set = new Set(l.hiddenSlots || []); e.target.checked ? set.delete(nm) : set.add(nm); setLayerSlots(l, [...set]);
});
function updateSizeRd() { const l = selLayer(), el = $('#sizeRd'); if (!el || !l || !scn) return; const b = scn.bounds(l); el.textContent = b ? `Size ${Math.round(b.w)} × ${Math.round(b.h)} px  ·  scene ${scene.w} × ${scene.h}` : ''; }
function syncProps() { const l = selLayer(); if (!l) return; [['x', l.x], ['y', l.y]].forEach(([k, v]) => { const el = $('#props').querySelector(`[data-k="${k}"]`); if (el && document.activeElement !== el) el.value = r1(v); }); }
$('#props').addEventListener('input', e => {
  const l = selLayer(), k = e.target.dataset.k; if (!l || !k) return;
  const keep = o => { l.tlOff = { x: 0, y: 0, ...l.tlOff, ...o }; };   // page-animated layers: remembered beside the page's value, which is recalculated every frame
  if (k === 'flip') { if (l.tl && !!l.flip !== e.target.checked) keep({ flip: !(l.tlOff && l.tlOff.flip) }); l.flip = e.target.checked; }
  else if (k === 'op' && opDriven(l)) keep({ op: clampN(+e.target.value, 0, 1) });   // dims on top of the page's fades
  else if (k === 'anim') { l.anim = e.target.value; scn.play(l); }
  else if (k === 'blend') l.blend = e.target.value || null;
  else if (k === 'fxmode') { const f = fxEffOf(l); if (f) f.mode = e.target.value; }   // shared by every layer of the container
  else if (k === 'skin') { const o = scn.rt.get(l.id); l.skin = e.target.value; if (o && o.v) { o.v.setSkin(l.skin); scn.play(l); } }
  else { const v = parseFloat(e.target.value); if (isFinite(v)) edit(l, () => { l[k] = (k === 's' || k === 'sy') ? Math.max(0.01, v) : k === 'op' ? clampN(v, 0, 1) : v; }); }
  updateSizeRd(); saveSceneSoon();
});
$('#props').addEventListener('click', e => {
  const a = e.target.dataset.act, l = selLayer(); if (!a || !l) return; const L = scene.layers, i = L.indexOf(l);
  if (a === 'fit' || a === 'fill' || a === 'stretch') return fitLayer(l, a);
  if (a === 'rs') { edit(l, () => { if (e.target.dataset.r === 'u') l.sy = 1; setScale(l, e.target.dataset.r, 100); }); renderProps(); saveSceneSoon(); return; }
  if (a === 'slAll' || a === 'slNone') { const o = scn && scn.rt.get(l.id); if (!o || !o.v) return; const on = a === 'slAll'; setLayerSlots(l, on ? [] : o.v.sk.slots.map(x => x.data.name)); document.querySelectorAll('#lySlots input').forEach(c => { c.checked = on; }); return; }
  if (a === 'top') { L.splice(i, 1); L.unshift(l); } else if (a === 'bottom') { L.splice(i, 1); L.push(l); } else if (a === 'center') edit(l, () => { l.x = 0; l.y = 0; });
  else if (a === 'dup') { const c = { ...l, id: newId(), hiddenSlots: l.hiddenSlots ? [...l.hiddenSlots] : undefined }; edit(c, () => { c.x += 20; c.y -= 20; }); L.splice(i, 0, c); scene.selId = c.id; scn.ensure(c).then(() => { scn.play(c); renderLayers(); }); }
  renderLayers(); saveSceneSoon();
});

$('#props').addEventListener('change', e => { if (e.target.dataset.match === undefined) return; const l = selLayer(), M = scene.layers.find(x => x.id === e.target.value); if (l && M) fitLayer(l, 'match', M); });
// ---- the scene view: select / move layers by dragging, pan with Alt- or right-drag, zoom with the wheel
function snapTargets(l) {
  const f = sceneFrame(), t = [{ xs: [-f.w / 2, 0, f.w / 2], ys: [-f.h / 2, 0, f.h / 2] }];
  for (const o of scene.layers) { if (o.id === l.id || !o.vis) continue; const b = scn.bounds(o); if (b) t.push({ xs: [b.x, b.x + b.w / 2, b.x + b.w], ys: [b.y, b.y + b.h / 2, b.y + b.h] }); }
  return t;
}
function snapMove(d, nx, ny, th) {   // pull the dragged layer's edges/centre onto the nearest target within `th` world units
  const b = { x: d.b0.x + (nx - d.ox0), y: d.b0.y + (ny - d.oy0), w: d.b0.w, h: d.b0.h }, ex = [b.x, b.x + b.w / 2, b.x + b.w], ey = [b.y, b.y + b.h / 2, b.y + b.h]; let bx = null, by = null;
  for (const t of d.targets) {
    for (const tx of t.xs) for (const e of ex) { const dd = tx - e; if (Math.abs(dd) <= th && (!bx || Math.abs(dd) < Math.abs(bx.d))) bx = { d: dd, g: tx }; }
    for (const ty of t.ys) for (const e of ey) { const dd = ty - e; if (Math.abs(dd) <= th && (!by || Math.abs(dd) < Math.abs(by.d))) by = { d: dd, g: ty }; }
  }
  d.gx = bx ? bx.g : null; d.gy = by ? by.g : null; return { x: nx + (bx ? bx.d : 0), y: ny + (by ? by.d : 0) };
}
const cv2 = $('#cv2');
const toWorld = (px, py) => { const r = cv2.getBoundingClientRect(); return { x: scn.cam.x + (px - r.left - r.width / 2) / r.width * scn.cam.w, y: scn.cam.y - (py - r.top - r.height / 2) / r.height * scn.cam.h }; };
cv2.onpointerdown = e => {
  if (!scn) return; cv2.setPointerCapture(e.pointerId); cv2.style.cursor = 'grabbing';
  if (e.button === 1 || e.button === 2 || e.altKey) { drag = { kind: 'pan', x: e.clientX, y: e.clientY }; return; }
  const pt = toWorld(e.clientX, e.clientY); let hit = null;
  const held = lockSel && selLayer();
  const adding = e.ctrlKey || e.metaKey, picks = selected(), many = picks.length > 1;
  const order = held ? picks : many && !adding ? [...picks, ...scene.layers] : scene.layers;
  const all = many ? unionBox(picks) : null;
  if (all && !adding && pt.x >= all.x && pt.x <= all.x + all.w && pt.y >= all.y && pt.y <= all.y + all.h) hit = selLayer();
  else for (const l of order) { if (!l.vis) continue; const b = scn.box(l), q = turn(l, pt.x, pt.y, -1); if (b && q.x >= b.x && q.x <= b.x + b.w && q.y >= b.y && q.y <= b.y + b.h) { hit = l; break; } }   // topmost first
  if (adding) { if (hit && !held) toggleSel(hit.id); else drag = { kind: 'pan', x: e.clientX, y: e.clientY }; return; }
  if (hit) { if (!(many && picks.includes(hit))) group.clear(); scene.selId = hit.id; renderLayers(); const others = selected().filter(l => l !== hit), targets = targetsWithout([hit, ...others]);
    drag = { others, grabs: [hit, ...others].map(grab), kind: 'move', l: hit, x: e.clientX, y: e.clientY, ox: hit.x, oy: hit.y, ox0: hit.x, oy0: hit.y, b0: others.length ? unionBox([hit, ...others]) : scn.bounds(hit), targets, gx: null, gy: null }; } else { if (!held) { group.clear(); scene.selId = null; renderLayers(); } drag = { kind: 'pan', x: e.clientX, y: e.clientY }; }
};
cv2.onpointermove = e => {
  if (!drag || !scn) return; const k = scn.cam.w / cv2.clientWidth, dx = (e.clientX - drag.x) * k, dy = (e.clientY - drag.y) * (scn.cam.h / cv2.clientHeight); drag.x = e.clientX; drag.y = e.clientY;
  if (drag.kind === 'pan') { scn.cam.x -= dx; scn.cam.y += dy; } else {
    drag.ox += dx; drag.oy -= dy; let nx = drag.ox, ny = drag.oy;
    if ($('#sSnap').checked && !e.ctrlKey && drag.b0) { const s = snapMove(drag, nx, ny, 8 * k); nx = s.x; ny = s.y; } else { drag.gx = drag.gy = null; }
    for (const g of drag.grabs) place(g, g.x + nx - drag.ox0, g.y + ny - drag.oy0); syncProps(); updateSizeRd();
  }
};
cv2.onpointerup = () => { if (drag && drag.kind === 'move') saveSceneSoon(); drag = null; cv2.style.cursor = 'grab'; };
cv2.oncontextmenu = e => e.preventDefault();
cv2.onwheel = e => { e.preventDefault(); if (!scn) return; const z = Math.pow(1.0015, e.deltaY); scn.cam.w *= z; scn.cam.h *= z; };
// A layer the timeline (or the page's idle wiggle) re-poses every frame would lose a plain x / y edit on the next frame, so its nudges are kept in tlOff and added on top by the engine.
let tlKeys = false;   // true after the Timeline slider was the last thing clicked / focused: then Left / Right scrub it even if a layer is selected
addEventListener('pointerdown', e => { tlKeys = !!e.target.closest('#sTlBox'); }, true);
$('#sTl').addEventListener('focus', () => { tlKeys = true; });
// Every move / scale goes through grab() + place(): the change is also saved as an offset and scale factor on top of the page's pose (layer.tlOff), or the next frame would undo it.
// Flat planes are left alone: the engine never overwrites their x / y / scale.
const grab = l => ({ l, x: l.x, y: l.y, s: l.s, sy: l.sy || 1, off: { x: 0, y: 0, w: 1, h: 1, ...l.tlOff } });
function place(g, x, y, s = g.s, sy = g.sy) {
  const l = g.l; l.x = x; l.y = y; l.s = s; l.sy = sy; if (!l.tl || l.plane) return;
  const w = g.s ? s / g.s : 1, h = g.s * g.sy ? s * sy / (g.s * g.sy) : 1;
  l.tlOff = { ...g.off, x: g.off.x + x - g.x, y: g.off.y + y - g.y, w: g.off.w * w, h: g.off.h * h };
}
function edit(l, change) { const g = grab(l); change(); place(g, l.x, l.y, l.s, l.sy || 1); }
function nudgeLayer(l, dx, dy) { edit(l, () => { l.x += dx; l.y += dy; }); }
addEventListener('keydown', e => {
  const ae = document.activeElement, onTl = ae.id === 'sTl';   // the timeline slider keeping focus after a scrub doesn't count as typing into a field
  if (mode !== 'scene' || document.querySelector('dialog[open]') || (/INPUT|SELECT|TEXTAREA/.test(ae.tagName) && !onTl)) return; const l = selLayer(); const st = e.shiftKey ? 10 : 1, tlOn = !!(scene.timeline && scn);
  // , and . step the timeline one frame (Shift: ten) whatever is selected or focused
  if (tlOn && !e.ctrlKey && !e.altKey && !e.metaKey && (e.key === ',' || e.key === '.' || e.key === '<' || e.key === '>')) { e.preventDefault(); stepFrame(e.key === '.' || e.key === '>' ? 1 : -1, st); return; }
  // Left / Right scrub the timeline when nothing is selected or the timeline slider was used last; otherwise the arrows move the selected layer
  if (tlOn && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && (!l || tlKeys)) { e.preventDefault(); stepFrame(e.key === 'ArrowRight' ? 1 : -1, st); return; }
  if (!l || (tlKeys && tlOn && (e.key === 'ArrowUp' || e.key === 'ArrowDown'))) return;
  const picks = selected(), move = { ArrowLeft: [-st, 0], ArrowRight: [st, 0], ArrowUp: [0, st], ArrowDown: [0, -st] }[e.key];
  if (e.key === 'Delete' || e.key === 'Backspace') { if (onTl) return; e.preventDefault(); group.clear(); picks.forEach(x => removeLayer(x.id)); return; }
  if (!move) return;
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { const box = navList && $('#' + navList); if (box && box.offsetParent) return; }   // Up / Down in a list that was clicked last browse that list (its own handler below), they must not also nudge
  for (const x of picks) nudgeLayer(x, move[0], move[1]);
  e.preventDefault(); syncProps(); saveSceneSoon();
});
// dashed scene frame + selection box drawn as DOM overlays on top of the canvas
const toScreen = (wx, wy) => { const w = $('#wrap'), cw = w.clientWidth, ch = w.clientHeight; return { x: (wx - scn.cam.x) / scn.cam.w * cw + cw / 2, y: ch / 2 - (wy - scn.cam.y) / scn.cam.h * ch }; };
function boxEl(el, b) { const a = toScreen(b.x, b.y + b.h), c = toScreen(b.x + b.w, b.y); Object.assign(el.style, { left: a.x + 'px', top: a.y + 'px', width: (c.x - a.x) + 'px', height: (c.y - a.y) + 'px' }); }
function unionBox(layers) {
  const bs = layers.filter(l => l.vis).map(l => scn.bounds(l)).filter(Boolean); if (!bs.length) return null;
  const x = Math.min(...bs.map(b => b.x)), y = Math.min(...bs.map(b => b.y));
  return { x, y, w: Math.max(...bs.map(b => b.x + b.w)) - x, h: Math.max(...bs.map(b => b.y + b.h)) - y };
}
function targetsWithout(layers) {   // snap targets, never the layers being edited
  const was = layers.map(l => l.vis); layers.forEach(l => { l.vis = false; }); const t = snapTargets(layers[0]); layers.forEach((l, i) => { l.vis = was[i]; }); return t;
}
// the scale factor that puts an edge on a target within `th`, closest to the dragged factor f
const edgeSnap = (targets, c, edges, axis, f, th) => { let best = null; for (const tg of targets) for (const pos of tg[axis + 's']) for (const edge of edges[axis]) { const dist = Math.abs(c[axis] + edge * f - pos); if (edge && dist <= th && (pos - c[axis]) / edge > 0 && (!best || dist < best.dist)) best = { dist, f: (pos - c[axis]) / edge, g: pos }; } return best; };
function outline(el, l) {
  const b = scn.box(l); if (!b) return false; boxEl(el, b);
  const turned = l.rot && l.kind !== 'particle', p = turned && pivotOf(l), at = p && toScreen(p.x, p.y);
  el.style.transform = turned ? `rotate(${l.rot}deg)` : ''; if (turned) el.style.transformOrigin = `${at.x - parseFloat(el.style.left)}px ${at.y - parseFloat(el.style.top)}px`;
  return true;
}
function overlays() {
  if (!scn) return; const mv = drag && drag.kind !== 'pan' ? drag : null, gv = $('#guideV'), gh = $('#guideH');
  gv.hidden = !(mv && mv.gx != null); gh.hidden = !(mv && mv.gy != null); if (!gv.hidden) gv.style.left = toScreen(mv.gx, 0).x + 'px'; if (!gh.hidden) gh.style.top = toScreen(0, mv.gy).y + 'px'; if (!$('#frameBox').hidden) { const f = sceneFrame(); boxEl($('#frameBox'), { x: -f.w / 2, y: -f.h / 2, w: f.w, h: f.h }); }
  const main = selLayer(), picks = selected(), el = $('#selBox');
  if (picks.length < 2) { el.hidden = !(main && main.vis && outline(el, main)); return; }
  const turning = drag && drag.turn, b = turning ? turning.box : unionBox(picks);   // while rotating, the box turns with the group
  el.hidden = !b; if (!b) return; boxEl(el, b); el.style.transformOrigin = '50% 50%'; el.style.transform = turning ? `rotate(${turning.deg}deg)` : '';
}

// ---- remember the scene between sessions
// ---- undo / redo: every edit ends in saveSceneSoon(), so history hooks in there. Entries are JSON copies of the scene.
const hist = []; let histAt = -1, histT = null, histBusy = false;
const histState = () => JSON.stringify({ w: scene.w, h: scene.h, design: scene.design, scale: scene.scale, timeline: scene.timeline, tlEdit: scene.tlEdit || null, noWiggle: !!scene.noWiggle, imp: lastImport, layers: scene.layers.map(l => Object.fromEntries(Object.entries(l).filter(([k]) => k[0] !== '_'))) });
const histButtons = () => { $('#sUndo').disabled = histBusy || histAt <= 0; $('#sRedo').disabled = histBusy || histAt >= hist.length - 1; };
function histCommit() {
  clearTimeout(histT); histT = null; if (histBusy) return; const s = histState(); if (s === hist[histAt]) return;
  hist.length = histAt + 1; hist.push(s); if (hist.length > 60) hist.shift(); histAt = hist.length - 1; histButtons();
}
function histSoon() { clearTimeout(histT); histT = setTimeout(histCommit, 400); }   // merges a slider drag or repeated nudges into one step
function saveSceneSoon() { histSoon(); clearTimeout(saveT); saveT = setTimeout(() => SS.put('scene', { w: scene.w, h: scene.h, design: scene.design, scale: scene.scale, timeline: scene.timeline, imp: lastImport ? JSON.parse(JSON.stringify(lastImport)) : null, tlEdit: scene.tlEdit || null, noWiggle: scene.noWiggle, layers: scene.layers.map(({ id, kind, ref, name, x, y, s, sy, uni, rot, pv, flip, op, vis, anim, skin, hiddenSlots, plane, blend, scroll, cacheEffects, cacheGroup, cacheOpacity, cacheBlend, fxGroup, fxEffect, color, masks, tl, tracks, part, timeScale, tlOff }) => ({ id, kind, ref, name, x, y, s, sy, uni, rot, pv, flip, op, vis, anim, skin, hiddenSlots, plane, blend, scroll, cacheEffects, cacheGroup, cacheOpacity, cacheBlend, fxGroup, fxEffect, color, masks, tl, tracks, part, timeScale, tlOff })) }).catch(() => {}), 600); }
async function loadScene() {
  const s = await SS.get('scene'); if (!s) return; scene.w = s.w || 1920; scene.h = s.h || 1080; scene.noWiggle = !!s.noWiggle; scene.tlEdit = s.tlEdit || null; lastImport = s.imp || null; $('#sWig').checked = !scene.noWiggle; scene.design = s.design || null; scene.scale = s.scale || 'none';
  scene.layers = (s.layers || []).filter(l => l.kind === 'particle' ? !!l.part : l.kind === 'image' ? (l.ref === '__solid' || imgLib.some(i => i.key === l.ref)) : rigs.some(r => r.name === l.ref)); scene.timeline = scene.layers.some(l => l.tl) ? (s.timeline || null) : null;
  syncSizeUi(); renderLayers(); refreshStateMenu();   // the page-state menu is built from the import the scene came from
}

function sceneLength(sc, layers) {
    const durs = layers.map(l => { const r = sc.rt.get(l.id); return r && r.v ? layerDur(r.v, l) : 0; }), swaying = layers.some(l => { const r = sc.rt.get(l.id); return r && r.v && r.v.sway && l.anim && r.v.sway.active(l.anim); });
    // swaying layers loop on their own periods (e.g. 2.5 s and 3 s): export a common cycle (least common multiple, capped at 20 s) so the whole scene repeats seamlessly
    const gcd = (a, b) => b ? gcd(b, a % b) : a, lcm = (() => { let l = 1; for (const d of durs) { const v = Math.round(d * 100); if (v > 0) { l = l / gcd(l, v) * v; if (l > 2000) return Math.max(...durs); } } return l / 100; })();
    const tlLen = scene.timeline ? (tlEditActive(scene.tlEdit) ? tlEditLength(scene.tlEdit, scene.timeline.end) : scene.timeline.end) / TL_FPS + Math.max(0, ...durs) : 0;   // the page timeline, then one cycle of whatever loops at its end
    const longest = Math.max(0, swaying ? lcm : Math.max(0, ...durs), tlLen);
    return { durs, longest };
}
function sceneSize() {
  const s = $('#side2').value, k = s[0] === 's' ? +s.slice(1) : +s / Math.max(scene.w, scene.h); let W = Math.round(scene.w * k), H = Math.round(scene.h * k); const big = Math.max(W, H);
  if (big > 4096) { W = Math.round(W * 4096 / big); H = Math.round(H * 4096 / big); } return { W: W + (W & 1), H: H + (H & 1) };
}

// ---- exporting the whole scene with the same encoders as a single animation
async function exportScene(kind) {
  const layers = scene.layers.filter(l => l.vis); if (!layers.length) return say('The scene is empty.');
  cancelExport = false; lock(true); let sc = null;
  try {
    const cv = document.createElement('canvas'); cv.width = 16; cv.height = 16; sc = new Scene(cv); sc.pma = PMA; say('Loading the scene…'); await sc.sync(layers);
    const s = $('#side2').value, scale = s[0] === 's' ? +s.slice(1) : 0, side = scale ? 0 : +s, fps = fpsTouched ? clampN(+$('#fps').value || 30, 1, 120) : sceneFps(sc);
    const { durs, longest } = sceneLength(sc, layers);
    // Loop check: the export is a seamless loop only if every looping layer fits a whole number of times into its length. Say which ones don't.
    const misfits = kind === 'png' || scene.timeline ? [] : layers.map((l, i) => ({ l, d: durs[i] })).filter(x => x.d > 0.05 && Math.abs(longest / x.d - Math.round(longest / x.d)) * x.d > 1.5 / fps)
      .map(x => `${x.l.name || x.l.ref || x.l.id} (${x.d.toFixed(2)} s loop, ${(longest / x.d).toFixed(2)} cycles)`);
    const { W, H } = sceneSize();
    sc.setSize(W, H); const cam = sceneFrame(); let started = false;
    const plan = { nOf: f => kind === 'png' ? 1 : Math.max(1, Math.round(longest * f)), start() { if (started) sc.restart(); started = true; },
      draw(i, f) { sc.step(kind === 'png' ? (scn ? scn.t : 0) : i ? 1 / f : 0); sc.render(layers, cam); } };
    const t0 = performance.now(), res = await runSinks([kind], plan, sc.canvas, W, H, fps, (i, n) => { $('#prog').value = i / n; say(`Rendering the scene: frame ${i}/${n}`); });
    if (cancelExport) throw new Error('cancelled'); const r = res[kind], base = fileBase('scene'); say('Saving…'); await deliver(kind, r, base);
    say(`Exported the scene: ${r.n} frame(s), ${W}×${H}, ${r.fps} fps, ${layers.length} layer(s), ${((performance.now() - t0) / 1000).toFixed(1)} s.` + (kind === 'gif' ? gifNote(r, fps) : '') + (misfits.length ? `\nNot a seamless loop: the scene is ${longest.toFixed(2)} s long and ${misfits.length} layer(s) don't repeat evenly in that: ${misfits.slice(0, 6).join('; ')}${misfits.length > 6 ? '…' : ''}.` : '') + (r.n > 1800 ? `\n${r.n} frames is a very long export; lossless WebP in particular gets huge (set WebP to High, or use MP4).` : ''));
  } catch (e) { say(cancelExport ? 'Export cancelled.' : 'Scene export failed: ' + e.message); if (!cancelExport) console.error(e); }
  if (sc) { sc.dispose(); try { const x = sc.gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); } catch {} }
  lock(false);
}

// ================================================================ Import the page's own layout
function openImport() {
  const list = layouts.scenes.map(s => ({ s, items: layoutItems(s, layouts.geo, layouts.anim, 'last', layouts.fxt, null, layouts.fxCues) })).filter(x => x.items.length);
  const avail = x => x.items.filter(i => i.kind === 'spine' ? rigs.some(r => r.name === i.id && playable(r)) : findImg(i.id)).length;
  list.sort((a, b) => avail(b) - avail(a));
  if (!list.length) { say('No page layout data was found in what the recorder captured. (It lives in the page\'s own scripts, so record the page with Deep scan on.)'); return; }
  $('#iList').innerHTML = list.map(({ s, items }, index) => {
    const sp = items.filter(x => x.kind === 'spine'), im = items.filter(x => x.kind === 'image'), okS = sp.filter(x => rigs.some(r => r.name === x.id && playable(r))).length, okI = im.filter(x => findImg(x.id)).length;
    return `<label class="importScene" data-scene-index="${index}"><div class="sceneHead"><input type="checkbox" data-id="${E(s.id)}"><b>${E(s.id)}</b></div><canvas class="scenePreview" width="480" height="264"></canvas><span class="mu">${okS}/${sp.length} animations · ${okI}/${im.length} images available · ${items.length} objects</span></label>`;
  }).join('');
  $('#iMsg').textContent = ''; $('#impDlg').showModal(); drawThumbs(list);
}
// Each thumbnail is a real import (same layer building and renderer) drawn offscreen, cropped to the scene's frame.
let thumbRun = 0, thumbScn = null, thumbList = [], thumbQueue = Promise.resolve();
function drawThumbs(list) {
  thumbList = list; const run = ++thumbRun;
  const o = { state: null, rest: 'last', hidden: $('#iHidden').checked, replace: false, anim: $('#iAnim').value, screenFx: $('#iScreenFx').checked };
  thumbQueue = thumbQueue.then(async () => {   // one at a time: they share a renderer
    for (let n = 0; n < list.length && run === thumbRun && $('#impDlg').open; n++) {
      const canvas = $(`#iList [data-scene-index="${n}"] canvas`), ctx = canvas.getContext('2d'), W = canvas.width, H = canvas.height;
      const note = t => { ctx.fillStyle = '#2a1a44'; ctx.fillRect(0, 0, W, H); ctx.fillStyle = '#aaa'; ctx.font = '22px sans-serif'; ctx.textAlign = 'center'; ctx.fillText(t, W / 2, H / 2); };
      note('Rendering…');
      try {
        if (!thumbScn) thumbScn = new Scene(document.createElement('canvas'));
        const { cfg, built } = await buildLayers([list[n].s.id], o, thumbScn), layers = built.reverse();
        const sw = cfg.uiWidth || scene.w, sh = cfg.uiHeight || scene.h, k = Math.min(W / sw, H / sh), w = Math.round(sw * k), h = Math.round(sh * k);
        thumbScn.setSize(w, h); thumbScn.step(1); thumbScn.render(layers, { x: 0, y: 0, w: sw, h: sh });
        ctx.fillStyle = '#2a1a44'; ctx.fillRect(0, 0, W, H); ctx.fillStyle = '#000'; ctx.fillRect((W - w) / 2, (H - h) / 2, w, h); ctx.drawImage(thumbScn.canvas, (W - w) / 2, (H - h) / 2);
        if (!layers.length) note('No captured previews available');
      } catch (e) { console.warn('thumbnail failed', list[n].s.id, e); note('Preview unavailable'); }
      if (thumbScn) thumbScn.dispose();
    }
  });
}
for (const id of ['iHidden', 'iAnim', 'iScreenFx']) $('#' + id).addEventListener('change', () => drawThumbs(thumbList));

// "Page state" menu in the scene toolbar: the page's own timelines that leave the imported scene in a different state (e.g. another animation playing). Picking one rebuilds the imported scene.
let lastImport = null;
function refreshStateMenu() {
  const sel = $('#sState'), ch = lastImport ? fxStateChoices(layouts.scenes.filter(s => lastImport.ids.includes(s.id)), layouts.fxt, layouts.fxs, layouts.anim, layouts.scenes, layouts.fxCues) : [];
  const names = lastImport ? tlSceneNames(layouts.scenes.filter(s => lastImport.ids.includes(s.id))) : new Set(), canPlay = c => tlTouches(layouts, c.timeline, names);
  sel.innerHTML = ch.length ? '<option value="">Default</option>' + ch.map(c => `<option value="${E(c.timeline)}">${E(c.label)}</option>` + (canPlay(c) ? `<option value="play:${E(c.timeline)}">▶ ${E(c.label)} — play the page's timeline</option>` : '')).join('') : '<option value="">No page states</option>';
  sel.value = lastImport && lastImport.o.play && ch.some(c => c.timeline === lastImport.o.play) ? 'play:' + lastImport.o.play : lastImport && ch.some(c => c.timeline === lastImport.o.state) ? lastImport.o.state : ''; sel.disabled = !ch.length; sel.title = ch.length ? sel.selectedOptions[0].textContent : 'Page state';
}
$('#sState').onchange = async () => {
  if (!lastImport) return; const sel = $('#sState'), pv = sel.value || '', play = pv.startsWith('play:') ? pv.slice(5) : null, v = play ? null : pv || null; sel.disabled = true;
  const size = { w: scene.w, h: scene.h, scale: scene.scale };
  try { await importLayout(lastImport.ids, { ...lastImport.o, state: v, play, replace: true }); Object.assign(scene, size); syncSizeUi(); resizeScene(); sizeChanged(); } catch (e) { say('Could not apply that page state: ' + e.message); }
  sel.disabled = false;
};
async function buildLayers(ids, o, target) {
  const sceneIds = new Set(layouts.scenes.map(s => s.id)), skipped = [], built = [], fxCache = new Map(), screenFx = new Map(), fxNotes = [], maskFx = new Map(), playTl = o.play || null;
  // playTl: play the page's own timeline (e.g. main_in) over the scene instead of freezing it at a resting state. Nodes start at their saved pose and the
  // timeline moves them; untextured planes and mask containers (spotlights, wipes) are only meaningful while it plays, so only then are they imported.
  const resolveMask = md => { if (!maskFx.has(md.id)) maskFx.set(md.id, fxMaskEffect(layouts, { name: md.name, material: [md.material] }, playTl)); return maskFx.get(md.id); };
  const chosen = layouts.scenes.filter(s => ids.includes(s.id)).map(s => ({ s, items: layoutItems(s, layouts.geo, layouts.anim, playTl ? 'none' : o.rest, layouts.fxt, !playTl && o.state ? { timeline: o.state, fxs: layouts.fxs } : null, layouts.fxCues) })).sort((a, b) => a.items.length - b.items.length);   // small (background) scenes go behind
  if (!chosen.length) throw new Error('nothing selected'); const cfg = chosen[0].s.sceneConfig || {};
  if (o.replace && target === scn) { scene.layers.length = 0; scn.dispose(); }
  // Shader effects the page applies when it shows a scene on a screen (e.g. the TV's CRT/glitch): found in the scene that draws this one
  if (o.screenFx !== false) for (const { s } of chosen) {
    let host = null; try { host = fxFindHost(layouts, s.id); } catch (e) { console.warn(e); }
    if (!host) continue;
    const eff = fxResolve(layouts, host.entry, host.timeline);
    if (eff) { eff.source = `${host.scene} › ${host.node.name}`; screenFx.set(s.id, { eff, group: `fx:${host.scene}:${host.node.uuid || host.node.name}:${s.id}` }); }
  }
  const resolveFx = e => { if (!fxCache.has(e)) fxCache.set(e, fxResolve(layouts, e) || e); return fxCache.get(e); };   // shared by every layer of one container
  for (const { s: sc, items } of chosen) for (const it of items) {
    if (it.hid && !o.hidden && !playTl) continue; if (it.kind === 'solid' && !playTl) continue; const sfx = screenFx.get(sc.id);
    const ccx = it.cam ? it.cam.camX : 0, ccy = it.cam ? it.cam.camY : 0, l = { id: newId(), kind: it.kind === 'solid' ? 'image' : it.kind, ref: null, name: it.node.name, x: (it.wp[0] - ccx) * it.k, y: (it.wp[1] - ccy) * it.k, s: 1, sy: 1, flip: it.ws[0] < 0, op: 1, vis: !it.hid, anim: null, skin: null };
    if (it.kind === 'particle') {
      const part = partResolve(layouts, it.node); if (!part) { skipped.push(`${it.node.name} (particle shader isn't in the capture)`); continue; }
      if (it.fx) { if (it.fx.op != null) l.op = it.fx.op; if (it.fx.cacheGroup) { l.cacheGroup = it.fx.cacheGroup; l.cacheOpacity = it.fx.cacheOpacity ?? 1; l.cacheBlend = it.fx.cacheBlend || null; } }
      part.M = it.M; part.cam = it.cam; l.part = part; l.ref = part.key + ':' + part.diffuse;
    } else if (it.kind === 'spine') {
      if (it.fx) { if (it.fx.op != null) l.op = it.fx.op; if (it.fx.blend) l.blend = it.fx.blend; if (it.fx.cache?.length) l.cacheEffects = it.fx.cache.map(resolveFx); if (it.fx.cacheGroup) { l.cacheGroup = it.fx.cacheGroup; l.cacheOpacity = it.fx.cacheOpacity ?? 1; l.cacheBlend = it.fx.cacheBlend || null; } }
      const rig = rigs.find(r => r.name === it.id); if (!rig || !playable(rig)) { skipped.push(`${it.node.name} (animation set “${it.id}” isn't available)`); continue; }
      const named = it.stateAnim && rig.anims.includes(it.stateAnim) ? it.stateAnim : it.node.spine.defaultAnimation == null ? null : it.node.spine.defaultAnimation;
      l.ref = rig.name; l.anim = o.anim === 'static' ? '' : named !== null ? named : o.anim === 'play' ? null : '';
      const sch = playTl && layouts.fxs && layouts.fxs[playTl] && layouts.fxs[playTl][it.node.name]; if (sch && sch.clips.length) { const last = sch.clips[sch.clips.length - 1].animation; if (rig.anims.includes(last)) l.anim = last; }   // the timeline's own schedule drives it; the last clip is where it ends up
      // Extra Spine tracks (1+) layered over the body animation: the node's own otherAnimation, then whatever the chosen page state leaves on each track.
      const trk = new Map();
      for (const t of [...(Array.isArray(it.node.spine.otherAnimation) ? it.node.spine.otherAnimation : []), ...(it.stateTracks || [])])
        if (t && Number.isInteger(t.track) && t.track > 0 && typeof t.animation === 'string') trk.set(t.track, t.loop === false ? { track: t.track, animation: t.animation, loop: false } : { track: t.track, animation: t.animation });
      l.tracks = o.anim === 'static' ? [] : [...trk.values()].sort((a, b) => a.track - b.track);
      l.skin = it.node.spine.skin || null;   // null = the rig's idle/first animation, '' = static pose
      if (Number.isFinite(it.node.spine.timeScale) && it.node.spine.timeScale !== 1) l.timeScale = it.node.spine.timeScale;
      l.s = Math.abs(it.ws[0]) * it.k; l.sy = Math.abs(it.ws[1] / it.ws[0]) || 1;
    } else {
      if (it.fx) { if (it.fx.op != null) l.op = it.fx.op; if (it.fx.blend) l.blend = it.fx.blend; if (it.fx.scroll) l.scroll = it.fx.scroll; if (it.fx.cache?.length) l.cacheEffects = it.fx.cache.map(resolveFx); if (it.fx.cacheGroup) { l.cacheGroup = it.fx.cacheGroup; l.cacheOpacity = it.fx.cacheOpacity ?? 1; l.cacheBlend = it.fx.cacheBlend || null; } }
      if (it.kind === 'solid') { l.ref = '__solid'; l.color = it.color; }
      else { const im = findImg(it.id); if (!im) { if (!sceneIds.has(it.id)) skipped.push(`${it.node.name} (image “${it.id}” isn't in the capture)`); continue; } l.ref = im.key; }
    }
    if (sfx) { l.fxGroup = sfx.group; l.fxEffect = sfx.eff; }
    if (!playTl && it.fx && it.fx.masks.some(md => md.target)) l.masks = it.fx.masks.filter(md => md.target).map(md => ({ id: md.id, rect: null, eff: resolveMask(md), clip: md.clip, pts: md.pts, ...(md.chain && md.chain.some(c => c.w) ? { tl: { chain: md.chain, cam: md.cam, w: true } } : {}) }));
    // the page's idle motion (wiggle modifiers) also runs outside a timeline: keep the chain so the engine can re-pose the layer each frame
    if (!playTl && it.chain && it.chain.some(c => c.w)) l.tl = { chain: it.chain, node: it.node.name, cam: it.cam, w: true, size: it.size ? { w: it.size.w, h: it.size.h, cx: it.size.cx || 0, cy: it.size.cy || 0 } : null };
    if (playTl) {
      if (it.fx && it.fx.masks.length) l.masks = it.fx.masks.map(md => ({ id: md.id, rect: md.rect, eff: resolveMask(md), ...(md.target ? { clip: md.clip, pts: md.pts, tl: { chain: md.chain, cam: md.cam } } : {}) }));
      l.tl = { chain: it.chain, node: it.node.name, cam: it.cam, size: it.size ? { w: it.size.w, h: it.size.h, cx: it.size.cx || 0, cy: it.size.cy || 0 } : null };
    }
    try { await target.ensure(l); } catch (e) { skipped.push(`${l.name} (${e.message})`); continue; }
    if (l.kind === 'particle') { /* placed by its node matrix */ }
    else if (l.kind === 'image' && it.size && it.cam && (it.tilted || it.size.mesh)) { l.plane = { M: it.M, w: it.size.w, h: it.size.h, mesh: it.size.mesh || undefined, sub: it.tilted && it.size.mesh ? 3 : 0, camX: it.cam.camX, camY: it.cam.camY, orthoK: it.cam.orthoK, q: it.size.quad || { p00: [it.size.cx - it.size.w / 2, it.size.cy - it.size.h / 2, 0], p10: [it.size.cx + it.size.w / 2, it.size.cy - it.size.h / 2, 0], p01: [it.size.cx - it.size.w / 2, it.size.cy + it.size.h / 2, 0], p11: [it.size.cx + it.size.w / 2, it.size.cy + it.size.h / 2, 0] }, persp: it.cam.persp, camZ: it.cam.camZ, tanH: it.cam.tanH, uiH: it.cam.uiH }; l.x = 0; l.y = 0; l.s = 1; l.sy = 1; l.flip = false; }
    else if (l.kind === 'image') { if (it.size && (it.size.cx || it.size.cy)) { l.x = (it.wp[0] - ccx + it.ws[0] * it.size.cx) * it.k; l.y = (it.wp[1] - ccy + it.ws[1] * it.size.cy) * it.k; } const r = target.rt.get(l.id), pw = it.size ? it.size.w : r.w, ph = it.size ? it.size.h : r.h; l.s = pw * Math.abs(it.ws[0]) * it.k / r.w; l.sy = (ph * Math.abs(it.ws[1]) * it.k / r.h) / l.s || 1; }
    built.push(l);
  }
  return { chosen, cfg, built, skipped, playTl };
}
async function importLayout(ids, o) {
  await ensureScn(); thumbRun++; const { chosen, cfg, built, skipped, playTl } = await buildLayers(ids, o, scn);
  if (playTl) { const names = new Set(); for (const l of built) { for (const c of (l.tl && l.tl.chain) || []) names.add(c.n); for (const m of l.masks || []) { names.add(m.eff.node); for (const c of (m.tl && m.tl.chain) || []) names.add(c.n); } } scene.timeline = tlBuild(layouts, playTl, names); }
  else if (o.replace) scene.timeline = null;
  if (o.replace || playTl) scene.tlEdit = null;   // edits belong to the timeline they were made on
  scene.layers = o.replace ? built.reverse() : [...built.reverse(), ...scene.layers]; scene.selId = null;
  if (playTl && scn) scn.restart();
  if (o.replace) { scene.design = null; scene.scale = 'none'; }
  if (o.replace && cfg.uiWidth && cfg.uiHeight) { scene.w = cfg.uiWidth; scene.h = cfg.uiHeight; scene.design = { w: scene.w, h: scene.h }; syncSizeUi(); }
  lastImport = o.replace ? { ids: chosen.map(c => c.s.id), o: { ...o } } : null; refreshStateMenu();
  sceneChanged(); setMode('scene'); fitScene(); updateOrigScene();
  const emu = new Set(), notEmu = new Set();
  for (const l of built) { for (const c of l.cacheEffects || []) (c.frag ? emu : notEmu).add(c.material || 'cache container'); if (l.fxEffect) emu.add(`${l.fxEffect.material} (applied to ${l.fxEffect.source})`); }
  const wantFx = o.screenFx !== false && !layouts.fxMat; 
  if (playTl) { say(`Imported ${built.length} layer(s) from ${chosen.map(c => c.s.id).join(' + ')} and playing the page's “${playTl}” timeline (${scene.timeline.end} frames, ${(scene.timeline.end / TL_FPS).toFixed(1)} s): ${built.filter(l => l.masks).length} masked, ${built.filter(l => l.color).length} flat plane(s).` + (skipped.length ? `\nSkipped ${skipped.length}: ${skipped.slice(0, 6).join('; ')}${skipped.length > 6 ? '…' : ''}` : '')); return; }
  say(`Imported ${built.length} layer(s) from ${chosen.map(c => c.s.id).join(' + ')} (${o.rest === 'last' ? "the page's resting state" : o.rest === 'first' ? 'initial state' : 'no animation offsets'}).` + (emu.size ? `\nPage shader effects emulated: ${[...emu].join(', ')}. Choose how the effect plays in the layer's “Screen effect” setting.` : '') + (notEmu.size ? `\nCache containers whose shader isn't emulated (opacity/blend only): ${[...notEmu].join(', ')}.` : '') + (wantFx ? '\nNo shader data in the saved layout: press “Open Spine Studio” in the panel again to refresh it.' : '') + (skipped.length ? `\nSkipped ${skipped.length}: ${skipped.slice(0, 6).join('; ')}${skipped.length > 6 ? '…' : ''}` : ''));
}
// Export a compact, privacy-conscious diagnostic of the captured page scene.
// Includes the original hierarchy plus the importer's flattened interpretation so missing
// nodes, unresolved assets, missing geometry and ordering discrepancies can be distinguished.
function exportSceneDiagnostics() {
  const ids = [...document.querySelectorAll('#iList input:checked')].map(x => x.dataset.id);
  const chosen = layouts.scenes.filter(s => !ids.length || ids.includes(s.id));
  if (!chosen.length) { $('#iMsg').textContent = 'No parsed scenes are available. Record the page with Deep scan enabled, then refresh Studio.'; return; }
  const summarizeNode = (n, path, parent = null) => {
    const mats = (n.material || []).map(m => ({ id: m.id || null, blending: m.blending ?? null,
      uniforms: (m.uniforms || []).filter(u => ['diffuse','alpha','opacity','xy_speed','xy_scale'].includes(u.key)).map(u => ({ key:u.key, type:u.type, value:u.value })) }));
    const g = n.geometry || {}, diffuse = mats.flatMap(m => m.uniforms).filter(u => u.key === 'diffuse').map(u => u.value);
    return { path, name:n.name || '', uuid:n.uuid || null, type:n.type ?? null, visible:n.visible !== false,
      renderOrder:Number.isFinite(n.renderOrder) ? n.renderOrder : null,
      position:n.position || null, rotation:n.rotation || null, quaternion:n.quaternion || null, scale:n.scale || null,
      parent, spine:n.spine ? { id:n.spine.id || null, skin:n.spine.skin || null, defaultAnimation:n.spine.defaultAnimation ?? null, otherAnimation:n.spine.otherAnimation || [] } : null,
      geometry:g.id ? { type:g.type ?? null, id:g.id, resolved:!!layouts.geo[g.id], size:layouts.geo[g.id] ? {w:layouts.geo[g.id].w,h:layouts.geo[g.id].h} : null } : null,
      materials:mats, diffuse, children:(n.children || []).map((c,i)=>summarizeNode(c, `${path}/${i}:${c.name || c.type}`, n.name || path)) };
  };
  const reports = chosen.map(sc => {
    const nodePaths = new WeakMap();
    (function mapPaths(ns, prefix) { for (let i=0;i<(ns||[]).length;i++) { const n=ns[i], p=`${prefix}/${i}:${n.name || `type${n.type}`}`; nodePaths.set(n,p); mapPaths(n.children,p); } })(sc.children, sc.id);
    const items = layoutItems(sc, layouts.geo, layouts.anim, 'last', layouts.fxt, $('#sState').value ? { timeline: $('#sState').value, fxs: layouts.fxs } : null, layouts.fxCues);
    const flat = items.map((it, index) => {
      const asset = it.kind === 'image' ? findImg(it.id) : null;
      const rig = it.kind === 'spine' ? rigs.find(r => r.name === it.id) : null;
      return { index, kind:it.kind, id:it.id, name:it.node.name || '', type:it.node.type,
        visible:!it.hid, renderOrder:it.order, groupOrder:it.groupOrder ?? 0, depth:it.depth,
        inner:it.inner, seq:it.seq, subSeq:it.subSeq, position:it.wp, worldScale:it.ws, projectedScale:it.k,
        geometry:it.node.geometry?.id || null, geometryResolved:!!(it.node.geometry?.id && layouts.geo[it.node.geometry.id]),
        diffuse:it.kind === 'image' ? it.id : null,
        assetResolved:it.kind === 'image' ? !!asset : !!(rig && playable(rig)),
        matchedAssetName:asset?.name || rig?.name || null,
        cacheGroup:it.fx?.cacheGroup || null, opacity:it.fx?.op ?? 1, blend:it.fx?.blend || null,
        path:nodePaths.get(it.node) || it.node.name || ''
      };
    });
    const nodeCounts = {}; const geometryRefs = new Set(); const imageRefs = new Set(); const spineRefs = new Set();
    (function walk(ns){ for(const n of ns || []) { nodeCounts[n.type] = (nodeCounts[n.type] || 0) + 1; if(n.geometry?.id) geometryRefs.add(n.geometry.id); for(const m of n.material || []) for(const u of m.uniforms || []) if(u.key === 'diffuse' && typeof u.value === 'string') imageRefs.add(u.value); if(n.spine?.id) spineRefs.add(n.spine.id); walk(n.children); } })(sc.children);
    const anim = pickTimeline(sc, layouts.anim);
    return { id:sc.id, sceneConfig:sc.sceneConfig || null, camera:sc.camera || null,
      nodeCountsByType:nodeCounts, totalNodes:Object.values(nodeCounts).reduce((a,b)=>a+b,0), flattenedItemCount:flat.length,
      assetSummary:{ imageReferences:[...imageRefs].map(id=>({id,resolved:!!findImg(id),fuzzyResolved:!!findImgFuzzy(id)})), spineReferences:[...spineRefs].map(id=>({id,resolved:!!rigs.some(r=>r.name===id && playable(r))})), geometryReferences:[...geometryRefs].map(id=>({id,resolved:!!layouts.geo[id],geometry:layouts.geo[id] || null})) },
      flattenedItems:flat, hierarchy:summarizeNode({name:sc.id,type:'scene',children:sc.children || [],sceneConfig:sc.sceneConfig,camera:sc.camera}, sc.id),
      timelineNodeNames:Object.keys(anim || {}), timelineData:anim || {}
    };
  });
  const report = { tool:'Spine Studio scene diagnostics', version:chrome.runtime?.getManifest?.().version || null,
    generatedAt:new Date().toISOString(), settings:{rest:'last', includeHidden:$('#iHidden').checked},
    captureSummary:{parsedScenes:layouts.scenes.map(s=>s.id), geometryCount:Object.keys(layouts.geo).length,
      capturedImageCount:imgLib.length, capturedRigCount:rigs.length,
      capturedImageNames:imgLib.map(i=>i.name), capturedRigNames:rigs.map(r=>r.name)}, scenes:reports };
  const blob = new Blob([JSON.stringify(report,null,2)], {type:'application/json'});
  dl(blob, `spine-scene-diagnostics-${reports.map(s=>s.id).join('_').replace(/[^\w.-]/g,'_')}.json`);
  $('#iMsg').textContent = `Exported diagnostics for ${reports.length} scene(s), including hierarchy, flattened ordering and asset matches.`;
}
$('#sImport').onclick = openImport; $('#iCancel').onclick = () => $('#impDlg').close(); $('#iDebug').onclick = exportSceneDiagnostics;
$('#iGo').onclick = async () => {
  const ids = [...document.querySelectorAll('#iList input:checked')].map(x => x.dataset.id); if (!ids.length) { $('#iMsg').textContent = 'Tick at least one scene.'; return; }
  $('#iGo').disabled = true; $('#iMsg').textContent = 'Importing…';
  try { await importLayout(ids, { state: null, rest: 'last', hidden: $('#iHidden').checked, replace: $('#iReplace').checked, anim: $('#iAnim').value, screenFx: $('#iScreenFx').checked }); $('#impDlg').close(); } catch (e) { $('#iMsg').textContent = 'Import failed: ' + e.message; console.error(e); }
  $('#iGo').disabled = false;
};

(async () => {
  try { viewer = new Viewer($('#cv')); viewer.pma = PMA; $('#pma').checked = PMA; } catch (e) { say('WebGL is not available in this browser: ' + e.message); return; }
  requestAnimationFrame(loop); await fromRecorder(); await loadScene(); histCommit();
})();


// ================================================================ Desktop app: export the scene as a live wallpaper package (.spinewall)
// A .spinewall file is a zip: wallpaper.json (the scene exactly as Studio holds it) + the rigs and images it uses + a preview. The SpineWall desktop app
// runs engine.js on it in real time, so nothing is baked into a video and nothing has to loop: it plays the way the original page does.
const WALL_FORMAT = 1;
const safeFile = n => String(n).replace(/[^\w.\-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'file';
function wallDefaultName() {
  const st = $('#sState'), opt = st && st.selectedOptions[0], ids = lastImport ? lastImport.ids.join(' + ') : 'scene';
  return opt && opt.value ? `${ids} · ${opt.textContent.replace(/^▶\s*/, '').replace(/ — play the page's timeline$/, ' (intro)')}` : ids;
}
// every library image the scene can ask for: image layers, particle textures and shader textures (the same lookups Scene.ensure / fxPrepare make)
function wallImages(layers) {
  const want = new Map(), add = im => { if (im && !want.has(im.key)) want.set(im.key, im); };
  for (const l of layers) {
    if (l.kind === 'image' && l.ref && l.ref !== '__solid') add(imgLib.find(i => i.key === l.ref));
    if (l.kind === 'particle' && l.part && l.part.diffuse) add(findImgFuzzy(l.part.diffuse));
    for (const e of [l.fxEffect, ...(l.cacheEffects || []), ...(l.masks || []).map(m => m.eff)]) {
      if (!e || !e.frag) continue;
      for (const [k, ty] of Object.entries(e.types || {})) { const v = e.uniforms && e.uniforms[k]; if (ty === 't' && k !== 'diffuse' && typeof v === 'string' && v) add(findImgFuzzy(v)); }
    }
  }
  return [...want.values()];
}
async function wallPreview(layers) {   // a small JPEG of the scene as it rests (after its intro if it has one)
  const cv = document.createElement('canvas'); cv.width = 16; cv.height = 16; const sc = new Scene(cv); sc.pma = PMA;
  try {
    await sc.sync(layers); const W = 640, H = Math.max(2, Math.round(640 * scene.h / scene.w)); sc.setSize(W, H);
    if (scene.timeline) sc.t = (tlEditActive(scene.tlEdit) && isFinite(tlEditLength(scene.tlEdit, scene.timeline.end)) ? tlEditLength(scene.tlEdit, scene.timeline.end) : scene.timeline.end) / TL_FPS + 0.5; sc.step(0); sc.render(layers, sceneFrame());
    const o = document.createElement('canvas'); o.width = W; o.height = H; const g = o.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, W, H); g.drawImage(cv, 0, 0);
    return await toBlob(o, 'image/jpeg');
  } catch (e) { console.warn('wallpaper preview failed', e); return null; } finally { try { sc.dispose(); } catch {} }
}
async function buildWallpaper(name, onProg) {
  const layers = scene.layers.filter(l => l.vis); if (!layers.length) throw new Error('The scene is empty.');
  const z = new JSZip(), man = { format: WALL_FORMAT, app: 'spine-studio', name, created: new Date().toISOString(), pma: !!PMA, rigs: [], images: [] };
  for (const [i, n] of [...new Set(layers.filter(l => l.kind === 'spine').map(l => l.ref))].entries()) {
    const r = rigs.find(x => x.name === n); if (!r || !playable(r)) throw new Error(`animation set “${n}” isn't available`);
    const dir = `assets/rigs/${i}/`, json = typeof r.main === 'string', main = dir + (json ? 'skeleton.json' : 'skeleton.skel');
    z.file(main, r.main); z.file(dir + 'atlas.atlas', r.atlas);
    man.rigs.push({ name: n, json, main, atlas: dir + 'atlas.atlas', pages: r.pages.map((p, k) => { const f = `${dir}${k}_${safeFile(p.name)}`; z.file(f, p.blob, { compression: 'STORE' }); return { name: p.name, file: f }; }) });
  }
  for (const [i, im] of wallImages(layers).entries()) { const f = `assets/images/${i}_${safeFile(im.name)}`; z.file(f, im.blob, { compression: 'STORE' }); man.images.push({ key: im.key, name: im.name, file: f }); }
  const ser = ({ id, kind, ref, name, x, y, s, sy, rot, pv, flip, op, vis, anim, skin, hiddenSlots, plane, blend, scroll, cacheEffects, cacheGroup, cacheOpacity, cacheBlend, fxGroup, fxEffect, color, masks, tl, tracks, part, timeScale, tlOff }) => ({ id, kind, ref, name, x, y, s, sy, rot, pv, flip, op, vis, anim, skin, hiddenSlots, plane, blend, scroll, cacheEffects, cacheGroup, cacheOpacity, cacheBlend, fxGroup, fxEffect, color, masks, tl, tracks, part, timeScale, tlOff });
  man.scene = { w: Math.round(sceneFrame().w), h: Math.round(sceneFrame().h), timeline: scene.timeline || null, tlEdit: tlEditActive(scene.tlEdit) ? scene.tlEdit : null, noWiggle: !!scene.noWiggle, layers: layers.map(ser) };
  man.intro = !!scene.timeline;   // the page's own intro timeline: the app plays it once at start (a per-wallpaper switch there can skip it)
  z.file('wallpaper.json', JSON.stringify(man));
  const pv = await wallPreview(layers); if (pv) z.file('preview.jpg', pv, { compression: 'STORE' });
  return z.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 3 } }, m => onProg && onProg(m.percent / 100));
}
// ---- handing the scene to the SpineWall desktop app
// The app listens on 127.0.0.1 (one of WALL_PORTS) and answers /api/ping, so we can tell whether it's running; if not we try to start it through its
// spinewall:// link (like a game launcher), and if that doesn't bring it up we offer the installer. Only this extension may talk to it, and the person
// approves it once inside the app.
const WALL_PORTS = Array.from({ length: 11 }, (_, i) => 47619 + i);   // keep in sync with desktop/spinewall/server.py (the sibling folder)
async function wallProbe(ms = 1200) {
  const one = async port => {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms);
    try { const j = await (await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: ac.signal, cache: 'no-store' })).json(); return j && j.app === 'spinewall' ? { port, ...j } : null; } catch { return null; } finally { clearTimeout(t); }
  };
  return (await Promise.all(WALL_PORTS.map(one))).find(Boolean) || null;
}
function wallLaunch() {   // needs a recent click; the browser asks "Open SpineWall?" the first time (with an "always allow" box)
  const f = document.createElement('iframe'); f.style.display = 'none'; f.src = 'spinewall://start'; document.body.appendChild(f); setTimeout(() => f.remove(), 4000);
}
// Shows the "Starting SpineWall…" popup with a spinner and polls until the app answers. The give-up clock only runs while this page has focus: the browser's own
// "Open SpineWall?" prompt takes focus away from the page, so however long the person takes to answer it we keep waiting, and the countdown restarts once they're back.
// -> { app } when it came up, { app: null } when nothing answered, { cancelled: true } when the person pressed Cancel / Esc.
// Starting the app. First choice: the browser's native-messaging host that SpineWall registers (no "Open app?" prompt at all). If it isn't set up for this browser or
// extension (or the app moved), fall back to the spinewall:// link, which makes the browser ask. Native messaging needs no click, the link needs a recent one.
const WALL_HOST = 'com.webarchiver.spinewall';
function wallNative(cmd, ms = 3000) {
  return new Promise(res => {
    let done = false; const fin = v => { if (!done) { done = true; clearTimeout(t); res(v); } }, t = setTimeout(() => fin(null), ms);
    try { chrome.runtime.sendNativeMessage(WALL_HOST, { cmd }, r => { void chrome.runtime.lastError; fin(r && r.ok ? r : null); }); } catch { fin(null); }
  });
}
async function wallKick() { if (await wallNative('start')) return 'native'; wallLaunch(); return 'link'; }
async function wallStarting(idle = 8000) {   // also starts the app (wallKick) once the popup is up
  const d = $('#wallBusy'), sub = $('#wallBusyS'); let cancelled = false;
  d.oncancel = () => { cancelled = true; }; $('#wallBusyX').onclick = () => { cancelled = true; d.close(); };
  d.showModal(); wallKick().catch(console.error);
  try {
    let deadline = Date.now() + idle;
    for (;;) {
      const focused = document.hasFocus();
      sub.textContent = focused ? 'If it isn’t installed, a download link will appear in a few seconds.' : 'If your browser asks to open SpineWall, choose Open.';
      if (!focused) deadline = Date.now() + idle;
      const a = await wallProbe(600);
      if (cancelled) return { cancelled: true };
      if (a) return { app: a };
      if (Date.now() >= deadline) return { app: null };
      await sleep(400);
    }
  } finally { if (d.open) d.close(); }
}
async function wallSend(port, blob, name) {
  const base = `http://127.0.0.1:${port}/api/`, h = { 'X-Name': encodeURIComponent(name), 'X-Set-Current': '1', 'X-Client': encodeURIComponent('Web Archiver') };
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: h, body });
  let r = await post('import', blob), j = await r.json().catch(() => ({}));
  if (r.status === 403 && j.error === 'not_paired') {
    say('SpineWall is asking you to allow Web Archiver: check its window…');
    const p = await (await post('pair', new Blob([]))).json().catch(() => ({}));
    if (!p.ok) throw new Error('SpineWall was not allowed to receive wallpapers from this browser (you can allow it later in its window).');
    r = await post('import', blob); j = await r.json().catch(() => ({}));
  }
  if (!r.ok) throw new Error(j.message || j.error || `SpineWall answered ${r.status}`);
  return j;
}
function wallAsk(title, html, buttons) {   // small modal; resolves with the chosen button's value
  return new Promise(res => {
    const d = $('#wallDlg'); $('#wallT').textContent = title; $('#wallB').innerHTML = html; const box = $('#wallBtns'); box.innerHTML = '';
    for (const b of buttons) { const el = document.createElement('button'); el.textContent = b.label; if (b.pri) el.className = 'pri'; el.onclick = () => { d.close(); res(b.value); }; box.appendChild(el); }
    d.oncancel = () => res(null); d.showModal();
  });
}
const SPINEWALL_REPO = 'https://github.com/bootheidiot/Web-Archiver-and-Spinewall';
function wallOpenRepo() { window.open(SPINEWALL_REPO, '_blank', 'noopener'); }
// the original route: a .spinewall file in the app's library folder (or a download if the browser can't write there)
async function wallLibDir(repick) {
  if (!window.showDirectoryPicker) return null;
  let h = repick ? null : await SS.get('wallLibDir').catch(() => null);
  if (h) { let p = await h.queryPermission({ mode: 'readwrite' }); if (p !== 'granted') p = await h.requestPermission({ mode: 'readwrite' }); if (p === 'granted') return h; }
  h = await showDirectoryPicker({ id: 'spinewall', mode: 'readwrite' }); await SS.put('wallLibDir', h); return h;
}
async function wallSaveFile(blob, name, repick) {
  const file = safeFile(name) + '.spinewall', mb = (blob.size / 1048576).toFixed(1); let dir = null;
  try { dir = await wallLibDir(repick); } catch (err) { if (err && err.name !== 'AbortError') console.warn('library folder:', err); }
  if (dir) { try { const w = await (await dir.getFileHandle(file, { create: true })).createWritable(); await w.write(blob); await w.close(); return say(`Saved “${name}” (${mb} MB) to the library folder (${dir.name}). SpineWall picks it up by itself.`); } catch (err) { console.warn(err); } }
  dl(blob, file); say(`Saved “${name}” (${mb} MB) as ${file}. Drop it into the SpineWall library folder, or use “Import wallpaper…” in the SpineWall window.`);
}
$('#exWall').onclick = async e => {
  if (busy || mode !== 'scene') return; lock(true);
  try {
    // 1) find SpineWall BEFORE asking for anything: running -> go on; not running -> try to start it; still nothing -> offer the download
    let app = e.shiftKey ? null : await wallProbe(), toFile = !!e.shiftKey;     // Shift-click = save a .spinewall file, no app needed
    if (!app && !toFile) {
      for (let wait = 8000; ; wait = 8000) {
        say('Starting SpineWall…'); const w = await wallStarting(wait);
        if (w.cancelled) { say('Cancelled.'); return lock(false); }
        app = w.app; if (app) break;
        const c = await wallAsk('SpineWall isn’t running', `In order to export animations directly to desktop you’ll need SpineWall, a lightweight wallpaper player, which you can download here:<br><br>
          <a href="${SPINEWALL_REPO}" target="_blank" rel="noopener">${SPINEWALL_REPO}</a><br><br>
          Already installed? Click <b>Try again</b> to launch it.`,
          [{ label: 'Open download page', pri: true, value: 'dl' }, { label: 'Try again', value: 'retry' }, { label: 'Save as a file instead', value: 'file' }, { label: 'Cancel', value: 'x' }]);
        let pick = c;
        if (c === 'dl') { wallOpenRepo(); pick = await wallAsk('Installing SpineWall', 'Once SpineWall is installed, come back and press <b>Try again</b>.', [{ label: 'Try again', pri: true, value: 'retry' }, { label: 'Save as a file instead', value: 'file' }, { label: 'Cancel', value: 'x' }]); }
        if (pick === 'retry') continue;
        if (pick === 'file') { toFile = true; break; }
        say('Cancelled.'); return lock(false);
      }
    }
    // 2) only now ask for the name and build the package
    const name = ((await ask('Name for this wallpaper (exporting again with the same name updates it):', { input: wallDefaultName() })) || '').trim(); if (!name) { say('Cancelled.'); return lock(false); }
    say('Building the wallpaper package…'); const blob = await buildWallpaper(name, p => { $('#wprog').value = p; });
    if (toFile) { await wallSaveFile(blob, name, !!e.shiftKey); return lock(false); }
    app = (await wallProbe()) || app;                                        // it may have moved to another port, or been closed, while the name was typed
    say(`Sending “${name}” (${(blob.size / 1048576).toFixed(1)} MB) to SpineWall…`);
    const r = await wallSend(app.port, blob, name);
    say(`“${name}” is now your wallpaper in SpineWall${r.set ? '' : ' (added to its library)'}.`);
  } catch (err) { say('Could not hand the wallpaper to SpineWall: ' + err.message + '  (Shift-click the button to save a .spinewall file instead.)'); console.error(err); }
  lock(false);
};

// ================================================================ Export menu
const sceneReady = () => scene.layers.some(l => l.vis);
function syncMenu() {
  const sc = mode === 'scene', ok = sc ? sceneReady() : !!cur;
  $('#exFile').disabled = busy || !ok; $('#exFile small').textContent = !ok ? (sc ? 'Add a layer first' : 'Pick an animation first') : sc ? 'The current scene' : cur.name;
  $('#bulk').disabled = busy; $('#exWall').disabled = busy || !sc || !ok; $('#exWall small').textContent = !sc ? 'Switch to Scene to use this' : !ok ? 'Add a layer first' : 'Live wallpaper with SpineWall';
}
$('#exportBtn').onclick = () => { $('#exMenu').hidden = !$('#exMenu').hidden; refreshExport(); };
addEventListener('click', e => { if (!e.target.closest('#exportBtn')) $('#exMenu').hidden = true; });
addEventListener('keydown', e => { if (e.key === 'Escape') $('#exMenu').hidden = true; });

// ================================================================ Export dialog: borrows the live view (#wrap) and frames it exactly as the file will be
let xm = null;
const wrapHome = document.createComment('wrap');
const timecode = (t, f) => { const n = Math.round(t * f), r = Math.round(f), s = Math.floor(n / r); return [s / 3600, s / 60 % 60, s % 60, n % r].map(v => String(Math.floor(v)).padStart(2, '0')).join(':'); };
async function xmOpen() {
  const sc = mode === 'scene';
  if (sc) { await ensureScn(); await scn.sync(scene.layers); }
  const ok = sc || (viewOk && !!viewer.sk);
  xm = { sc, ok, t: 0, playing: true };
  if (ok) { const v = sc ? scn : viewer; Object.assign(xm, { speed: v.speed, paused: v.paused, cam: { ...v.cam }, loop: v.loop, anim: sc ? null : viewer.name }); v.speed = 1; v.paused = false; }
  $('#xFmt').value = 'mp4';   // every open starts on MP4; the line below falls back if this item can't be a video
  for (const o of $('#xFmt').options) o.disabled = o.hidden = (o.value === 'spine' ? sc : !ok || (!sc && !xm.anim && o.value !== 'png'));
  if ($('#xFmt').selectedOptions[0].disabled) $('#xFmt').value = [...$('#xFmt').options].find(o => !o.disabled).value;
  $('#xName').value = sc ? 'scene' : xm.anim ? `${cur.name}_${xm.anim}` : cur.name;
  $('#xVideo').insertBefore($('#vset'), $('#xBg'));
  if (!fpsTouched && ok) { const rf = sc ? 0 : rigFps(viewer.data); if (sc) updateSceneFps(); else { $('#fps').value = rf || DEFAULT_FPS; $('#fpsNote').textContent = rf ? '(rig fps)' : '(rig has no fps; using 60)'; } }
  if (sc) updateOrigScene(); else if (xm.anim) updateOrig();
  $('#wrap').before(wrapHome); $('#xStage').appendChild($('#wrap')); $('#wrap').style.visibility = ok ? '' : 'hidden';
  $('#xMsg').textContent = ok ? 'Saved to your Downloads folder.' : 'This set can’t be previewed, so only its Spine files can be exported.';
  $('#xDlg').showModal(); xmSettings(); if (ok) xmSeek(0);
}
// recompute everything the settings affect: length, output size, framing and the summaries
function xmSettings() {
  if (!xm) return; const fmt = $('#xFmt').value, video = fmt !== 'spine', moving = video && fmt !== 'png';
  $('#xVideo').hidden = !video; $('#wqRow').hidden = fmt !== 'webp'; $('#xBg').hidden = fmt !== 'mp4' && fmt !== 'webm' && fmt !== 'mov'; $('#xBg .bgx').title = fmt === 'webm' || fmt === 'mov' ? 'Back to transparent' : 'Back to black'; $('#xTransport').hidden = !xm.ok || !video;
  let fps = 30, dur = 1, W = 0, H = 0, src = cur ? cur.name : '';
  if (xm.ok && xm.sc) {
    const layers = scene.layers.filter(l => l.vis); fps = fpsTouched ? clampN(+$('#fps').value || 30, 1, 120) : sceneFps(scn);
    dur = sceneLength(scn, layers).longest || 1; ({ W, H } = sceneSize()); xm.view = sceneFrame(); src = `Scene, ${layers.length} layer(s), ${scene.w}×${scene.h}`;
  } else if (xm.ok) {
    const o = opts(viewer); fps = o.fps; dur = (xm.anim && durOf(viewer, xm.anim)) || 1;
    const b = xm.anim ? viewer.animBounds(xm.anim, Math.min(fps, 30)) : viewer.setupBounds, z = outSize(b, o); W = z.W; H = z.H;
    xm.view = { x: b.x + b.w / 2, y: b.y + b.h / 2, w: z.W / z.k, h: z.H / z.k }; src = `${cur.name}, ${xm.anim || 'static pose'}`;
  }
  if (fmt === 'gif') fps = Math.min(fps, GIF_MAX_FPS);
  Object.assign(xm, { fps, dur, W, H });
  $('#xSrc').textContent = src; $('#xDur').textContent = timecode(dur, fps);
  $('#xOut').textContent = !video ? 'Skeleton, atlas and textures in one .zip' : `${$('#xFmt').selectedOptions[0].text}, ${W}×${H}` + (moving ? `, ${fps} fps, ${dur.toFixed(2)} s, ${Math.max(1, Math.round(dur * fps))} frames` : '') + (fmt === 'mp4' ? ', no transparency' : fmt === 'webm' || fmt === 'mov' ? (bgColor ? ', on the background colour' : ', transparent') + (fmt === 'mov' ? ', lossless (large file)' : '') : '');
  xmLayout();
}
function xmLayout() {
  const w = $('#wrap'), st = $('#xStage');
  w.style.background = $('#xFmt').value === 'mp4' ? bgColor || '#000000' : bgColor;
  if (!xm.ok) return;
  const k = Math.min(st.clientWidth / xm.W, st.clientHeight / xm.H), cw = Math.floor(xm.W * k), ch = Math.floor(xm.H * k), d = window.devicePixelRatio || 1, v = xm.sc ? scn : viewer;
  w.style.width = cw + 'px'; w.style.height = ch + 'px'; v.setSize(Math.max(2, Math.round(cw * d)), Math.max(2, Math.round(ch * d))); Object.assign(v.cam, xm.view);
}
function xmSeek(t) {
  xm.t = clampN(t, 0, xm.dur);
  if (xm.sc) { scn.paused = false; scn.restart(); scn.step(xm.t); } else { viewer.play(xm.anim, true); viewer.paused = false; viewer.st.update(xm.t); }
}
function xmTick(dt) {
  if (!xm.ok) return;
  if (xm.playing && !busy) { if (xm.t + dt >= xm.dur) xmSeek((xm.t + dt) % xm.dur); else { xm.t += dt; if (xm.sc) scn.step(dt); else viewer.st.update(dt); } }
  if (xm.sc) scn.render(scene.layers.filter(l => l.vis), scn.cam); else { viewer.pose(); viewer.draw(); }
  $('#xScrub').value = xm.t / xm.dur * 1000; $('#xNow').textContent = timecode(xm.t, xm.fps);
}
const xmPause = () => { xm.playing = false; $('#xPlay').textContent = '▶'; };
$('#xPlay').onclick = () => { xm.playing = !xm.playing; $('#xPlay').textContent = xm.playing ? '⏸' : '▶'; };
$('#xScrub').oninput = () => { xmPause(); xmSeek($('#xScrub').value / 1000 * xm.dur); };
$('#xPrev').onclick = () => { xmPause(); xmSeek(xm.t - 1 / xm.fps); };
$('#xNext').onclick = () => { xmPause(); xmSeek(xm.t + 1 / xm.fps); };
$('#xDlg').addEventListener('change', e => { if (e.target.id !== 'xName') xmSettings(); });
$('#xBg').addEventListener('input', () => xmLayout()); $('#xBg').addEventListener('click', () => setTimeout(() => xm && xmSettings()));
$('#exFile').onclick = () => { $('#xPlay').textContent = '⏸'; xmOpen().catch(e => say('Could not open export: ' + e.message)); };
$('#xGo').onclick = async () => {
  if (busy) return; const fmt = $('#xFmt').value;
  if (fmt === 'spine') { const z = new JSZip(); addSpineFiles(z, cur, cur.name + '/'); dl(await z.generateAsync({ type: 'blob', compression: 'STORE' }), fileBase(cur.name) + '.zip'); return say('Exported the Spine files.'); }
  if (fmt === 'png' && !xm.sc) {   // the frame on screen, redrawn at the output size
    viewer.setSize(xm.W, xm.H); viewer.draw(); const p = toBlob(viewer.canvas); xmLayout(); dl(await p, fileBase(cur.name) + '.png'); return say(`Exported a ${xm.W}×${xm.H} PNG.`);
  }
  if (xm.sc) { xmPause(); await exportScene(fmt); } else await exportOne(fmt);
};
$('#xClose').onclick = () => $('#xDlg').close();
$('#xDlg').addEventListener('close', () => {   // closing mid-render cancels it; then hand the view back as it was
  if (busy) cancelExport = true; if (!xm) return; const s = xm; xm = null;
  wrapHome.replaceWith($('#wrap')); Object.assign($('#wrap').style, { width: '', height: '', visibility: '' }); applyBg();
  if (!s.ok) return;
  if (s.sc) { scn.speed = s.speed; scn.paused = s.paused; resizeScene(); Object.assign(scn.cam, s.cam); }
  else { viewer.speed = s.speed; if (s.anim) viewer.play(s.anim, $('#loop').checked); viewer.paused = s.paused; resize(); Object.assign(viewer.cam, s.cam); }
});

// ================================================================ Selected piece: highlight it in the view, and browse layers / pieces with Up and Down
let pc = null, navList = null;   // pc: { id: layer id (null in Asset View), i: slot index }; navList: the list clicked last
const pcViewer = () => { if (!pc) return null; if (mode !== 'scene') return pc.id === null && viewOk ? viewer : null; const l = selLayer(); if (!l || l.id !== pc.id || !l.vis || !scn) return null; const o = scn.rt.get(l.id); return o && o.v; };
function pieceVerts(v, i) {
  const slot = v.sk.slots[i], a = slot && (v.hiddenAttachments.get(i) || slot.attachment); if (!a || !a.computeWorldVertices) return null;   // hidden pieces are still outlined
  if (a instanceof spine.RegionAttachment) { const out = new Array(8); a.computeWorldVertices(slot, out, 0, 2); return out; }
  const out = new Array(a.worldVerticesLength); a.computeWorldVertices(slot, 0, a.worldVerticesLength, out, 0, 2); return out;
}
function pieceBox() {
  const el = $('#pcBox'), v = pcViewer(), p = v && v.sk && pieceVerts(v, pc.i); el.hidden = !p; if (!p) return;
  const cam = mode === 'scene' ? scn.cam : viewer.cam, w = $('#wrap').clientWidth, h = $('#wrap').clientHeight;
  const l = mode === 'scene' ? selLayer() : null, pts = Array.from({ length: p.length / 2 }, (_, i) => l ? turn(l, p[2 * i], p[2 * i + 1]) : { x: p[2 * i], y: p[2 * i + 1] });
  const xs = pts.map(q => (q.x - cam.x) / cam.w * w + w / 2), ys = pts.map(q => h / 2 - (q.y - cam.y) / cam.h * h);
  const x = Math.min(...xs), y = Math.min(...ys);
  Object.assign(el.style, { left: x + 'px', top: y + 'px', width: Math.max(...xs) - x + 'px', height: Math.max(...ys) - y + 'px' });
  $('#selBox').hidden = true;   // one outline at a time
}
function selectPiece(box, i) {
  pc = i === null ? null : { id: box.id === 'lySlots' ? scene.selId : null, i };
  box.querySelectorAll('label').forEach((row, k) => row.classList.toggle('on', k === i));
  if (i !== null) box.children[i].scrollIntoView({ block: 'nearest' });
}
addEventListener('pointerdown', e => { const b = e.target.closest('#layers, #slots, #lySlots'); navList = b ? b.id : null; if (e.target === cv2 || e.target === cv) { pc = null; document.querySelectorAll('#slots label.on, #lySlots label.on').forEach(x => x.classList.remove('on')); } }, true);
addEventListener('click', e => {   // clicking a piece's name selects it; only its checkbox shows / hides it
  const row = e.target.closest('#slots label, #lySlots label'); if (!row || e.target.tagName === 'INPUT') return; e.preventDefault();
  const box = row.parentElement, i = [...box.children].indexOf(row); selectPiece(box, row.classList.contains('on') ? null : i);
});
addEventListener('keydown', e => {
  const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0, a = document.activeElement;
  if (!step || !navList || e.ctrlKey || e.altKey || e.metaKey || document.querySelector('dialog[open]') || a.tagName === 'SELECT' || a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && a.type !== 'checkbox')) return;
  const box = $('#' + navList); if (!box || !box.offsetParent) return;
  e.preventDefault(); e.stopImmediatePropagation();   // browsing a list must not also nudge the layer
  const next = (i, n) => i < 0 ? 0 : clampN(i + step, 0, n - 1);
  if (navList === 'layers') {
    if (!scene.layers.length) return; group.clear(); scene.selId = scene.layers[next(scene.layers.findIndex(l => l.id === scene.selId), scene.layers.length)].id; renderLayers();
    const row = $('#layers .ly.on'); if (row) row.scrollIntoView({ block: 'nearest' });
  } else { const rows = [...box.children]; if (rows.length) selectPiece(box, next(rows.findIndex(x => x.classList.contains('on')), rows.length)); }
}, true);

// ================================================================ Resize handles: drag to scale about the box's centre (Premiere's default anchor)
function syncScaleUi(l) {
  for (const el of $('#props').querySelectorAll('[data-sc]')) { const v = pct(l, el.dataset.sc); if (el.type === 'range') el.max = Math.max(200, Math.ceil(v / 100) * 100); el.value = v; }
  syncProps(); updateSizeRd();
}
// rotation pivots on the middle of the box as it looks when the layer is first turned
function setRot(l, deg) {
  if (!l.rot) { const b = scn && scn.box(l); if (b) l.pv = [(b.x + b.w / 2 - l.x) / (l.s * (l.flip ? -1 : 1)), (b.y + b.h / 2 - l.y) / (l.s * (l.sy || 1))]; }
  l.rot = Math.round(deg * 10) / 10;
}
function rotHtml(l) {
  const v = l.rot || 0;
  return `<div class="scl"><div class="top"><span>Rotation (°)</span><input type="number" data-rot step="0.1" value="${v}" aria-label="Rotation in degrees"><button data-act="rr" title="Reset rotation">↺</button></div><input type="range" data-rot min="-180" max="180" step="0.1" value="${v}" aria-label="Rotation"></div>`;
}
const syncRot = (l, skip) => { for (const el of $('#props').querySelectorAll('[data-rot]')) if (el !== skip) el.value = l.rot || 0; };
$('#props').addEventListener('input', e => { const l = selLayer(), v = parseFloat(e.target.value); if (e.target.dataset.rot === undefined || !l || !isFinite(v)) return; setRot(l, v); syncRot(l, e.target); updateSizeRd(); saveSceneSoon(); });
$('#props').addEventListener('click', e => { const l = selLayer(); if (e.target.dataset.act !== 'rr' || !l) return; l.rot = 0; syncRot(l); updateSizeRd(); saveSceneSoon(); });
$('#selBox').addEventListener('pointerdown', e => {
  const t = e.target, l = selLayer(), b = l && scn && scn.box(l); if (!b || e.button !== 0 || (t.tagName !== 'I' && t.tagName !== 'B')) return;
  e.preventDefault(); e.stopPropagation(); t.setPointerCapture(e.pointerId);
  const d = drag = { kind: 'size', gx: null, gy: null };
  const finish = () => { t.onpointermove = t.onlostpointercapture = null; if (drag === d) drag = null; saveSceneSoon(); };
  t.onlostpointercapture = finish;
  if (t.tagName === 'B') {   // just outside a handle: rotate. Shift steps by 15°; Snap catches right angles.
    if (l.kind === 'particle') return;
    setRot(l, l.rot || 0); const p = pivotOf(l), angle = m => { const q = toWorld(m.clientX, m.clientY); return Math.atan2(q.y - p.y, q.x - p.x) * 180 / Math.PI; };
    let last = angle(e), raw = l.rot;
    t.onpointermove = m => {
      const a = angle(m); raw -= ((a - last + 540) % 360) - 180; last = a;
      let v = raw; const right = Math.round(v / 90) * 90;
      if (m.shiftKey) v = Math.round(v / 15) * 15; else if ($('#sSnap').checked && !m.ctrlKey && Math.abs(v - right) < 2) v = right;
      l.rot = Math.round(v * 10) / 10; syncRot(l); updateSizeRd();
    };
    return;
  }
  const c = l.rot ? pivotOf(l) : { x: b.x + b.w / 2, y: b.y + b.h / 2 }, hx = +t.dataset.x, hy = +t.dataset.y;
  const local = m => { const q = toWorld(m.clientX, m.clientY), u = turn(l, q.x, q.y, -1); return { x: u.x - c.x, y: u.y - c.y }; };
  const g = grab(l), s0 = l.s, sy0 = l.sy || 1, x0 = l.x, y0 = l.y, p0 = local(e), locked = isUni(l), targets = snapTargets(l);
  const edges = { x: [b.x - c.x, b.x + b.w - c.x], y: [b.y - c.y, b.y + b.h - c.y] };
  const snap = (axis, f, th) => edgeSnap(targets, c, edges, axis, f, th);
  t.onpointermove = m => {
    const q = local(m), min = Math.min(1, 0.01 / Math.min(s0, s0 * sy0)), uni = locked && !m.shiftKey;   // never below 1%
    let fx = hx && p0.x ? q.x / p0.x : 1, fy = hy && p0.y ? q.y / p0.y : 1;
    if (uni) fx = fy = hx && hy ? (q.x * p0.x + q.y * p0.y) / (p0.x * p0.x + p0.y * p0.y || 1) : hx ? fx : fy;
    d.gx = d.gy = null;
    if ($('#sSnap').checked && !m.ctrlKey && !l.rot) {   // edges aren't axis-aligned on a rotated layer, so no snapping there
      const th = 8 * scn.cam.w / cv2.clientWidth; let sx = uni || hx ? snap('x', fx, th) : null, sy = uni || hy ? snap('y', fy, th) : null;
      if (uni && sx && sy) { if (sx.dist <= sy.dist) sy = null; else sx = null; }
      if (sx) { fx = sx.f; d.gx = sx.g; if (uni) fy = fx; }
      if (sy) { fy = sy.f; d.gy = sy.g; if (uni) fx = fy; }
    }
    fx = Math.max(min, fx); fy = Math.max(min, fy);
    place(g, c.x - (c.x - x0) * fx, c.y - (c.y - y0) * fy, s0 * fx, sy0 * fy / fx);
    syncScaleUi(l);
  };
});
$('#selBox').addEventListener('wheel', e => cv2.onwheel(e), { passive: false });   // zoom still works over a handle

// ================================================================ Lock selection: the view only ever grabs the selected layer (the layer list still switches it)
let lockSel = false;
$('#sLock').onclick = () => { lockSel = !lockSel; const b = $('#sLock'); b.classList.toggle('pri', lockSel); b.setAttribute('aria-pressed', lockSel); b.textContent = lockSel ? '🔒 Selection locked' : '🔓 Lock selection'; };
addEventListener('keydown', e => {
  const a = document.activeElement;
  if (e.key.toLowerCase() !== 'l' || e.ctrlKey || e.altKey || e.metaKey || e.repeat || mode !== 'scene' || document.querySelector('dialog[open]') || a.tagName === 'SELECT' || a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !['checkbox', 'range'].includes(a.type))) return;
  $('#sLock').click();
});

async function histGo(step) {
  if (histBusy || drag) return; if (histT) histCommit(); if (!hist[histAt + step]) return;
  histBusy = true; histButtons();
  try {
    const s = JSON.parse(hist[histAt + step]), sig = l => JSON.stringify([l.kind, l.ref, l.anim, l.skin, l.tracks, l.timeScale, l.hiddenSlots, l.fxEffect, l.cacheEffects, l.masks, l.part]);
    const before = new Map(scene.layers.map(l => [l.id, sig(l)])), tl = JSON.stringify([scene.timeline, scene.tlEdit || null]); histAt += step;
    await ensureScn(); for (const l of s.layers) if (before.has(l.id) && before.get(l.id) !== sig(l)) scn.drop(l.id);   // reload only what changed
    Object.assign(scene, { w: s.w, h: s.h, design: s.design, scale: s.scale, timeline: s.timeline, tlEdit: s.tlEdit || null, noWiggle: !!s.noWiggle, layers: s.layers }); lastImport = s.imp; $('#sWig').checked = !scene.noWiggle;
    if (!selLayer()) scene.selId = null;
    await scn.sync(scene.layers); if (tl !== JSON.stringify([s.timeline, s.tlEdit || null])) scn.restart();   // a changed timeline or edit plays from the start, as when it was made
    syncSizeUi(); edUi();   // edUi: the timeline editor's fields follow the restored edits
    refreshStateMenu(); renderLayers(); refreshExport(); updateSceneFps(); updateOrigScene(); saveSceneSoon();
  } catch (e) { say('Could not undo / redo: ' + e.message); console.error(e); }
  clearTimeout(histT); histT = null; histBusy = false; histButtons();
}
$('#sUndo').onclick = () => histGo(-1);
$('#sRedo').onclick = () => histGo(1);
addEventListener('keydown', e => {
  const k = e.key.toLowerCase(), a = document.activeElement;
  if (!(e.ctrlKey || e.metaKey) || e.altKey || (k !== 'z' && k !== 'y') || mode !== 'scene' || document.querySelector('dialog[open]') || a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && ['text', 'number', 'search'].includes(a.type))) return;
  e.preventDefault(); histGo(k === 'y' || e.shiftKey ? 1 : -1);
});

// ================================================================ Group transform: the combined box scales and rotates every selected layer about its centre
$('#selBox').addEventListener('pointerdown', e => {
  const t = e.target, picks = selected(); if (picks.length < 2 || e.button !== 0 || (t.tagName !== 'I' && t.tagName !== 'B')) return;
  const b = scn && unionBox(picks); if (!b) return;
  e.preventDefault(); e.stopPropagation(); t.setPointerCapture(e.pointerId);
  const c = { x: b.x + b.w / 2, y: b.y + b.h / 2 }, d = drag = { kind: 'size', gx: null, gy: null };
  t.onlostpointercapture = () => { t.onpointermove = t.onlostpointercapture = null; if (drag === d) drag = null; renderLayers(); saveSceneSoon(); };
  const turnable = l => l.kind !== 'particle';
  const start = picks.map(l => { if (turnable(l)) setRot(l, l.rot || 0); const p = turnable(l) ? pivotOf(l) : { x: l.x, y: l.y }; return { l, g: grab(l), p, x: l.x, y: l.y, s: l.s, sy: l.sy || 1, rot: l.rot || 0, uni: isUni(l) }; });
  if (t.tagName === 'B') {
    const angle = m => { const q = toWorld(m.clientX, m.clientY); return Math.atan2(q.y - c.y, q.x - c.x) * 180 / Math.PI; };
    let last = angle(e), raw = 0; d.turn = { box: b, deg: 0 };
    t.onpointermove = m => {
      const a = angle(m); raw -= ((a - last + 540) % 360) - 180; last = a;
      let v = raw; const right = Math.round(v / 90) * 90;
      if (m.shiftKey) v = Math.round(v / 15) * 15; else if ($('#sSnap').checked && !m.ctrlKey && Math.abs(v - right) < 2) v = right;
      d.turn.deg = v; const rad = -v * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);
      for (const o of start) {   // each layer orbits the centre and turns by the same amount
        const dx = o.p.x - c.x, dy = o.p.y - c.y;
        place(o.g, o.x + c.x + dx * cos - dy * sin - o.p.x, o.y + c.y + dx * sin + dy * cos - o.p.y);
        if (turnable(o.l)) o.l.rot = Math.round((o.rot + v) * 10) / 10;
      }
    };
    return;
  }
  const hx = +t.dataset.x, hy = +t.dataset.y, targets = targetsWithout(picks);
  const edges = { x: [-b.w / 2, b.w / 2], y: [-b.h / 2, b.h / 2] };
  const local = m => { const q = toWorld(m.clientX, m.clientY); return { x: q.x - c.x, y: q.y - c.y }; }, p0 = local(e);
  // stretching a layer tilted at an odd angle would need skew, so such a group only scales proportionally
  const tilted = start.some(o => Math.abs(o.rot % 90) > 0.05);
  t.onpointermove = m => {
    const q = local(m), min = Math.min(1, 0.01 / Math.min(...start.map(o => o.s * Math.min(1, o.sy)).filter(v => v > 0))), uni = tilted || !m.shiftKey;
    let fx = hx && p0.x ? q.x / p0.x : 1, fy = hy && p0.y ? q.y / p0.y : 1;
    if (uni) fx = fy = hx && hy ? (q.x * p0.x + q.y * p0.y) / (p0.x * p0.x + p0.y * p0.y || 1) : hx ? fx : fy;
    d.gx = d.gy = null;
    if ($('#sSnap').checked && !m.ctrlKey) {
      const th = 8 * scn.cam.w / cv2.clientWidth; let sx = uni || hx ? edgeSnap(targets, c, edges, 'x', fx, th) : null, sy = uni || hy ? edgeSnap(targets, c, edges, 'y', fy, th) : null;
      if (uni && sx && sy) { if (sx.dist <= sy.dist) sy = null; else sx = null; }
      if (sx) { fx = sx.f; d.gx = sx.g; if (uni) fy = fx; }
      if (sy) { fy = sy.f; d.gy = sy.g; if (uni) fx = fy; }
    }
    fx = Math.max(min, fx); fy = Math.max(min, fy);
    for (const o of start) {
      const side = Math.abs(o.rot % 180) > 45 && Math.abs(o.rot % 180) < 135, lx = side ? fy : fx, ly = side ? fx : fy;   // on its side: width and height swap
      place(o.g, c.x + (o.p.x - c.x) * fx - (o.p.x - o.x) * lx, c.y + (o.p.y - c.y) * fy - (o.p.y - o.y) * ly, o.s * lx, o.sy * ly / lx);
    }
  };
}, true);

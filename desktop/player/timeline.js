// timeline.js - play one of the page's own timelines (e.g. "main_in") over an imported scene.
//
// Pages describe their intros as named timelines of clips: transform tracks ("root.position"), visibility, material uniforms
// ("circle_mask_container.material.uniforms.maskCurve.value") and Spine animation schedules. fx.js already reads those clips out of
// the captured scripts; this file turns them into per-frame state:
//   - tlPose      a node chain (scene graph ancestors) re-posed at a frame, so a "camera move" on a parent group moves every child
//   - tlVisible   visibility of a chain at a frame (a hidden ancestor hides the layer)
//   - tlOpacity   the product of the chain's own alpha uniforms at a frame
//   - tlMaskVals  uniform values of a mask container at a frame
//   - tlSpine     which animation a rig plays at a frame, and how far into it
// Nothing here knows a site, a scene or a node name: it only evaluates the data found in the capture. Timelines count 30 frames per second.
// Outside a clip the first / last value is held (what the page's engine does), see fxEvalTrack.

const TL_FPS = 30;

// Build the part of a page timeline that touches the imported nodes (small enough to store with the scene).
function tlBuild(layouts, name, names, seen = new Set()) {
  const src = (layouts.fxt && layouts.fxt[name]) || {}, tracks = {}, spine = {}; let end = 0;
  for (const [node, props] of Object.entries(src)) {
    if (!names.has(node)) continue; tracks[node] = props;
    for (const t of Object.values(props)) { if (!t || !Array.isArray(t.segs) || !t.segs.length) continue; end = Math.max(end, (t.offset || 0) + (t.clipEnd != null ? t.clipEnd : t.segs[t.segs.length - 1].end)); }
  }
  for (const [node, tr] of Object.entries((layouts.fxs && layouts.fxs[name]) || {})) {
    if (!names.has(node)) continue; spine[node] = tr;
    for (const t of [tr, ...Object.values(tr.layers || {})]) for (const c of t.clips || []) end = Math.max(end, (t.start || 0) + c.end);
  }
  // A track named "<node>.trackTime_<other>" drives another timeline: that timeline's playhead is the track's value (main plays main_in this way).
  // Its tracks and Spine schedules then run on that remapped time; this timeline's own tracks win where both animate the same thing.
  const driven = [];
  if (!seen.has(name)) for (const props of Object.values(src)) for (const [p, trk] of Object.entries(props || {})) {
    const m = /^trackTime_(.+)$/.exec(p); if (!m || m[1] === name || !trk || !Array.isArray(trk.segs)) continue;
    const sub = tlBuild(layouts, m[1], names, new Set([...seen, name])); if (!Object.keys(sub.tracks).length && !Object.keys(sub.spine).length && !sub.driven.length) continue;
    driven.push({ tl: sub, time: trk });
    for (const [node, sp] of Object.entries(sub.spine)) if (!spine[node]) spine[node] = { ...sp, remap: trk };
    end = Math.max(end, sub.end);
  }
  return { name, fps: TL_FPS, end, tracks, spine, driven, cues: ((layouts.fxCues || {})[name] || []).map(c => ({ frame: c.frame, method: c.method })) };
}
// Is there anything in this timeline that moves, fades, masks or schedules animations for the given node names?
const tlTouches = (layouts, name, names) => { const t = tlBuild(layouts, name, names); return Object.keys(t.tracks).length + Object.keys(t.spine).length + t.driven.length > 0; };

// One property of one node at frame f (null when the timeline does not animate it).
function tlValue(tl, node, prop, f) {
  const tr = tl && tl.tracks && tl.tracks[node] && tl.tracks[node][prop];
  if (!tr) { for (const d of (tl && tl.driven) || []) { const g = fxEvalTrack(d.time, f - (d.time.offset || 0)); if (typeof g === 'number') { const v = tlValue(d.tl, node, prop, g); if (v != null) return v; } } return null; }
  const v = fxEvalTrack(tr, f - (tr.offset || 0)); return v == null ? null : v;
}
const tlAlphaProps = ['material.uniforms.opacity.value', 'material.uniforms.alpha.value'];
function tlAlpha(tl, node, f) { for (const p of tlAlphaProps) { const v = tlValue(tl, node, p, f); if (typeof v === 'number') return v; } return null; }

// World matrix / position / scale of a node chain at frame f. Same maths as the importer's walk (m4trs / m4trsQ), with animated TRS replacing the saved one.
// ---- Playback edits: an overlay the user makes on top of a page timeline (the page's own data is never touched) ------------------------------------
// ed = { in, out, mode, cuts }: start at frame `in`; at frame `out` (or the timeline's end) either hold the last frame (mode 'hold', the default) or start over (mode 'loop');
// skip every [a, b] frame range in `cuts`. A hold freezes the playhead on the last frame while Spine clips keep running (`idle` seconds, so a looping clip keeps looping).
// Anything that isn't 'loop' (including the 'once' that older saved scenes carry) behaves as a hold: there is no "play once and freeze everything" mode any more.
function tlEditActive(ed) { return !!ed && ((ed.in || 0) > 0 || ed.out != null || !!(ed.cuts && ed.cuts.length) || ed.mode === 'loop'); }
function tlEditCuts(ed, lo, hi) {
  const c = (ed.cuts || []).map(r => [Math.max(lo, Math.min(r[0], r[1])), Math.min(hi, Math.max(r[0], r[1]))]).filter(r => r[1] > r[0]).sort((x, y) => x[0] - y[0]), m = [];
  for (const r of c) { const l = m[m.length - 1]; if (l && r[0] <= l[1]) l[1] = Math.max(l[1], r[1]); else m.push([r[0], r[1]]); }
  return m;
}
// Where the edited playback ends: the End frame, else the start of a cut that runs to the timeline's end (cutting the tail trims it), else the timeline's end.
function tlEditLimit(ed, end) {
  const lo = Math.max(0, ed.in || 0); if (ed.out != null) return Math.max(lo, ed.out);
  let lim = end; for (const r of ed.cuts || []) { const a = Math.min(r[0], r[1]), b = Math.max(r[0], r[1]); if (b >= end && a >= lo && a < lim) lim = a; } return lim;
}
// How many frames the edited playback lasts before its end behaviour (hold / loop) applies. Always finite.
function tlEditLength(ed, end) {
  const lo = Math.max(0, ed.in || 0), lim = tlEditLimit(ed, end);
  return Math.max(0, lim - lo - tlEditCuts(ed, lo, lim).reduce((s, r) => s + (r[1] - r[0]), 0));
}
// Real playback frames -> the page timeline's frame (+ seconds of "keep moving" after a hold).
function tlEditMap(ed, end, raw) {
  const lo = Math.max(0, ed.in || 0), L = tlEditLength(ed, end), cuts = tlEditCuts(ed, lo, tlEditLimit(ed, end));
  let t = raw, idle = 0;
  if (ed.mode === 'loop' && L > 0) t = t % L;   // the end frame is the start of the next pass
  else if (t > L) { if (ed.mode !== 'loop') idle = t - L; t = L; }
  let g = lo + t; for (const r of cuts) if (g >= r[0]) g += r[1] - r[0];
  return { f: g, idle: idle / TL_FPS };
}
// The frames the edited playback spans once start / end / cuts are applied (what a timeline slider should show as its length).
function tlEditTotal(ed, end) { const lo = Math.max(0, ed.in || 0), lim = tlEditLimit(ed, end); return Math.max(0, lim - lo - tlEditCuts(ed, lo, lim).reduce((s, r) => s + (r[1] - r[0]), 0)); }
// The other way: how many real playback frames in is page-timeline frame g (for scrubbing and "jump to this cue").
function tlEditSeek(ed, end, g) {
  const lo = Math.max(0, ed.in || 0); let t = g - lo;
  for (const r of tlEditCuts(ed, lo, Infinity)) if (g > r[0]) t -= Math.min(g, r[1]) - r[0];
  return Math.max(0, t);
}

// ---- The page's idle motion: wiggle_roty_posxz / wiggle_global_time modifiers ------------------------------------------------------------------
// Each channel is   amp * sum over octaves of sin((time * speed + delay) * freq)   with freq starting at 1 / (2 - 2^-octaves) and growing x2.56 per octave
// (global_time adds a per-axis phase from the node's seed). Position / rotation / scale are offsets from the node's own pose, exactly as the page applies them.
const WIG_KEYS = [['MoveSpeed', 'mv', 's'], ['MoveAmp', 'mv', 'a'], ['MoveDelay', 'mv', 'd'], ['RotSpeed', 'rt', 's'], ['RotAmp', 'rt', 'a'], ['RotDelay', 'rt', 'd'], ['SpinSpeed', 'sp', null],
  ['ScaleSpeed', 'sc', 's'], ['ScaleAmp', 'sc', 'a'], ['ScaleDelay', 'sc', 'd'], ['OpacitySpeed', 'op', 's'], ['OpacityAmp', 'op', 'a'], ['OpacityCenter', 'op', 'c'], ['OpacityDelay', 'op', 'd']];
const _wigSeeds = new Map();
function wigSeeds(seed) {
  let r = _wigSeeds.get(seed); if (r) return r; r = []; const e = Number(seed) >>> 0;
  for (let n = 0; n < 10; n++) { let a = (e ^ Math.imul(n + 1, 2654435769)) >>> 0; a = Math.imul(a ^ (a >>> 16), 2246822507); a = ((a = Math.imul(a ^ (a >>> 13), 3266489909)) ^ (a >>> 16)) >>> 0; r.push(e === 0 ? 0 : a / 4294967296 * Math.PI * 2); }
  _wigSeeds.set(seed, r); return r;
}
function wigSum(phase, delay, oct, te, idx) { let a = 0, i = 1 / (2 - 1 / Math.pow(2, oct)); for (let o = 0; o < oct; o++) { a += Math.sin((phase + delay) * i + (te ? te[idx] * (o + 1) : 0)); i *= 2.56; } return a; }
// w with any of its parameters replaced by the timeline's own tracks for that node (e.g. main ramps wiggle.wiggleMoveAmp from 0)
function wigParams(w, tl, node, f) {
  if (!tl) return w; let o = null;
  for (const [key, ch, k] of WIG_KEYS) { const v = tlValue(tl, node, 'wiggle' + key, f); if (v == null) continue; o = o || { ...w, mv: { ...w.mv }, rt: { ...w.rt }, sc: { ...w.sc }, op: { ...w.op }, sp: w.sp }; if (k) o[ch][k] = v; else o.sp = v; }
  return o || w;
}
// The offsets one wiggle adds at time t (seconds): { dp, dr, ds } (position, euler rotation, scale)
function wigOffsets(w, t) {
  const te = w.g ? wigSeeds(w.seed) : null, dp = [0, 0, 0], dr = [0, 0, 0], ds = [0, 0, 0];
  for (let a = 0; a < 3; a++) {
    if (w.mv.on) dp[a] = w.mv.a[a] * wigSum(t * w.mv.s[a], w.mv.d[a], w.mv.o, te, a);
    if (w.rt.on) dr[a] = w.rt.a[a] * wigSum(t * w.rt.s[a], w.rt.d[a], w.rt.o, te, a + 3) + t * w.sp[a];
    if (w.sc.on) ds[a] = w.sc.a[a] * wigSum(t * w.sc.s[a], w.sc.d[a], w.sc.o, te, 6);
  }
  return { dp, dr, ds };
}
// The node's own opacity while it wiggles (only when the page's modifier has an opacity amplitude), else null
function wigOpacity(w, t) { return w && w.op.on && w.op.a ? Math.max(0, Math.min(1, w.op.c + w.op.a * wigSum(t * w.op.s, w.op.d, w.op.o, w.g ? wigSeeds(w.seed) : null, 9))) : null; }

// The user's own nudge on top of the page's motion (layer.tlOff, scene pixels): the pose is shifted in world units by the amount that lands as ox / oy pixels at its depth.
// Layers a timeline (or the idle wiggle) places are re-posed every frame, so a plain x / y edit would be overwritten on the next frame; this survives it.
function tlNudge(pose, cam, ox, oy) {
  if (!ox && !oy) return pose;
  const wz = pose.wp[2], k = cam.persp ? (cam.uiH / 2) / (Math.max(1, cam.camZ - wz) * cam.tanH) : cam.orthoK, dx = ox / k, dy = oy / k, M = Array.prototype.slice.call(pose.M);
  M[12] += dx; M[13] += dy; return { M, wp: [pose.wp[0] + dx, pose.wp[1] + dy, pose.wp[2]], ws: pose.ws };
}

function tlPose(chain, tl, f, t) {
  let M = M4_ID, S = [1, 1, 1];
  for (const c of chain) {
    let pos = tlValue(tl, c.n, 'position', f) || c.p || [0, 0, 0], scl = tlValue(tl, c.n, 'scale', f) || c.s || [1, 1, 1], q = tlValue(tl, c.n, 'quaternion', f) || c.q, rot = c.r || [0, 0, 0];
    if (c.w && t != null) { const o = wigOffsets(wigParams(c.w, tl, c.n, f), t); pos = [pos[0] + o.dp[0], pos[1] + o.dp[1], pos[2] + o.dp[2]]; scl = [scl[0] + o.ds[0], scl[1] + o.ds[1], scl[2] + o.ds[2]]; if (!(q && q.length === 4)) rot = [rot[0] + o.dr[0], rot[1] + o.dr[1], rot[2] + o.dr[2]]; }
    M = m4mul(M, q && q.length === 4 ? m4trsQ(pos, q, scl) : m4trs(pos, rot, scl)); S = [S[0] * scl[0], S[1] * scl[1], S[2] * scl[2]];
  }
  return { M, wp: [M[12], M[13], M[14]], ws: S };
}
function tlVisible(chain, tl, f) {
  let ok = true;
  for (const c of chain) { if (c.t) ok = true; const v = tlValue(tl, c.n, 'visible', f); if (v === false || (v == null && c.v === false)) ok = false; }   // c.t: a node lifted out of its parents by a mask container
  return ok;
}
// A mask container's mesh in scene pixels at a given pose (M = the plane's world matrix): the shape the lifted node is shown through. Projected like every other layer.
function tlClipPts(c, M, cam) {
  const n = c.i.length, out = new Array(n * 2);   // plain array: layers are saved as JSON
  for (let a = 0; a < n; a++) {
    const v = c.i[a] * 3, x = c.p[v], y = c.p[v + 1], z = c.p[v + 2] || 0;
    const wx = M[0] * x + M[4] * y + M[8] * z + M[12], wy = M[1] * x + M[5] * y + M[9] * z + M[13], wz = M[2] * x + M[6] * y + M[10] * z + M[14];
    const k = cam.persp ? (cam.uiH / 2) / (Math.max(1, cam.camZ - wz) * cam.tanH) : cam.orthoK;
    out[a * 2] = (wx - cam.camX) * k; out[a * 2 + 1] = (wy - cam.camY) * k;
  }
  return out;
}
// Alpha of the chain (non-cache nodes) and of the innermost cache container, as the importer computes them (layoutItems / fxOf).
function tlOpacity(chain, tl, f, t) {
  let op = 1, cop = null;
  for (const c of chain) {
    if (c.t) { op = 1; cop = null; }
    let v = tlAlpha(tl, c.n, f); if (c.w && t != null && !c.k && c.a != null) { const wv = wigOpacity(wigParams(c.w, tl, c.n, f), t); if (wv != null) v = wv; }
    if (c.k) { if (v != null) cop = Math.max(0, Math.min(1, v)); else if (c.c != null) cop = Math.max(0, Math.min(1, c.c)); }   // cache container: its alpha belongs to the composited group
    else if (v != null || c.a != null) op *= Math.max(0, Math.min(1, v != null ? v : c.a));
  }
  return { op, cop };
}
// Mask / shader uniforms of an effect at frame f: the saved values, then every animated one.
function tlMaskVals(eff, f) {
  const v = {}; for (const [k, val] of Object.entries(eff.uniforms || {})) if (typeof val === 'number' || Array.isArray(val)) v[k] = Array.isArray(val) ? val.slice() : val;
  for (const [p, tr] of Object.entries(eff.tracks || {})) { const m = /^material\.uniforms\.([A-Za-z0-9_]+)\.value$/.exec(p); if (!m) continue; const x = fxEvalTrack(tr, f - (tr.offset || 0)); if (x != null) v[m[1]] = x; }
  return v;
}
// The animation a rig plays at frame f (fractional frames allowed) and its time within it. clips: [{start,end,animation,loop,time,sync}], base = the clip's own offset.
// Before the first clip the first one is used; past the last one it keeps playing (a looping tail clip is how pages end their intros).
function tlSpine(sp, f) {
  if (sp && sp.remap) { const g = fxEvalTrack(sp.remap, f - (sp.remap.offset || 0)); if (typeof g === 'number') f = g; }   // scheduled by a timeline another one drives (trackTime_*)
  if (!sp || !sp.clips || !sp.clips.length) return null; const base = sp.start || 0; let idx = 0;
  for (let i = 0; i < sp.clips.length; i++) if (base + sp.clips[i].start <= f) idx = i;
  const c = sp.clips[idx], local = Math.max(0, f - (base + c.start));
  return { index: idx, clip: c, time: (c.time || 0) + local / TL_FPS };
}
// How a page plays a Spine clip (its own player, not ours to second-guess): when the track isn't already on this clip's animation + loop it calls setAnimation with the clip's
// `mix` (seconds) as the crossfade from whatever was playing; when it already is, nothing restarts and the animation simply keeps going (unless the clip is `sync`, which pins the time).
const tlSameClip = (a, b) => !!a && !!b && a.animation === b.animation && !!a.loop === !!b.loop;
// Seconds the track's time should read at this point of the clip: its start offset + how long the clip has been playing (idle: time the clock ran past the timeline's end).
const tlClipTime = (st, idle, ts) => st.clip.time + (st.time - st.clip.time + idle) * ts;
// While a crossfade runs, how far along it is follows the timeline's own clock (like the page's sync mode), so pausing, stepping and scrubbing show the same blend.
function tlMixTime(e, st, idle, ts) { if (e && e.mixingFrom && e.mixDuration > 0) e.mixTime = Math.min((st.time - st.clip.time + idle) * ts, e.mixDuration); }
// The skin a rig wears at frame f, {skin, reset}, null when the timeline doesn't switch skins for it. The first clip applies before it starts and the last one after it ends.
function tlSkin(sp, f) {
  const sk = sp && sp.skins; if (!sk || !sk.clips || !sk.clips.length) return null;
  if (sp.remap) { const g = fxEvalTrack(sp.remap, f - (sp.remap.offset || 0)); if (typeof g === 'number') f = g; }
  let c = sk.clips[0]; for (const k of sk.clips) if ((sk.start || 0) + k.start <= f) c = k;
  return { skin: c.skin, reset: sk.reset !== false };
}
// The extra Spine tracks (1+) a timeline schedules for a rig, each evaluated at frame f: [{track, index, clip, time}].
function tlSpineLayers(sp, f) {
  if (sp && sp.remap) { const g = fxEvalTrack(sp.remap, f - (sp.remap.offset || 0)); if (typeof g === 'number') f = g; }
  const o = []; for (const [k, t] of Object.entries((sp && sp.layers) || {})) { const st = tlSpine(t, f), track = Number(k); if (st && Number.isInteger(track) && track > 0) o.push({ track, ...st }); }
  return o;
}
// One rig at frame f, the way the page's own timeline player drives it: the skin it wears, the animation on track 0 (crossfading into the next clip over the clip's `mix`,
// carrying on when the next clip plays the same animation) and the extra tracks. o = the rig's state {v: the Viewer, tlIdx, tlClip, tlShift, tlSkin, tlTrk}; ts = the layer's time scale;
// tracks = the layer's own extra tracks, restored when a jump (a scrub, a restart) starts the rig clean.
function tlDriveRig(o, sp, f, idle, ts, tracks) {
  const sk = tlSkin(sp, f);
  if (sk && o.tlSkin !== sk.skin) { o.v.setSkin(sk.skin, sk.reset); o.tlSkin = sk.skin; }
  const st = tlSpine(sp, f);   // null when the timeline only schedules extra tracks: track 0 keeps the layer's own animation
  if (st) {
    if (o.tlIdx !== st.index) {   // moving on to the next clip carries the live pose over (no reset); jumping (a scrub, a restart) starts it clean
      const next = o.tlIdx === st.index - 1 && o.v.entry;
      if (next && tlSameClip(o.tlClip, st.clip)) o.tlShift = st.clip.sync ? 0 : o.v.entry.trackTime - tlClipTime(st, idle, ts);   // same animation again: the page keeps it playing, so do we
      else if (next) { o.v.switchTo(st.clip.animation, st.clip.loop, st.clip.mix); o.tlShift = 0; }   // another one: crossfade over the clip's mix
      else { o.v.play(st.clip.animation, st.clip.loop, tracks || []); o.tlTrk = {}; o.tlShift = 0; }
      o.tlIdx = st.index; o.tlClip = st.clip;
    }
    if (o.v.entry) { o.v.entry.trackTime = tlClipTime(st, idle, ts) + (o.tlShift || 0); tlMixTime(o.v.entry, st, idle, ts); }   // looping clips wrap inside Spine
  }
  // tracks 1+ (blinks, expressions ...) follow their own schedules on top of the body
  const seen = o.tlTrk = o.tlTrk || {};
  for (const x of tlSpineLayers(sp, f)) {
    let e = seen[x.track] && seen[x.track].index === x.index ? seen[x.track].entry : null;
    if (!e) { e = o.v.setTrack(x.track, x.clip.animation, x.clip.loop, x.clip.mix); seen[x.track] = { index: x.index, entry: e }; }
    if (e) { e.trackTime = tlClipTime(x, idle, ts); tlMixTime(e, x, idle, ts); }
  }
}
// Where a flat layer lands for a pose: the same placement the importer uses at import time, evaluated per frame.
function tlPlace(l, rtw, rth, pose) {
  const T = l.tl, cam = T.cam, [wx, wy, wz] = pose.wp, ws = pose.ws;
  const k = cam.persp ? (cam.uiH / 2) / (Math.max(1, cam.camZ - wz) * cam.tanH) : cam.orthoK;
  l.flip = (ws[0] < 0) !== !!(l.tlOff && l.tlOff.flip);   // the user's flip is relative to the page's own
  if (l.kind === 'spine') { l.x = (wx - cam.camX) * k; l.y = (wy - cam.camY) * k; l.s = Math.abs(ws[0]) * k; l.sy = Math.abs(ws[1] / ws[0]) || 1; return; }
  if (l.plane) { l.plane.M = pose.M; return; }
  const sz = T.size; let x = (wx - cam.camX) * k, y = (wy - cam.camY) * k;
  if (sz && (sz.cx || sz.cy)) { x = (wx - cam.camX + ws[0] * sz.cx) * k; y = (wy - cam.camY + ws[1] * sz.cy) * k; }
  l.x = x; l.y = y; const pw = sz ? sz.w : rtw, ph = sz ? sz.h : rth;
  l.s = pw * Math.abs(ws[0]) * k / rtw; l.sy = (ph * Math.abs(ws[1]) * k / rth) / l.s || 1;
}
// The user's own resize (layer.tlOff.w / .h, factors; particles also .flip) on top of the page's pose. Position offsets are tlNudge's job.
function tlResize(l) {
  const o = l.tlOff, w = o && o.w != null ? o.w : 1, h = o && o.h != null ? o.h : 1; if (l.plane) return;
  const mx = l.part && o && o.flip ? -w : w; if (mx === 1 && w === 1 && h === 1) return;
  l.s *= w; l.sy = (l.sy || 1) * (w ? h / w : 1);
  if (l.part) { const M = Array.prototype.slice.call(l.part.M); for (let i = 0; i < 3; i++) { M[i] *= mx; M[4 + i] *= h; } l.part.M = M; }
}
// Mask shapes follow their layer's resize, about the layer's own position.
function tlResizePts(pts, l) {
  const o = l.tlOff; if (o && !l.plane) for (let i = 0; i < pts.length; i += 2) { pts[i] = l.x + (pts[i] - l.x) * (o.w != null ? o.w : 1); pts[i + 1] = l.y + (pts[i + 1] - l.y) * (o.h != null ? o.h : 1); }
  return pts;
}
// Names of every node in the given scenes (a timeline "touches" a scene when it animates any of them).
function tlSceneNames(scenes) { const o = new Set(); (function w(ns) { for (const n of ns || []) { o.add(n.name); w(n.children); } })((scenes || []).flatMap(s => s.children || [])); return o; }

'use strict';
// engine.js: everything that draws a Spine scene (Skeleton runtime wrapper, procedural sway, the layered Scene with its shader/particle/timeline passes).
// Shared by Studio (studio.js) and the desktop wallpaper player, so a scene looks the same in both. No UI code in here.
const S = window.spine;
const PHYS = S.Physics ? S.Physics.update : undefined;
// Premultiplied alpha: OFF by default (the Spine web docs' recommended setting for non-premultiplied textures); user-toggleable and remembered
let PMA = (() => { try { return localStorage.getItem('pma') === '1'; } catch { return false; } })();
const loadImg = blob => new Promise((res, rej) => { const u = URL.createObjectURL(blob), i = new Image(); i.onload = () => { URL.revokeObjectURL(u); res(i); }; i.onerror = () => rej(new Error('texture could not be decoded')); i.src = u; });
let rigs = [], imgLib = [], layouts = { scenes: [], geo: {}, anim: {} };   // the loaded animation sets / image library / page layout data
// Skeleton JSON from older Spine versions -> what the 4.2 runtime reads. 4.2 renamed a bone's "transform" (inherit mode) to "inherit"; without this every bone silently
// becomes "normal", so characters whose spine/neck/arms rely on noRotationOrReflection / onlyTranslation / noScale fold up and lean (the pose is "bent").
function upgradeSkeletonJson(j) {
  if (!j || !Array.isArray(j.bones)) return j;
  for (const b of j.bones) if (b && b.transform !== undefined && b.inherit === undefined) { b.inherit = b.transform; delete b.transform; }
  return j;
}

// ---------------------------------------------------------------- Sway: procedural bone motion
// Many event pages ship rigs whose Spine JSON has an EMPTY animation and describe the motion next to the skeleton instead:
//   extra: { <key>: { rootBoneName, endBoneName, animation: { <spine animation name | "default">: { mode, ...params } } } }, extraConfig: { timeScale }
// The page's engine then drives bones every frame. Mode 1 = sine sway down the bone chain (each child lags by childOffset), mode 3 = noise-like wiggle of the
// root bone. (Modes 2/4/5/6 - follow, spring, elastic, keyframes - are not emulated yet.) Formulas are taken from the page engine's own update functions.
class Sway {
  constructor(ctl, timeScale) { this.ctl = ctl; this.ts = timeScale; }
  static from(json, sk) {
    const ex = json && json.extra; if (!ex || typeof ex !== 'object') return null;
    const ctl = [];
    for (const c of Object.values(ex)) {
      if (!c || !c.rootBoneName || !c.animation) continue; const root = sk.findBone(c.rootBoneName); if (!root) continue;
      ctl.push({ root, end: new Set([].concat(c.endBoneName || []).filter(Boolean)), anim: c.animation });
    }
    const ts = json.extraConfig && Number.isFinite(json.extraConfig.timeScale) ? json.extraConfig.timeScale : 1;
    return ctl.length ? new Sway(ctl, ts) : null;
  }
  cfg(c, name) { const a = (name && c.anim[name]) || c.anim.default; return a && (a.mode === 1 || a.mode === 3) ? a : null; }
  active(name) { return this.ctl.some(c => this.cfg(c, name)); }
  // periods (seconds) of every moving component for this animation: used to size loops/exports and the bounds sampling
  periods(name) {
    const out = [];
    for (const c of this.ctl) {
      const a = this.cfg(c, name); if (!a) continue;
      const add = (amp, per) => { if (amp && per > 0) out.push(per / Math.abs(this.ts || 1)); };
      if (a.mode === 1) { add(a.rotateRange ?? 10, a.rotateTime ?? 2); add(a.scaleYRange, a.scaleYTime ?? 2); add(a.scaleXRange, a.scaleXTime ?? 2); add(a.moveXRange, a.moveXTime ?? 2); add(a.moveYRange, a.moveYTime ?? 2); }
      else { add(a.rotateAmp, a.rotateFreq ?? 1); add(a.moveXAmp, a.moveXFreq ?? 1); add(a.moveYAmp ?? a.moveXAmp, a.moveYFreq ?? a.moveXFreq ?? 1); add(a.scaleXAmp, a.scaleXFreq ?? 1); add(a.scaleYAmp ?? a.scaleXAmp, a.scaleYFreq ?? a.scaleXFreq ?? 1); }
    }
    return out;
  }
  // seamless loop length: least common multiple of the periods (to 1/100 s), capped; falls back to the longest period
  loop(name) {
    const P = this.periods(name).map(v => Math.max(1, Math.round(v * 100))); if (!P.length) return 0;
    const gcd = (a, b) => b ? gcd(b, a % b) : a; let l = 1; for (const v of P) { l = l / gcd(l, v) * v; if (l > 3000) return Math.max(...P) / 100; }
    return l / 100;
  }
  apply(name, time) {
    const t = time * this.ts;
    for (const c of this.ctl) { const a = this.cfg(c, name); if (!a) continue; if (a.mode === 1) this.sine(a, c, c.root, 0, t); else this.wiggle(a, c, t); }
  }
  sine(a, c, b, lv, t) {
    if (c.end.has(b.data.name)) return;
    const g = (k, d) => a[k] === undefined ? d : a[k], d = b.data, TAU = Math.PI * 2, spring = g('spring', 0), lvl = g('springLevel', 0), wave = (pre, off, per, co, sp, af) => Math.sin(((g(off, 0)) - Math.pow(g(co, .25) * lv, 1 + g(sp, 0)) + t) * TAU / g(per, 2)) * g(pre, 0) * Math.pow(1 + lv * g(af, .1), 1 + lvl);
    b.rotation = d.rotation + Math.sin((g('rotateOffset', 0) - Math.pow(g('childOffset', .25) * lv, 1 + spring) + t) * TAU / g('rotateTime', 2)) * g('rotateRange', 10) * Math.pow(1 + lv * g('affectByLevel', .1), 1 + lvl) + g('rotateCenter', 0);
    const syR = g('scaleYRange', 0), sxR = g('scaleXRange', 0);
    const sameXY = sxR === syR && g('scaleXCenter', 0) === g('scaleYCenter', 0) && g('scaleXTime', 2) === g('scaleYTime', 2) && g('scaleXOffset', 0) === g('scaleYOffset', 0) && g('scaleXChildOffset', .25) === g('scaleYChildOffset', .25) && g('scaleXSpring', 0) === g('scaleYSpring', 0) && g('scaleXAffectByLevel', .1) === g('scaleYAffectByLevel', .1);
    if (syR !== 0) { const l = wave('scaleYRange', 'scaleYOffset', 'scaleYTime', 'scaleYChildOffset', 'scaleYSpring', 'scaleYAffectByLevel') + g('scaleYCenter', 0); b.scaleY = d.scaleY + l; if (sameXY) b.scaleX = d.scaleX + l; }
    if (!sameXY && sxR !== 0) b.scaleX = d.scaleX + wave('scaleXRange', 'scaleXOffset', 'scaleXTime', 'scaleXChildOffset', 'scaleXSpring', 'scaleXAffectByLevel') + g('scaleXCenter', 0);
    if (g('moveXRange', 0) !== 0) b.x = d.x + wave('moveXRange', 'moveXOffset', 'moveXTime', 'moveXChildOffset', 'moveXSpring', 'moveXAffectByLevel') + g('moveXCenter', 0);
    if (g('moveYRange', 0) !== 0) b.y = d.y + wave('moveYRange', 'moveYOffset', 'moveYTime', 'moveYChildOffset', 'moveYSpring', 'moveYAffectByLevel') + g('moveYCenter', g('moveXCenter', 0));
    for (const ch of b.children) this.sine(a, c, ch, lv + 1, t);
  }
  wig(per, amp, oct, t, delay) {   // sum of octaves of sines, normalised
    const c = oct + 1; let sum = 0, w = 1, tot = 0; const l = 1 / (2 - 1 / Math.pow(2, c - 1)); let u = l;
    for (let f = 0; f < c; f++) { sum += w * Math.sin(t * u * Math.PI * 2 / per + delay); u = l * Math.pow(1.5, f + 1); tot += w; w *= .5; }
    return sum / tot * amp;
  }
  wiggle(a, c, t) {
    const b = c.root, d = b.data, g = (k, dflt) => a[k] === undefined ? dflt : a[k];
    const mxA = g('moveXAmp', 0), mxF = g('moveXFreq', 1), mxO = g('moveXOctaves', 0), mxD = g('moveXDelay', 0), mxC = g('moveXCenter', 0), seed = g('moveXSeed', 0);
    const myA = g('moveYAmp', mxA), myF = g('moveYFreq', mxF), myO = g('moveYOctaves', mxO), myD = g('moveYDelay', mxD), myC = g('moveYCenter', mxC), sameY = myF === mxF && myA === mxA && myO === mxO && myD === mxD && myC === mxC;
    b.x = d.x + (mxA === 0 ? 0 : this.wig(mxF, mxA, mxO, t, mxD) + mxC);
    b.y = d.y + (sameY ? (mxA === 0 ? 0 : this.wig(mxF, mxA, mxO, t, mxD + seed) + mxC) : (myA === 0 ? 0 : this.wig(myF, myA, myO, t, myD) + myC));
    const sxA = g('scaleXAmp', 0), sxF = g('scaleXFreq', 1), sxO = g('scaleXOctaves', 0), sxD = g('scaleXDelay', 0), sxC = g('scaleXCenter', 0);
    const syA = g('scaleYAmp', sxA), syF = g('scaleYFreq', sxF), syO = g('scaleYOctaves', sxO), syD = g('scaleYDelay', sxD), syC = g('scaleYCenter', sxC), sameS = syF === sxF && syA === sxA && syO === sxO && syD === sxD && syC === sxC;
    const sx = sxA === 0 ? 0 : this.wig(sxF, sxA, sxO, t, sxD) + sxC; b.scaleX = d.scaleX + sx; b.scaleY = d.scaleY + (sameS ? sx : (syA === 0 ? 0 : this.wig(syF, syA, syO, t, syD) + syC));
    const rA = g('rotateAmp', 0); b.rotation = d.rotation + t * g('rotateSpeed', 0) * 360 + g('rotateCenter', 0) + (rA === 0 ? 0 : this.wig(g('rotateFreq', 1), rA, g('rotateOctaves', 0), t, g('rotateDelay', 0)));
  }
}

// ---------------------------------------------------------------- Viewer: one WebGL canvas + one loaded skeleton
class Viewer {
  constructor(canvas, shared) {
    this.canvas = canvas;
    if (shared) { this.ctx = shared.ctx; this.r = shared.r; } else { this.ctx = new S.ManagedWebGLRenderingContext(canvas, { alpha: true, preserveDrawingBuffer: true }); this.r = new S.SceneRenderer(canvas, this.ctx, true); }
    this.gl = this.ctx.gl;
    this.pma = false; this.hidden = new Set(); this.hiddenAttachments = new Map(); this.paused = false; this.speed = 1; this.loop = true; this.rig = null; this.entry = null; this.cam = { x: 0, y: 0, w: 1, h: 1 };
  }
  dispose() { if (this.atlas) { try { this.atlas.dispose(); } catch {} } this.atlas = this.data = this.sk = this.st = this.entry = null; this.rig = null; this.name = null; }
  async load(rig) {
    this.dispose(); const imgs = {};
    for (const p of rig.pages) { if (!p.blob) throw new Error('texture ' + p.name + ' is missing'); imgs[p.name] = await loadImg(p.blob); }
    // Spine 4.2: TextureAtlas takes only the text; each page gets its texture attached afterwards
    this.atlas = new S.TextureAtlas(rig.atlas.replace(/\r/g, ''));
    for (const page of this.atlas.pages) { const im = imgs[page.name]; if (!im) throw new Error('atlas page ' + page.name + ' has no image'); page.setTexture(new S.GLTexture(this.ctx, im)); }
    const loader = new S.AtlasAttachmentLoader(this.atlas);
    const json = typeof rig.main === 'string' ? upgradeSkeletonJson(JSON.parse(rig.main)) : null;
    this.data = json ? new S.SkeletonJson(loader).readSkeletonData(json)
      : new S.SkeletonBinary(loader).readSkeletonData(new Uint8Array(await rig.main.arrayBuffer()));
    this.sk = new S.Skeleton(this.data); this.asd = new S.AnimationStateData(this.data); this.st = new S.AnimationState(this.asd);
    this.sway = Sway.from(json, this.sk); this.swayT = 0;   // procedural bone motion declared beside the skeleton (see Sway)
    { const upd = this.st.update.bind(this.st); this.st.update = dt => { this.swayT += dt; return upd(dt); }; }
    this.hidden = new Set(); this.hiddenAttachments = new Map(); this.rig = rig; this.sk.setToSetupPose(); this.sk.updateWorldTransform(PHYS);
    this.setupBounds = this.bounds(); this.frame(this.setupBounds);
  }
  bounds() { const o = new S.Vector2(), s = new S.Vector2(); this.sk.getBounds(o, s, []); return isFinite(s.x) && s.x > 0 && s.y > 0 ? { x: o.x, y: o.y, w: s.x, h: s.y } : { x: -100, y: -100, w: 200, h: 200 }; }
  setSize(w, h) { this.canvas.width = w; this.canvas.height = h; this.gl.viewport(0, 0, w, h); }
  frame(b, pad = 1.12) { const ar = this.canvas.width / this.canvas.height; let w = b.w * pad, h = b.h * pad; if (w / h > ar) h = w / ar; else w = h * ar; Object.assign(this.cam, { x: b.x + b.w / 2, y: b.y + b.h / 2, w, h }); }
  // Replace the animation on track 0 WITHOUT resetting the skeleton: what a page's own timeline does when it moves from one clip to the next.
  // Bones the new animation does not key keep the pose the old one left them in (a reset to the setup pose would make the cut visible).
  // `mix` (seconds) crossfades from the old animation, as the clip asks; 0 cuts.
  switchTo(name, loop, mix = 0) { this.entry = this.st.setAnimation(0, name, loop); if (mix > 0) this.entry.mixDuration = mix; this.name = name; this.loop = loop; return this.entry; }
  play(name, loop = this.loop, tracks = []) {
    this.sk.setToSetupPose(); this.st.clearTracks(); this.entry = name ? this.st.setAnimation(0, name, loop) : null;
    this.swayT = 0;
    this.extraTracks = [];
    for (const t of tracks || []) {
      const track = Number(t.track), animation = String(t.animation || '');
      if (!Number.isInteger(track) || track < 1 || !this.data.findAnimation(animation)) continue;
      this.st.setAnimation(track, animation, t.loop !== false);
      this.extraTracks.push({ track, animation, loop: t.loop !== false });
    }
    this.name = name || null;
  }
  // Set one extra track (1+) without touching the others: a page timeline moving that track on to its next clip.
  setTrack(track, name, loop, mix = 0) {
    if (!(track > 0) || !this.data.findAnimation(name)) return null;
    const e = this.st.setAnimation(track, name, loop !== false), x = (this.extraTracks = (this.extraTracks || []).filter(t => t.track !== track));
    if (mix > 0) e.mixDuration = mix;
    x.push({ track, animation: name, loop: loop !== false }); return e;
  }
  setSkin(name, reset = true) { const k = this.data.findSkin(name); if (k) { this.sk.setSkin(k); if (reset) this.sk.setSlotsToSetupPose(); } }
  restoreHidden() { for (const [i, attachment] of this.hiddenAttachments) { const s = this.sk.slots[i]; if (s) s.attachment = attachment; } this.hiddenAttachments.clear(); }
  hide() { for (const i of this.hidden) { const s = this.sk.slots[i]; if (s) { this.hiddenAttachments.set(i, s.attachment); s.attachment = null; } } }
  pose() { this.restoreHidden(); this.st.apply(this.sk); if (this.sway) this.sway.apply(this.name, this.swayT); this.hide(); this.sk.updateWorldTransform(PHYS); }
  draw() {
    const c = this.r.camera; c.position.set(this.cam.x, this.cam.y, 0); c.viewportWidth = this.cam.w; c.viewportHeight = this.cam.h; c.update();
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height); this.gl.clearColor(0, 0, 0, 0); this.gl.clear(this.gl.COLOR_BUFFER_BIT);
    this.r.begin(); this.r.drawSkeleton(this.sk, this.pma); this.r.end();
  }
  tick(dt) { if (!this.sk) return; if (!this.paused) this.st.update(dt * this.speed); this.pose(); this.draw(); }
  // union of the skeleton's bounds over a whole animation, so exported frames are consistent and never clipped
  animBounds(name, fps = 15) {
    const a = this.data.findAnimation(name); if (!a) return this.setupBounds;
    const sw = this.sway && this.sway.active(name) ? Math.min(12, 2 * Math.max(...this.sway.periods(name), 0.1)) : 0;   // swaying bones: sample ~2 cycles
    const dur = Math.max(a.duration, 0.05), n = sw ? 36 : Math.min(90, Math.ceil(dur * fps) + 1), st = new S.AnimationState(this.asd);
    this.sk.setToSetupPose(); st.setAnimation(0, name, true); let u = null; const o = new S.Vector2(), s = new S.Vector2();
    for (let i = 0; i < n; i++) {
      st.update(i ? dur / (n - 1) : 0); this.restoreHidden(); st.apply(this.sk); if (sw) this.sway.apply(name, sw * i / (n - 1)); this.hide(); this.sk.updateWorldTransform(PHYS); this.sk.getBounds(o, s, []);
      if (!isFinite(s.x) || !isFinite(s.y) || s.x <= 0 || s.y <= 0) continue;
      u = u ? { x0: Math.min(u.x0, o.x), y0: Math.min(u.y0, o.y), x1: Math.max(u.x1, o.x + s.x), y1: Math.max(u.y1, o.y + s.y) } : { x0: o.x, y0: o.y, x1: o.x + s.x, y1: o.y + s.y };
    }
    this.restoreHidden(); this.sk.setToSetupPose(); return u ? { x: u.x0, y: u.y0, w: u.x1 - u.x0, h: u.y1 - u.y0 } : this.setupBounds;
  }
}

const durOf = (v, n) => { const a = v.data.findAnimation(n), d = a ? a.duration : 0; return d > 0 ? d : (v.sway && v.sway.active(n) ? v.sway.loop(n) : 0); };
// current playback time of a viewer: the animation's track time, or the sway clock when the animation itself is empty
const viewTime = v => { const a = v.name && v.data.findAnimation(v.name); return a && a.duration > 0 ? (v.entry.getAnimationTime ? v.entry.getAnimationTime() : v.entry.trackTime) : v.swayT || 0; };
const layerDur = (v, l) => Math.max(l.anim ? durOf(v, l.anim) : 0, ...(l.tracks || []).map(t => durOf(v, t.animation)));


// ================================================================ Scene: several skeletons + images in ONE WebGL context, layered back-to-front
const scene = { layers: [], w: 1920, h: 1080, selId: null, timeline: null };   // timeline: the page timeline being played over the layers (see timeline.js), or null
const shown = l => l.vis && !l._th;   // _th: hidden by the page timeline at this frame (never saved)
let mode = 'view', uidN = 0, saveT = null, drag = null;
const newId = () => 'L' + Date.now().toString(36) + (uidN++), r1 = v => Math.round(v * 10) / 10, clampN = (v, a, b) => Math.max(a, Math.min(b, v));
const selLayer = () => scene.layers.find(l => l.id === scene.selId) || null;
// A tilted 3D image plane (e.g. a table top seen at an angle). It is rebuilt from its real corner vertices (they need not be centred
// on the node, or even coplanar) and projected with the page's perspective camera. The layer's x/y/scale/flip then adjust the projected
// result, so Fit / Fill / Match work on it like any other layer.
function planeQuad(l) {
  const p = l.plane; if (p.q) return p.q; const w = p.w / 2, h = p.h / 2;   // older saved scenes only stored a size
  return { p00: [-w, -h, 0], p10: [w, -h, 0], p01: [-w, h, 0], p11: [w, h, 0] };
}
function planePt(l, P, ident) {   // P = [x, y, z] in the plane's local space
  const p = l.plane, M = p.M, X = M[0] * P[0] + M[4] * P[1] + M[8] * P[2] + M[12], Y = M[1] * P[0] + M[5] * P[1] + M[9] * P[2] + M[13], Z = M[2] * P[0] + M[6] * P[1] + M[10] * P[2] + M[14];
  const k = p.persp ? (p.uiH / 2) / (Math.max(1, p.camZ - Z) * p.tanH) : (p.orthoK || 1), px = (X - (p.camX || 0)) * k, py = (Y - (p.camY || 0)) * k;
  return ident ? [px, py] : [px * l.s * (l.flip ? -1 : 1) + l.x, py * l.s * (l.sy || 1) + l.y];
}
// Split every triangle into 4, `depth` times, so a strongly tilted mesh keeps perspective-correct texturing (affine interpolation bends otherwise).
function subdivMesh(m, depth) {
  let tris = []; for (let k = 0; k + 2 < m.i.length; k += 3) tris.push([m.i[k], m.i[k + 1], m.i[k + 2]].map(i => ({ p: [m.p[i * 3], m.p[i * 3 + 1], m.p[i * 3 + 2]], t: [m.t[i * 2], m.t[i * 2 + 1]] })));
  const mid = (a, b) => ({ p: a.p.map((v, i) => (v + b.p[i]) / 2), t: a.t.map((v, i) => (v + b.t[i]) / 2) });
  for (let d = 0; d < depth && tris.length * 4 <= 3000; d++) { const out = []; for (const [a, b, c] of tris) { const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a); out.push([a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]); } tris = out; }
  const p = [], t = [], i = []; for (const tr of tris) for (const v of tr) { i.push(p.length / 3); p.push(v.p[0], v.p[1], v.p[2]); t.push(v.t[0], v.t[1]); } return { p, t, i };
}
function planeAt(q, u, v) { const a = (1 - u) * (1 - v), b = u * (1 - v), c = (1 - u) * v, d = u * v; return [0, 1, 2].map(i => q.p00[i] * a + q.p10[i] * b + q.p01[i] * c + q.p11[i] * d); }
function planeBox(l, ident) {
  const p = l.plane; let pts;
  if (p.mesh) { pts = []; for (let k = 0; k + 2 < p.mesh.p.length; k += 3) pts.push(planePt(l, [p.mesh.p[k], p.mesh.p[k + 1], p.mesh.p[k + 2]], ident)); }
  else { const q = planeQuad(l); pts = [q.p00, q.p10, q.p11, q.p01].map(c => planePt(l, c, ident)); }
  const xs = pts.map(q => q[0]), ys = pts.map(q => q[1]), x0 = Math.min(...xs), y0 = Math.min(...ys); return { x: x0, y: y0, w: Math.max(...xs) - x0, h: Math.max(...ys) - y0 };
}
const pivotOf = l => { const p = l.pv || [0, 0]; return { x: l.x + l.s * (l.flip ? -1 : 1) * p[0], y: l.y + l.s * (l.sy || 1) * p[1] }; };
// turn a world point with the layer (dir 1), or take it back into the layer's unrotated frame (dir -1)
function turn(l, x, y, dir = 1) { if (!l.rot) return { x, y }; const p = pivotOf(l), a = -dir * l.rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), dx = x - p.x, dy = y - p.y; return { x: p.x + dx * c - dy * s, y: p.y + dx * s + dy * c }; }
const blendOf = b => b === 'add' ? S.BlendMode.Additive : b === 'multiply' ? S.BlendMode.Multiply : S.BlendMode.Normal;
class Scene {
  constructor(canvas) {
    this.canvas = canvas; this.ctx = new S.ManagedWebGLRenderingContext(canvas, Object.assign({ alpha: true, preserveDrawingBuffer: true }, window.SCENE_GL_OPTS || {}));   // Studio keeps the buffer (exports read it); the desktop player may ask for a leaner context
    this.gl = this.ctx.gl; this.r = new S.SceneRenderer(canvas, this.ctx, true); this.rt = new Map(); this.cacheTargets = new Map(); this.fx = new FxPass(this.gl); this.parts = new ParticlePass(this.gl); this._fb = null; this._begun = false; this.pma = PMA; this.paused = false; this.speed = 1; this.t = 0;
    this.cam = { x: 0, y: 0, w: scene.w, h: scene.h };
  }
  setSize(w, h) { this.canvas.width = w; this.canvas.height = h; this.gl.viewport(0, 0, w, h); }
  async ensure(l) {
    await this.fxPrepare(l);
    const o = this.rt.get(l.id); if (o && o.ref === l.ref && o.kind === l.kind) { this.applySlots(l, o); return o; } if (o) this.drop(l.id); let n;
    if (l.kind === 'particle') {
      const p = l.part, id = p && p.diffuse;
      if (id && !this.parts.has(id)) { const im = findImgFuzzy(id); if (!im) console.warn('Particle texture “' + id + '” is not in the capture; the particles will not show'); else { try { this.parts.setImage(id, await loadImg(im.blob), p.tex); } catch (err) { console.warn('particle texture failed', id, err); } } }
      n = { kind: 'particle', ref: l.ref, w: 1, h: 1 };
    } else if (l.kind === 'spine') {
      const rig = rigs.find(r => r.name === l.ref); if (!rig) throw new Error('animation set “' + l.ref + '” is not loaded');
      const v = new Viewer(this.canvas, { ctx: this.ctx, r: this.r }); await v.load(rig); n = { kind: 'spine', ref: l.ref, v };
      if (l.skin) v.setSkin(l.skin);
      const names = v.data.animations.map(a => a.name); if (l.anim !== '' && (!l.anim || !names.includes(l.anim))) l.anim = names.find(x => /idle/i.test(x)) || names[0] || null;   // '' = deliberately static (setup pose)
      if (l.anim) v.play(l.anim, true, l.tracks || []); else v.play(null, true, l.tracks || []);
    } else {
      if (l.ref === '__solid') {   // an untextured plane of the page (a black backdrop, a flash): one white pixel, tinted by the layer's colour
        const seed = document.createElement('canvas'); seed.width = seed.height = 1; const g = seed.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 1, 1);
        const tex = new S.GLTexture(this.ctx, seed); tex.setFilters(S.TextureFilter.Linear, S.TextureFilter.Linear); n = { kind: 'image', ref: l.ref, tex, w: 1, h: 1 };
      } else {
        const im = imgLib.find(i => i.key === l.ref); if (!im) throw new Error('image “' + l.name + '” is not loaded');
        const el = await loadImg(im.blob), tex = new S.GLTexture(this.ctx, el); tex.setFilters(S.TextureFilter.Linear, S.TextureFilter.Linear); if (l.scroll) tex.setWraps(S.TextureWrap.Repeat, S.TextureWrap.Repeat);
        n = { kind: 'image', ref: l.ref, tex, w: el.naturalWidth || el.width, h: el.naturalHeight || el.height };
      }
    }
    this.rt.set(l.id, n); this.applySlots(l, n); return n;
  }
  // pieces (slots) the layer has hidden, by name: the same switch as the animation viewer's slot list, kept per layer
  applySlots(l, o) {
    if (!o || !o.v || !o.v.sk) return; const hs = l.hiddenSlots && l.hiddenSlots.length ? new Set(l.hiddenSlots) : null, set = new Set();
    if (hs) o.v.sk.slots.forEach((sl, i) => { if (hs.has(sl.data.name)) set.add(i); }); o.v.hidden = set;
  }
  drop(id) { const o = this.rt.get(id); if (!o) return; try { if (o.kind === 'particle') this.parts.drop(id); if (o.v) o.v.dispose(); if (o.tex) o.tex.dispose(); } catch {} this.rt.delete(id); }
  async sync(layers) { for (const id of [...this.rt.keys()]) if (!layers.some(l => l.id === id)) this.drop(id); for (const l of layers) await this.ensure(l); }
  play(l) { const o = this.rt.get(l.id); if (!o || !o.v) return; o.v.play(l.anim || null, true, l.tracks || []); }
  step(dt) { if (this.paused) return; this.t += dt * this.speed; for (const o of this.rt.values()) if (o.v && o.v.st) o.v.st.update(dt * this.speed); }
  restart() { this.t = 0; for (const o of this.rt.values()) { o.tlIdx = -1; o.tlTrk = {}; } for (const o of this.rt.values()) if (o.v && (o.v.name || o.v.extraTracks?.length)) o.v.play(o.v.name, true, o.v.extraTracks || []); }
  cacheTarget(id) {
    const gl = this.gl, w = this.canvas.width, h = this.canvas.height;
    let t = this.cacheTargets.get(id);
    if (t && t.w === w && t.h === h) return t;
    if (t) { try { gl.deleteFramebuffer(t.fb); t.tex.dispose(); } catch {} this.cacheTargets.delete(id); }
    // GLTexture supplies the Spine batcher's expected texture interface. Its
    // storage is then allocated as a framebuffer attachment for group rendering.
    const seed = document.createElement('canvas'); seed.width = seed.height = 1;
    const tex = new S.GLTexture(this.ctx, seed); tex.setFilters(S.TextureFilter.Linear, S.TextureFilter.Linear);
    const fb = gl.createFramebuffer(); tex.bind();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex.texture, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) { gl.deleteFramebuffer(fb); tex.dispose(); throw new Error('Cache framebuffer is incomplete (' + status + ')'); }
    t = { fb, tex, w, h }; this.cacheTargets.set(id, t); return t;
  }
  drawLayer(l, alphaMul = 1) {   // a rotated layer is drawn through a camera turned the opposite way about its pivot
    if (!l.rot || l.kind === 'particle' || !shown(l) || !this.rt.has(l.id)) return this.paintLayer(l, alphaMul);
    this._end(); const c = this.r.camera, x = c.position.x, y = c.position.y, p = pivotOf(l), a = l.rot * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
    c.position.set(p.x + (x - p.x) * cos - (y - p.y) * sin, p.y + (x - p.x) * sin + (y - p.y) * cos, 0); c.up.set(-sin, cos, 0); c.update();
    this._begin(); this.paintLayer(l, alphaMul); this._end();
    c.position.set(x, y, 0); c.up.set(0, 1, 0); c.update(); this._begin();
  }
  paintLayer(l, alphaMul) {
    const r = this.r, o = this.rt.get(l.id); if (!shown(l) || !o) return;
    const a = Math.max(0, Math.min(1, (l.op == null ? 1 : l.op) * alphaMul));
    if (o.kind === 'particle') {   // the page's own particle shader, run on the GPU (particles.js); leave Spine's batcher while raw GL draws
      this._end(); const c = this._cam || this.cam; this.parts.draw(l.part, { id: l.id, time: this.t, opacity: a, M: l.part.M, cam: l.part.cam, view: { x: c.x, y: c.y, w: c.w, h: c.h } }); this._begin(); return;
    }
    if (o.kind === 'spine') {
      const sk = o.v.sk; sk.x = l.x; sk.y = l.y; sk.scaleX = l.s * (l.flip ? -1 : 1); sk.scaleY = l.s * (l.sy || 1); sk.color.a = a; o.v.pose();
      r.batcher.setBlendMode(blendOf(l.blend), this.pma); r.drawSkeleton(sk, this.pma);
    } else if (l.plane) this.drawPlane(o, l, alphaMul);
    else if (l.scroll) this.drawScroll(o, l, alphaMul);
    else {
      const w = o.w * l.s * (l.flip ? -1 : 1), h = o.h * l.s * (l.sy || 1), k = this.pma ? a : 1;
      const cc = l.color || [1, 1, 1]; r.batcher.setBlendMode(blendOf(l.blend), this.pma); r.drawTexture(o.tex, l.x - w / 2, l.y - h / 2, w, h, new S.Color(k * cc[0], k * cc[1], k * cc[2], a));
    }
  }
  // ---- page shader effects (CRT / glitch ...), see fx.js
  async fxPrepare(l) {
    for (const e of [l.fxEffect, ...(l.cacheEffects || []), ...(l.masks || []).map(m => m.eff)]) {
      if (!e || !e.frag) continue;
      for (const [k, ty] of Object.entries(e.types || {})) {
        const v = e.uniforms && e.uniforms[k]; if (ty !== 't' || k === 'diffuse' || typeof v !== 'string' || !v || this.fx.has(v, e.clamp)) continue;
        const im = findImgFuzzy(v); if (!im) { console.warn('Shader texture “' + v + '” is not in the capture; it will read as empty'); continue; }
        try { this.fx.setImage(v, await loadImg(im.blob), e.clamp); } catch (err) { console.warn('shader texture failed', v, err); }
      }
    }
  }
  fxLoopLen() {   // one scene loop = the longest animation, so the page's switch-on burst replays each loop
    let m = 0; for (const l of this._layers || []) { const o = this.rt.get(l.id); if (shown(l) && o && o.v) m = Math.max(m, layerDur(o.v, l)); } return m;
  }
  fxComposite(eff, srcTex, opacity, cam) {
    const W = this.canvas.width, H = this.canvas.height, vx = cam.x - cam.w / 2, vy = cam.y - cam.h / 2, mode = eff.mode || 'enter';
    const frame = fxFrameFor(eff, mode, this.t, this.fxLoopLen());
    this.fx.draw(eff, { src: srcTex.texture, vals: fxValues(eff, { frame, mode }), time: this.t % 1e4, opacity: Math.max(0, Math.min(1, opacity)), W, H,
      frame: { x: (-scene.w / 2 - vx) / cam.w * W, y: (-scene.h / 2 - vy) / cam.h * H, w: scene.w / cam.w * W, h: scene.h / cam.h * H } });
  }
  _begin() { if (!this._begun) { this.r.begin(); this._begun = true; } }
  _end() { if (this._begun) { this.r.end(); this._begun = false; } }
  _bind(fb) { const gl = this.gl; gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.viewport(0, 0, this.canvas.width, this.canvas.height); }
  render(layers, cam) {
    const gl = this.gl, c = this.r.camera; c.position.set(cam.x, cam.y, 0); c.viewportWidth = cam.w; c.viewportHeight = cam.h; c.update();
    if (scene.timeline) this.applyTimeline(layers); else if (!scene.noWiggle) this.applyWiggle(layers);
    this._layers = layers; this._cam = cam; this._fb = null; this._begun = false; this._bind(null); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    this._begin(); this.drawList(layers, cam, 0); this._end();
  }
  // Layers are front-to-back. Cache descendants are kept contiguous by the importer and rendered together, then composited once.
  // depth 0 also handles screen-effect groups (a whole scene drawn through the page's shader); depth 1 is inside one.
  drawList(layers, cam, depth, lvl = 0) {
    const gl = this.gl;
    for (let i = layers.length - 1; i >= 0; i--) {
      const l = layers[i]; if (!shown(l) || !this.rt.has(l.id)) continue;
      if (l.fxGroup && l.fxEffect && !depth) {
        let j = i; while (j >= 0 && layers[j].fxGroup === l.fxGroup) j--;
        this.drawFxGroup(layers.slice(j + 1, i + 1), l, cam); i = j + 1; continue;   // j is the first layer NOT in the group: the loop's i-- must land on it
      }
      // a mask container: draw everything under it offscreen, then show that image through the page's mask shader (nested masks recurse one level deeper)
      const mk = l.masks && l.masks[lvl];
      if (mk) {
        let j = i; while (j >= 0 && layers[j].masks && layers[j].masks[lvl] && layers[j].masks[lvl].id === mk.id) j--;
        this.drawMaskGroup(layers.slice(j + 1, i + 1), mk, cam, depth, lvl); i = j + 1; continue;
      }
      if (!l.cacheGroup) { this.drawLayer(l); continue; }
      let j = i; while (j >= 0 && layers[j].cacheGroup === l.cacheGroup) j--;
      const group = layers.slice(j + 1, i + 1), opacity = l.cacheOpacity == null ? 1 : l.cacheOpacity, blend = l.cacheBlend || null, eff = fxEffOf(l);
      try {
        this._end(); const target = this.cacheTarget(l.cacheGroup);
        this._bind(target.fb); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); this._begin();
        for (let k = group.length - 1; k >= 0; k--) this.drawLayer(group[k]);
        this._end(); this._bind(this._fb);
        let done = false;
        if (eff) { try { this.fxComposite(eff, target.tex, opacity, cam); done = true; } catch (e) { console.warn('Shader effect failed, drawing without it:', eff.material, e); } }
        this._begin();
        if (!done) {
          const a = Math.max(0, Math.min(1, opacity)), tint = this.pma ? a : 1;
          this.r.batcher.setBlendMode(blendOf(blend), this.pma);
          this.r.drawTextureUV(target.tex, cam.x - cam.w / 2, cam.y - cam.h / 2, cam.w, cam.h, 0, 0, 1, 1, new S.Color(tint, tint, tint, a));
        }
      } catch (e) {
        console.warn('Cache compositing fallback for', l.cacheGroup, e);
        this._begun && (() => { try { this._end(); } catch {} })(); this._begun = false;
        this._bind(this._fb); this._begin();
        for (let k = group.length - 1; k >= 0; k--) this.drawLayer(group[k], opacity);
      }
      i = j + 1;
    }
  }
  drawMaskGroup(group, mk, cam, depth, lvl) {
    const gl = this.gl, parent = this._fb;
    try {
      this._end(); const target = this.cacheTarget('mask:' + mk.id + ':' + lvl);
      this._bind(target.fb); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); this._fb = target.fb;
      this._begin(); this.drawList(group, cam, depth, lvl + 1); this._end();
      this._fb = parent; this._bind(parent); this.maskComposite(mk, target.tex, cam); this._begin();
    } catch (e) {
      console.warn('Mask container failed, drawing its contents unmasked:', e);
      this._begun = false; this._fb = parent; this._bind(parent); this._begin(); this.drawList(group, cam, depth, lvl + 1);
    }
  }
  maskComposite(mk, srcTex, cam) {
    const W = this.canvas.width, H = this.canvas.height, vx = cam.x - cam.w / 2, vy = cam.y - cam.h / 2, r = mk.rect || { x: 0, y: 0, w: scene.w, h: scene.h };
    const vals = mk.vals || mk.eff.uniforms, op = typeof vals.opacity === 'number' ? Math.max(0, Math.min(1, vals.opacity)) : 1;   // the mask material's own (animatable) opacity
    let tris = null;
    if (mk.pts && mk.pts.length >= 6) { tris = new Float32Array(mk.pts.length); for (let i = 0; i < mk.pts.length; i += 2) { tris[i] = (mk.pts[i] - vx) / cam.w * 2 - 1; tris[i + 1] = (mk.pts[i + 1] - vy) / cam.h * 2 - 1; } }
    this.fx.draw(mk.eff, { src: srcTex.texture, vals, time: this.t % 1e4, opacity: op, tris, W, H,
      frame: { x: (-scene.w / 2 - vx) / cam.w * W, y: (-scene.h / 2 - vy) / cam.h * H, w: scene.w / cam.w * W, h: scene.h / cam.h * H },
      uvMap: [(r.x - r.w / 2 - vx) / cam.w, (r.y - r.h / 2 - vy) / cam.h, r.w / cam.w, r.h / cam.h] });   // the mask plane's own uv spans its rectangle, not the whole canvas
  }
  // Play the page timeline (scene.timeline) at this scene's clock: re-pose every layer's node chain, visibility, fades, mask uniforms and Spine schedule.
  // Transforms / fades hold their last value after the timeline ends; a rig whose last clip loops keeps playing it.
  // Outside a timeline: re-pose only the layers hanging from a wiggle node (the page's idle motion) at the scene clock; everything else stays where it was placed.
  applyWiggle(layers) {
    const t = this.t;
    for (const l of layers) {
      const T = l.tl, o = this.rt.get(l.id);
      const nx = l.tlOff ? l.tlOff.x : 0, ny = l.tlOff ? l.tlOff.y : 0;   // the user's nudge (arrow keys) rides on top of the page's motion
      if (T && T.w && T.chain && o) { const pose = tlNudge(tlPose(T.chain, null, 0, t), T.cam, nx, ny); tlPlace(l, o.w || 1, o.h || 1, pose); if (l.part) l.part.M = pose.M; tlResize(l); }
      for (const m of l.masks || []) if (m.tl && m.tl.w && m.clip) m.pts = tlResizePts(tlClipPts(m.clip, tlNudge(tlPose(m.tl.chain, null, 0, t), m.tl.cam, nx, ny).M, m.tl.cam), l);
    }
  }
  applyTimeline(layers) {
    const tl = scene.timeline, raw = this.t * TL_FPS, ed = tlEditActive(scene.tlEdit) ? tlEditMap(scene.tlEdit, tl.end, raw) : null, f = ed ? ed.f : raw, idle = ed ? ed.idle : 0, fe = Math.min(f, tl.end); this.tlFrame = f;   // playback edits (start / end / hold / cuts) map the clock onto the page's frames
    for (const l of layers) {
      const T = l.tl, o = this.rt.get(l.id); if (!T || !o) continue;
      l._th = !tlVisible(T.chain, tl, fe);
      const wt = scene.noWiggle ? undefined : this.t, nx = l.tlOff ? l.tlOff.x : 0, ny = l.tlOff ? l.tlOff.y : 0, pose = tlNudge(tlPose(T.chain, tl, fe, wt), T.cam, nx, ny); tlPlace(l, o.w || 1, o.h || 1, pose); if (l.part) l.part.M = pose.M; tlResize(l);
      const q = tlOpacity(T.chain, tl, fe, wt); l.op = q.op * (l.tlOff && l.tlOff.op != null ? l.tlOff.op : 1); if (q.cop != null) l.cacheOpacity = q.cop;
      for (const m of l.masks || []) {
        m.vals = tlMaskVals(m.eff, fe);
        if (m.tl && m.clip) { if (!tlVisible(m.tl.chain, tl, fe)) l._th = true; m.pts = tlResizePts(tlClipPts(m.clip, tlNudge(tlPose(m.tl.chain, tl, fe, wt), m.tl.cam, nx, ny).M, m.tl.cam), l); }   // a mask plane with a mesh: it moves, hides and fades like any node
      }
      const sp = o.v && o.v.sk ? tl.spine[T.node] : null;
      if (sp) tlDriveRig(o, sp, f, idle, l.timeScale || 1, l.tracks || []);
    }
  }
  drawFxGroup(group, rep, cam) {   // render a whole imported scene offscreen, then draw it through the shader the page puts on that screen
    const gl = this.gl, parent = this._fb;
    try {
      this._end(); const target = this.cacheTarget(rep.fxGroup);
      this._bind(target.fb); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); this._fb = target.fb;
      this._begin(); this.drawList(group, cam, 1); this._end();
      this._fb = parent; this._bind(parent); this.fxComposite(rep.fxEffect, target.tex, 1, cam); this._begin();
    } catch (e) {
      console.warn('Screen effect failed, drawing the scene without it:', e);
      this._begun = false; this._fb = parent; this._bind(parent); this._begin(); this.drawList(group, cam, 1);
    }
  }
  drawPlane(o, l, alphaMul = 1) {   // the page's own geometry: a textured quad (subdivided so the texture stays perspective-correct) or an arbitrary indexed mesh
    const r = this.r, wide = r.twoColorTint ? 12 : 8, a = (l.op == null ? 1 : l.op) * alphaMul, cc = l.color || [1, 1, 1], c = this.pma ? [a * cc[0], a * cc[1], a * cc[2], a] : [cc[0], cc[1], cc[2], a], v = []; let ix = [];
    const m = l.plane.mesh && l.plane.sub ? (o.sub || (o.sub = subdivMesh(l.plane.mesh, l.plane.sub))) : l.plane.mesh;
    if (m) {
      for (let k = 0, n = m.p.length / 3; k < n; k++) { const q = planePt(l, [m.p[k * 3], m.p[k * 3 + 1], m.p[k * 3 + 2]], false); v.push(q[0], q[1], c[0], c[1], c[2], c[3], m.t[k * 2], 1 - m.t[k * 2 + 1]); if (wide === 12) v.push(0, 0, 0, 0); }   // page v runs up, the image's v runs down
      ix = m.i;
    } else {
      const N = 24, quad = planeQuad(l);
      for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) { const u = i / N, vv = j / N, q = planePt(l, planeAt(quad, u, vv), false); v.push(q[0], q[1], c[0], c[1], c[2], c[3], u, 1 - vv); if (wide === 12) v.push(0, 0, 0, 0); }
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const p = j * (N + 1) + i, q = p + 1, s = p + N + 1, t = s + 1; ix.push(p, q, t, p, t, s); }
    }
    r.enableRenderer(r.batcher); r.batcher.setBlendMode(blendOf(l.blend), this.pma); r.batcher.draw(o.tex, v, ix);
  }
  drawScroll(o, l, alphaMul = 1) {   // a flat image whose texture tiles (xy_scale) and scrolls (xy_speed per second)
    const r = this.r, wide = r.twoColorTint ? 12 : 8, a = (l.op == null ? 1 : l.op) * alphaMul, k = this.pma ? a : 1, sc = l.scroll, t = this.t, w = o.w * l.s * (l.flip ? -1 : 1) / 2, h = o.h * l.s * (l.sy || 1) / 2, v = [];
    for (const [x, y, u, vv] of [[-w, -h, 0, 0], [w, -h, 1, 0], [w, h, 1, 1], [-w, h, 0, 1]]) { v.push(l.x + x, l.y + y, k, k, k, a, u * sc.tx + t * sc.sx, 1 - (vv * sc.ty + t * sc.sy)); if (wide === 12) v.push(0, 0, 0, 0); }
    r.enableRenderer(r.batcher); r.batcher.setBlendMode(blendOf(l.blend), this.pma); r.batcher.draw(o.tex, v, [0, 1, 2, 0, 2, 3]);
  }
  bounds(l) {   // axis-aligned box around the layer as shown
    const b = this.box(l); if (!b || !l.rot || l.kind === 'particle') return b;
    const q = [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]].map(c => turn(l, c[0], c[1])), xs = q.map(c => c.x), ys = q.map(c => c.y), x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }
  box(l) {   // before rotation
    const o = this.rt.get(l.id); if (!o) return null;
    if (o.kind === 'particle') return { x: l.x - 12, y: l.y - 12, w: 24, h: 24 };
    if (o.kind === 'image' && l.plane) return planeBox(l, false);
    if (o.kind === 'image') { const w = o.w * l.s, h = o.h * l.s * (l.sy || 1); return { x: l.x - w / 2, y: l.y - h / 2, w, h }; }
    const v = o.v, sk = v.sk; sk.x = l.x; sk.y = l.y; sk.scaleX = l.s * (l.flip ? -1 : 1); sk.scaleY = l.s * (l.sy || 1); v.pose(); return v.bounds();
  }
  baseBounds(l) {
    const o = this.rt.get(l.id); if (!o) return { x: 0, y: 0, w: 1, h: 1 };
    if (o.kind === 'particle') return { x: -12, y: -12, w: 24, h: 24 };
    if (o.kind === 'image' && l.plane) return planeBox(l, true);
    if (o.kind === 'image') return { x: -o.w / 2, y: -o.h / 2, w: o.w, h: o.h };
    const sk = o.v.sk, sv = [sk.x, sk.y, sk.scaleX, sk.scaleY]; sk.x = 0; sk.y = 0; sk.scaleX = 1; sk.scaleY = 1;
    const b = l.anim ? o.v.animBounds(l.anim, 12) : o.v.setupBounds; [sk.x, sk.y, sk.scaleX, sk.scaleY] = sv; return b;
  }
  dispose() { for (const id of [...this.rt.keys()]) this.drop(id); for (const t of this.cacheTargets.values()) { try { this.gl.deleteFramebuffer(t.fb); t.tex.dispose(); } catch {} } this.cacheTargets.clear(); this.fx.dispose(); this.parts.dispose(); }
}
const imgIdOf = name => { const b = name.replace(/\.(png|jpe?g|webp|gif)$/i, '').replace(/__[a-z0-9]+$/i, '').replace(/\.[0-9a-f]{6,}\.*$/i, ''), m = /^([0-9a-f]{32})_\d+$/i.exec(b); return m ? m[1] : b; };   // "<md5>_<n>.png" is identified by its md5: the same file is served under different numeric suffixes per CDN   // end_room.97f32930.__bmtexp.jpg -> end_room   // kv_mask.da2abe..png -> kv_mask
var imgAlias = {};   // image id -> file names a localization table points it at (set from the page's layouts); those win over the bundled default
const findImg = id => {
  const k = String(id).toLowerCase();
  for (const f of imgAlias[id] || imgAlias[k] || []) { const a = imgIdOf(f).toLowerCase(), hit = imgLib.find(i => imgIdOf(i.name).toLowerCase() === a); if (hit) return hit; }
  return findImgByName(k);
};
const findImgByName = k => { const m = imgLib.filter(i => imgIdOf(i.name).toLowerCase() === k); return m.find(i => !/__[a-z0-9]+\.[a-z]+$/i.test(i.name)) || m[0]; };   // prefer the plain file over a *__bmtexp variant
// shader textures are named by the page's resource id ("noise"), the captured file may carry a prefix (common_noise)
function findImgFuzzy(id) {
  const k = String(id).toLowerCase(), nm = i => imgIdOf(i.name).toLowerCase();
  return findImg(id) || imgLib.find(i => nm(i) === k) || imgLib.find(i => nm(i).endsWith('_' + k)) || null;
}

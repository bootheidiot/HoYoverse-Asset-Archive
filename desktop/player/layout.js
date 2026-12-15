// Rebuild a page's own scene layout from its scripts: scene graph (sceneList), plane sizes (geometry table) and animated
// position offsets (timelines). Then project it to 2D with the page's perspective camera.
const GEO_RE = /([0-9a-f]{32})(?:\\?["'])?:\{type:1,attributes:\{position:\{itemSize:3,type:1,array:\[([-\d.eE+,]+)\]\}(?:,normal:\{itemSize:3,type:1,array:\[[-\d.eE+,]*\]\})?(?:,uv:\{itemSize:2,type:1,array:\[([-\d.eE+,]+)\]\})?\}(?:,index:\[([\d,]*)\])?/g;
// A plane geometry: bounding size, bounding-box centre (planes are often NOT centred on the node origin) and, for a textured quad,
// its four corners keyed by uv so the plane can be rebuilt exactly (including any depth variation across it).
function geoInfo(pos, uv, idx) {
  const a = typeof pos === 'string' ? pos.split(',').map(Number) : pos, n = Math.floor(a.length / 3); let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
  for (let i = 0; i < n; i++) { x0 = Math.min(x0, a[i * 3]); x1 = Math.max(x1, a[i * 3]); y0 = Math.min(y0, a[i * 3 + 1]); y1 = Math.max(y1, a[i * 3 + 1]); }
  if (!(x1 > x0 && y1 > y0)) return null;
  const g = { w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
  const t = uv ? (typeof uv === 'string' ? uv.split(',').map(Number) : uv) : null, ix = idx ? (typeof idx === 'string' ? idx.split(',').filter(s => s !== '').map(Number) : idx) : null;
  if (t && (n <= 4 || (ix && ix.length === 6 && n <= 6))) {   // a single textured quad (also when stored as 6 vertices / 2 triangles): corners keyed by uv
    const corners = {};
    for (let i = 0; i < n && i * 2 + 1 < t.length; i++) corners[Math.round(t[i * 2]) + '_' + Math.round(t[i * 2 + 1])] = [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];
    if (corners['0_0'] && corners['1_0'] && corners['0_1'] && corners['1_1']) g.quad = { p00: corners['0_0'], p10: corners['1_0'], p01: corners['0_1'], p11: corners['1_1'] };
  } else if (t && ix && ix.length >= 6 && n <= 4000 && t.length >= n * 2) {   // anything bigger (e.g. a nine-patch that stretches its edges) is drawn from its real triangles
    g.mesh = { p: a.slice(0, n * 3), t: t.slice(0, n * 2), i: ix };
  }
  if (ix && ix.length >= 3 && n <= 4000) g.tri = { p: a.slice(0, n * 3), i: ix };   // the plane's real triangles: a mask container clips what it shows to this shape
  return g;
}
// A clip often slides in, settles, then slides out again, so its LAST frame can be the exit pose. The resting pose is where the motion is slowest.
function restFrame(segs) { const r = restInfo(segs); return r ? r.v : null; }
// Same, with WHEN the rest falls (clip frame) and whether it was found by the confident rule 1, so tracks of one clip can agree on a single moment.
const segTime = (sg, i, n) => (sg.start || 0) + ((sg.end || 0) - (sg.start || 0)) * (n > 1 ? i / (n - 1) : 1);
function restInfo(segs) {
  const sp = (a, b) => { let d = 0; for (let k = 0; k < a.length; k++) d += (a[k] - b[k]) ** 2; return Math.sqrt(d); };
  // 1) an "enter" clip eases in AND out, so the slowest frame can be its first one. Prefer the END of the first segment that moves and then comes to rest
  //    (its final speed is a tiny fraction of its peak); anything after it (a slide-out) is the exit and is ignored.
  for (const sg of segs) {
    const fr = (sg.frames || []).filter(Array.isArray); if (fr.length < 3) continue;
    let pk = 0; for (let i = 1; i < fr.length; i++) pk = Math.max(pk, sp(fr[i], fr[i - 1]));
    if (pk > 1e-6 && sp(fr[fr.length - 1], fr[fr.length - 2]) <= pk * 0.05) return { v: fr[fr.length - 1], t: sg.end || 0, sure: true };
  }
  // 2) otherwise: the slowest frame of the whole track
  const f = [], ft = []; for (const s of segs) { const fr = (s.frames || []).filter(Array.isArray); fr.forEach((v, i) => { f.push(v); ft.push(segTime(s, i, fr.length)); }); }
  if (f.length < 3) return f.length ? { v: f[f.length - 1], t: ft[ft.length - 1], sure: false } : null;
  let best = f.length - 1, bs = Infinity;
  for (let i = 1; i < f.length; i++) { const d = sp(f[i], f[i - 1]); if (d <= bs) { bs = d; best = i; } }   // ties -> the later frame
  return { v: f[best], t: ft[best], sure: false };
}
// A track's value at clip frame t (frames are evenly spaced samples over each segment; between them, linear; before/after the track, its first/last value).
function trackAt(segs, t) {
  let prev = null;
  for (const s of segs) {
    const fr = (s.frames || []).filter(Array.isArray); if (!fr.length) continue;
    const a = s.start || 0, b = s.end || 0;
    if (t < a) return prev || fr[0];
    if (t <= b) { if (fr.length === 1 || b <= a) return fr[fr.length - 1]; const x = (t - a) / (b - a) * (fr.length - 1), i = Math.min(fr.length - 2, Math.floor(x)), u = x - i; return fr[i].map((v, k) => v + (fr[i + 1][k] - v) * u); }
    prev = fr[fr.length - 1];
  }
  return prev;
}
// Which timeline drives this scene: the one named like the scene ("scene_ending" -> "ending"), else the one touching most of its nodes.
function pickTimeline(scene, anim) {
  if (!anim) return {}; if (!anim['*']) return anim;   // older stored layouts had one flat map
  const names = new Set(); (function w(ns) { for (const n of ns || []) { names.add(n.name); w(n.children); } })(scene.children);
  const touches = m => Object.keys(m).filter(k => names.has(k)).length, pref = String(scene.id).replace(/^scene_/, '');
  if (anim[pref] && touches(anim[pref])) return anim[pref];
  // "scene_main" with clips main_in / main_out: its own clips beat ones that merely share a node name ("root") with it. The entering clip first: it ends in the scene's resting pose.
  const own = Object.keys(anim).filter(k => k !== '*' && k.toLowerCase().startsWith(pref.toLowerCase() + '_') && touches(anim[k])).sort((a, b) => a.length - b.length);
  if (own.length) return anim[own.find(k => /_(in|enter|show|open|start)$/i.test(k)) || own[0]];
  let best = null, bs = 0; for (const [tl, m] of Object.entries(anim)) { if (tl === '*') continue; const s = touches(m); if (s > bs) { bs = s; best = tl; } }
  return best ? anim[best] : anim['*'];
}
function scanLayoutText(t, out, ids) {
  for (const m of t.matchAll(/["']?sceneList["']?\s*:\s*\[/g)) {
    const r = parseJs(t, m.index + m[0].length - 1);
    if (r && Array.isArray(r[0])) for (const sc of r[0]) if (sc && sc.id && !ids.has(sc.id)) { ids.add(sc.id); out.scenes.push(sc); }
  }
  for (const m of t.matchAll(GEO_RE)) { const g = geoInfo(m[2], m[3], m[4]); if (g) out.geo[m[1]] = g; }   // plane sizes, centres and corners
  for (const m of t.matchAll(/["']?geometries["']?\s*:\s*\{(?!\})/g)) {   // JSON-style geometry table
    const r = parseJs(t, m.index + m[0].length - 1); if (!r || typeof r[0] !== 'object') continue;
    for (const [id, g] of Object.entries(r[0])) { const at = g && g.attributes, pos = at && at.position && at.position.array; if (pos) { const gi = geoInfo(pos, at.uv && at.uv.array, g.index); if (gi) out.geo[id] = gi; } }
  }
  // timelines: top-level headers look like  "ending":{"type":1,"start":0,"name":"ending" ; a clip belongs to the nearest preceding one
  const heads = [];
    for (const m of t.matchAll(/\{\s*["']?type["']?\s*:\s*1\s*,\s*["']?start["']?\s*:\s*0\s*,\s*["']?name["']?\s*:\s*["']([^"']+)["']/g)) {
      // the timeline's key sits just before its "{": quoted or bare (minified). Only a short window is searched, so cost stays linear in the file size.
      const k = /(?:["']([^"']{1,200})["']|([^\s:{},"'\[\]]{1,200}))\s*:\s*$/.exec(t.slice(Math.max(0, m.index - 260), m.index));
      if (k && (k[1] || k[2]) === m[1]) heads.push({ i: m.index - (k[0].length), name: m[1] });
    }
  const tlAt = i => { let r = '*'; for (const hd of heads) { if (hd.i <= i) r = hd.name; else break; } return r; }, tracks = [];
  for (const m of t.matchAll(/["']?name["']?\s*:\s*"([^"]+)\.(position|scale|quaternion)"\s*,\s*["']?loop["']?\s*:\s*[^,]+,\s*["']?valueType["']?\s*:\s*"(?:v3|q)"\s*,\s*["']?data["']?\s*:\s*\[/g)) {   // e.g. room.position keyframes
    const r = parseJs(t, m.index + m[0].length - 1); if (!r || !Array.isArray(r[0]) || !r[0].length) continue;
    const segs = r[0], first = segs[0].frames && segs[0].frames[0], lf = segs[segs.length - 1].frames, last = lf && lf[lf.length - 1], ri = restInfo(segs);
    if (!(first && last)) continue; const v = { first, last, rest: (ri && ri.v) || last }, tl0 = tlAt(m.index);
    tracks.push({ tl: tl0, node: m[1], segs, ri, v });
    for (const tl of [tl0, '*']) { out.anim[tl] = out.anim[tl] || {}; (out.anim[tl][m[1]] = out.anim[tl][m[1]] || {})[m[2]] = v; }
  }
  // One clip, one resting moment. A move that eases out (position) is found confidently; a track of the same clip that does not ease out (a rotation that
  // runs linearly into its end pose) would otherwise rest at its slowest frame (often the very start) and mix two different poses. So a track without a
  // confident rest takes its value at the moment the confident tracks rest: the same node's first, else the clip's latest.
  const sure = new Map(); for (const x of tracks) if (x.ri && x.ri.sure) for (const k of [x.tl + '|' + x.node, x.tl]) sure.set(k, Math.max(sure.has(k) ? sure.get(k) : -Infinity, x.ri.t));
  for (const x of tracks) {
    if (!x.ri || x.ri.sure) continue; const t = sure.has(x.tl + '|' + x.node) ? sure.get(x.tl + '|' + x.node) : sure.get(x.tl); if (t == null) continue;
    const v = trackAt(x.segs, t); if (v) x.v.rest = v;
  }
}

// ---------------------------------------------------------------- "puzzle" pages (act.hoyoverse.com/puzzle/...)
// These pages are not a 3D scene graph. They are a Vue page builder: a tree of absolutely-positioned components (1rem = 100px of the design canvas), where each
// "@puzzle/spine-player" is its own transparent canvas (an orthographic camera centred on the component's box, so a spine's posX/posY/scale are plain pixels from the
// box centre, y up). One shared state (e.g. the selected character) switches which slide of every multi-state container and which spine of every player is shown.
// We turn each (page that contains spine players) x (state) into a synthetic scene in the same node format as a real scene graph, so the normal import path applies.
function puzzleUnit(v, parent) {
  if (typeof v === 'number') return v; if (typeof v !== 'string') return null; const m = /^\s*(-?[\d.]+)\s*(rem|px|%)?\s*$/.exec(v); if (!m) return null;
  const n = parseFloat(m[1]); return m[2] === 'rem' ? n * 100 : m[2] === '%' ? n * parent / 100 : n;
}
const puzzleRes = u => { const f = String(u || '').split(/[?#]/)[0].split('/').pop() || ''; const m = /^([0-9a-f]{32})_\d+/i.exec(f); return m ? m[1].toLowerCase() : f.replace(/\.[^.]+$/, ''); };
function puzzleScenes(cfg, out, ids) {
  for (const dev of ['pc', 'h5']) {
    const P = cfg && cfg[dev]; if (!P || !Array.isArray(P.nodes)) continue;
    const body = P.body || {}, DW = body.width || (dev === 'pc' ? 2500 : 750), DH = body.height || 1080;
    const viewW = dev === 'pc' && body.minRatio ? Math.round(DH * body.minRatio) : DW;
    const isPlayer = n => n && n.name === '@puzzle/spine-player', kids = n => (n && n.children) || [];
    const find = (ns, f, o = []) => { for (const n of ns || []) { if (f(n)) o.push(n); find(n.children, f, o); } return o; };
    const owner = n => n && n.otherOptions && n.otherOptions.customState && (n.otherOptions.customState.initSpineIdx || n.otherOptions.customState.initialSlide) || null;
    for (const page of P.nodes) {
      const players = find([page], isPlayer).filter(p => ((p.options || {}).spineList || []).some(s => s && s.manifest)); if (!players.length) continue;
      const drivers = new Set(players.map(p => owner(p)).filter(Boolean).map(o => o.id));   // the component whose state picks the character
      const driven = n => { const o = owner(n); return !!(o && drivers.has(o.id)); };
      let states = 1; for (const p of players) if (driven(p)) states = Math.max(states, ((p.options || {}).spineList || []).length);
      for (const c of find([page], n => n.name === '@puzzle/stateful-container' && driven(n))) states = Math.max(states, kids(c).length);
      for (let st = 1; st <= states; st++) {
        let seq = 0; const nodes = [], names = new Set();
        const walk = (n, par) => {
          if (!n || n.enabled === false) return;
          if (kids(n).some(c => c && c.name === '@puzzle/button')) return;   // a button + its icon: interactive UI
          const b = n.boxStyle || {}, w = puzzleUnit(b.width, par.w), h = puzzleUnit(b.height, par.h), W = w == null ? par.w : w, H = h == null ? par.h : h;
          const l = puzzleUnit(b.left, par.w), r = puzzleUnit(b.right, par.w), t = puzzleUnit(b.top, par.h), bt = puzzleUnit(b.bottom, par.h);
          const abs = b.position === 'absolute' || b.position === 'fixed';
          if (par.auto && ((l == null && r != null) || (t == null && bt != null))) return;   // anchored to the far edge of a shrink-wrapped parent: size unknown
          const x = l != null ? l : abs && r != null ? par.w - r - W : 0, y = t != null ? t : abs && bt != null ? par.h - bt - H : 0;
          const R = { x: par.x + x, y: par.y + y, w: W, h: H, auto: w == null || h == null };   // top-left origin, y down, in design px
          const cx = R.x + R.w / 2 - DW / 2, cy = -(R.y + R.h / 2 - DH / 2);   // scene space: centre origin, y up
          if (n.name === '@puzzle/image') {
            const src = n.options && n.options.src; if (!src || /\.(gif|mp4|webm|svg)(\?|$)/i.test(src)) return;
            const op = parseFloat(b.opacity); const uni = [{ key: 'diffuse', type: 't', value: puzzleRes(src) }]; if (Number.isFinite(op) && op < 1) uni.push({ key: 'alpha', type: 'f', value: op });
            nodes.push({ type: 1, name: n.alias || n.label || 'image', uuid: n.id, renderOrder: seq++, position: [cx, cy, 0], scale: [1, 1, 1], geometry: { type: 2, config: { width: R.w, height: R.h } }, material: [{ id: 'BASIC', uniforms: uni }] });
          } else if (isPlayer(n)) {
            const lst = (n.options || {}).spineList || [];
            const idx = driven(n) ? st - 1 : Math.max(0, ((n.options || {}).initSpineIdx || 1) - 1), sp = lst[idx];   // slides / spine indices are 1-based
            if (sp && sp.manifest) {
              const nm = sp.manifest.name || sp.spineName; names.add(nm);
              nodes.push({ type: 3, name: nm, uuid: n.id, renderOrder: seq++, position: [cx + (sp.posX || 0), cy + (sp.posY || 0), 0], scale: [sp.scale || 1, sp.scale || 1, 1], spine: { id: nm, defaultAnimation: sp.animation || null } });
            }
            return;
          } else if (/button|text|video|nap-landing|fab-/.test(n.name)) return;   // interactive / text widgets can't be reproduced as layers
          let ch = kids(n);
          if (n.name === '@puzzle/stateful-container') { const k = driven(n) ? st : Math.max(1, (n.options || {}).initialSlide || 1); ch = ch[Math.min(ch.length, k) - 1] ? [ch[Math.min(ch.length, k) - 1]] : []; }
          const z = c => { const v = c.boxStyle && c.boxStyle.zIndex; return Number.isFinite(+v) ? +v : 0; };
          for (const c of ch.map((c, i) => [c, i]).sort((a, b2) => z(a[0]) - z(b2[0]) || a[1] - b2[1]).map(a => a[0])) walk(c, R);
        };
        walk(page, { x: 0, y: 0, w: DW, h: DH });
        if (!names.size) continue;
        const id = `puzzle ${dev} · ${page.alias || page.label || page.id}${states > 1 ? ' · state ' + st : ''}${names.size ? ' (' + [...names].map(n => n.replace(/^UISpine_?/, '')).join(' + ') + ')' : ''}`;
        if (ids.has(id)) continue; ids.add(id);
        out.scenes.push({ id, sceneConfig: { uiWidth: viewW, uiHeight: DH }, children: nodes });
      }
    }
  }
}
// Localization tables (i18n / mi18n JSON: {"main_slogan": "https://cdn/.../c72d…_149….png", "title": "Join now", ...}) often swap a scene's image for the
// visitor's language by the same id: the page loads the table's URL instead of the bundled default. Recorded as id -> [file names]; Studio prefers a
// captured file named there over the bundled image. Only keys whose value is an image URL count; nested tables (one level) are walked too.
function locImageTable(o, out, depth = 0) {
  if (!o || typeof o !== 'object' || Array.isArray(o) || depth > 1) return;
  const hits = []; for (const [k, v] of Object.entries(o)) {
    if (typeof v === 'string') { const m = /^(?:https?:)?\/\/[^\s"']+?\/([^/?#\s]+\.(?:png|jpe?g|webp|gif|avif))(?:[?#][^\s]*)?$/i.exec(v.trim()); if (m && !/^https?:|\//.test(k)) hits.push([k, decodeURIComponent(m[1])]); }
    else if (v && typeof v === 'object') locImageTable(v, out, depth + 1);
  }
  if (hits.length < 2) return;   // one stray URL is not a table of localized images
  const t = out.locImgs = out.locImgs || {}; for (const [k, f] of hits) (t[k] = t[k] || []).includes(f) || t[k].push(f);
}
async function findLayouts(files) {
  const out = { scenes: [], geo: {}, anim: {}, fxt: {}, fxPlay: {}, fxMat: {}, fxCues: {} }, ids = new Set(), fxs = (typeof fxState === 'function' ? fxState() : null);
  for (const f of files) {
    const p = (f.path || '').split(/[?#]/)[0]; if (!/\.(js|mjs|json|html?|download)$/i.test(p) || f.blob.size > 60e6) continue;
    const t = await txt(f.blob); try { if (fxs) fxScanText(t, fxs, out); } catch (e) { console.warn('shader scan failed for', p, e); }   // uniform tracks, material presets and GLSL (any script, not only the layout one)
    if (t.includes('@puzzle/spine-player')) for (const m of t.matchAll(/\{\s*baseInfo\s*:/g)) { const r = parseJs(t, m.index); if (r && r[0] && (r[0].pc || r[0].h5)) { try { puzzleScenes(r[0], out, ids); } catch (e) { console.warn('puzzle layout failed', e); } break; } }
    if (/\.json$/i.test(p) && t.length < 5e6) try { locImageTable(JSON.parse(t), out); } catch {}
    if (!t.includes('sceneList') && !t.includes('itemSize')) continue;
    const n0 = out.scenes.length; scanLayoutText(t, out, ids);
    // the layout JSON is sometimes embedded as an escaped string literal ("{\"sceneList\":[...") — unescape that string and scan it
    if (out.scenes.length === n0 && /\\"sceneList\\"/.test(t)) {
      const seen = new Set();
      for (const m of t.matchAll(/\\"sceneList\\"\s*:\s*\[/g)) {
        let s = m.index; while (s > 0 && !(t[s] === '"' && t[s - 1] !== '\\')) s--;   // opening quote of the enclosing string
        if (seen.has(s)) continue; seen.add(s); const e = litEnd(t, s + 1, '"'); if (e > 0) scanLayoutText(unesc(t.slice(s + 1, e)), out, ids);
      }
    }
  }
  try { if (fxs) fxFinish(fxs, out); } catch (e) { console.warn('shader pairing failed', e); }
  try { if (fxs && typeof partFinish === 'function') partFinish(fxs, out); } catch (e) { console.warn('particle pairing failed', e); }
  return out;
}
// 4x4 matrices (column-major, like three.js) so rotated groups/planes keep their real 3D pose
function m4mul(a, b) { const o = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; }
function m4trs(p, e, s) {   // translation * Euler(XYZ, radians) * scale
  const a = Math.cos(e[0]), b = Math.sin(e[0]), c = Math.cos(e[1]), d = Math.sin(e[1]), E = Math.cos(e[2]), f = Math.sin(e[2]), ae = a * E, af = a * f, be = b * E, bf = b * f;
  const m = [c * E, af + be * d, bf - ae * d, 0, -c * f, ae - bf * d, be + af * d, 0, d, -b * c, a * c, 0, p[0], p[1], p[2], 1];
  for (let i = 0; i < 3; i++) m[i] *= s[0]; for (let i = 4; i < 7; i++) m[i] *= s[1]; for (let i = 8; i < 11; i++) m[i] *= s[2]; return m;
}
function m4trsQ(p, q, s) {   // translation * quaternion(x,y,z,w) * scale
  const [x, y, z, w] = q, x2 = x + x, y2 = y + y, z2 = z + z, xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = w * x2, wy = w * y2, wz = w * z2;
  return [(1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0, (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0, (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0, p[0], p[1], p[2], 1];
}
const M4_ID = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
// Flatten one scene into back-to-front items with world position/scale (+ the full matrix for tilted planes) and the camera's px-per-unit.
// rest: 'last' = the page's resting state after its intro animation, 'first' = initial frame, 'none' = ignore animation.
// Fade tracks (material.uniforms.opacity|alpha.value) of the timeline that animates this scene, evaluated at the chosen pose. A container that is faded in by the page's
// intro (e.g. a cache layer saved with opacity 0 and animated 0 -> 1) is otherwise read at its saved value and the whole scene comes out invisible.
function fxRestValues(scene, fxt, rest) {
  if (!fxt || rest === 'none' || rest === 'first') return null;   // frame 0 is the saved state
  const names = new Set(); (function w(ns) { for (const n of ns || []) { names.add(n.name); w(n.children); } })(scene.children);
  const isFade = p => /^material\.uniforms\.(opacity|alpha)\.value$/.test(p);
  let best = null, bs = 0;
  for (const [tl, tr] of Object.entries(fxt)) { let c = 0; for (const [nm, props] of Object.entries(tr || {})) if (names.has(nm) && Object.keys(props).some(isFade)) c++; if (c > bs) { bs = c; best = tl; } }
  if (!best) return null; const out = {};
  for (const [nm, props] of Object.entries(fxt[best])) {
    if (!names.has(nm)) continue;
    for (const [p, t] of Object.entries(props)) {
      if (!isFade(p) || !t || !Array.isArray(t.segs) || !t.segs.length || !t.segs.every(sg => (sg.frames || []).length && sg.frames.every(v => typeof v === 'number'))) continue;
      const f0 = t.segs[0].frames[0], sg = t.segs[t.segs.length - 1], v = sg.frames[sg.frames.length - 1];
      if (!(v > f0)) continue;   // only a net fade-IN counts: fade-outs / pulses are the page leaving the scene, not its resting look
      (out[nm] = out[nm] || {})[/opacity/.test(p) ? 'opacity' : 'alpha'] = v;
    }
  }
  return out;
}
// The page's idle-motion modifiers, normalised for timeline.js (wigOffsets). Parameters keep the page's own names and defaults.
function wigOf(n) {
  const m = (n.modifier || []).find(x => x && (x.id === 'wiggle_roty_posxz' || x.id === 'wiggle_global_time')); if (!m) return null;
  const d = m.data || {}, g = m.id === 'wiggle_global_time', v3 = (x, f) => Array.isArray(x) && x.length >= 3 ? x.slice(0, 3) : f, num = (x, f) => Number.isFinite(x) ? x : f, al = (a, b, f) => d[a] !== undefined ? d[a] : d[b] != null ? d[b] : f;
  return { g: g ? 1 : 0, seed: g ? (Number(d.seed) >>> 0) : 0,
    mv: { on: g ? d.moveEnabled !== false : true, s: v3(d.moveSpeed, [1, 1, 1]), a: v3(d.moveAmp, [10, 10, 0]), d: v3(d.moveDelay, [0, 0, 0]), o: num(d.moveOctaves, 1) },
    rt: { on: g ? d.rotEnabled !== false : true, s: v3(d.rotSpeed, [1, 1, 1]), a: v3(d.rotAmp, [0, 0, 0]), d: v3(d.rotDelay, [0, 0, 0]), o: num(d.rotOctaves, 1) },
    sp: v3(d.spinSpeed, [0, 0, 0]),
    sc: { on: g ? al('scaleOn', 'scaleEnabled', true) !== false : true, s: v3(d.scaleSpeed, [1, 1, 1]), a: v3(d.scaleAmp, [.1, .1, 0]), d: v3(d.scaleDelay, [0, 0, 0]), o: num(al('scaleOct', 'scaleOctaves', 1), 1) },
    op: { on: g ? al('alphaOn', 'opacityEnabled', true) !== false : true, s: num(al('alphaSpeed', 'opacitySpeed', 1), 1), a: num(al('alphaAmp', 'opacityAmp', 0), 0), c: num(al('alphaMid', 'opacityCenter', 0), 0), d: num(al('alphaDelay', 'opacityDelay', 0), 0), o: num(al('alphaOct', 'opacityOctaves', 1), 1) } };
}
// A timeline's own hold point: the first "stop" cue (the page plays up to it and waits there, e.g. while it loads). Read from the page's data, never guessed.
function tlStopFrame(cues, tl) {
  const f = ((cues && cues[tl]) || []).filter(c => /^\s*stop\b/i.test(c.method || '') && Number.isFinite(c.frame)).map(c => c.frame);
  return f.length ? Math.min(...f) : null;
}
// The timeline that governs a scene (the one animating most of its nodes) - only when that timeline has a stop cue.
function cueTimeline(scene, fxt, cues) {
  if (!fxt || !cues) return null; const names = new Set(); (function w(ns) { for (const n of ns || []) { names.add(n.name); w(n.children); } })(scene.children);
  let best = null, bs = 0; for (const [tl, tr] of Object.entries(fxt)) { if (tl === '*') continue; let c = 0; for (const nm of Object.keys(tr || {})) if (names.has(nm)) c++; if (c > bs) { bs = c; best = tl; } }
  return best && tlStopFrame(cues, best) != null ? best : null;
}
// Every transform / visibility / fade track of one timeline evaluated at a single frame.
function fxCueValues(scene, fxt, tl, f) {
  const names = new Set(); (function w(ns) { for (const n of ns || []) { names.add(n.name); w(n.children); } })(scene.children);
  const out = { pos: {}, scl: {}, quat: {}, opacity: {}, visible: {} };
  for (const [nm, props] of Object.entries((fxt && fxt[tl]) || {})) {
    if (!names.has(nm)) continue;
    for (const [p, t] of Object.entries(props)) {
      if (!t || !Array.isArray(t.segs) || !t.segs.length) continue; const v = fxEvalTrack(t, f - (t.offset || 0)); if (v == null) continue;
      if (p === 'visible') { if (typeof v === 'boolean') out.visible[nm] = v; continue; }
      if (p === 'position' && Array.isArray(v) && v.length === 3) { out.pos[nm] = v; continue; }
      if (p === 'scale' && Array.isArray(v) && v.length === 3) { out.scl[nm] = v; continue; }
      if (p === 'quaternion' && Array.isArray(v) && v.length === 4) { out.quat[nm] = v; continue; }
      const m = /^material\.uniforms\.(opacity|alpha)\.value$/.exec(p); if (m && typeof v === 'number') (out.opacity[nm] = out.opacity[nm] || {})[m[1]] = v;
    }
  }
  return out;
}
// The state a page timeline leaves a scene in: every fade, visibility and spine-animation track of that timeline evaluated at its end (e.g. "main_b" = the brightened wallpaper).
function fxStateValues(scene, fxt, fxs, tl, cues) {
  const names = new Set(); (function w(ns) { for (const n of ns || []) { names.add(n.name); w(n.children); } })(scene.children);
  const out = { opacity: {}, visible: {}, spine: {}, spineTracks: {} }, lastClip = cl => cl.reduce((a, b) => (b.end >= a.end ? b : a));
  const hold = tlStopFrame(cues, tl);   // a timeline that holds at a stop cue is "in its state" there, not at its very end
  if (hold != null) { const cv = fxCueValues(scene, fxt, tl, hold); out.opacity = cv.opacity; out.visible = cv.visible; }
  else for (const [nm, props] of Object.entries((fxt && fxt[tl]) || {})) {
    if (!names.has(nm)) continue;
    for (const [p, t] of Object.entries(props)) {
      if (!t || !Array.isArray(t.segs) || !t.segs.length) continue; const sg = t.segs[t.segs.length - 1], v = sg.frames && sg.frames[sg.frames.length - 1];
      if (p === 'visible') { if (typeof v === 'boolean') out.visible[nm] = v; continue; }
      const m = /^material\.uniforms\.(opacity|alpha)\.value$/.exec(p); if (m && typeof v === 'number') (out.opacity[nm] = out.opacity[nm] || {})[m[1]] = v;
    }
  }
  for (const [nm, tr] of Object.entries((fxs && fxs[tl]) || {})) {
    if (!names.has(nm)) continue;
    if (tr.clips && tr.clips.length) out.spine[nm] = lastClip(tr.clips).animation;   // track 0: what the body ends up playing
    // tracks 1+ (blinks, expressions ...) layered on top: the timeline's last clip on each
    const extra = Object.entries(tr.layers || {}).filter(([, t]) => t && t.clips && t.clips.length).map(([k, t]) => { const c = lastClip(t.clips); return { track: Number(k), animation: c.animation, loop: c.loop !== false }; });
    if (extra.length) out.spineTracks[nm] = extra;
  }
  return out;
}
// Timelines that leave a scene in a different state (another spine animation playing, something shown) - offered as the "Page state" menu, named exactly as the page names them.
// A timeline belongs to the scene whose nodes it animates most, so scenes that merely reuse a node name (root, cut, ...) don't list each other's timelines.
function fxStateChoices(scenes, fxt, fxs, anim, all, cues) {
  const nameSet = sc => { const o = new Set(); (function w(ns) { for (const n of ns || []) { o.add(n.name); w(n.children); } })(sc.children); return o; };
  const pool = all && all.length ? all : scenes, sets = new Map(pool.map(sc => [sc, nameSet(sc)]));
  const keysOf = tl => new Set([...Object.keys((fxt && fxt[tl]) || {}), ...Object.keys((fxs && fxs[tl]) || {}), ...Object.keys((anim && anim[tl]) || {})]);
  const score = (tl, sc) => { let c = 0; for (const k of keysOf(tl)) if (sets.get(sc).has(k)) c++; return c; };
  const tls = new Set([...Object.keys(fxt || {}), ...Object.keys(fxs || {})]); tls.delete('*'); const res = [];
  for (const tl of tls) {
    const best = Math.max(0, ...pool.map(sc => score(tl, sc))); if (!best) continue;
    const mine = scenes.filter(sc => score(tl, sc) === best);
    // a timeline with a hold point (stop cue), or one that moves the scene's nodes, is a state of its own even if it ends by hiding everything
    const drives = t => Object.values((fxt && fxt[t]) || {}).some(pr => Object.keys(pr || {}).some(k => /^trackTime_/.test(k) && (fxt[k.slice(10)] || (fxs && fxs[k.slice(10)]))));   // plays another timeline (main drives main_in)
    const moves = sc => Object.entries((fxt && fxt[tl]) || {}).some(([nm, pr]) => sets.get(sc).has(nm) && ['position', 'scale', 'quaternion'].some(k => pr[k]));
    if (mine.some(sc => { const v = fxStateValues(sc, fxt, fxs, tl, cues); return Object.keys(v.spine).length || Object.keys(v.spineTracks).length || Object.values(v.visible).some(Boolean) || tlStopFrame(cues, tl) != null || moves(sc) || drives(tl); })) res.push({ timeline: tl, label: tl });
  }
  return res;
}
function layoutItems(scene, geo, animAll, rest, fxt, st, cues) {
  const stv = st && st.timeline ? fxStateValues(scene, fxt, st.fxs, st.timeline, cues) : null;
  // Resting pose from the page's own hold point: when the governing timeline has a stop cue, every track is read at that one frame
  const cueTl = rest === 'none' || rest === 'first' ? null : st && st.timeline ? (tlStopFrame(cues, st.timeline) != null ? st.timeline : null) : cueTimeline(scene, fxt, cues),
    cv = cueTl ? fxCueValues(scene, fxt, cueTl, tlStopFrame(cues, cueTl)) : null;
  const anim = (stv && animAll && animAll[st.timeline] && Object.keys(animAll[st.timeline]).some(k => k !== '*')) ? animAll[st.timeline] : pickTimeline(scene, animAll), rk = rest === 'last' ? 'rest' : rest, fxv = cv ? cv.opacity : stv ? stv.opacity : fxRestValues(scene, fxt, rest), vis = cv || stv;
  const cam = (scene.camera && scene.camera[0]) || {}, cc = cam.camera || {}, camZ = (cam.position || [0, 0, 1920])[2], persp = cc.type === 1 && cc.fov > 0, tanH = persp ? Math.tan(cc.fov * Math.PI / 360) : 1;
  const uiH = (scene.sceneConfig && scene.sceneConfig.uiHeight) || 1080, camP = cam.position || [0, 0, 1920], orthoK = (!persp && cc.top != null && cc.bottom != null && Math.abs(cc.top - cc.bottom) > 10) ? uiH / (cc.top - cc.bottom) : 1;
  const kAt = z => persp ? (uiH / 2) / (Math.max(1, camZ - z) * tanH) : orthoK, items = [], camInfo = { persp, camZ, tanH, uiH, camX: camP[0] || 0, camY: camP[1] || 0, orthoK }; let seq = 0;
  // Material effects are accumulated down the scene graph. Some HoYoverse
  // scene nodes act as effect/cache containers: their alpha and blend context
  // must remain in force for descendant renderables when the graph is flattened.
  // Opacity is multiplicative; the nearest explicitly declared blend mode wins.
  // A maskContainer with a `target` does not mask its children: the page lifts the target node out of the scene, draws it offscreen and shows it only where this
  // plane's own mesh covers the screen. Found here first because the target can sit anywhere in the tree (before or after the plane).
  // Where the page's own timeline for this scene (named like it: scene_main -> main) leaves each wiggle parameter, for the resting import.
  const wigRest = {};
  if (rest !== 'none') { const src = fxt && fxt[String(scene.id).replace(/^scene_/, '')]; if (src) for (const [nm, props] of Object.entries(src)) { const tr = {}; for (const [p, t] of Object.entries(props || {})) if (/^wiggle[A-Z]/.test(p)) tr[p] = t; if (Object.keys(tr).length) wigRest[nm] = { tracks: { [nm]: tr } }; } }
  const uuids = new Set(), maskTargets = new Map(), maskByNode = new Map();
  (function pre(ns) { for (const n of ns || []) { if (n.uuid) uuids.add(n.uuid); pre(n.children); } })(scene.children);
  (function pre(ns) {
    for (const n of ns || []) {
      const mm = (n.modifier || []).find(m => m.id === 'maskContainer'), mt = (n.material || [])[0] || {}, tg = mm && mm.data && mm.data.target;
      if (mm && typeof tg === 'string' && tg && uuids.has(tg) && tg !== n.uuid && /^MASK_/.test(mt.id || '') && !maskTargets.has(tg)) {
        const g = n.geometry || {}, sz = g.type === 1 ? geo[g.id] : g.type === 2 && g.config ? { w: g.config.width, h: g.config.height, cx: 0, cy: 0 } : null;
        let clip = null;
        if (sz && sz.tri) clip = { p: sz.tri.p, i: sz.tri.i };
        else if (sz && sz.quad) clip = { p: [...sz.quad.p00, ...sz.quad.p10, ...sz.quad.p01, ...sz.quad.p11], i: [0, 1, 3, 0, 3, 2] };
        else if (sz && sz.w) { const x0 = (sz.cx || 0) - sz.w / 2, x1 = (sz.cx || 0) + sz.w / 2, y0 = (sz.cy || 0) - sz.h / 2, y1 = (sz.cy || 0) + sz.h / 2; clip = { p: [x0, y0, 0, x1, y0, 0, x0, y1, 0, x1, y1, 0], i: [0, 1, 3, 0, 3, 2] }; }
        if (clip) { const md = { id: `${scene.id}:mask:${n.uuid || n.name}`, name: n.name || '', material: { id: mt.id, uniforms: mt.uniforms || [], defines: mt.defines || {} }, geometry: null, rect: null, target: true, clip, chain: null, hid: false }; maskTargets.set(tg, md); maskByNode.set(n, md); }
      }
      pre(n.children);
    }
  })(scene.children);
  const fxOf = (n, inherited = {}) => {
    const tmd = maskTargets.get(n.uuid);
    if (tmd) inherited = { op: 1, cache: [], innerGroupOrder: 0 };   // lifted out of its parents: their opacity, blend, cache and mask context no longer apply
    const mat = (n.material || [])[0] || {}, uf = {}, ut = {}; for (const u of mat.uniforms || []) { uf[u.key] = u.value; ut[u.key] = u.type; }
    if (fxv && fxv[n.name]) for (const [k, v] of Object.entries(fxv[n.name])) if (k in uf || mat.id) { uf[k] = v; ut[k] = ut[k] || 'f'; }   // the page's fade-in/out at the chosen pose
    const ownAlpha = typeof uf.alpha === 'number' ? uf.alpha : typeof uf.opacity === 'number' ? uf.opacity : null;
    const mods = n.modifier || [], cacheMod = mods.find(m => /^cacheContainer(?:_pro)?$/.test(m.id || ''));
    const isCache = (mat.id || '').startsWith('CACHE_') || !!cacheMod;
    const fx = { op: inherited.op == null ? 1 : inherited.op, cache: [...(inherited.cache || [])], cacheOrder: inherited.cacheOrder,
      cacheGroup: inherited.cacheGroup, cacheOpacity: inherited.cacheOpacity, cacheBlend: inherited.cacheBlend,
      cacheSeq: inherited.cacheSeq, cacheDepth: inherited.cacheDepth, innerSort: inherited.innerSort,
      // Three.js Group.renderOrder is inherited as a group sorting key by all
      // descendants. Keep it separate from each renderable's own renderOrder.
      groupOrder: inherited.groupOrder || 0,
      // Cache contents form a separate render list: group ordering restarts
      // inside the cache while the cache itself keeps its parent's ordering.
      innerGroupOrder: inherited.innerGroupOrder || 0,
      // Mask containers (MASK_CONTAINER material + maskContainer modifier): everything below one is drawn offscreen and shown through its mask.
      // `masks` is the stack of enclosing mask containers (outermost first); the outermost one is also the sort slot so its contents stay contiguous.
      masks: [...(inherited.masks || [])], maskSlot: inherited.maskSlot, maskOrder: inherited.maskOrder, maskSeq: inherited.maskSeq, maskDepth: inherited.maskDepth, tmask: inherited.tmask };
    if (tmd) { fx.masks.push(tmd); fx.maskSlot = tmd.id; fx.maskOrder = 0; fx.maskSeq = null; fx.maskDepth = null; fx.innerSort = true; fx.innerGroupOrder = 0; fx.tmask = tmd; }
    const maskMod = mods.find(m => m.id === 'maskContainer');
    if (maskMod && /^MASK_/.test(mat.id || '') && !maskByNode.has(n)) {
      const md = { id: `${scene.id}:mask:${n.uuid || n.name || fx.masks.length}`, name: n.name || '', material: { id: mat.id, uniforms: mat.uniforms || [], defines: mat.defines || {} }, geometry: n.geometry && n.geometry.config ? { w: n.geometry.config.width, h: n.geometry.config.height } : null, rect: null };
      fx.masks.push(md); fx.newMask = md;
      if (!inherited.maskSlot) { fx.maskSlot = md.id; fx.maskOrder = Number.isFinite(n.renderOrder) ? n.renderOrder : 0; fx.maskSeq = null; fx.maskDepth = null; fx.innerSort = true; fx.innerGroupOrder = 0; }
    }
    // A cache material's opacity belongs to the completed offscreen image, not
    // to each child draw. Applying it per attachment creates dark seams where
    // Spine meshes overlap. Non-cache material alpha remains ordinary inherited alpha.
    if (ownAlpha !== null && Number.isFinite(ownAlpha)) {
      const a = Math.max(0, Math.min(1, ownAlpha));
      if (isCache) fx.cacheOpacity = a; else fx.op *= a;
    }
    if (isCache) {
      fx.cacheGroup = `${scene.id}:${n.uuid || n.name || 'cache'}`;
      fx.cacheBlend = mat.blending === 2 ? 'add' : mat.blending === 4 ? 'multiply' : (inherited.blend || null);
      fx.cacheSeq = null; fx.cacheDepth = null;
      const playMod = mods.find(m => m.id === 'playTimeline');
      fx.cache.push({ material: mat.id || null, defines: mat.defines || {}, uniforms: uf, types: ut, modifier: cacheMod ? cacheMod.data || {} : null, node: n.name || '', play: playMod && playMod.data && playMod.data.trackName || null });
      // children of a custom-shader container are drawn by the engine in their own renderOrder / depth order, not in tree order
      // A cache container is composited at its parent's renderOrder, but its
      // descendants must still retain their own renderOrder inside that cache.
      // This applies to built-in CACHE_* materials as well as custom shader
      // containers; disabling it for CACHE_* silently flattened child ordering.
      fx.innerSort = true;
      // A cache container is composited as one scene object. Its renderOrder
      // therefore controls the flattened descendants, not the children's local order.
      if (Number.isFinite(n.renderOrder)) fx.cacheOrder = n.renderOrder;
      // Descendant Group priorities are evaluated inside this offscreen list,
      // not against groups outside the cache boundary.
      fx.innerGroupOrder = 0;
      // The cache's own blend is applied once when its completed image is composited.
      if (inherited.blend) fx.blend = inherited.blend;
    } else if (mat.blending === 2) fx.blend = 'add'; else if (mat.blending === 4) fx.blend = 'multiply'; else if (inherited.blend) fx.blend = inherited.blend;
    // Scrolling/tiling belongs to the textured node itself, not its descendants.
    if (uf.xy_speed || uf.xy_scale) { const sp = uf.xy_speed || [0, 0], sc = uf.xy_scale || [1, 1]; fx.scroll = { sx: sp[0], sy: sp[1], tx: sc[0], ty: sc[1] }; }
    return fx;
  };
  const diffuse = n => { for (const m of n.material || []) for (const u of m.uniforms || []) if (u.key === 'diffuse' && typeof u.value === 'string' && u.value !== 'DEFAULT') return u.value; return null; };
  const solidColor = n => {   // an untextured BASIC plane (USE_TEXTURE 0) is a flat colour: the black behind a spotlight, a flash, a letterbox ...
    const m = (n.material || [])[0]; if (!m || !/^BASIC/.test(m.id || '') || !m.defines || m.defines.USE_TEXTURE !== 0) return null;
    const u = (m.uniforms || []).find(x => x.key === 'color'); let c = u ? u.value : 0;
    if (typeof c === 'string') { const h = /^#?([0-9a-f]{6})$/i.exec(c); c = h ? parseInt(h[1], 16) : 0; }
    if (Array.isArray(c)) return [c[0] || 0, c[1] || 0, c[2] || 0];
    c = Number(c) || 0; return [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];
  };
  (function walk(nodes, PM, S, hid, inheritedFx = {}, chain = []) {
    for (const n of nodes || []) {
      const fx = fxOf(n, inheritedFx), lifted = maskTargets.has(n.uuid), hidN = lifted ? false : hid;   // a lifted node is hidden or shown by its own flag and its mask plane, not by the parents it left
      let pos = n.position || [0, 0, 0], scl = n.scale || [1, 1, 1]; let qOver = null; const rot = n.rotation || [0, 0, 0], a = !cv && rest !== 'none' && anim && anim[n.name];
      if (cv) { if (cv.pos[n.name]) pos = cv.pos[n.name]; if (cv.scl[n.name]) scl = cv.scl[n.name]; if (cv.quat[n.name]) qOver = cv.quat[n.name]; }
      if (a) { if (a.position) pos = a.position[rk] || a.position.last; if (a.scale) scl = a.scale[rk] || a.scale.last; if (a.quaternion) qOver = a.quaternion[rk] || a.quaternion.last; }
      // In the captured scene format, type 0 nodes are Three.js groups.
      // Their renderOrder establishes a groupOrder for the whole subtree.
      if (n.type === 0) {
        const groupOrder = Number.isFinite(n.renderOrder) ? n.renderOrder : 0;
        if (fx.cacheGroup || fx.maskSlot) fx.innerGroupOrder = groupOrder;
        else fx.groupOrder = groupOrder;
      }
      const M = m4mul(PM, (qOver || (n.quaternion && n.quaternion.length === 4 && n.quaternion)) ? m4trsQ(pos, qOver || n.quaternion, scl) : m4trs(pos, rot, scl)), wp = [M[12], M[13], M[14]], ws = [S[0] * scl[0], S[1] * scl[1], S[2] * scl[2]], h = hidN || (vis && vis.visible[n.name] !== undefined ? vis.visible[n.name] === false : n.visible === false), k = kAt(wp[2]);
      if (fx.cacheGroup && fx.cacheSeq == null) { fx.cacheSeq = seq; fx.cacheDepth = camZ - wp[2]; }
      if (fx.maskSlot && fx.maskSeq == null) { fx.maskSeq = seq; fx.maskDepth = camZ - wp[2]; }
      if (fx.newMask && fx.newMask.geometry) { const g = fx.newMask.geometry; fx.newMask.rect = { x: (wp[0] - camP[0]) * k, y: (wp[1] - camP[1]) * k, w: g.w * Math.abs(ws[0]) * k, h: g.h * Math.abs(ws[1]) * k }; }   // the mask plane in scene pixels: its uv spans this rectangle
      const mat0 = (n.material || [])[0] || {}, ownA = (mat0.uniforms || []).find(u => u.key === 'alpha' || u.key === 'opacity'), isC = (mat0.id || '').startsWith('CACHE_') || (n.modifier || []).some(m => /^cacheContainer(?:_pro)?$/.test(m.id || ''));
      // everything a page timeline can re-pose: static transform, visibility and alpha of this node (the animated values replace them frame by frame)
      const link = { n: n.name, p: pos, r: rot, s: scl, q: qOver || (n.quaternion && n.quaternion.length === 4 ? n.quaternion : null), v: n.visible !== false, k: isC, a: !isC && ownA && typeof ownA.value === 'number' ? ownA.value : null, c: isC && ownA && typeof ownA.value === 'number' ? ownA.value : null };
      if (lifted) link.t = true;   // chain visibility / fades count from here down
      const wg = wigOf(n); if (wg) { link.w = wg; const ov = wigRest[n.name]; if (ov) link.w = wigParams(wg, ov, n.name, 1e9); }
      const chainHere = [...chain, link];
      const mmd = maskByNode.get(n);
      if (mmd) { mmd.chain = chainHere; mmd.hid = h; mmd.cam = camInfo; mmd.order = Number.isFinite(n.renderOrder) ? n.renderOrder : 0; mmd.groupOrder = fx.groupOrder; mmd.depth = camZ - wp[2]; mmd.seq = seq++; mmd.pts = tlClipPts(mmd.clip, M, camInfo); }
      const len = i => Math.hypot(M[i], M[i + 1], M[i + 2]) || 1, tilted = [M[1] / len(0), M[2] / len(0), M[4] / len(4), M[6] / len(4)].some(v => Math.abs(v) > 1e-3);   // not facing the camera
      if (n.type === 4 && n.material && n.material[0] && n.userData && n.userData.pluginData) {   // instanced particle system: its own shader does the rest (see particles.js)
        items.push({ kind: 'particle', id: n.uuid || n.name, node: n, chain: chainHere, wp, ws, k, hid: h, tilted: false, M, cam: camInfo, fx, order: fx.maskOrder ?? fx.cacheOrder ?? n.renderOrder ?? 0, groupOrder: fx.groupOrder, depth: fx.maskDepth ?? fx.cacheDepth ?? camZ - wp[2], seq: fx.maskSeq ?? fx.cacheSeq ?? seq, inner: [fx.innerGroupOrder, n.renderOrder ?? 0, camZ - wp[2]], subSeq: seq++ });
        walk(n.children, M, ws, h, fx, chainHere); continue;
      }
      const solid = n.type === 1 ? solidColor(n) : null;
      if (solid) {   // USE_TEXTURE 0 wins over a leftover diffuse (the page merges its defines last), so a fade overlay with a stale texture is still a flat colour
        const g = n.geometry || {}, size = g.type === 2 && g.config ? { w: g.config.width, h: g.config.height, cx: 0, cy: 0 } : g.type === 1 ? geo[g.id] : null;
        if (size) items.push({ kind: 'solid', id: '__solid', color: solid, node: n, size, wp, ws, k, hid: h, tilted, M, cam: camInfo, fx, chain: chainHere, order: fx.maskOrder ?? fx.cacheOrder ?? n.renderOrder ?? 0, groupOrder: fx.groupOrder, depth: fx.maskDepth ?? fx.cacheDepth ?? camZ - wp[2], seq: fx.maskSeq ?? fx.cacheSeq ?? seq, inner: [fx.innerGroupOrder, n.renderOrder ?? 0, camZ - wp[2]], subSeq: seq++ }); }
      else if (n.type === 3 && n.spine && n.spine.id) items.push({ kind: 'spine', id: n.spine.id, node: n, chain: chainHere, stateAnim: stv ? stv.spine[n.name] : undefined, stateTracks: stv ? stv.spineTracks[n.name] : undefined, wp, ws, k, cam: camInfo, fx, hid: h, order: fx.maskOrder ?? fx.cacheOrder ?? n.renderOrder ?? 0, groupOrder: fx.groupOrder, depth: fx.maskDepth ?? fx.cacheDepth ?? camZ - wp[2], seq: fx.maskSeq ?? fx.cacheSeq ?? seq, inner: [fx.innerGroupOrder, n.renderOrder ?? 0, camZ - wp[2]], subSeq: seq++ });
      else if (n.type === 1) {
        const d = diffuse(n);
        if (d) { const g = n.geometry || {}, size = g.type === 1 ? geo[g.id] : g.type === 2 && g.config ? { w: g.config.width, h: g.config.height, cx: 0, cy: 0 } : null; items.push({ kind: 'image', id: d, node: n, chain: chainHere, size, wp, ws, k, hid: h, tilted, M, cam: camInfo, fx, order: fx.maskOrder ?? fx.cacheOrder ?? n.renderOrder ?? 0, groupOrder: fx.groupOrder, depth: fx.maskDepth ?? fx.cacheDepth ?? camZ - wp[2], seq: fx.maskSeq ?? fx.cacheSeq ?? seq, inner: [fx.innerGroupOrder, n.renderOrder ?? 0, camZ - wp[2]], subSeq: seq++ }); }
      }
      walk(n.children, M, ws, h, fx, chainHere);
    }
  })(scene.children, M4_ID, [1, 1, 1], false, { op: 1 }, []);
  // Items lifted into a target mask container are drawn where the mask plane sits in the page's draw order, hidden when the plane (or what it hangs from) is hidden
  for (const it of items) { const md = it.fx && it.fx.tmask; if (!md || !md.chain) continue; it.order = md.order; it.groupOrder = md.groupOrder; it.depth = md.depth; it.seq = md.seq; it.hid = it.hid || md.hid; }
  const innerCmp = (a, b) => a.fx.innerSort && a.fx.cacheGroup && a.fx.cacheGroup === b.fx.cacheGroup
    ? a.inner[0] - b.inner[0] || a.inner[1] - b.inner[1] || b.inner[2] - a.inner[2] : 0;
  const slotOf = it => it.fx.maskSlot || it.fx.cacheGroup || null;
  // inside a mask container: a nested cache container sorts as one object (its own order/depth), anything else by its own keys
  const lv2 = it => it.fx.cacheGroup ? [0, it.fx.cacheOrder ?? 0, it.fx.cacheDepth ?? it.inner[2], it.fx.cacheSeq ?? it.subSeq] : [it.inner[0], it.inner[1], it.inner[2], it.subSeq];
  // Match Three.js render-list precedence: groupOrder, object renderOrder,
  // then camera depth. Cache descendants share the cache's outer slot and
  // are sorted by their own nested group/order keys within that slot.
  items.sort((a, b) => {
    const sa = slotOf(a), sb = slotOf(b);
    if (sa && sa === sb && a.fx.maskSlot) { const ka = lv2(a), kb = lv2(b); return ka[0] - kb[0] || ka[1] - kb[1] || kb[2] - ka[2] || ka[3] - kb[3] || (a.fx.cacheGroup && a.fx.cacheGroup === b.fx.cacheGroup ? innerCmp(a, b) : 0) || a.subSeq - b.subSeq; }
    if (sa && sa === sb)
      return a.order - b.order || innerCmp(a, b) || a.seq - b.seq || a.subSeq - b.subSeq;
    return a.groupOrder - b.groupOrder || a.order - b.order || b.depth - a.depth || a.seq - b.seq || a.subSeq - b.subSeq;
  });
  return items;
}

// particles.js - the engine's instanced particle systems (the BEZIER_PARTICLE family: dust, sparkles, stars, snow ...), reproduced from the page's own data.
//
// A particle node is one quad drawn `count` times. Everything else happens in the page's own vertex shader: each instance carries two numbers
// (`posFract`, `id`) and the shader derives its path (bezier / wiggle / gravity), size, spin, fade and blink from them and from `time`. So there is nothing
// to re-implement: this file finds that GLSL in the capture, pairs it with each material, and runs it on the GPU with the same uniforms and defines.
//   1. discovery   partScanAssets / partFinish  - shaders, presets and the page's inlined texture images (data URIs) out of the captured scripts
//   2. drawing     ParticlePass                 - compile the page's shaders, build the instanced quad, draw it with the page's blend mode
// The page makes `posFract` / `id` with Math.random() on every load, so no two page visits have the same layout. A capture is made reproducible by seeding them
// from the node's own identity: same distribution and same maths as the page, a fixed arrangement.

const PART_ENGINE_UNIFORMS = new Set(['time', 'startTime', 'projectionMatrix', 'modelViewMatrix', 'viewMatrix', 'modelMatrix', 'normalMatrix', 'cameraPosition', 'opacity']);

// ---------------------------------------------------------------- discovery
// Asset modules (url or inlined data URI) appear in the bundle in the order of the page's asset manifest; pages inline small images as data URIs, so those have
// no file name. A run of data URIs between two named assets is named by the manifest ids that sort between those two (verified: the counts must agree).
function partScanAssets(t, st) {
  st.assets = st.assets || []; st.manifestIds = st.manifestIds || new Set();
  for (const m of t.matchAll(/exports\s*=\s*(?:[A-Za-z_$][\w$]*\.p\s*\+\s*)?(["'`])(images\/[^"'`\\]+|data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+\/=]+)\1/g)) {
    const v = m[2];
    if (v.startsWith('data:')) { const mm = /^data:(image\/[a-z0-9+]+);base64,/.exec(v); if (v.length < 4e6) st.assets.push({ data: true, mime: mm[1], b64: v.slice(mm[0].length) }); }
    else { const f = /^images\/(.+?)\.[0-9a-f]{6,}\.*\w+$/i.exec(v) || /^images\/(.+)\.\w+$/.exec(v); st.assets.push({ data: false, id: f ? f[1] : v }); }
  }
  // manifests are arrays of {src:n(..),id:"..",type:"image"}: one group of ids per array (the bundle orders each group's modules by name on its own)
  try { partScanModules(t, st); } catch (e) { console.warn('asset module scan failed', e); }
  st.manifestGroups = st.manifestGroups || []; let g = null, end = -99;
  for (const m of t.matchAll(/\bid\s*:\s*["']([^"']+)["']\s*,\s*type\s*:\s*["']image["']/g)) {
    if (!g || m.index - end > 40) { g = new Set(); st.manifestGroups.push(g); } g.add(m[1]); st.manifestIds.add(m[1]); end = m.index + m[0].length;
  }
}
// Exact naming: follow each manifest entry {src:n(62),id:"p1_sky"} to the module it loads, as the bundle's own require would.
//   keyed bundles (webpack 5)   12345:function(e){e.exports="data:image/png;base64,..."}           (ids are global: a manifest in one chunk can load a module in another)
//   array bundles (webpack 4)   (function(e){...})([function(e,t){...}, ..., function(e,t){e.exports=q}])  (index = position; local to that array)
//   re-exports                   e.exports=n(22518)  /  var r=n(22518);e.exports=r  /  e.exports=q with q=n(22518) declared just outside an array bundle
// The chain ends at a data URI (an inlined image: named here) or a file name (already named by its file).
const PART_MOD_HEAD = /[{,]\s*["']?(\d+|[\w$./@-]+)["']?\s*:\s*function\s*\(\s*[\w$]*(?:\s*,\s*[\w$]*){0,2}\s*\)\s*\{/g;
function partModBody(t, i) {   // what the module whose body starts at i exports: {kind:'data'|'file'|'ref'|'var', ...} or null
  const raw = t.slice(i, i + 400), pre = /^\s*(?:["']use strict["'];?\s*)?/.exec(raw)[0], h = raw.slice(pre.length), off = i + pre.length;   // off: where h starts in t
  let m = /^[\w$]+\.exports\s*=\s*(?:[\w$]+\.p\s*\+\s*)?(["'])(data:(image\/[\w+.-]+);base64,|images\/|[\w./-]+\.(?:png|jpe?g|webp|gif)\1)/.exec(h);
  if (m) {
    if (m[3]) { const q0 = off + m.index + m[0].length, e = t.indexOf(m[1], q0); return e > q0 && e - q0 < 4e6 ? { kind: 'data', mime: m[3], b64: t.slice(q0, e) } : null; }
    const q0 = off + m[0].indexOf(m[1]) + 1, e = t.indexOf(m[1], q0); return { kind: 'file', path: t.slice(q0, e) };
  }
  if ((m = /^[\w$]+\.exports\s*=\s*[\w$]+\(\s*["']?([\w$./@-]+?)["']?\s*\)\s*[;}]/.exec(h))) return { kind: 'ref', key: m[1] };
  if ((m = /^var\s+([\w$]+)\s*=\s*[\w$]+\(\s*["']?([\w$./@-]+?)["']?\s*\)\s*[;,]\s*[\w$]+\.exports\s*=\s*\1\s*[;}]/.exec(h))) return { kind: 'ref', key: m[2] };
  if ((m = /^[\w$]+\.exports\s*=\s*([A-Za-z_$][\w$]*)\s*[;}]/.exec(h))) return { kind: 'var', name: m[1] };
  return null;
}
// Element start offsets of an array literal at t[i] === '['. Strings, templates, comments and regex literals are skipped (regex by the usual previous-token rule).
function partArrayElems(t, i, limit = 20e6) {
  const st = [], out = [i + 1]; let k = i, prev = '(';
  for (; k < t.length && k - i < limit; k++) {
    const c = t[k];
    if (c === '"' || c === "'" || c === '`') { let j = k + 1; for (; j < t.length; j++) { if (t[j] === '\\') j++; else if (t[j] === c) break; } k = j; prev = 'a'; continue; }
    if (c === '/' && t[k + 1] === '/') { k = t.indexOf('\n', k); if (k < 0) break; continue; }
    if (c === '/' && t[k + 1] === '*') { k = t.indexOf('*/', k + 2) + 1; if (k <= 0) break; continue; }
    if (c === '/' && /[(,=:[!&|?{};+\-*%<>~^]/.test(prev)) { let j = k + 1, cls = false; for (; j < t.length; j++) { if (t[j] === '\\') j++; else if (t[j] === '[') cls = true; else if (t[j] === ']') cls = false; else if (t[j] === '/' && !cls) break; else if (t[j] === '\n') break; } k = j; prev = 'a'; continue; }
    if (c === '(' || c === '[' || c === '{') st.push(c);
    else if (c === ')' || c === ']' || c === '}') { st.pop(); if (!st.length) return { start: i, end: k, elems: out }; }
    else if (c === ',' && st.length === 1) out.push(k + 1);
    if (c > ' ') prev = c;
  }
  return null;
}
function partScanModules(t, st) {
  const mods = st.mods = st.mods || new Map(), refs = st.manRefs = st.manRefs || [];
  if (!/\bid\s*:\s*["'][^"']+["']\s*,\s*type\s*:\s*["']image["']/.test(t) && !/exports\s*=/.test(t)) return;
  for (const m of t.matchAll(PART_MOD_HEAD)) { if (mods.has(m[1])) continue; const b = partModBody(t, m.index + m[0].length); if (b) mods.set(m[1], b); }
  const man = [...t.matchAll(/\{\s*src\s*:\s*[\w$]+\(\s*["']?([\w$./@-]+?)["']?\s*\)\s*,\s*id\s*:\s*["']([^"']+)["']\s*,\s*type\s*:\s*["']image["']/g)];
  if (!man.length) return;
  // array bundles that hold a manifest: the nearest "([function" before it whose array reaches past it
  const arrs = []; for (const m of t.matchAll(/[)}]\s*\(\s*\[\s*function\s*\(/g)) arrs.push(m.index + m[0].indexOf('['));
  const parsed = new Map(), arrFor = pos => {
    for (let j = arrs.length - 1; j >= 0; j--) { if (arrs[j] > pos) continue; if (!parsed.has(arrs[j])) parsed.set(arrs[j], partArrayElems(t, arrs[j])); const a = parsed.get(arrs[j]); if (a && a.end > pos) return a; }
    return null;
  };
  for (const m of man) {
    const a = arrFor(m.index), idx = Number(m[1]);
    if (a && Number.isInteger(idx) && idx < a.elems.length) {
      const e0 = a.elems[idx], h = /^\s*function\s*\([^)]*\)\s*\{/.exec(t.slice(e0, e0 + 200)); let b = h ? partModBody(t, e0 + h[0].length) : null;
      if (b && b.kind === 'var') {   // a value the array bundle was handed from the enclosing (outer bundle's) scope: its declaration sits just before the array
        const w = t.slice(Math.max(0, a.start - 200000), a.start), ds = [...w.matchAll(new RegExp('(?:^|[\\s,;(])' + b.name.replace(/\$/g, '\\$') + '\\s*=\\s*[\\w$]+\\(\\s*["\']?([\\w$./@-]+?)["\']?\\s*\\)', 'g'))];
        b = ds.length ? { kind: 'ref', key: ds[ds.length - 1][1] } : null;
      }
      if (b) refs.push({ id: m[2], mod: b });
    } else refs.push({ id: m[2], mod: { kind: 'ref', key: m[1] } });
  }
}
function partResolveRefs(st) {
  const out = new Map();
  for (const r of st.manRefs || []) {
    let b = r.mod; for (let n = 0; b && b.kind === 'ref' && n < 8; n++) b = st.mods && st.mods.get(b.key);
    if (b && (b.kind === 'data' || b.kind === 'file') && !out.has(r.id)) out.set(r.id, b);
  }
  return out;
}
function partNameInlineImages(st, out) {
  const exact = partResolveRefs(st), named = [...exact].filter(([, b]) => b.kind === 'data').map(([id, b]) => ({ id, mime: b.mime, b64: b.b64 }));
  const A = st.assets || [], G = st.manifestGroups || [], res = [...named], used = new Set([...A.filter(a => !a.data).map(a => a.id), ...exact.keys()]);   // ids that already have a file name (or were resolved exactly) are not candidates
  const taken = new Set(named.map(n => n.b64));   // data URIs the exact pass already placed
  for (let i = 0; i < A.length;) {
    if (!A[i].data) { i++; continue; }
    let j = i; while (j < A.length && A[j].data) j++; const run = A.slice(i, j), P = A[i - 1], N = A[j];
    if (P && N && !P.data && !N.data) for (const g of G) {
      if (!g.has(P.id) || !g.has(N.id)) continue; const ids = [...g].filter(u => u > P.id && u < N.id && !used.has(u)).sort();
      if (ids.length === run.length) { run.forEach((a, k) => { if (!taken.has(a.b64)) res.push({ id: ids[k], mime: a.mime, b64: a.b64 }); used.add(ids[k]); }); break; }
    }
    i = j;
  }
  if (res.length) out.inlineImgs = res;
}

// Pair every particle material used by the scenes with the page's vertex + fragment shader that its uniforms feed.
// Shader *names* only exist in the scene data, not next to the GLSL, so the choice is made from what the GLSL reads (every uniform must be fed), then the names'
// hints (glow / dup) break ties between near-identical variants.
function partFinish(st, out) {
  partNameInlineImages(st, out);
  const seq = st.seq || [], pairs = []; for (const e of seq) if (e.vert) { const f = seq.slice(e.n + 1).find(x => !x.vert); if (f) pairs.push({ v: e, f }); }
  if (!pairs.length) return; out.particleMat = out.particleMat || {};
  (function walk(ns) { for (const n of ns || []) {
    if (n.type === 4 && n.material && n.material[0]) {
      const mat = n.material[0], p = st.presets[mat.id] || { uniforms: [], defines: {} }, vs = mat.vertexShader || p.vs || '', fsn = mat.fragmentShader || p.fs || '', key = `${mat.id}|${vs}|${fsn}`;
      if (!out.particleMat[key]) {
        const known = new Set([...p.uniforms.map(u => u.key), ...(mat.uniforms || []).map(u => u.key)]), glow = /glow/i.test(vs + fsn);
        const ok = pairs.filter(c => [...c.v.names].every(x => known.has(x) || PART_ENGINE_UNIFORMS.has(x)));
        const isGlowFrag = c => /\bglow\b/.test(c.f.src); let pool = ok.filter(c => glow ? isGlowFrag(c) : !isGlowFrag(c)); if (!pool.length) pool = ok;
        const c = /dup/i.test(vs) ? pool[pool.length - 1] : pool[0];
        if (c) { const uniforms = {}, types = {}; for (const u of p.uniforms) { uniforms[u.key] = u.value; types[u.key] = u.type; }
          out.particleMat[key] = { vert: c.v.src, frag: c.f.src, defines: p.defines || {}, uniforms, types, blending: p.blending }; }
      }
    }
    walk(n.children);
  } })(out.scenes.flatMap(s => s.children || []));
}

// A serialisable description of one particle node (shaders, defines, uniform values, count ...), stored on its layer.
function partResolve(layouts, node) {
  const mat = node.material && node.material[0]; if (!mat) return null;
  const pm = layouts.particleMat && layouts.particleMat[`${mat.id}|${mat.vertexShader || ''}|${mat.fragmentShader || ''}`] || (layouts.particleMat && Object.entries(layouts.particleMat).find(([k]) => k.startsWith(mat.id + '|')) || [])[1];
  if (!pm) return null;
  const uniforms = { ...pm.uniforms }; for (const u of mat.uniforms || []) if (u.type !== 'u') uniforms[u.key] = u.value;
  const pd = (node.userData && node.userData.pluginData) || {}, diffuse = typeof uniforms.diffuse === 'string' ? uniforms.diffuse : '';
  const tp = (layouts.texParams && layouts.texParams[diffuse]) || null;
  return { key: `${mat.id}|${mat.vertexShader || ''}|${mat.fragmentShader || ''}`, vert: pm.vert, frag: pm.frag, defines: { ...pm.defines, ...(mat.defines || {}) }, uniforms,
    blending: mat.blending != null ? mat.blending : pm.blending != null ? pm.blending : 1, count: Math.max(1, Math.min(20000, pd.count == null ? 100 : pd.count)), equal: !!pd.isEquality,
    shape: pd.shape || '', diffuse, tex: tp, seed: String(node.uuid || node.name || '') };
}

// ---------------------------------------------------------------- drawing
function partRng(str) {   // mulberry32 seeded by a string: the page uses Math.random(); a capture needs a fixed arrangement
  let h = 1779033703 ^ str.length; for (let i = 0; i < str.length; i++) { h = Math.imul(h ^ str.charCodeAt(i), 3432918353); h = h << 13 | h >>> 19; }
  let a = h >>> 0; return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const partMul = (a, b) => { const o = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; };
// The page's camera as matrices: world -> camera is a translation; camera -> clip reproduces the importer's flat projection
// (scene px = (x - camX) * k(z), k(z) = (uiH/2) / ((camZ - z) * tanH)) and then frames the studio's view rectangle {x,y,w,h} (scene px) on the canvas.
function partMatrices(M, cam, view) {
  const T = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -cam.camX, -cam.camY, -cam.camZ, 1], mv = partMul(T, M || M4_ID), P = new Array(16).fill(0), hw = view.w / 2, hh = view.h / 2;
  if (cam.persp) { const c1 = (cam.uiH / 2) / cam.tanH; P[0] = c1 / hw; P[5] = c1 / hh; P[8] = view.x / hw; P[9] = view.y / hh; P[11] = -1; }
  else { P[0] = cam.orthoK / hw; P[5] = cam.orthoK / hh; P[12] = -view.x / hw; P[13] = -view.y / hh; P[15] = 1; }
  return { view: T, mv, proj: P, pos: [cam.camX, cam.camY, cam.camZ] };
}
const PART_FILTER = { 1003: 'nearest', 1004: 'nearest', 1005: 'nearest', 1006: 'linear', 1007: 'linear', 1008: 'linear' };

class ParticlePass {
  constructor(gl) {
    this.gl = gl; this.progs = new Map(); this.texs = new Map(); this.sets = new Map(); this.geo = null; this.bad = new Set();
    this.gl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext; this.inst = this.gl2 ? null : gl.getExtension('ANGLE_instanced_arrays');
    this.ok = this.gl2 || !!this.inst;
  }
  has(id) { return this.texs.has(id); }
  setImage(id, el, tp) {
    const gl = this.gl, tex = gl.createTexture(), w = el.naturalWidth || el.width, h = el.naturalHeight || el.height, pot = n => (n & (n - 1)) === 0, mip = this.gl2 || (pot(w) && pot(h));
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, el); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    const wrapOf = v => (v === 1000 && mip) ? gl.REPEAT : v === 1002 && mip ? gl.MIRRORED_REPEAT : gl.CLAMP_TO_EDGE, min = tp && tp.minFilter, mag = tp && tp.magFilter;   // three.js: linear + mipmaps, clamped, unless the page says otherwise
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapOf(tp && tp.wrapS)); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrapOf(tp && tp.wrapT));
    const nearestMin = min != null && PART_FILTER[min] === 'nearest', useMip = mip && !nearestMin && (min == null || min >= 1007);
    if (useMip) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, nearestMin ? gl.NEAREST : useMip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mag != null && PART_FILTER[mag] === 'nearest' ? gl.NEAREST : gl.LINEAR);
    gl.bindTexture(gl.TEXTURE_2D, null); this.texs.set(id, tex);
  }
  program(p) {
    const key = p.key + JSON.stringify(p.defines) + p.vert.length + p.frag.length; let r = this.progs.get(key); if (r) return r;
    const gl = this.gl, def = new Map(Object.entries(p.defines || {}));
    for (const src of [p.vert, p.frag]) for (const m of src.matchAll(/^\s*#\s*(?:el)?if\b(.*)$/gm)) for (const id of m[1].replace(/defined\s*\(\s*\w+\s*\)/g, '').match(/\b[A-Za-z_]\w*\b/g) || []) if (!def.has(id)) def.set(id, 0);   // undefined identifiers in #if are errors in GLSL ES
    const defs = [...def].map(([k, v]) => `#define ${k} ${typeof v === 'boolean' ? +v : v}`).join('\n');
    const vhead = 'precision highp float;\nprecision highp int;\n' + defs + '\nuniform mat4 modelViewMatrix;\nuniform mat4 projectionMatrix;\nuniform mat4 viewMatrix;\nuniform vec3 cameraPosition;\nattribute vec3 position;\nattribute vec2 uv;\n';
    const fhead = '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n' + defs + '\n';
    const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { const e = gl.getShaderInfoLog(s); gl.deleteShader(s); throw new Error('particle shader compile: ' + e); } return s; };
    const prog = gl.createProgram(), vs = mk(gl.VERTEX_SHADER, vhead + p.vert), fs = mk(gl.FRAGMENT_SHADER, fhead + p.frag);
    gl.attachShader(prog, vs); gl.attachShader(prog, fs); ['position', 'uv', 'posFract', 'id'].forEach((n, i) => gl.bindAttribLocation(prog, i, n)); gl.linkProgram(prog); gl.deleteShader(vs); gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { const e = gl.getProgramInfoLog(prog); gl.deleteProgram(prog); throw new Error('particle shader link: ' + e); }
    const uniforms = []; for (let i = 0, n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS); i < n; i++) { const u = gl.getActiveUniform(prog, i); uniforms.push({ name: u.name.replace(/\[0\]$/, ''), type: u.type, loc: gl.getUniformLocation(prog, u.name) }); }
    r = { prog, uniforms }; this.progs.set(key, r); return r;
  }
  geometry() {
    if (this.geo) return this.geo; const gl = this.gl, mkb = (t, d) => { const b = gl.createBuffer(); gl.bindBuffer(t, b); gl.bufferData(t, d, gl.STATIC_DRAW); return b; };   // PlaneBufferGeometry(1, 1)
    return this.geo = { pos: mkb(gl.ARRAY_BUFFER, new Float32Array([-.5, .5, 0, .5, .5, 0, -.5, -.5, 0, .5, -.5, 0])), uv: mkb(gl.ARRAY_BUFFER, new Float32Array([0, 1, 1, 1, 0, 0, 1, 0])), idx: mkb(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 2, 1, 2, 3, 1])) };
  }
  instances(id, p) {
    let s = this.sets.get(id); if (s && s.count === p.count && s.equal === p.equal && s.seed === p.seed) return s; if (s) { this.gl.deleteBuffer(s.a); this.gl.deleteBuffer(s.b); }
    const gl = this.gl, rnd = partRng(p.seed), n = p.count, a = new Float32Array(n), b = new Float32Array(n); for (let i = 0; i < n; i++) { a[i] = p.equal ? i / n : rnd(); b[i] = rnd(); }
    const mk = d => { const x = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, x); gl.bufferData(gl.ARRAY_BUFFER, d, gl.STATIC_DRAW); return x; };
    s = { a: mk(a), b: mk(b), count: n, equal: p.equal, seed: p.seed }; this.sets.set(id, s); return s;
  }
  div(loc, d) { if (this.gl2) this.gl.vertexAttribDivisor(loc, d); else this.inst.vertexAttribDivisorANGLE(loc, d); }
  // o: {id, time, opacity, M (world matrix), cam (importer camera info), view {x,y,w,h}}
  draw(p, o) {
    if (!this.ok || this.bad.has(p.key)) return; const gl = this.gl; let P; try { P = this.program(p); } catch (e) { this.bad.add(p.key); console.warn(e); return; }
    const tex = this.texs.get(p.diffuse); if (!tex) return;   // the page draws nothing visible with an unloaded sampler either
    const g = this.geometry(), s = this.instances(o.id, p), m = partMatrices(o.M, o.cam, o.view);
    const eng = { time: o.time, opacity: (p.uniforms.opacity == null ? 1 : p.uniforms.opacity) * o.opacity, startTime: 0, modelViewMatrix: m.mv, projectionMatrix: m.proj, viewMatrix: m.view, cameraPosition: m.pos };
    gl.useProgram(P.prog);
    for (const u of P.uniforms) {
      if (u.type === gl.SAMPLER_2D) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(u.loc, 0); continue; }
      const v = u.name in eng ? eng[u.name] : p.uniforms[u.name]; if (v === undefined || v === null) continue; const a = Array.isArray(v) ? v : [v];
      if (u.type === gl.FLOAT) gl.uniform1f(u.loc, a[0]); else if (u.type === gl.FLOAT_VEC2) gl.uniform2f(u.loc, a[0] || 0, a[1] || 0); else if (u.type === gl.FLOAT_VEC3) gl.uniform3f(u.loc, a[0] || 0, a[1] || 0, a[2] || 0);
      else if (u.type === gl.FLOAT_VEC4) gl.uniform4f(u.loc, a[0] || 0, a[1] || 0, a[2] || 0, a[3] || 0); else if (u.type === gl.FLOAT_MAT4) gl.uniformMatrix4fv(u.loc, false, a); else if (u.type === gl.INT || u.type === gl.BOOL) gl.uniform1i(u.loc, a[0] | 0);
    }
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND);
    // three.js blending: 2 additive, 3 subtractive, 4 multiply, otherwise normal. Output stays premultiplied-consistent (alpha accumulates) for the offscreen groups.
    if (p.blending === 2) gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE); else if (p.blending === 3) gl.blendFuncSeparate(gl.ZERO, gl.ONE_MINUS_SRC_COLOR, gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
    else if (p.blending === 4) gl.blendFuncSeparate(gl.ZERO, gl.SRC_COLOR, gl.ZERO, gl.SRC_ALPHA); else gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindBuffer(gl.ARRAY_BUFFER, g.pos); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, g.uv); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.a); gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 0, 0); this.div(2, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.b); gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 0, 0); this.div(3, 1);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.idx);
    if (this.gl2) gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, s.count); else this.inst.drawElementsInstancedANGLE(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, s.count);
    this.div(2, 0); this.div(3, 0); for (let i = 0; i < 4; i++) gl.disableVertexAttribArray(i);   // Spine's batcher shares these attribute slots
    gl.bindBuffer(gl.ARRAY_BUFFER, null); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null); gl.bindTexture(gl.TEXTURE_2D, null); gl.useProgram(null);
  }
  drop(id) { const s = this.sets.get(id); if (s) { try { this.gl.deleteBuffer(s.a); this.gl.deleteBuffer(s.b); } catch {} this.sets.delete(id); } }
  dispose() {
    const gl = this.gl; try { for (const p of this.progs.values()) gl.deleteProgram(p.prog); for (const t of this.texs.values()) gl.deleteTexture(t); for (const s of this.sets.values()) { gl.deleteBuffer(s.a); gl.deleteBuffer(s.b); }
      if (this.geo) { gl.deleteBuffer(this.geo.pos); gl.deleteBuffer(this.geo.uv); gl.deleteBuffer(this.geo.idx); } } catch {}
    this.progs.clear(); this.texs.clear(); this.sets.clear(); this.geo = null;
  }
}

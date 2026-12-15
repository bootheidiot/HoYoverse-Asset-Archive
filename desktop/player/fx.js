// fx.js - the page's own custom shader effects (CRT / glitch / scanlines ...).
//
// Many HoYoverse event pages render part of a scene into an offscreen "cache container" and then draw that image through a
// custom ShaderMaterial (e.g. `tex_glitch`). Its uniforms are animated by timeline tracks named
// "<node>.material.uniforms.<uniform>.value". This file is deliberately NOT specific to one effect:
//   1. discovery   - read the material presets, the GLSL sources and the uniform tracks out of the captured page scripts
//   2. evaluation  - turn a track + a frame number into a uniform value (the page's easing included)
//   3. host lookup - find which scene draws a given scene through such a container (a scene imported on its own loses it)
//   4. FxPass      - compile the page's fragment shader and run it over an offscreen image
// Nothing here knows the names tex_glitch / globalSwitch; they are only data found in the capture.

const FX_FPS = 30;   // the page's timelines count frames at 30 per second
const FX_ENGINE_UNIFORMS = new Set(['diffuse', 'resolution', 'time', 'delta', 'fps', 'bufferSize', 'mouse', 'offset', 'mouseDelta', 'opacity']);

// ---------------------------------------------------------------- easing (the page uses GSAP CustomEase strings)
function fxBezierEase(x1, y1, x2, y2) {   // cubic-bezier from (0,0) to (1,1)
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx, cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const X = t => ((ax * t + bx) * t + cx) * t, Y = t => ((ay * t + by) * t + cy) * t;
  return p => {
    if (p <= 0) return 0; if (p >= 1) return 1;
    let lo = 0, hi = 1, t = p;
    for (let i = 0; i < 32; i++) { const x = X(t); if (Math.abs(x - p) < 1e-6) break; if (x < p) lo = t; else hi = t; t = (lo + hi) / 2; }
    return Y(t);
  };
}
function fxPathEase(d) {   // "M0,0 C0,0 1,0 1,0 1,0 1,1 1,1" - an SVG path from (0,0) to (1,1); a vertical jump at the end is a "hold, then switch" step
  const tk = d.match(/[A-Za-z]|-?\d*\.?\d+(?:e[-+]?\d+)?/g) || [], pts = []; let i = 0, cmd = '', cx = 0, cy = 0;
  const num = () => parseFloat(tk[i++]);
  while (i < tk.length) {
    if (/^[A-Za-z]$/.test(tk[i])) cmd = tk[i++];
    if (cmd === 'M') { cx = num(); cy = num(); pts.push([cx, cy]); cmd = 'L'; }
    else if (cmd === 'L') { cx = num(); cy = num(); pts.push([cx, cy]); }
    else if (cmd === 'C') {
      const x1 = num(), y1 = num(), x2 = num(), y2 = num(), x3 = num(), y3 = num();
      for (let k = 1; k <= 32; k++) { const t = k / 32, m = 1 - t; pts.push([m * m * m * cx + 3 * m * m * t * x1 + 3 * m * t * t * x2 + t * t * t * x3, m * m * m * cy + 3 * m * m * t * y1 + 3 * m * t * t * y2 + t * t * t * y3]); }
      cx = x3; cy = y3;
    } else return null;
  }
  if (pts.length < 2 || pts.some(p => !isFinite(p[0]) || !isFinite(p[1]))) return null;
  return p => {
    if (p <= 0) return pts[0][1]; if (p >= 1) return pts[pts.length - 1][1];
    for (let k = 1; k < pts.length; k++) if (pts[k][0] >= p) { const [xa, ya] = pts[k - 1], [xb, yb] = pts[k]; return xb > xa ? ya + (yb - ya) * (p - xa) / (xb - xa) : yb; }
    return pts[pts.length - 1][1];
  };
}
const FX_POWER = { power1: 2, power2: 3, power3: 4, power4: 5 };
const fxEaseCache = new Map();
function fxEase(spec) {
  spec = spec || 'linear'; if (fxEaseCache.has(spec)) return fxEaseCache.get(spec);
  let f = null;
  if (spec.startsWith('custom ')) {
    const body = spec.slice(7).trim();
    if (/^[MmCcLl]/.test(body)) f = fxPathEase(body);
    else { const n = body.split(/[\s,]+/).map(Number); if (n.length === 4 && n.every(isFinite)) f = fxBezierEase(n[0], n[1], n[2], n[3]); }
  } else {
    const [name, dir] = spec.toLowerCase().split('.'), pw = FX_POWER[name];
    const inF = pw ? p => Math.pow(p, pw) : name === 'sine' ? p => 1 - Math.cos(p * Math.PI / 2) : null;
    if (inF) f = dir === 'out' ? p => 1 - inF(1 - p) : dir === 'inout' ? p => p < .5 ? inF(p * 2) / 2 : 1 - inF((1 - p) * 2) / 2 : inF;
  }
  if (!f) f = p => p;   // linear / any ease we don't know
  fxEaseCache.set(spec, f); return f;
}
// One track {segs:[{start,end,frames:[a,b],ease}], clipStart, clipEnd} at a frame number. Same rules as the page: the last
// segment that has started wins, time is held at the clip's ends, vectors are interpolated per component.
function fxEvalTrack(tr, f) {
  const s = tr && tr.segs; if (!s || !s.length) return null;
  const lo = tr.clipStart != null ? tr.clipStart : s[0].start, hi = tr.clipEnd != null ? tr.clipEnd : s[s.length - 1].end; f = Math.max(lo, Math.min(hi, f));
  let b = s[0]; for (let i = s.length - 1; i >= 0; i--) if (s[i].start <= f) { b = s[i]; break; }
  const a = b.frames && b.frames[0], c = b.frames && b.frames[1]; if (a == null) return null;
  const d = b.end - b.start, e = d > 0 ? fxEase(b.ease)((f - b.start) / d) : 0;
  if (c == null) return a;
  // A segment that carries many sampled values (a baked camera move or fly-in) holds them evenly spaced over [start, end]; read it as the page's own
  // data says rather than as a straight line between its first two samples.
  if (b.frames.length > 2) {
    const fr = b.frames, x = Math.max(0, Math.min(1, d > 0 ? e : 1)) * (fr.length - 1), i = Math.min(fr.length - 2, Math.floor(x)), u = x - i, p = fr[i], q = fr[i + 1];
    return Array.isArray(p) ? p.map((v, k) => v + (q[k] - v) * u) : p + (q - p) * u;
  }
  return Array.isArray(a) ? a.map((v, i) => v + (c[i] - v) * e) : a + (c - a) * e;
}
const fxUniformTracks = eff => Object.entries(eff.tracks || {}).map(([p, tr]) => { const m = /^material\.uniforms\.([A-Za-z0-9_]+)\.value$/.exec(p); return m ? [m[1], tr] : null; }).filter(Boolean);

// ---------------------------------------------------------------- which frame of the page's timeline to show
const FX_MODES = [
  ['enter', 'Page transition: switch-on (once per loop)'],
  ['enterexit', 'Page transition: switch-on and switch-off'],
  ['steady', 'Constant glitch (strongest state)'],
  ['off', 'Off']];
function fxSteadyFrame(eff) {   // the middle of the plateau where the effect is strongest
  const gs = fxUniformTracks(eff).find(([k]) => k === 'globalSwitch'); if (!gs) return 0;
  const end = Math.max(1, ...fxUniformTracks(eff).map(([, t]) => t.clipEnd || 0)); let best = -1, fr = [];
  for (let f = 0; f <= end; f++) { const v = fxEvalTrack(gs[1], f); if (v == null) continue; if (v > best + 1e-6) { best = v; fr = [f]; } else if (Math.abs(v - best) <= 1e-6) fr.push(f); }
  return fr.length ? fr[Math.floor(fr.length / 2)] : 0;
}
function fxFrameFor(eff, mode, seconds, loopLen) {
  if (mode === 'steady') return fxSteadyFrame(eff);
  const end = Math.max(1, ...fxUniformTracks(eff).map(([, t]) => t.clipEnd || 0)), p = eff.play;
  const endEnter = p && p.enter ? p.enter[1] : end / 2, endExit = p && p.exit ? p.exit[1] : end;
  const t = loopLen > 0 ? seconds % loopLen : seconds;
  return Math.min(t * FX_FPS, mode === 'enterexit' ? endExit : endEnter);
}
// Uniform values: the node's own values, then the animated ones for this frame. Engine uniforms (time, resolution ...) are added by FxPass.
function fxValues(eff, o) {
  const v = {};
  for (const [k, val] of Object.entries(eff.uniforms || {})) if (typeof val === 'number' || Array.isArray(val)) v[k] = Array.isArray(val) ? val.slice() : val;
  for (const [k, tr] of fxUniformTracks(eff)) { const x = fxEvalTrack(tr, o.frame); if (x != null) v[k] = x; }
  if (o.mode === 'off' && 'globalSwitch' in v) v.globalSwitch = 0;   // the page's own "effect off" value
  return v;
}

// ---------------------------------------------------------------- discovery in the captured page scripts
const fxNorm = t => t.includes('\\"') ? t.replace(/\\"/g, '"') : t;   // JSON stored inside a JS string literal has escaped quotes
function fxState() { return { presets: {}, glsl: [], seenGlsl: new Set() }; }
function fxScanText(t, st, out) {
  const hasShader = t.includes('gl_FragColor') || t.includes('"vertexShader"') || t.includes('\\"vertexShader\\"');
  const hasTrack = t.includes('material.uniforms.') || t.includes('timeline:') || t.includes('timeline\\":') || t.includes('"timeline"') || /\.(?:position|scale|quaternion|rotation)\\?"/.test(t);
  if (!hasShader && !hasTrack) return;
  const N = fxNorm(t);
  if (hasTrack) {
    // timeline headers  "live_video_calling":{"type":1,"start":0,"name":"live_video_calling"
    const heads = [];
      for (const m of N.matchAll(/\{\s*["']?type["']?\s*:\s*1\s*,\s*["']?start["']?\s*:\s*0\s*,\s*["']?name["']?\s*:\s*["']([^"']+)["']/g)) {
        // the timeline's key sits just before its "{": quoted or bare (minified). Only a short window is searched, so cost stays linear in the file size.
        const k = /(?:["']([^"']{1,200})["']|([^\s:{},"'\[\]]{1,200}))\s*:\s*$/.exec(N.slice(Math.max(0, m.index - 260), m.index));
        if (k && (k[1] || k[2]) === m[1]) {
          heads.push({ i: m.index - (k[0].length), name: m[1] });
          // the timeline's own cue points (\"cues\":[{\"frame\":90,\"method\":\"stop,...\"}]) sit before its clips; a \"stop\" cue is where the page holds the timeline
          const after = N.slice(m.index + m[0].length, m.index + m[0].length + 600), ce = after.search(/[\"']?clips[\"']?\s*:/), cm = /[\"']?cues[\"']?\s*:\s*\[/.exec(ce < 0 ? after : after.slice(0, ce));
          if (cm) { const r = parseJs(N, m.index + m[0].length + cm.index + cm[0].length - 1); if (r && Array.isArray(r[0])) (out.fxCues = out.fxCues || {})[m[1]] = r[0].filter(c => c && Number.isFinite(c.frame)).map(c => ({ frame: c.frame, method: String(c.method || '') })); }
        }
      }
    const tlAt = i => { let r = '*'; for (const h of heads) { if (h.i <= i) r = h.name; else break; } return r; };
    for (const m of N.matchAll(/["']?name["']?\s*:\s*"([^"]+?)\.(material\.uniforms\.[A-Za-z0-9_]+\.value|visible|position|scale|quaternion|rotation|trackTime_[A-Za-z0-9_]+|wiggle[A-Za-z]+)"/g)) {
      const s0 = N.lastIndexOf('{', m.index); if (s0 < 0) continue;
      const r = parseJs(N, s0); if (!r || !r[0] || !Array.isArray(r[0].data) || !r[0].data.length) continue;
      const o = r[0], tl = tlAt(m.index), segs = o.data.map(d => ({ start: d.start, end: d.end, frames: d.frames || (d.value !== undefined ? [d.value] : null), ease: d.ease }));
      if (segs.some(g => !g.frames)) continue;
      ((out.fxt[tl] = out.fxt[tl] || {})[m[1]] = out.fxt[tl][m[1]] || {})[m[2]] = { vt: o.valueType || 'f', segs, clipStart: o.clipStart, clipEnd: o.clipEnd, offset: Number.isFinite(o.start) ? o.start : 0 };   // offset = where the clip starts on the timeline (frames)
    }
    // spine animation tracks: {type:4,start:0,name:"main_kv",data:[{start:0,end:76,animation:"a",loop:true},{start:76,end:176,animation:"a2b"},...]}  (which animation each piece plays, when)
    for (const m of N.matchAll(/\{\s*["']?type["']?\s*:\s*4\s*,\s*["']?start["']?\s*:\s*-?\d+(?:\.\d+)?\s*,\s*["']?name["']?\s*:\s*"([^"]+)"/g)) {
      const r = parseJs(N, m.index); if (!r || !r[0] || !Array.isArray(r[0].data)) continue;
      const clips = r[0].data.filter(d => d && typeof d.animation === 'string' && d.animation).map(d => ({ start: d.start, end: d.end, animation: d.animation, loop: !!d.loop, time: Number.isFinite(d.time) ? d.time : 0, mix: Number.isFinite(d.mix) ? d.mix : 0, sync: d.sync !== false }));
      if (!clips.length) continue; const tl = tlAt(m.index), track = Math.max(0, Math.floor(Number(r[0].track) || 0)), sch = { start: r[0].start || 0, clips };
      // One rig can have several of these, one per Spine track (track 0 = body, 1+ = layered extras such as blinks / expressions). They are kept
      // apart: track 0 is the schedule itself ({start, clips}, empty when the timeline only drives extra tracks), the rest go in layers[track].
      const node = ((out.fxs = out.fxs || {})[tl] = out.fxs[tl] || {})[m[1]] = out.fxs[tl][m[1]] || { start: 0, clips: [] };
      if (track === 0) Object.assign(node, sch); else (node.layers = node.layers || {})[track] = sch;
    }
    // spine skin tracks: {type:6,start:0,name:"p3_SKK",data:[{start:0,end:0,skin:"Attack_1_Slime"}],resetSlot:true}  (which skin the rig wears, when). Kept on the rig's own schedule above.
    for (const m of N.matchAll(/\{\s*["']?type["']?\s*:\s*6\s*,\s*["']?start["']?\s*:\s*-?\d+(?:\.\d+)?\s*,\s*["']?name["']?\s*:\s*"([^"]+)"/g)) {
      const r = parseJs(N, m.index); if (!r || !r[0] || !Array.isArray(r[0].data)) continue;
      const clips = r[0].data.filter(d => d && typeof d.skin === 'string' && d.skin).map(d => ({ start: Number(d.start) || 0, end: Number(d.end) || 0, skin: d.skin }));
      if (!clips.length) continue; const tl = tlAt(m.index);
      const node = ((out.fxs = out.fxs || {})[tl] = out.fxs[tl] || {})[m[1]] = out.fxs[tl][m[1]] || { start: 0, clips: [] };
      node.skins = { start: Number(r[0].start) || 0, reset: r[0].resetSlot !== false, clips };   // resetSlot (default true): after a switch the slots go back to their setup attachments
    }
    // how the page plays them:  calling:{timeline:"live_video_calling",enter:[0,10],exit:[10,20]}
    for (const m of N.matchAll(/["']?timeline["']?\s*:\s*"([^"]+)"\s*,\s*["']?enter["']?\s*:\s*\[\s*(\d+)\s*,\s*(\d+)\s*\]\s*,\s*["']?exit["']?\s*:\s*\[\s*(\d+)\s*,\s*(\d+)\s*\]/g))
      out.fxPlay[m[1]] = { enter: [+m[2], +m[3]], exit: [+m[4], +m[5]] };
  }
  if (t.includes('textureParameterMap')) for (const m of N.matchAll(/["']?textureParameterMap["']?\s*:\s*\{/g)) { const r = parseJs(N, m.index + m[0].length - 1); if (r && r[0] && typeof r[0] === 'object') out.texParams = { ...(out.texParams || {}), ...r[0] }; }
  if (typeof partScanAssets === 'function' && (t.includes('data:image/') || t.includes('type:\"image\"') || t.includes('type:"image"'))) partScanAssets(t, st);
  if (hasShader) {
    // material presets  "tex_glitch":{"vertexShader":"tex_glitch_vert","fragmentShader":"tex_glitch_frag",..."uniforms":[...],"defines":{...}}
    for (const m of N.matchAll(/"([A-Za-z0-9_]+)"\s*:\s*\{\s*"vertexShader"\s*:/g)) {
      const r = parseJs(N, m.index + m[0].indexOf('{')); if (!r || !r[0] || !Array.isArray(r[0].uniforms)) continue;
      st.presets[m[1]] = { defines: r[0].defines || {}, uniforms: r[0].uniforms, vs: r[0].vertexShader, fs: r[0].fragmentShader, blending: r[0].blending };
    }
    // GLSL sources: webpack stores each as   function(e,t){e.exports="...";}
    for (const m of t.matchAll(/exports\s*=\s*(["'`])/g)) {
      const a = m.index + m[0].length, b = litEnd(t, a, m[1]); if (b < 0 || b - a < 80 || b - a > 60000) continue;
      const raw = t.slice(a, b); if (!raw.includes('void main')) continue;
      const isFrag = raw.includes('gl_FragColor'), isPart = !isFrag && raw.includes('gl_Position') && raw.includes('posFract'); if (!isFrag && !isPart) continue;
      const src = unesc(raw).replace(/\\t/g, '\t').replace(/\\n/g, '\n'), names = new Set();   // (some pages double-escape tabs inside the GLSL)
      for (const u of src.matchAll(/uniform\s+(?:lowp\s+|mediump\s+|highp\s+)?[a-z0-9]+\s+([A-Za-z_]\w*)/g)) names.add(u[1]);
      (st.seq = st.seq || []).push({ vert: isPart, src, names, n: st.seq ? st.seq.length : 0 });   // every shader module in file order (not de-duplicated): pairs a vertex shader with the fragment shader after it
      if (!isFrag || st.seenGlsl.has(raw)) continue; st.seenGlsl.add(raw);
      st.glsl.push({ src, names });
    }
  }
}
// Pair every shader-material cache container used by the scenes with the fragment shader whose uniforms it feeds.
function fxFinish(st, out) {
  const nodeKeys = {}, cacheMats = new Set();   // cacheMats: materials of cache containers AND of mask containers (both draw an offscreen group through a page shader)
  (function walk(ns) { for (const n of ns || []) {
    const mat = (n.material || [])[0] || {}, isCache = (n.modifier || []).some(x => /^(?:cacheContainer(?:_pro)?|maskContainer)$/.test(x.id || ''));
    if (mat.id) { const ks = nodeKeys[mat.id] = nodeKeys[mat.id] || new Set(); for (const u of mat.uniforms || []) ks.add(u.key); if (isCache) cacheMats.add(mat.id); }
    walk(n.children);
  } })(out.scenes.flatMap(s => s.children || []));
  for (const id of cacheMats) {
    if (/^CACHE_/.test(id)) continue;   // the engine's built-in multi-feature cache shaders (shadow/blur/mask) are a different family
    const p = st.presets[id], known = new Set([...(p ? p.uniforms.map(u => u.key) : []), ...(nodeKeys[id] || [])]); let best = null, bs = 0;
    for (const g of st.glsl) {
      const declared = [...g.names]; if (!declared.every(n => known.has(n) || FX_ENGINE_UNIFORMS.has(n))) continue;   // every uniform it reads must be fed by this material
      const own = declared.filter(n => known.has(n) && !FX_ENGINE_UNIFORMS.has(n)).length; if (own > bs) { bs = own; best = g; }
    }
    if (!best) continue;
    const uniforms = {}, types = {}; for (const u of (p ? p.uniforms : [])) { uniforms[u.key] = u.value; types[u.key] = u.type; }
    out.fxMat[id] = { frag: best.src, defines: p ? p.defines : {}, uniforms, types };
  }
}
// The scene (if any) that draws `sceneId` into a buffer, and the nearest shader cache container above that draw call.
function fxFindHost(layouts, sceneId) {
  for (const sc of layouts.scenes || []) {
    if (sc.id === sceneId) continue; let hit = null;
    (function walk(ns, chain) { for (const n of ns || []) {
      if (hit) return;
      const ds = (n.modifier || []).find(m => m.id === 'drawScene' && m.data && (m.data.id === sceneId || m.data.bufferId === sceneId));
      if (ds) { hit = { draw: n, chain }; return; }
      walk(n.children, [...chain, n]);
    } })(sc.children, []);
    if (!hit) continue;
    for (let k = hit.chain.length - 1; k >= 0; k--) {
      const a = hit.chain[k], mat = (a.material || [])[0] || {};
      if ((a.modifier || []).some(x => /^cacheContainer(?:_pro)?$/.test(x.id || '')) && mat.id && !/^CACHE_/.test(mat.id) && layouts.fxMat && layouts.fxMat[mat.id]) {
        const entry = fxEntryFromNode(a), fxt = layouts.fxt || {};
        // the timeline that shows this scene: the one that animates the drawing node AND the effect node
        let tl = Object.keys(fxt).find(t => fxt[t][a.name] && fxt[t][hit.draw.name]) || entry.play;
        return { scene: sc.id, node: a, draw: hit.draw, entry, timeline: tl };
      }
    }
  }
  return null;
}
function fxEntryFromNode(n) {
  const mat = (n.material || [])[0] || {}, uniforms = {}, types = {}; for (const u of mat.uniforms || []) { uniforms[u.key] = u.value; types[u.key] = u.type; }
  const pt = (n.modifier || []).find(m => m.id === 'playTimeline');
  return { material: mat.id || null, defines: mat.defines || {}, uniforms, types, node: n.name || '', play: pt && pt.data && pt.data.trackName || null };
}
// A serialisable effect: everything the renderer needs, no reference to the page scripts.
function fxResolve(layouts, entry, timeline) {
  const m = entry && entry.material && layouts.fxMat && layouts.fxMat[entry.material]; if (!m) return null;
  const tl = timeline || entry.play, tr = (layouts.fxt && layouts.fxt[tl] && layouts.fxt[tl][entry.node]) || {}, tracks = {};
  for (const [p, t] of Object.entries(tr)) if (/^material\.uniforms\./.test(p)) tracks[p] = t;
  return { material: entry.material, node: entry.node, frag: m.frag, defines: { ...m.defines, ...entry.defines }, uniforms: { ...m.uniforms, ...entry.uniforms }, types: { ...m.types, ...(entry.types || {}) },
    timeline: tl || null, tracks, play: (layouts.fxPlay && layouts.fxPlay[tl]) || null, mode: 'enter' };
}
const fxEffOf = l => l && (l.fxEffect || (() => { const c = l.cacheEffects && l.cacheEffects[l.cacheEffects.length - 1]; return c && c.frag ? c : null; })()) || null;

// ---------------------------------------------------------------- GL: run the page's fragment shader over an offscreen image
function fxGlsl(src, defines, straight) {
  // GLSL ES 1.00 wants plain ASCII; the page's comments contain emoji and CJK text
  let s = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').replace(/[^\x00-\x7F]/g, '');
  const def = new Map(Object.entries(defines || {}));
  // identifiers used in `#if A != 0` that nothing defines would be an error in GLSL ES: treat them as 0, like the page's own presets do
  for (const m of s.matchAll(/^\s*#\s*(?:el)?if\b(.*)$/gm)) for (const id of m[1].replace(/defined\s*\(\s*\w+\s*\)/g, '').match(/\b[A-Za-z_]\w*\b/g) || []) if (!def.has(id)) def.set(id, 0);
  // Render in the scene frame's own coordinates (the page's screen is the whole canvas): window position -> frame position, frame uv -> image uv
  s = s.replace(/gl_FragCoord/g, 'fxFC').replace(/texture2D\(\s*diffuse\s*,/g, 'fxSample(');
  if (straight) {
    // The offscreen image holds PREMULTIPLIED colour, but a page shader that scales alpha (a mask, a fade) expects straight colour:
    // un-premultiply what it samples and premultiply what it writes, so the blend below stays correct.
    s = s.replace(/void\s+main\s*\(\s*\)\s*\{/, 'vec4 fxSample(vec2 uv){ vec4 c = texture2D(diffuse, uFxMap.xy + uv * uFxMap.zw); if (c.a > 0.0) c.rgb /= c.a; return c; }\nvoid fxOrigMain(){');
    s += '\nvoid main(){ fxFC = vec4(gl_FragCoord.xy - uFxOrigin, gl_FragCoord.zw); fxOrigMain(); gl_FragColor.rgb *= gl_FragColor.a; }\n';
  } else
  s = s.replace(/void\s+main\s*\(\s*\)\s*\{/, 'vec4 fxSample(vec2 uv){ return texture2D(diffuse, uFxMap.xy + uv * uFxMap.zw); }\nvoid main(){ fxFC = vec4(gl_FragCoord.xy - uFxOrigin, gl_FragCoord.zw);');
  const head = '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n' + [...def].map(([k, v]) => `#define ${k} ${typeof v === 'boolean' ? +v : v}`).join('\n') +
    '\nuniform vec2 uFxOrigin;\nuniform vec4 uFxMap;\nvec4 fxFC;\nvec4 fxSample(vec2 uv);\n';
  return head + s;
}
const FX_VERT = 'attribute vec2 aPos;\nuniform vec4 uFxUvMap;\nvarying vec2 vUv;\nvoid main(){ vec2 c = aPos * 0.5 + 0.5; vUv = uFxUvMap.z > 0.0 ? (c - uFxUvMap.xy) / uFxUvMap.zw : c; gl_Position = vec4(aPos, 0.0, 1.0); }';

class FxPass {
  constructor(gl) { this.gl = gl; this.progs = new Map(); this.imgs = new Map(); this.empty = null; this.buf = null; this.bad = new Set(); }
  has(id, clamp) { return this.imgs.has(clamp ? id + '#c' : id); }
  setImage(id, el, clamp) {
    const gl = this.gl, tex = gl.createTexture(), pot = n => (n & (n - 1)) === 0, gl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext, ok = gl2 || (pot(el.naturalWidth || el.width) && pot(el.naturalHeight || el.height));
    gl.activeTexture(gl.TEXTURE0 + 7); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, el); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);   // three.js flips uploaded images by default
    // masks are always clamped (three.js clamps unless the page asks for repeat)
    const wrap = ok && !clamp ? gl.REPEAT : gl.CLAMP_TO_EDGE; gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0); this.imgs.set(clamp ? id + '#c' : id, tex);
  }
  emptyTex() {   // an unset sampler reads transparent black, like the page's engine
    if (this.empty) return this.empty; const gl = this.gl, t = this.empty = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + 7); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0); return t;
  }
  program(eff) {
    const key = (eff.straight ? 'S' : 'N') + eff.frag + JSON.stringify(eff.defines || {}); let p = this.progs.get(key); if (p) return p;
    const gl = this.gl, mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { const e = gl.getShaderInfoLog(s); gl.deleteShader(s); throw new Error('shader compile: ' + e); } return s; };
    const prog = gl.createProgram(), vs = mk(gl.VERTEX_SHADER, FX_VERT), fs = mk(gl.FRAGMENT_SHADER, fxGlsl(eff.frag, eff.defines, eff.straight));
    gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.bindAttribLocation(prog, 0, 'aPos'); gl.linkProgram(prog); gl.deleteShader(vs); gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { const e = gl.getProgramInfoLog(prog); gl.deleteProgram(prog); throw new Error('shader link: ' + e); }
    const uniforms = [], n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const u = gl.getActiveUniform(prog, i), name = u.name.replace(/\[0\]$/, ''); uniforms.push({ name, type: u.type, loc: gl.getUniformLocation(prog, u.name) }); }
    p = { prog, uniforms }; this.progs.set(key, p); return p;
  }
  // o: {src: WebGLTexture of the offscreen image, vals, time, opacity, W, H (canvas px), frame:{x,y,w,h} (scene frame in canvas px)}
  draw(eff, o) {
    const gl = this.gl, P = this.program(eff), fw = Math.max(1, o.frame.w), fh = Math.max(1, o.frame.h);
    if (!this.buf) { this.buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW); }
    const eng = { time: o.time, resolution: [fw, fh], bufferSize: [fw, fh], delta: 0.016, fps: 1, mouse: [0, 0], offset: [0, 0], mouseDelta: [0, 0], opacity: o.opacity,
      uFxOrigin: [o.frame.x, o.frame.y], uFxMap: [o.frame.x / o.W, o.frame.y / o.H, fw / o.W, fh / o.H], uFxUvMap: o.uvMap || [0, 0, 0, 0] };
    gl.useProgram(P.prog); let unit = 1; const used = [];
    for (const u of P.uniforms) {
      const v = u.name in eng ? eng[u.name] : o.vals[u.name];   // engine-owned uniforms (time, resolution, opacity ...) first, then the page's own values
      if (u.type === gl.SAMPLER_2D) {
        let tex = u.name === 'diffuse' ? o.src : null; if (!tex) { const id = eff.uniforms && eff.uniforms[u.name]; tex = typeof id === 'string' && this.imgs.get(eff.clamp ? id + '#c' : id) || this.emptyTex(); }
        gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(u.loc, unit); used.push(unit++); continue;
      }
      if (v === undefined || v === null) continue;
      const a = Array.isArray(v) ? v : [v];
      if (u.type === gl.FLOAT) gl.uniform1f(u.loc, a[0]); else if (u.type === gl.FLOAT_VEC2) gl.uniform2f(u.loc, a[0] || 0, a[1] || 0); else if (u.type === gl.FLOAT_VEC3) gl.uniform3f(u.loc, a[0] || 0, a[1] || 0, a[2] || 0);
      else if (u.type === gl.FLOAT_VEC4) gl.uniform4f(u.loc, a[0] || 0, a[1] || 0, a[2] || 0, a[3] || 0); else if (u.type === gl.INT || u.type === gl.BOOL) gl.uniform1i(u.loc, a[0] | 0);
    }
    // The offscreen image holds premultiplied colour (Spine drew it with alpha blending into an empty target), so composite it premultiplied:
    // colour * opacity + backdrop * (1 - alpha * opacity). The shader already scales alpha by `opacity`.
    const bo = eff.straight ? 1 : o.opacity;   // a straight-alpha shader has already folded `opacity` into its output
    gl.enable(gl.BLEND); gl.blendColor(bo, bo, bo, bo); gl.blendFuncSeparate(gl.CONSTANT_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (o.tris && o.tris.length >= 6) {   // only where this triangle mesh covers the screen (a mask plane's own shape; NDC x,y pairs)
      if (!this.tbuf) this.tbuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.tbuf); gl.bufferData(gl.ARRAY_BUFFER, o.tris, gl.DYNAMIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.disable(gl.CULL_FACE); gl.drawArrays(gl.TRIANGLES, 0, o.tris.length / 2);
    } else {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buf); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.disableVertexAttribArray(0); gl.bindBuffer(gl.ARRAY_BUFFER, null);
    for (const u of used) { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, null); }
    gl.activeTexture(gl.TEXTURE0); gl.useProgram(null);
  }
  dispose() {
    const gl = this.gl; try { for (const p of this.progs.values()) gl.deleteProgram(p.prog); for (const t of this.imgs.values()) gl.deleteTexture(t); if (this.empty) gl.deleteTexture(this.empty); if (this.buf) gl.deleteBuffer(this.buf); if (this.tbuf) gl.deleteBuffer(this.tbuf); } catch {}
    this.progs.clear(); this.imgs.clear(); this.empty = null; this.buf = null; this.tbuf = null;
  }
}

// ---------------------------------------------------------------- mask containers (the engine's MASK_CONTAINER material)
// A mask container draws its children into an offscreen image, then shows that image with its alpha multiplied by a texture sampled at
// (plane uv + maskOffset). The page's own GLSL is used when the capture has it; this copy of the engine's shader is the fallback for captures
// that only hold the scene data. maskCurve = (bias, exponent), so animating its bias is how pages iris / spotlight / wipe a scene in.
const FX_MASK_FRAG = [
  'uniform sampler2D diffuse;', 'uniform vec2 resolution;', 'uniform float opacity;',
  '#if USE_MASK > 0', 'uniform sampler2D mask;', 'uniform vec2 maskCurve;', 'uniform vec2 maskOffset;', 'uniform float maskAngle;', 'varying vec2 vUv;', '#endif',
  '#if USE_MASK == 1', 'vec2 rotate2D(vec2 pos, float ang){ float c = cos(ang), s = sin(ang); return mat2(c, -s, s, c) * pos; }',
  '#elif USE_MASK > 1', 'uniform vec2 feather;', 'vec2 gridUv(float time, vec2 uv, vec2 grid){ vec2 g = uv / grid; float gx = floor(fract(time) * grid.x) / grid.x; float gy = 1. - (floor(fract(time / grid.y) * grid.y) + 1.) / grid.y; return vec2(gx, gy) + g; }', '#endif',
  '#if USE_MASK == 3', 'float median(vec3 c){ return max(min(c.r, c.g), min(max(c.r, c.g), c.b)); }', '#endif',
  'void main() {', '  vec2 uv = gl_FragCoord.xy / resolution;', '  gl_FragColor = texture2D(diffuse, uv);', '  gl_FragColor.a *= opacity;', '  #if USE_MASK > 0',
  '    #if USE_MASK == 1', '      float a = texture2D(mask, rotate2D(vUv, maskAngle) + maskOffset)[MASK_CHANNEL];',
  '    #elif USE_MASK == 2', '      float a = texture2D(mask, gridUv(maskAngle, vUv, maskOffset))[MASK_CHANNEL];', '      a = smoothstep(feather.x, feather.y, a);',
  '    #elif USE_MASK == 3', '      float a = median(texture2D(mask, gridUv(maskAngle, vUv, maskOffset)).rgb);', '      a = smoothstep(feather.x, feather.y, a);', '    #endif',
  '    #if INVERSE_MASK == 1', '      a = 1. - a;', '    #endif',
  '    gl_FragColor.a *= pow(min(1., max(0., a + maskCurve.x)), maskCurve.y);', '  #endif', '}'].join('\n');
const FX_MASK_DEFAULTS = { defines: { MASK_CHANNEL: 3, USE_MASK: 0, INVERSE_MASK: 0 }, uniforms: { maskAngle: 0, maskOffset: [0, 0], opacity: 1, maskCurve: [0, 1], feather: [0, 1] }, types: { mask: 't', maskAngle: 'f', maskOffset: 'v2', opacity: 'f', maskCurve: 'v2', feather: 'v2' } };
// A serialisable mask effect for one mask-container node: shader, defines, uniforms and the node's own animated uniform tracks (timeline tl).
function fxMaskEffect(layouts, node, tl) {
  const mat = (node.material || [])[0] || {}, m = layouts && layouts.fxMat && layouts.fxMat[mat.id], uniforms = { ...FX_MASK_DEFAULTS.uniforms, ...(m ? m.uniforms : {}) }, types = { ...FX_MASK_DEFAULTS.types, ...(m ? m.types : {}) };
  for (const u of mat.uniforms || []) { uniforms[u.key] = u.value; types[u.key] = u.type; }
  const tr = (layouts && layouts.fxt && tl && layouts.fxt[tl] && layouts.fxt[tl][node.name]) || {}, tracks = {};
  for (const [p, t] of Object.entries(tr)) if (/^material\.uniforms\./.test(p)) tracks[p] = t;
  return { material: mat.id || 'MASK_CONTAINER', node: node.name || '', frag: m ? m.frag : FX_MASK_FRAG, defines: { ...FX_MASK_DEFAULTS.defines, ...(m ? m.defines : {}), ...(mat.defines || {}) }, uniforms, types, tracks, timeline: tl || null, straight: true, clamp: true };
}

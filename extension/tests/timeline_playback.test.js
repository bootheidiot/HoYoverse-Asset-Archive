// Page timelines drive Spine rigs: crossfades (`mix`), clips that carry on, skin tracks.
// Runs the extension's own scripts (spine runtime, core, fx, timeline, engine) in Node, with a tiny hand-written skeleton: no browser, no WebGL.
//   node --test tests/
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..');

function load() {
  const noop = () => {};
  const ctx = vm.createContext({ console, Math, JSON, Float32Array, Uint8Array, Uint16Array, Int16Array, Int32Array, Uint32Array, Float64Array, Array, Object, Number, String, Map, Set, WeakMap, Error, Date, ArrayBuffer, DataView, Symbol, Promise, TextDecoder, TextEncoder, RegExp, isFinite, parseInt, parseFloat, setTimeout, clearTimeout,
    document: { createElement: () => ({ getContext: () => null, style: {} }), addEventListener: noop }, navigator: { userAgent: 'node' }, WebGLRenderingContext: function () {}, WebGL2RenderingContext: function () {}, HTMLCanvasElement: function () {}, HTMLImageElement: function () {}, Image: function () {}, requestAnimationFrame: () => 0, addEventListener: noop, removeEventListener: noop, localStorage: {}, chrome: {} });
  ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
  for (const f of ['lib/spine-webgl.min.js', 'core.js', 'fx.js', 'timeline.js', 'engine.js']) vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  return ctx;
}
const ctx = load(), run = code => vm.runInContext(code, ctx);

// A rig with two bones' worth of motion we can read back: "A" holds x = 0, "B" holds x = 100, "C" runs x = 100 * seconds (0..200 over two seconds). Skins "red" and "blue".
const SKELETON = { skeleton: { spine: '4.2.0' }, bones: [{ name: 'root' }, { name: 'b', parent: 'root' }], slots: [], skins: [{ name: 'default' }, { name: 'red' }, { name: 'blue' }],
  animations: {
    A: { bones: { b: { translate: [{ time: 0, x: 0 }, { time: 2, x: 0 }] } } },
    B: { bones: { b: { translate: [{ time: 0, x: 100 }, { time: 2, x: 100 }] } } },
    C: { bones: { b: { translate: [{ time: 0, x: 0 }, { time: 2, x: 200 }] } } } } };

// The real Viewer's rig methods (switchTo, play, setTrack, setSkin, pose ...) on a real Spine skeleton, without the WebGL half of the constructor.
function rig() {
  ctx.__json = SKELETON;
  return run(`(() => {
    const S = spine, data = new S.SkeletonJson({}).readSkeletonData(__json), v = Object.create(Viewer.prototype);
    Object.assign(v, { data, sk: new S.Skeleton(data), asd: new S.AnimationStateData(data), hidden: new Set(), hiddenAttachments: new Map(), sway: null, swayT: 0, loop: true, paused: false, speed: 1, entry: null, name: null });
    v.st = new S.AnimationState(v.asd); v.sk.setToSetupPose(); v.st.setAnimation(0, 'A', true); v.entry = v.st.getCurrent(0); v.name = 'A';
    return v; })()`);
}
const clip = (start, end, animation, extra = {}) => ({ start, end, animation, loop: true, time: 0, mix: 0, sync: false, ...extra });
// Plays a schedule the way Scene.step + applyTimeline do each frame (advance the animation state by dt, then drive the rig from the timeline clock), returns x of bone b after each call.
function player(sp, v = rig()) {
  const o = { v }, X = () => { v.st.apply(v.sk); return v.sk.findBone('b').x; };
  return { o, v, x: X,
    at(frame, dt = 1 / 30) { if (dt) v.st.update(dt); ctx.__a = [o, sp, frame, 0, 1, []]; run('tlDriveRig(...__a)'); return X(); } };
}
const play = (p, from, to) => { let x; for (let f = from; f <= to; f++) x = p.at(f); return x; };
const near = (a, b, tol = 2) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);

test('a clip with a mix crossfades into its animation instead of cutting to it', () => {
  const p = player({ start: 0, clips: [clip(0, 30, 'A'), clip(30, 90, 'B', { mix: 0.5 })] });
  near(play(p, 0, 30), 0);                       // A is playing: x = 0
  near(p.at(31), 100 * (1 / 30) / 0.5, 3);       // one frame into a 0.5 s crossfade: a little way towards B (~7), not 100
  near(play(p, 32, 37), 50, 6);                  // 0.25 s in: halfway
  near(play(p, 38, 50), 100);                    // done by 0.5 s
});

test('mix 0 still cuts, as the page does', () => {
  const p = player({ start: 0, clips: [clip(0, 30, 'A'), clip(30, 90, 'B', { mix: 0 })] });
  play(p, 0, 30);
  near(p.at(31), 100);
});

test('the crossfade follows the timeline clock: stepping to a frame without time passing shows the same blend', () => {
  const p = player({ start: 0, clips: [clip(0, 30, 'A'), clip(30, 90, 'B', { mix: 0.5 })] });
  play(p, 0, 30); p.at(31);                      // enters the crossfade
  near(p.at(37.5, 0), 50, 1);                    // paused, scrubbed 0.25 s into the clip (no st.update): still half way
  near(p.at(45, 0), 100, 1);                     // and 0.5 s: finished
});

test('a jump (scrub, restart) starts the clip clean, no crossfade from wherever the rig was', () => {
  const p = player({ start: 0, clips: [clip(0, 30, 'A'), clip(30, 90, 'B', { mix: 0.5 })] });
  near(p.at(60), 100);                           // straight into clip 1 from the start state: no blend with A
});

test('the next clip playing the same animation carries on instead of restarting it', () => {
  const sp = sync => ({ start: 0, clips: [clip(0, 30, 'C'), clip(30, 90, 'C', { mix: 0.3, sync })] });
  const p = player(sp(false));
  near(play(p, 0, 30), 100);                     // C at 1 s: x = 100
  near(play(p, 31, 33), 110, 2);                 // keeps going: 1.1 s -> 110 (a restart would read ~10)
  near(play(p, 34, 54), 180, 3);                 // and stays on its own course: 1.8 s -> 180 (C is 2 s long, so it wraps to 0 at frame 60)
  const q = player(sp(true));                    // a sync clip is pinned to the clip's own time: that is what the page does
  play(q, 0, 30);
  near(play(q, 31, 33), 10, 2);
});

test('looping and non-looping versions of one animation are different clips (the page re-sets the track)', () => {
  const p = player({ start: 0, clips: [clip(0, 30, 'C'), clip(30, 90, 'C', { loop: false, mix: 0.4 })] });
  play(p, 0, 30);
  p.at(31);
  assert.equal(p.v.entry.loop, false);
});

test('extra tracks crossfade too', () => {
  const sp = { start: 0, clips: [clip(0, 90, 'A')], layers: { 1: { start: 0, clips: [clip(0, 30, 'A'), clip(30, 90, 'B', { mix: 0.5 })] } } };
  const p = player(sp);
  const e0 = (play(p, 0, 31), p.v.st.getCurrent(1));
  assert.ok(e0 && e0.mixingFrom && e0.mixDuration === 0.5);
});

test('a skin track switches the rig\'s skin, holding the first before it starts and the last after it ends', () => {
  const sp = { start: 0, clips: [clip(0, 90, 'A')], skins: { start: 10, reset: true, clips: [{ start: 0, end: 0, skin: 'red' }, { start: 30, end: 30, skin: 'blue' }] } };
  const p = player(sp), name = () => p.v.sk.skin && p.v.sk.skin.name;
  p.at(0); assert.equal(name(), 'red');          // before its first clip
  p.at(25); assert.equal(name(), 'red');
  p.at(41); assert.equal(name(), 'blue');        // 10 + 30
  p.at(500); assert.equal(name(), 'blue');
  p.at(5); assert.equal(name(), 'red');          // scrubbing back
  assert.equal(run('tlSkin({clips:[]}, 3)'), null); assert.equal(run('tlSkin({}, 3)'), null);
  const u = player({ start: 0, clips: [clip(0, 9, 'A')], skins: { start: 0, clips: [{ start: 0, end: 0, skin: 'nope' }] } }); u.at(1);
  assert.ok(u.v.sk.skin == null || u.v.sk.skin.name !== 'nope');   // an unknown skin changes nothing
});

test('the scanner reads skin tracks and keeps every clip field', () => {
  const src = `var T={"Attack":{"type":1,"start":0,"name":"Attack","loop":false,"cues":[],"clips":[`
    + `{"type":4,"start":0,"name":"rig","loop":false,"data":[{"start":0,"end":3,"animation":"A","time":0,"mix":0.1,"loop":true,"sync":true},{"start":3,"end":70,"animation":"B","time":0,"mix":0.2,"loop":true,"sync":false}],"clipStart":0,"clipEnd":70,"sync":true,"track":0},`
    + `{"type":6,"start":0,"name":"rig","loop":false,"data":[{"start":0,"end":0,"skin":"red"}],"clipStart":0,"clipEnd":0,"resetSlot":true},`
    + `{"type":6,"start":0,"name":"only_skin","loop":false,"data":[{"start":0,"end":0,"skin":"blue"}],"clipStart":0,"clipEnd":0,"resetSlot":false}]}};var p={"timeline":"Attack"};`;
  ctx.__src = src;
  const out = run(`(() => { const o = { scenes: [], geo: {}, anim: {}, fxt: {}, fxPlay: {}, fxMat: {}, fxCues: {} }; fxScanText(__src, fxState(), o); return JSON.parse(JSON.stringify(o)); })()`);
  const rig = out.fxs.Attack.rig;
  assert.deepEqual(rig.clips.map(c => [c.animation, c.mix, c.sync]), [['A', 0.1, true], ['B', 0.2, false]]);
  assert.deepEqual(rig.skins, { start: 0, reset: true, clips: [{ start: 0, end: 0, skin: 'red' }] });
  assert.equal(out.fxs.Attack.only_skin.skins.reset, false);
  assert.deepEqual(out.fxs.Attack.only_skin.clips, []);          // a skin-only node has no animation schedule of its own
});

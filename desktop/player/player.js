'use strict';
// SpineWall player: runs a .spinewall package (already unpacked and served as plain files) with the same engine.js Studio uses.
// Query: pkg=<url of the package folder>  fps=<cap, 0 = every display refresh>  scale=<render scale>  fit=fill|fit|stretch  intro=0|1  debug=1
//        w=,h= fixed canvas size (testing)   manual=1 do not run the loop by itself (testing)
(() => {
  const q = new URLSearchParams(location.search);
  const OPT = { pkg: (q.get('pkg') || '').replace(/\/?$/, '/'), fps: +q.get('fps') || 0, scale: +q.get('scale') || 1, fit: q.get('fit') || 'fill', intro: q.get('intro') !== '0', lean: q.get('lean') === '1',
    w: +q.get('w') || 0, h: +q.get('h') || 0, manual: q.get('manual') === '1', debug: q.get('debug') === '1', hold: q.get('hold') === '1' };
  const cv = document.getElementById('cv'), dbg = document.getElementById('dbg');
  const wall = window.wall = { state: 'loading', error: null, fps: 0, man: null };
  let sc = null, cam = { x: 0, y: 0, w: 1, h: 1 }, paused = false, held = false, released = false, heldT = -1e9, last = performance.now(), frames = 0, fpsT = performance.now(), raf = 0;
  const probe = new PerfProbe(), limiter = new FrameLimiter(OPT.fps), peek = { max: 0 };   // peek: worst frame interval in the last second, for the debug overlay
  const fail = e => { wall.state = 'error'; wall.error = String(e && e.message || e); console.error(e); };
  addEventListener('error', e => { if (!wall.error) wall.error = e.message; });
  addEventListener('unhandledrejection', e => { if (!wall.error) wall.error = String(e.reason && e.reason.message || e.reason); });

  const getBlob = async u => { const r = await fetch(OPT.pkg + u); if (!r.ok) throw new Error('missing file ' + u); return r.blob(); };
  async function loadPackage() {
    const r = await fetch(OPT.pkg + 'wallpaper.json'); if (!r.ok) throw new Error('wallpaper.json not found at ' + OPT.pkg);
    const man = wall.man = await r.json(); if (man.format !== 1) throw new Error('this wallpaper needs a newer SpineWall (format ' + man.format + ')');
    PMA = !!man.pma;
    rigs = await Promise.all(man.rigs.map(async g => ({ name: g.name, ext: g.json ? 'json' : 'skel', spine: '',
      main: g.json ? await (await getBlob(g.main)).text() : await getBlob(g.main), atlas: await (await getBlob(g.atlas)).text(),
      pages: await Promise.all(g.pages.map(async p => ({ name: p.name, blob: await getBlob(p.file) }))) })));
    imgLib = await Promise.all(man.images.map(async i => { const blob = await getBlob(i.file); return { key: i.key, name: i.name, url: '', bytes: blob.size, blob }; }));
    scene.w = man.scene.w; scene.h = man.scene.h; scene.timeline = man.scene.timeline || null; scene.noWiggle = !!man.scene.noWiggle; scene.tlEdit = man.scene.tlEdit || null; scene.layers = man.scene.layers;
  }
  function camFor(W, H) {
    const A = W / H, a = scene.w / scene.h; let w = scene.w, h = scene.h;
    if (OPT.fit === 'fill') { if (A > a) h = w / A; else w = h * A; } else if (OPT.fit === 'fit') { if (A > a) w = h * A; else h = w / A; }
    return { x: 0, y: 0, w, h };
  }
  function layout() {
    const dpr = window.devicePixelRatio || 1, W = OPT.w || Math.max(2, Math.round(innerWidth * dpr * OPT.scale)), H = OPT.h || Math.max(2, Math.round(innerHeight * dpr * OPT.scale));
    if (cv.width !== W || cv.height !== H) sc.setSize(W, H); cam = camFor(W, H);
  }
  function startClock() { sc.t = 0; if (scene.timeline && !OPT.intro) { const L = tlEditActive(scene.tlEdit) ? tlEditLength(scene.tlEdit, scene.timeline.end) : Infinity; sc.t = (isFinite(L) ? L : scene.timeline.end) / TL_FPS; } sc.step(0); }
  // hold=1 (the host's "hold intros until sign-in"): everything is loaded and frame 0 is on screen, but the clock doesn't run until release()
  function holdIntro() { held = OPT.hold && OPT.intro && !released && !!scene.timeline; }
  function frame(now) {
    raf = requestAnimationFrame(frame); if (paused) { last = now; return; }
    if (held) { last = now; if (now - heldT >= 500) { heldT = now; sc.render(scene.layers, cam); } return; }     // redraw now and then (resize, GPU reset), never step
    probe.tick();
    if (!limiter.tick(now)) return;
    const el = now - last;
    last = now; const t0 = performance.now(); sc.step(Math.min(0.1, el / 1000)); sc.render(scene.layers, cam); probe.frame(now, performance.now() - t0);
    peek.max = Math.max(peek.max, el);
    frames++; if (now - fpsT >= 1000) { wall.fps = Math.round(frames * 1000 / (now - fpsT)); frames = 0; fpsT = now; if (OPT.debug) dbg.textContent = `${wall.fps} fps  worst ${peek.max.toFixed(1)} ms  ${cv.width}x${cv.height}  t=${sc.t.toFixed(1)}s`; peek.max = 0; }
  }
  // ---- controls for the host app (and the tests)
  Object.assign(wall, {
    pause() { paused = true; }, resume() { paused = false; last = performance.now(); probe.resume(); limiter.reset(); },
    // frame-pacing stats since the last reset (see perf.js); the host app polls this with reset=true when started with --probe
    perf(reset) { const o = probe.summary(); o.paused = paused; o.fps_cap = OPT.fps; o.scale = OPT.scale; o.canvas = cv.width + 'x' + cv.height; o.lean = OPT.lean ? 1 : 0; if (reset) probe.reset(); return o; },
    setFps(n) { OPT.fps = +n || 0; limiter.setFps(OPT.fps); }, setScale(s) { OPT.scale = +s || 1; if (sc) layout(); }, setFit(f) { OPT.fit = f; if (sc) layout(); },
    restart(intro) { OPT.intro = intro !== false; if (sc) { sc.restart(); startClock(); held = held && OPT.intro && !!scene.timeline; } },
    release() { released = true; if (held) { held = false; last = performance.now(); probe.resume(); limiter.reset(); } return true; }, isHeld() { return held; },
    // deterministic stepping for tests: the first call renders frame 0, each further call advances 1/60 s
    stepFrames(n, dt = 1 / 60) { for (let i = 0; i < n; i++) sc.step(this._k++ ? dt : 0); sc.render(scene.layers, cam); return cv; }, _k: 0,
    canvas: cv,
  });
  if (OPT.debug) dbg.style.display = 'block';
  (async () => {
    try {
      await loadPackage();
      // lean GL: no copy of the finished frame kept (Studio needs it for exports, a wallpaper doesn't), no 4x MSAA, no depth/stencil buffers (a flat 2D scene uses neither)
      if (OPT.lean) window.SCENE_GL_OPTS = { preserveDrawingBuffer: false, antialias: false, depth: false, stencil: false };
      sc = new Scene(cv); sc.pma = PMA; await sc.sync(scene.layers); layout(); startClock(); holdIntro(); addEventListener('resize', layout);
      wall.state = 'ready'; document.title = 'SpineWall: ready'; if (!OPT.manual) raf = requestAnimationFrame(frame);
    } catch (e) { fail(e); }
  })();
})();

'use strict';
// SpineWall video player: plays one video file or animated GIF (served by the app from wherever it lives) behind the desktop icons.
// Query: src=<url of the file>  fit=fill|fit|stretch  img=1 (it is a GIF: show it with an <img>)
// It exposes the same `window.wall` surface as player.js, so the host app treats both players alike (state / error / pause / resume / setFit...).
// Frame rate and render scale belong to the Spine renderer: here they are accepted and ignored.
(() => {
  const q = new URLSearchParams(location.search);
  const v = document.getElementById('v'), g = document.getElementById('g'), f = document.getElementById('f');
  const isGif = q.get('img') === '1', src = q.get('src');
  const FIT = { fill: 'cover', fit: 'contain', stretch: 'fill' };            // same three choices as the Spine player: cover / contain / fill
  const wall = window.wall = { state: 'loading', error: null, fps: 0, kind: isGif ? 'gif' : 'video' };
  let paused = false;
  const MSG = { 1: 'playback was cancelled', 2: 'a network error interrupted the video', 3: 'the video is damaged or uses a format this player can’t decode', 4: 'this video format or codec isn’t supported (try an MP4 with H.264 or a WebM)' };
  const fail = m => { wall.state = 'error'; wall.error = m; };
  const ready = () => { if (wall.state !== 'error') { wall.state = 'ready'; document.title = 'SpineWall: ready'; } };
  addEventListener('unhandledrejection', e => { if (!wall.error) wall.error = String(e.reason && e.reason.message || e.reason); });

  let curFit = 'fill';
  // Pixel art stays crisp: Chromium smooths scaled pictures by default. A GIF is always shown with hard pixel edges (the CSS in video.html);
  // a video gets them only when the screen shows it at a whole-number zoom (2x, 3x...), where each source pixel is an exact block. Other zooms keep smooth scaling.
  const sharpen = () => {
    if (isGif || !v.videoWidth || !v.videoHeight) return;
    const sx = innerWidth * devicePixelRatio / v.videoWidth, sy = innerHeight * devicePixelRatio / v.videoHeight;
    const s = curFit === 'fit' ? [Math.min(sx, sy)] : curFit === 'stretch' ? [sx, sy] : [Math.max(sx, sy)];
    v.style.imageRendering = s.every(z => z >= 2 && Math.abs(z - Math.round(z)) < 0.02) ? 'pixelated' : 'auto';
  };
  const setFit = fit => { curFit = FIT[fit] ? fit : 'fill'; const o = FIT[fit] || 'cover'; v.style.objectFit = g.style.objectFit = f.style.objectFit = o; sharpen(); };
  let pause, resume;
  if (isGif) {
    // a GIF can't be paused, so "pause" freezes the current frame onto a canvas and unloads the GIF (no decoding while a game covers the desktop); "resume" reloads it
    v.style.display = 'none'; g.style.display = 'block';
    g.addEventListener('load', ready);
    g.addEventListener('error', () => fail('this GIF is damaged or can’t be decoded'));
    pause = () => { paused = true; if (g.naturalWidth) { f.width = g.naturalWidth; f.height = g.naturalHeight; f.getContext('2d').drawImage(g, 0, 0); f.style.display = 'block'; g.style.display = 'none'; g.removeAttribute('src'); } };
    resume = () => { paused = false; if (!g.getAttribute('src')) g.src = src; g.style.display = 'block'; f.style.display = 'none'; };
  } else {
    const play = () => { if (!paused) { const p = v.play(); if (p && p.catch) p.catch(e => { if (e && e.name !== 'AbortError' && wall.state !== 'error') console.warn('play() was refused:', e); }); } };
    v.addEventListener('error', () => fail(MSG[v.error && v.error.code] || 'the video can’t be played'));
    v.addEventListener('loadeddata', ready);
    v.addEventListener('loadedmetadata', sharpen);
    addEventListener('resize', sharpen);
    pause = () => { paused = true; v.pause(); };
    resume = () => { paused = false; play(); };
    wall.restart = () => { v.currentTime = 0; play(); };
    wall.video = v;
    if (src) { v.src = src; v.load(); play(); }
  }
  Object.assign(wall, { pause, resume, setFit, setFps() {}, setScale() {}, restart: wall.restart || (() => {}),
    perf() { return { paused, kind: wall.kind, fps_cap: 0, scale: 1, canvas: isGif ? g.naturalWidth + 'x' + g.naturalHeight : v.videoWidth + 'x' + v.videoHeight }; } });

  setFit(q.get('fit') || 'fill');
  if (!src) fail('nothing to play');
  else if (isGif) g.src = src;
})();

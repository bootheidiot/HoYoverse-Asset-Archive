'use strict';
// SpineWall perf probe: cheap frame-pacing statistics for the wallpaper loop. Not part of the extension's renderer (not synced), so it can change freely.
//
// What it measures, per rendered frame:
//   dt  = time since the previous rendered frame (from the rAF timestamp, so it includes anything that delayed the frame: GPU/compositor contention, GC, ...)
//   js  = how long step() + render() took on the page's main thread. This is only the *CPU side* of drawing (WebGL calls are queued to the GPU process),
//         so a normal js with a long dt means the time was lost outside our JS: the GPU/compositor was busy (typically the game), not our code.
// A "hitch" is a frame that arrived >1.5x later than the typical frame. A hitch is called "js" when our own JS was unusually slow around it
// (max of this and the previous frame's js > max(4 ms, 3x the median js)): that is the signature of garbage collection or heavy per-frame work.
// Hitches without that signature are "other" (waiting on the GPU / compositor / the OS scheduler).
class PerfProbe {
  constructor(max = 4000) { this.max = max; this.reset(); }
  reset() { this.dt = []; this.js = []; this.ticks = 0; this.dropped = 0; this.prev = 0; }
  resume() { this.prev = 0; }                                  // after a pause or a reload the first interval is meaningless
  tick() { this.ticks++; }                                     // every rAF callback, rendered or skipped by the fps cap
  frame(now, jsMs) {
    const dt = this.prev ? now - this.prev : 0; this.prev = now;
    if (!dt || dt > 2000) return;                              // first frame / came back from a long stall (sleep, pause): not a pacing sample
    if (this.dt.length >= this.max) { this.dropped++; return; }
    this.dt.push(dt); this.js.push(jsMs);
  }
  static pct(a, p) { if (!a.length) return 0; const s = Float64Array.from(a).sort(); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; }
  summary() {
    const dt = this.dt, js = this.js, n = dt.length, r = v => Math.round(v * 100) / 100, P = PerfProbe.pct;
    if (!n) return { frames: 0, ticks: this.ticks, dropped: this.dropped };
    let sum = 0, sq = 0; for (const v of dt) { sum += v; sq += v * v; }
    const mean = sum / n, med = P(dt, .5), jsMed = P(js, .5), hitchAt = med * 1.5, jsLimit = Math.max(4, jsMed * 3);
    let hitches = 0, hitchJs = 0, long40 = 0;
    for (let i = 0; i < n; i++) {
      if (dt[i] > 40) long40++;
      if (dt[i] > hitchAt) { hitches++; if (Math.max(js[i], i ? js[i - 1] : 0) > jsLimit) hitchJs++; }
    }
    return {
      frames: n, ticks: this.ticks, dropped: this.dropped,
      fps: r(n / (sum / 1000)), dt_p50: r(med), dt_p95: r(P(dt, .95)), dt_p99: r(P(dt, .99)), dt_max: r(Math.max(...dt)), dt_std: r(Math.sqrt(Math.max(0, sq / n - mean * mean))),
      hitches, hitches_js: hitchJs, hitches_other: hitches - hitchJs, long40,
      js_p50: r(jsMed), js_p99: r(P(js, .99)), js_max: r(Math.max(...js)),
    };
  }
}
// Frame-rate cap that works for ANY target, not just divisors of the display's refresh rate. The old check ("skip the tick if less than 1000/fps ms have passed since the last
// drawn frame") can only land on whole numbers of display ticks, so on a 60 Hz screen a cap of 45 ran at 30. This keeps a schedule instead: every drawn frame moves the next due
// time forward by exactly one interval, so the average rate matches the target (on a fixed-refresh display the spacing between frames is necessarily a little uneven).
class FrameLimiter {
  constructor(fps = 0) { this.setFps(fps); }
  setFps(fps) { this.fps = fps > 0 ? +fps : 0; this.due = 0; }     // 0 = no cap: draw on every display refresh
  reset() { this.due = 0; }                                         // after a pause
  tick(now) {                                                       // true = draw a frame at this rAF timestamp (ms)
    if (!this.fps) return true;
    const iv = 1000 / this.fps;
    if (!this.due) { this.due = now + iv; return true; }
    if (now < this.due - 1.5) return false;                         // 1.5 ms of slack for rAF timestamp jitter
    this.due += iv;
    if (this.due <= now) this.due = now + iv;                       // fell behind (a stall): carry on from here instead of drawing a burst to catch up
    return true;
  }
}
if (typeof module !== 'undefined' && module.exports) module.exports = { PerfProbe, FrameLimiter };
else { window.PerfProbe = PerfProbe; window.FrameLimiter = FrameLimiter; }

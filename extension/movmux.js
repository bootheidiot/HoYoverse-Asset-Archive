// Transparent MOV writer: QuickTime container + Apple Animation codec ('rle ', 32-bit ARGB).
// Animation is lossless and carries a real alpha channel. Premiere, After Effects, Final Cut, DaVinci Resolve,
// QuickTime Player and ffmpeg all read it. Written here because browsers have no encoder for any alpha-capable MOV codec.
// Every frame is a key frame (no inter-frame deltas), so the files seek and edit cleanly; run-length coding keeps flat areas small.
const MovMux = (() => {
  const u32 = v => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const u16 = v => [(v >>> 8) & 255, v & 255];
  const tag = s => [...s].map(c => c.charCodeAt(0));
  const len = parts => parts.reduce((a, p) => a + p.length, 0);
  const flat = b => (b instanceof Uint8Array ? Array.from(b) : Array.isArray(b) ? b.flatMap(flat) : [b]);   // nested arrays and child boxes -> plain bytes
  const box = (type, ...body) => { const parts = flat(body), n = parts.length + 8; return Uint8Array.from([...u32(n), ...tag(type), ...parts]); };

  // One frame of straight RGBA bytes -> one Animation chunk (a full-frame key frame).
  function encodeFrame(rgba, w, h) {
    let out = new Uint8Array(6 + h * (w * 5 + 2)), o = 6;   // worst case: every pixel its own 5-byte run, plus 2 bytes per line
    // A transparent pixel's colour is invisible; zeroing it makes long runs.
    const px = x => ((rgba[x + 3] << 24) | (rgba[x + 3] ? (rgba[x] << 16) | (rgba[x + 1] << 8) | rgba[x + 2] : 0)) >>> 0;
    const line = new Uint32Array(w);
    for (let y = 0; y < h; y++) {
      const base = y * w * 4;
      for (let x = 0; x < w; x++) line[x] = px(base + x * 4);
      out[o++] = 1;   // skip code: start at the first pixel
      let x = 0;
      while (x < w) {
        let run = 1; while (x + run < w && run < 127 && line[x + run] === line[x]) run++;
        if (run >= 2) {   // repeat run: negative count, then one pixel
          out[o++] = 256 - run; const v = line[x]; out[o++] = v >>> 24; out[o++] = (v >>> 16) & 255; out[o++] = (v >>> 8) & 255; out[o++] = v & 255; x += run;
        } else {   // literal: up to 127 pixels, stopping where a run of 2+ begins
          let n = 1; while (x + n < w && n < 127 && !(x + n + 1 < w && line[x + n + 1] === line[x + n])) n++;
          out[o++] = n;
          for (let i = 0; i < n; i++) { const v = line[x + i]; out[o++] = v >>> 24; out[o++] = (v >>> 16) & 255; out[o++] = (v >>> 8) & 255; out[o++] = v & 255; }
          x += n;
        }
      }
      out[o++] = 255;   // end of line (-1)
    }
    if (o & 1) out[o++] = 0;   // chunks are padded to an even length
    out[0] = (o >>> 24) & 255; out[1] = (o >>> 16) & 255; out[2] = (o >>> 8) & 255; out[3] = o & 255;   // total size, this field included; header (bytes 4-5) stays 0 = whole frame
    return out.slice(0, o);
  }

  // create({ width, height, fps }) -> { addFrame(rgba), finish() -> Blob }.  rgba: width*height*4 straight (non-premultiplied) bytes.
  function create({ width, height, fps }) {
    const chunks = [], sizes = [];
    return {
      addFrame(rgba) { const c = encodeFrame(rgba, width, height); chunks.push(c); sizes.push(c.length); },
      finish() {
        const n = sizes.length; if (!n) throw new Error('no frames to write');
        const ts = Math.max(1, Math.round(fps * 1000)), dur = 1000, total = n * dur;   // every frame lasts 1000 units of a (fps*1000)-per-second clock
        const mdatSize = 8 + len(chunks), ftyp = box('ftyp', tag('qt  '), u32(0x20050300), tag('qt  '));
        if (ftyp.length + mdatSize > 0xFFFFFFFF) throw new Error('the MOV would be over 4 GB; lower the size or the frame rate');
        const first = ftyp.length + 8;
        const matrix = [...u32(0x10000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x10000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x40000000)];
        const mvhd = box('mvhd', [0, 0, 0, 0], u32(0), u32(0), u32(ts), u32(total), u32(0x10000), u16(0x100), new Array(10).fill(0), matrix, new Array(24).fill(0), u32(2));
        const tkhd = box('tkhd', [0, 0, 0, 7], u32(0), u32(0), u32(1), u32(0), u32(total), new Array(8).fill(0), u16(0), u16(0), u16(0), u16(0), matrix, u32(width << 16), u32(height << 16));
        const mdhd = box('mdhd', [0, 0, 0, 0], u32(0), u32(0), u32(ts), u32(total), u16(0x55C4), u16(0));
        const hdlr = box('hdlr', [0, 0, 0, 0], u32(0), tag('vide'), new Array(12).fill(0), [13], tag('Video Handler'));
        const vmhd = box('vmhd', [0, 0, 0, 1], u16(0), u16(0), u16(0), u16(0));
        const dinf = box('dinf', box('dref', [0, 0, 0, 0], u32(1), box('url ', [0, 0, 0, 1])));
        const name = new Array(32).fill(0); name[0] = 9; tag('Animation').forEach((c, i) => { name[1 + i] = c; });
        const entry = box('rle ', new Array(6).fill(0), u16(1), u16(0), u16(0), tag('appl'), u32(0), u32(0x200), u16(width), u16(height), u32(0x480000), u32(0x480000), u32(0), u16(1), name, u16(32), u16(0xFFFF));
        const stsd = box('stsd', [0, 0, 0, 0], u32(1), entry);
        const stts = box('stts', [0, 0, 0, 0], u32(1), u32(n), u32(dur));
        const stsc = box('stsc', [0, 0, 0, 0], u32(1), u32(1), u32(n), u32(1));   // one chunk holding every sample
        const stsz = box('stsz', [0, 0, 0, 0], u32(0), u32(n), ...sizes.map(u32));
        const stco = box('stco', [0, 0, 0, 0], u32(1), u32(first));
        const stbl = box('stbl', stsd, stts, stsc, stsz, stco);   // no stss: every frame is a sync sample
        const moov = box('moov', mvhd, box('trak', tkhd, box('mdia', mdhd, hdlr, box('minf', vmhd, dinf, stbl))));
        return new Blob([ftyp, Uint8Array.from([...u32(mdatSize), ...tag('mdat')]), ...chunks, moov], { type: 'video/quicktime' });
      }
    };
  }
  return { create, encodeFrame };
})();
if (typeof module !== 'undefined') module.exports = MovMux;

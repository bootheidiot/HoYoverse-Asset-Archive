// Minimal WebM (Matroska) writer for one VP8/VP9 video track, with optional alpha.
// Written here rather than taken from a muxer library because alpha needs BlockAdditions: each block carries the colour frame,
// plus a second stream holding the alpha plane (as its luma) in BlockAdditional.
const WebmMux = (() => {
  const bytes = a => Uint8Array.from(a);
  const uint = v => { const o = []; do { o.unshift(v % 256); v = Math.floor(v / 256); } while (v); return bytes(o); };
  const uint8 = v => { const o = new Uint8Array(8); for (let i = 7; i >= 0; i--) { o[i] = v % 256; v = Math.floor(v / 256); } return o; };   // fixed width, for offsets
  const float = v => { const o = new Uint8Array(8); new DataView(o.buffer).setFloat64(0, v); return o; };
  const str = s => new TextEncoder().encode(s);
  const idBytes = id => uint(id);
  const sizeBytes = n => { let len = 1; while (n >= 2 ** (7 * len) - 1) len++; const o = new Uint8Array(len); for (let i = len - 1; i >= 0; i--) { o[i] = n % 256; n = Math.floor(n / 256); } o[0] |= 1 << (8 - len); return o; };
  const length = parts => parts.reduce((a, p) => a + p.length, 0);
  // an element is a flat list of byte arrays, so frame data is never copied until the final Blob
  const el = (id, ...body) => { const parts = body.flat(); return [idBytes(id), sizeBytes(length(parts)), ...parts]; };

  // frames: [{ data, alpha?, key, ms }] in order; ms is the presentation time in whole milliseconds. Returns a Blob.
  function mux({ frames, width, height, fps, codec }) {
    const alpha = frames.some(f => f.alpha);
    const header = el(0x1A45DFA3, el(0x4286, uint(1)), el(0x42F7, uint(1)), el(0x42F2, uint(4)), el(0x42F3, uint(8)),
      el(0x4282, str('webm')), el(0x4287, uint(4)), el(0x4285, uint(2)));
    const info = el(0x1549A966, el(0x2AD7B1, uint(1e6)), el(0x4D80, str('Spine Studio')), el(0x5741, str('Spine Studio')),
      el(0x4489, float(frames.length * 1000 / fps)));
    const tracks = el(0x1654AE6B, el(0xAE, el(0xD7, uint(1)), el(0x73C5, uint(1)), el(0x83, uint(1)), el(0x9C, uint(0)),
      el(0x86, str(codec === 'vp8' ? 'V_VP8' : 'V_VP9')), el(0x23E383, uint(Math.round(1e9 / fps))), alpha ? el(0x55EE, uint(1)) : [],
      el(0xE0, el(0xB0, uint(width)), el(0xBA, uint(height)), alpha ? el(0x53C0, uint(1)) : [])));

    // one cluster per keyframe, so seeking lands on a decodable frame and block times stay within 16 bits
    const clusters = [];
    frames.forEach((f, i) => {
      if (f.key || !clusters.length || f.ms - clusters[clusters.length - 1].ms > 30000) clusters.push({ ms: f.ms, key: f.key, blocks: [] });
      const c = clusters[clusters.length - 1], rel = f.ms - c.ms, head = bytes([0x81, (rel >> 8) & 255, rel & 255]);
      if (!alpha) c.blocks.push(el(0xA3, head, bytes([f.key ? 0x80 : 0]), f.data));   // SimpleBlock
      else c.blocks.push(el(0xA0, el(0xA1, head, bytes([0]), f.data),                  // BlockGroup: Block + alpha
        el(0x75A1, el(0xA6, el(0xEE, uint(1)), el(0xA5, f.alpha))),
        f.key ? [] : el(0xFB, bytes([(256 - Math.min(128, f.ms - frames[i - 1].ms)) & 255]))));   // ReferenceBlock (negative) marks a delta frame
    });
    const bodies = clusters.map(c => el(0x1F43B675, el(0xE7, uint(c.ms)), ...c.blocks));

    // SeekHead and Cues sit before the clusters. Their offsets use fixed 8-byte fields, so their sizes are known before the values are.
    const seekHead = (a, b, c) => el(0x114D9B74, ...[[0x1549A966, a], [0x1654AE6B, b], [0x1C53BB6B, c]].map(([id, pos]) => el(0x4DBB, el(0x53AB, idBytes(id)), el(0x53AC, uint8(pos)))));
    const cues = at => el(0x1C53BB6B, ...clusters.map((c, i) => c.key ? el(0xBB, el(0xB3, uint(c.ms)), el(0xB7, el(0xF7, uint(1)), el(0xF1, uint8(at[i])))) : []));
    const infoAt = length(seekHead(0, 0, 0)), tracksAt = infoAt + length(info), cuesAt = tracksAt + length(tracks);
    let pos = cuesAt + length(cues(clusters.map(() => 0)));
    const at = bodies.map(b => { const p = pos; pos += length(b); return p; });
    const segment = [seekHead(infoAt, tracksAt, cuesAt), info, tracks, cues(at), ...bodies].flat();
    return new Blob([...header, idBytes(0x18538067), sizeBytes(length(segment)), ...segment], { type: 'video/webm' });
  }
  return { mux };
})();
if (typeof module !== 'undefined') module.exports = WebmMux;

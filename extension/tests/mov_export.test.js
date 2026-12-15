// Transparent MOV export: Animation (QuickTime RLE) writer produces a valid, lossless, alpha-carrying file.
//   node --test tests/
const test = require('node:test'), assert = require('node:assert/strict'), path = require('path');
const MovMux = require(path.join(__dirname, '..', 'movmux.js'));

const W = 37, H = 23;
function frame(k) {   // gradient square with a moving dot and a half-transparent strip, fully transparent elsewhere
  const d = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (x < 4 || x >= 33 || y < 3 || y >= 20) continue;
    const dot = Math.abs(x - (6 + k * 3)) < 2 && Math.abs(y - 11) < 2;
    d.set(dot ? [250, 30, 30, 255] : [x * 6, y * 9, (x * y) & 255, x < 12 ? 120 : 255], (y * W + x) * 4);
  }
  return d;
}
async function build(n, fps) { const m = MovMux.create({ width: W, height: H, fps }); for (let i = 0; i < n; i++) m.addFrame(frame(i)); return Buffer.from(await m.finish().arrayBuffer()); }
const atoms = b => { const out = []; for (let o = 0; o + 8 <= b.length;) { const n = b.readUInt32BE(o); out.push(b.toString('latin1', o + 4, o + 8)); if (n < 8) break; o += n; } return out; };

test('top-level atoms are ftyp, mdat, moov and sizes add up', async () => {
  const b = await build(5, 30); assert.deepEqual(atoms(b), ['ftyp', 'mdat', 'moov']);
});
test('every chunk has an even length and a whole-frame header', () => {
  const c = MovMux.encodeFrame(frame(0), W, H); assert.equal(c.length % 2, 0); assert.equal(c.readUInt32BE ? 0 : (c[0] << 24 | c[1] << 16 | c[2] << 8 | c[3]) >>> 0, c.length); assert.equal(c[4] | c[5], 0);
});
test('a fully transparent frame stays tiny', () => {
  const c = MovMux.encodeFrame(new Uint8Array(W * H * 4), W, H); assert.ok(c.length < H * 12 + 8);
});
test('refuses to finish with no frames', () => { assert.throws(() => MovMux.create({ width: 4, height: 4, fps: 30 }).finish()); });
test('ffmpeg decodes it back pixel for pixel (skipped if ffmpeg is missing)', async t => {
  const cp = require('child_process'), fs = require('fs'), os = require('os');
  if (cp.spawnSync('ffmpeg', ['-version']).status !== 0) return t.skip('no ffmpeg');
  const f = path.join(os.tmpdir(), 'mov_export_test.mov'); fs.writeFileSync(f, await build(6, 29.97));
  const r = cp.spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 1 << 26 });
  assert.equal(r.status, 0, String(r.stderr)); const got = r.stdout; assert.equal(got.length, W * H * 4 * 6);
  for (let k = 0; k < 6; k++) { const want = frame(k); for (let p = 0; p < W * H; p++) { const o = k * W * H * 4 + p * 4;
    if (want[p * 4 + 3] === 0) assert.equal(got[o + 3], 0); else assert.deepEqual([...got.subarray(o, o + 4)], [...want.subarray(p * 4, p * 4 + 4)], `frame ${k} pixel ${p}`); } }
  const pr = cp.spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,r_frame_rate', '-of', 'csv=p=0', f]); assert.match(String(pr.stdout), /qtrle,2997\/100/);
});

// GIF export: one palette for the whole animation, full-precision matching, transparent entry last.
//   node --test tests/
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
globalThis.gifenc = (0, eval)(fs.readFileSync(path.join(ROOT, 'lib/gifenc.js'), 'utf8') + ';gifenc');
const src = fs.readFileSync(path.join(ROOT, 'studio.js'), 'utf8');
const { gifSamplePixels, gifBuildPalette, gifIndexer } = (0, eval)('(()=>{' + src.slice(src.indexOf('// <gif-palette>'), src.indexOf('// </gif-palette>')) + ';return{gifSamplePixels,gifBuildPalette,gifIndexer}})()');

const W = 64, H = 64;
function frame(shift) {   // a gradient square with a moving dot, transparent outside it
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = (y * W + x) * 4, inside = x >= 8 && x < 56 && y >= 8 && y < 56;
    if (!inside) continue;
    const dot = Math.abs(x - (16 + shift)) < 4 && Math.abs(y - 32) < 4;
    d.set(dot ? [255, 40, 40, 255] : [x * 4, y * 4, 128, 255], p);
  }
  return d;
}
function build(frames) { const s = []; frames.forEach(f => gifSamplePixels(f, s)); return gifBuildPalette(s); }

test('palette: at most 256 entries, transparent entry last', () => {
  const pal = build([frame(0), frame(5)]);
  assert.ok(pal.length <= 256 && pal.length >= 2);
  assert.deepEqual(pal[pal.length - 1], [0, 0, 0]);
});

test('transparent pixels get the transparent index, opaque ones never do', () => {
  const pal = build([frame(0)]), idx = gifIndexer(pal)(frame(0)), ti = pal.length - 1, f = frame(0);
  for (let p = 0; p < W * H; p++) assert.equal(idx[p] === ti, f[p * 4 + 3] < 128);
});

test('pixels that did not change keep the same index in every frame (no palette shimmer)', () => {
  const frames = [frame(0), frame(6), frame(12)], index = gifIndexer(build(frames)), a = index(frames[0]), b = index(frames[2]);
  let same = 0, total = 0;
  for (let p = 0; p < W * H; p++) if (frames[0][p * 4] === frames[2][p * 4] && frames[0][p * 4 + 1] === frames[2][p * 4 + 1] && frames[0][p * 4 + 2] === frames[2][p * 4 + 2] && frames[0][p * 4 + 3] === frames[2][p * 4 + 3]) { total++; if (a[p] === b[p]) same++; }
  assert.ok(total > 1000); assert.equal(same, total);
});

test('colours are matched at full precision: a palette colour maps back to itself', () => {
  const pal = [[10, 20, 30], [200, 100, 50], [0, 0, 0]], d = new Uint8ClampedArray([200, 100, 50, 255, 11, 21, 29, 255, 5, 5, 5, 0]);
  assert.deepEqual([...gifIndexer(pal)(d)], [1, 0, 2]);
});

test('a short animation encodes to a GIF whose later frames share the first frame\'s colour table', () => {
  const frames = [frame(0), frame(6)], pal = build(frames), index = gifIndexer(pal), g = gifenc.GIFEncoder();
  frames.forEach((f, i) => g.writeFrame(index(f), W, H, { palette: i ? undefined : pal, delay: 20, transparent: true, transparentIndex: pal.length - 1, repeat: 0, dispose: 2 }));
  g.finish(); const b = g.bytes();
  assert.equal(String.fromCharCode(...b.slice(0, 6)), 'GIF89a');
  assert.ok(b[10] & 0x80, 'global colour table present');
  let o = 13 + 3 * (1 << ((b[10] & 7) + 1)), images = 0, locals = 0;   // header + screen descriptor + global colour table, then walk the blocks
  const skipSub = () => { while (b[o]) o += b[o] + 1; o++; };
  while (b[o] !== 0x3B) {
    if (b[o] === 0x21) { o += 2; skipSub(); }
    else if (b[o] === 0x2C) { images++; const flags = b[o + 9]; o += 10; if (flags & 0x80) { locals++; o += 3 * (1 << ((flags & 7) + 1)); } o++; skipSub(); }
    else assert.fail('unexpected block at ' + o);
  }
  assert.equal(images, 2); assert.equal(locals, 0);
});

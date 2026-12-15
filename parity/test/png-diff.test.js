'use strict';
const test = require('node:test');
const assert = require('node:assert');
const zlib = require('node:zlib');
const png = require('../lib/png');
const { compare, resize, dhash } = require('../lib/diff');
const { judge, DEFAULTS } = require('../lib/verdict');

function make(w, h, fn) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(fn(x, y), (y * w + x) * 4);
  return { width: w, height: h, data };
}
const grad = (x, y) => [x * 3 % 256, y * 5 % 256, (x + y) % 256, x < 3 ? 0 : 255];

test('png round trip keeps every byte', () => {
  const img = make(37, 23, grad);
  const back = png.decode(png.encode(img));
  assert.equal(back.width, 37);
  assert.deepEqual(Buffer.from(back.data), Buffer.from(img.data));
});

test('png decodes RGB, palette and interlaced files', () => {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (t, d) => {
    const o = Buffer.alloc(12 + d.length);
    o.writeUInt32BE(d.length, 0);
    o.write(t, 4, 'latin1');
    d.copy(o, 8);
    o.writeUInt32BE(png.crc32(o.subarray(4, 8 + d.length)), 8 + d.length);
    return o;
  };
  const ihdr = (w, h, depth, ct, il = 0) => {
    const b = Buffer.alloc(13);
    b.writeUInt32BE(w, 0); b.writeUInt32BE(h, 4); b[8] = depth; b[9] = ct; b[12] = il;
    return chunk('IHDR', b);
  };
  // 2x2 palette image, 2-bit indices, with transparency on index 1
  const rows = Buffer.from([0, 0b00010000, 0, 0b10110000]);
  const pal = chunk('PLTE', Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 9, 9, 9]));
  const trns = chunk('tRNS', Buffer.from([255, 0]));
  const f = Buffer.concat([sig, ihdr(2, 2, 2, 3), pal, trns, chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
  const img = png.decode(f);
  assert.deepEqual([...img.data], [255, 0, 0, 255, 0, 255, 0, 0, 0, 0, 255, 255, 9, 9, 9, 255]);
  // interlaced 3x3 RGB: each Adam7 pass holds its own filtered rows
  const px = (x, y) => [x * 10, y * 10, 7];
  const passes = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
  const parts = [];
  for (const [x0, y0, dx, dy] of passes) {
    for (let y = y0; y < 3; y += dy) {
      const xs = [];
      for (let x = x0; x < 3; x += dx) xs.push(...px(x, y));
      if (xs.length) parts.push(Buffer.from([0, ...xs]));
    }
  }
  const il = Buffer.concat([sig, ihdr(3, 3, 8, 2, 1), chunk('IDAT', zlib.deflateSync(Buffer.concat(parts))), chunk('IEND', Buffer.alloc(0))]);
  const im2 = png.decode(il);
  for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) assert.deepEqual([...im2.data.subarray((y * 3 + x) * 4, (y * 3 + x) * 4 + 4)], [...px(x, y), 255]);
});

test('identical images score as identical', () => {
  const img = make(60, 84, grad);
  const r = compare(img, make(60, 84, grad));
  assert.equal(r.mismatch, 0);
  assert.equal(r.shift, 0);
  assert.equal(r.psnr, Infinity);
  assert.ok(r.ssim > 0.9999);
});

test('a changed block is found, located and named by region', () => {
  const ref = make(100, 140, () => [200, 200, 200, 255]);
  const cand = make(100, 140, (x, y) => (x >= 10 && x < 30 && y >= 10 && y < 20 ? [0, 0, 0, 255] : [200, 200, 200, 255]));
  const r = compare(ref, cand, { regions: [{ name: 'title', x: 0, y: 0, width: 1, height: 0.2 }, { name: 'rules', x: 0, y: 0.5, width: 1, height: 0.3 }] });
  assert.ok(r.mismatchPixels > 150 && r.mismatchPixels <= 200, String(r.mismatchPixels));
  assert.ok(r.regions[0].mismatch > 0.05);
  assert.equal(r.regions[1].mismatch, 0);
  assert.deepEqual(r.bbox.map((v) => Math.round(v * 100)), [10, 7, 20, 7]);
  assert.equal(r.diffImage.width, 50);
});

test('a one-pixel edge shift counts as a shift, not a real difference', () => {
  const edge = (off) => (x) => (x < 50 + off ? [0, 0, 0, 255] : [255, 255, 255, 255]);
  const r = compare(make(100, 100, edge(0)), make(100, 100, edge(1)));
  assert.equal(r.mismatch, 0);
  assert.ok(r.shift > 0);
});

test('transparency differences count', () => {
  const r = compare(make(20, 20, () => [255, 255, 255, 255]), make(20, 20, (x) => [255, 255, 255, x < 10 ? 0 : 255]));
  assert.ok(r.mismatch > 0.3);
});

test('a candidate at another size is scaled to the reference', () => {
  const ref = make(100, 140, grad);
  const r = compare(ref, resize(ref, 50, 70));
  assert.equal(r.sizeMatch, false);
  assert.ok(r.aspectError < 0.001);
  assert.ok(r.ssim > 0.5);
});

test('dhash is stable and short', () => {
  const h = dhash(make(90, 80, grad));
  assert.match(h, /^[0-9a-f]{16}$/);
  assert.equal(h, dhash(make(90, 80, grad)));
});

test('full card size compares in reasonable time', () => {
  const ref = make(2010, 2814, (x, y) => [(x >> 3) & 255, (y >> 3) & 255, 90, 255]);
  const cand = make(2010, 2814, (x, y) => (y > 1000 && y < 1100 ? [0, 0, 0, 255] : [(x >> 3) & 255, (y >> 3) & 255, 90, 255]));
  const t = Date.now();
  const r = compare(ref, cand, { regions: [{ name: 'a', x: 0, y: 0, width: 0.5, height: 0.5 }] });
  const ms = Date.now() - t;
  assert.ok(r.mismatch > 0.03);
  assert.ok(ms < 30000, `${ms} ms`);
  console.log(`full-size compare: ${ms} ms`);
});

// ------------------------------------------------------------------ connected patches
const GREY = [200, 200, 200, 255];
const patchReasons = (r) => judge(r, DEFAULTS).reasons.filter((x) => /patch/.test(x));
// 196 changed pixels either as one 14x14 block or as isolated dots 4px apart
const block14 = (x, y) => x >= 100 && x < 114 && y >= 300 && y < 314;
const dots196 = (x, y) => x >= 20 && y >= 20 && x % 4 === 0 && y % 4 === 0 && x < 20 + 14 * 4 && y < 20 + 14 * 4;

test('a compact changed patch over the size limit fails and is located', () => {
  const ref = make(600, 840, () => GREY);
  const cand = make(600, 840, (x, y) => (block14(x, y) ? [0, 0, 0, 255] : GREY));
  const r = compare(ref, cand, { diffScale: 0, regions: [{ name: 'text: rules', x: 0.1, y: 0.3, width: 0.8, height: 0.2 }] });
  assert.equal(r.mismatchPixels, 196);
  assert.equal(r.largestBlob, 196);
  assert.equal(r.blobs, 1);
  assert.equal(r.blobsOver, 1);
  assert.equal(r.largestCore, 144); // the 12x12 inside of the block
  assert.deepEqual(r.largestBlobBox.map((v) => +v.toFixed(4)), [+(100 / 600).toFixed(4), +(300 / 840).toFixed(4), +(14 / 600).toFixed(4), +(14 / 840).toFixed(4)]);
  assert.deepEqual(r.bbox, r.largestBlobBox);
  assert.equal(r.regions[0].largestBlob, 196);
  assert.equal(r.regions[1].largestBlob, 0); // frame and border
  // under the share limits: only the patch check catches it
  assert.ok(r.mismatch < DEFAULTS.maxMismatch && r.regions[0].mismatch < DEFAULTS.maxRegionMismatch);
  const reasons = patchReasons(r);
  assert.equal(reasons.length, 1);
  assert.match(reasons[0], /^a 196-pixel patch differs in text: rules near \(18%, 37%\) \(limit 150 pixels\)$/);
});

test('scattered single-pixel noise of the same count passes the patch check', () => {
  const ref = make(600, 840, () => GREY);
  const cand = make(600, 840, (x, y) => (dots196(x, y) ? [0, 0, 0, 255] : GREY));
  const r = compare(ref, cand, { diffScale: 0 });
  assert.equal(r.mismatchPixels, 196);
  assert.equal(r.largestBlob, 1);
  assert.equal(r.blobs, 196);
  assert.equal(r.blobsOver, 0);
  assert.equal(r.largestCore, 0);
  assert.deepEqual(patchReasons(r), []);
});

test('a small but solid patch fails on its solid pixels; a thin line of the same size does not', () => {
  const ref = make(600, 840, () => GREY);
  const solid = compare(ref, make(600, 840, (x, y) => (x >= 50 && x < 60 && y >= 50 && y < 60 ? [0, 0, 0, 255] : GREY)), { diffScale: 0 });
  assert.equal(solid.largestBlob, 100);
  assert.equal(solid.largestCore, 64);
  assert.match(patchReasons(solid)[0], /^a 100-pixel patch differs near \(9%, 7%\) with 64 solid pixels \(limit 8\)$/);
  // a 1px line (as an anti-aliased edge that moved) has no solid pixels
  const line = compare(ref, make(600, 840, (x, y) => (y === 400 && x >= 100 && x < 220 ? [0, 0, 0, 255] : GREY)), { diffScale: 0 });
  assert.equal(line.largestBlob, 120);
  assert.equal(line.largestCore, 0);
  assert.deepEqual(patchReasons(line), []);
  // diagonal neighbours belong to the same patch (8-connectivity)
  const diag = compare(ref, make(600, 840, (x, y) => (x === y && x >= 100 && x < 300 ? [0, 0, 0, 255] : GREY)), { diffScale: 0 });
  assert.equal(diag.blobs, 1);
  assert.equal(diag.largestBlob, 200);
  // limits can be turned off or raised per card, as the other limits
  assert.deepEqual(judge(solid, { ...DEFAULTS, maxBlobCore: null }).reasons.filter((x) => /patch/.test(x)), []);
  assert.deepEqual(judge(diag, { ...DEFAULTS, maxBlobPixels: 250 }).reasons.filter((x) => /patch/.test(x)), []);
});

test('patches are found quickly on a full-size noisy card, and one patch can cover it all', () => {
  const W = 2010, H = 2814;
  const base = (x, y) => [(x >> 3) & 255, (y >> 3) & 255, 90, 255];
  let seed = 7;
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
  const ref = make(W, H, base);
  // about 2800 isolated changed pixels: noise, not a change
  const noisy = make(W, H, (x, y) => (rnd() < 0.0005 ? [255, 0, 255, 255] : base(x, y)));
  let t = Date.now();
  const r = compare(ref, noisy, { diffScale: 0, regions: [{ name: 'text: rules', x: 0.07, y: 0.6, width: 0.86, height: 0.27 }] });
  const msNoise = Date.now() - t;
  assert.ok(r.mismatchPixels > 1500, String(r.mismatchPixels));
  assert.ok(r.largestBlob <= 4, String(r.largestBlob));
  assert.deepEqual(judge(r, DEFAULTS), { pass: true, reasons: [] });
  // every pixel different: one patch of 5.6 million pixels, no recursion to overflow
  const inverted = make(W, H, (x, y) => base(x, y).map((v, k) => (k === 3 ? 255 : 255 - v)));
  t = Date.now();
  const all = compare(ref, inverted, { diffScale: 0 });
  const msAll = Date.now() - t;
  assert.ok(all.largestBlob > W * H * 0.8, String(all.largestBlob));
  assert.ok(msNoise < 30000 && msAll < 60000, `${msNoise} / ${msAll} ms`);
  console.log(`full-size compare with patches: noisy ${msNoise} ms, all different ${msAll} ms`);
});

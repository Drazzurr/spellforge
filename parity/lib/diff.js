'use strict';
/**
 * Image comparison for the parity check. Pure JS, no dependencies.
 *
 * Both images are flattened over white and over black (so a difference in transparency, such
 * as the rounded corners, counts), compared per pixel with a perceptual (YIQ) colour distance,
 * and every differing pixel is checked against its 1-pixel neighbourhood in the other image:
 * if a match is there, it's counted as an edge/anti-aliasing shift rather than a real change.
 *
 * Results:
 *   mismatch   share of pixels that really differ (0..1)            -> the main score
 *   shift      share of pixels that only differ by a 1px edge shift
 *   meanDelta  average colour distance over the whole card (0..1)
 *   ssim       structural similarity of the greyscale cards at 1/4 size (1 = identical)
 *   psnr       peak signal-to-noise ratio in dB (Infinity when identical)
 *   regions    mismatch inside each named area of the card (title, rules text, art, ...)
 *   grid       mismatch per cell of a coarse grid, for the heat map
 *   largestBlob the biggest connected patch (8-connected) of really differing pixels, in pixels,
 *              and largestBlobBox where it is. Shares of large areas miss a small but solid
 *              change, such as one wrong letter in the rules text.
 *   largestCore the most "solid" pixels in one patch: really differing pixels whose four
 *              neighbours really differ too. Anti-aliasing noise and sub-pixel offsets that
 *              survive the 1px shift test are thin lines along edges and have none; a wrong
 *              letter, a missing comma or a changed symbol has dozens even at small sizes.
 */

const MAX_YIQ = 35215; // largest possible YIQ distance, as in pixelmatch

function yiqDelta(r1, g1, b1, r2, g2, b2) {
  const y = (r1 - r2) * 0.29889531 + (g1 - g2) * 0.58662247 + (b1 - b2) * 0.11448223;
  const i = (r1 - r2) * 0.59597799 - (g1 - g2) * 0.2741761 - (b1 - b2) * 0.32180189;
  const q = (r1 - r2) * 0.21147017 - (g1 - g2) * 0.52261711 + (b1 - b2) * 0.31114694;
  return 0.5053 * y * y + 0.299 * i * i + 0.1957 * q * q;
}

/** Colour distance of pixel i in a and pixel j in b, 0..1, over white and over black. */
function delta(a, i, b, j) {
  const aa = a[i + 3] / 255;
  const ba = b[j + 3] / 255;
  if (a[i] === b[j] && a[i + 1] === b[j + 1] && a[i + 2] === b[j + 2] && a[i + 3] === b[j + 3]) return 0;
  // over black: premultiplied; over white: premultiplied + (1-alpha)*255
  const r1 = a[i] * aa, g1 = a[i + 1] * aa, b1 = a[i + 2] * aa;
  const r2 = b[j] * ba, g2 = b[j + 1] * ba, b2 = b[j + 2] * ba;
  const dBlack = yiqDelta(r1, g1, b1, r2, g2, b2);
  const wa = (1 - aa) * 255, wb = (1 - ba) * 255;
  const dWhite = yiqDelta(r1 + wa, g1 + wa, b1 + wa, r2 + wb, g2 + wb, b2 + wb);
  return Math.max(dBlack, dWhite) / MAX_YIQ;
}

/** Box/bilinear resample of an RGBA image to w x h (area average when shrinking). */
function resize(img, w, h) {
  if (img.width === w && img.height === h) return img;
  const out = new Uint8Array(w * h * 4);
  const sx = img.width / w;
  const sy = img.height / h;
  const src = img.data;
  for (let y = 0; y < h; y++) {
    const y0 = y * sy;
    const y1 = Math.min(img.height, y0 + Math.max(sy, 1));
    for (let x = 0; x < w; x++) {
      const x0 = x * sx;
      const x1 = Math.min(img.width, x0 + Math.max(sx, 1));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = Math.floor(y0); yy < Math.ceil(y1); yy++) {
        const wy = Math.min(yy + 1, y1) - Math.max(yy, y0);
        if (wy <= 0) continue;
        for (let xx = Math.floor(x0); xx < Math.ceil(x1); xx++) {
          const wx = Math.min(xx + 1, x1) - Math.max(xx, x0);
          if (wx <= 0) continue;
          const wgt = wx * wy;
          const i = (Math.min(yy, img.height - 1) * img.width + Math.min(xx, img.width - 1)) * 4;
          const al = src[i + 3] * wgt;
          r += src[i] * al; g += src[i + 1] * al; b += src[i + 2] * al; a += al; n += wgt;
        }
      }
      const o = (y * w + x) * 4;
      if (a > 0) {
        out[o] = Math.round(r / a); out[o + 1] = Math.round(g / a); out[o + 2] = Math.round(b / a);
      }
      out[o + 3] = n ? Math.round(a / n) : 0;
    }
  }
  return { width: w, height: h, data: out };
}

/** Greyscale (over white) Float32 luminance plane, downscaled by an integer factor. */
function lumaPlane(img, factor) {
  const w = Math.floor(img.width / factor);
  const h = Math.floor(img.height / factor);
  const out = new Float32Array(w * h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let yy = 0; yy < factor; yy++) {
        for (let xx = 0; xx < factor; xx++) {
          const i = ((y * factor + yy) * img.width + (x * factor + xx)) * 4;
          const al = d[i + 3] / 255;
          const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          s += lum * al + 255 * (1 - al);
        }
      }
      out[y * w + x] = s / (factor * factor);
    }
  }
  return { w, h, data: out };
}

/** Mean SSIM over 8x8 windows (step 4). */
function ssim(p1, p2) {
  const C1 = (0.01 * 255) ** 2;
  const C2 = (0.03 * 255) ** 2;
  const W = 8;
  let total = 0, count = 0;
  for (let y = 0; y + W <= p1.h; y += 4) {
    for (let x = 0; x + W <= p1.w; x += 4) {
      let m1 = 0, m2 = 0;
      for (let yy = 0; yy < W; yy++) for (let xx = 0; xx < W; xx++) {
        const i = (y + yy) * p1.w + x + xx;
        m1 += p1.data[i]; m2 += p2.data[i];
      }
      m1 /= W * W; m2 /= W * W;
      let v1 = 0, v2 = 0, cov = 0;
      for (let yy = 0; yy < W; yy++) for (let xx = 0; xx < W; xx++) {
        const i = (y + yy) * p1.w + x + xx;
        const a = p1.data[i] - m1, b = p2.data[i] - m2;
        v1 += a * a; v2 += b * b; cov += a * b;
      }
      v1 /= W * W - 1; v2 /= W * W - 1; cov /= W * W - 1;
      total += ((2 * m1 * m2 + C1) * (2 * cov + C2)) / ((m1 * m1 + m2 * m2 + C1) * (v1 + v2 + C2));
      count++;
    }
  }
  return count ? total / count : 1;
}

/** A region in 0..1 card coordinates as a pixel rectangle [x0, y0, x1, y1) clipped to the image. */
function pixelRect(r, W, H) {
  return [
    Math.max(0, Math.floor(r.x * W)), Math.max(0, Math.floor(r.y * H)),
    Math.min(W, Math.ceil((r.x + r.width) * W)), Math.min(H, Math.ceil((r.y + r.height) * H)),
  ];
}

/** Pixel box [x0, y0, x1, y1) as [x, y, width, height] in 0..1 card coordinates, like bbox. */
const unitBox = (b, W, H) => (b ? [b[0] / W, b[1] / H, (b[2] - b[0]) / W, (b[3] - b[1]) / H] : null);

/**
 * Connected patches (8-connectivity) of real differences (mask === 2), by breadth-first fill with
 * one Int32Array queue (no recursion, each pixel queued once). The queue is shared by all patches,
 * so a patch's pixels are queue[start..end) and are handed to onBlob(queue, start, end, box) with
 * box = [x0, y0, x1, y1) in pixels. A pixel is solid ("core") when its 4 neighbours are real too.
 */
function findBlobs(mask, W, H, real, minPixels, onBlob) {
  const out = { largest: 0, box: null, over: 0, count: 0, core: 0, coreSize: 0, coreBox: null, all: null };
  if (!real) return out;
  const N = W * H;
  const seen = new Uint8Array(N);
  const queue = new Int32Array(real);
  let tail = 0;
  for (let p = 0; p < N && tail < real; p++) {
    if (mask[p] !== 2 || seen[p]) continue;
    const start = tail;
    let head = tail;
    queue[tail++] = p;
    seen[p] = 1;
    let x0 = W, y0 = H, x1 = -1, y1 = -1, core = 0;
    while (head < tail) {
      const q = queue[head++];
      const y = (q / W) | 0;
      const x = q - y * W;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      const ya = y > 0 ? -1 : 0, yb = y < H - 1 ? 1 : 0;
      const xa = x > 0 ? -1 : 0, xb = x < W - 1 ? 1 : 0;
      if (xa && xb && ya && yb && mask[q - 1] === 2 && mask[q + 1] === 2 && mask[q - W] === 2 && mask[q + W] === 2) core++;
      for (let dy = ya; dy <= yb; dy++) {
        const row = q + dy * W;
        for (let dx = xa; dx <= xb; dx++) {
          const n = row + dx;
          if (mask[n] === 2 && !seen[n]) {
            seen[n] = 1;
            queue[tail++] = n;
          }
        }
      }
    }
    const size = tail - start;
    out.count++;
    if (size >= minPixels) out.over++;
    const box = [x0, y0, x1 + 1, y1 + 1];
    const all = out.all;
    out.all = all ? [Math.min(all[0], box[0]), Math.min(all[1], box[1]), Math.max(all[2], box[2]), Math.max(all[3], box[3])] : box;
    if (size > out.largest) {
      out.largest = size;
      out.box = box;
    }
    if (core > out.core) {
      out.core = core;
      out.coreSize = size;
      out.coreBox = box;
    }
    if (onBlob) onBlob(queue, start, tail, box);
  }
  return out;
}

/**
 * Compares candidate against reference.
 * opts.threshold: colour distance above which a pixel counts as different (default 0.1, as pixelmatch)
 * opts.regions:   [{ name, x, y, width, height }] in 0..1 card coordinates
 * opts.grid:      [cols, rows] for the heat map (default [10, 14])
 * opts.diffScale: integer downscale for the diff picture (default 2; 0 = no picture)
 * opts.blobMinPixels: patches at least this big are counted in blobsOver (default 40)
 * opts.keepMask:  also return the per-pixel mask (0 same, 1 shift, 2 real), for tools and tests
 */
function compare(ref, cand, opts = {}) {
  const threshold = opts.threshold ?? 0.1;
  const [gc, gr] = opts.grid || [10, 14];
  const diffScale = opts.diffScale ?? 2;
  const W = ref.width;
  const H = ref.height;
  const sizeMatch = cand.width === W && cand.height === H;
  const aspect = cand.width / cand.height / (W / H);
  const c = sizeMatch ? cand : resize(cand, W, H);
  const a = ref.data;
  const b = c.data;

  const mask = new Uint8Array(W * H); // 0 same, 1 shift, 2 real
  let real = 0, shift = 0, sumDelta = 0, sse = 0;
  const near = (src, i, dst, x, y) => {
    for (let dy = -1; dy <= 1; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= H) continue;
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const xx = x + dx;
        if (xx < 0 || xx >= W) continue;
        if (delta(src, i, dst, (yy * W + xx) * 4) <= threshold) return true;
      }
    }
    return false;
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const d = delta(a, i, b, i);
      sumDelta += d;
      for (let k = 0; k < 4; k++) sse += (a[i + k] - b[i + k]) ** 2;
      if (d <= threshold) continue;
      if (near(a, i, b, x, y) && near(b, i, a, x, y)) {
        mask[y * W + x] = 1;
        shift++;
      } else {
        mask[y * W + x] = 2;
        real++;
      }
    }
  }
  const N = W * H;

  // regions
  const rects = (opts.regions || []).map((r) => pixelRect(r, W, H));
  const regions = (opts.regions || []).map((r, k) => {
    const [x0, y0, x1, y1] = rects[k];
    let n = 0, bad = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      n++;
      if (mask[y * W + x] === 2) bad++;
    }
    return { name: r.name, kind: r.kind, box: [r.x, r.y, r.width, r.height], pixels: n, mismatch: n ? bad / n : 0, mismatchPixels: bad, largestBlob: 0 };
  });
  // pixels outside every region
  let covered = null;
  if (regions.length) {
    covered = new Uint8Array(N);
    for (const [x0, y0, x1, y1] of rects) for (let y = y0; y < y1; y++) covered.fill(1, y * W + x0, y * W + x1);
    let n = 0, bad = 0;
    for (let p = 0; p < N; p++) if (!covered[p]) {
      n++;
      if (mask[p] === 2) bad++;
    }
    regions.push({ name: 'frame and border (outside named areas)', kind: 'other', box: null, pixels: n, mismatch: n ? bad / n : 0, mismatchPixels: bad, largestBlob: 0 });
  }

  // connected patches of real differences; each region keeps the biggest patch that touches it
  const blobMin = opts.blobMinPixels ?? 40;
  const blobs = findBlobs(mask, W, H, real, blobMin, regions.length ? (queue, start, end, box) => {
    const size = end - start;
    for (let k = 0; k < regions.length; k++) {
      if (size <= regions[k].largestBlob) continue;
      let touches = false;
      if (k < rects.length) {
        const [rx0, ry0, rx1, ry1] = rects[k];
        if (box[0] >= rx1 || box[2] <= rx0 || box[1] >= ry1 || box[3] <= ry0) continue;
        if (box[0] >= rx0 && box[2] <= rx1 && box[1] >= ry0 && box[3] <= ry1) touches = true;
        else for (let j = start; j < end && !touches; j++) {
          const q = queue[j], y = (q / W) | 0, x = q - y * W;
          touches = x >= rx0 && x < rx1 && y >= ry0 && y < ry1;
        }
      } else {
        for (let j = start; j < end && !touches; j++) touches = !covered[queue[j]];
      }
      if (touches) regions[k].largestBlob = size;
    }
  } : null);

  // grid
  const grid = [];
  for (let gy = 0; gy < gr; gy++) {
    const row = [];
    for (let gx = 0; gx < gc; gx++) {
      const x0 = Math.floor((gx * W) / gc), x1 = Math.floor(((gx + 1) * W) / gc);
      const y0 = Math.floor((gy * H) / gr), y1 = Math.floor(((gy + 1) * H) / gr);
      let bad = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (mask[y * W + x] === 2) bad++;
      row.push(bad / ((x1 - x0) * (y1 - y0)));
    }
    grid.push(row);
  }


  const factor = Math.max(1, Math.round(Math.min(W, H) / 500));
  const s = ssim(lumaPlane(ref, factor), lumaPlane(c, factor));
  const mse = sse / (N * 4);

  let diffImage = null;
  if (diffScale) diffImage = diffPicture(ref, mask, diffScale);

  return {
    width: W,
    height: H,
    candidateWidth: cand.width,
    candidateHeight: cand.height,
    sizeMatch,
    aspectError: Math.abs(1 - aspect),
    threshold,
    mismatch: real / N,
    mismatchPixels: real,
    shift: shift / N,
    meanDelta: sumDelta / N,
    ssim: s,
    psnr: mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse),
    bbox: unitBox(blobs.all, W, H), // bounding box of all real differences
    largestBlob: blobs.largest,
    largestBlobBox: unitBox(blobs.box, W, H),
    largestCore: blobs.core,
    largestCoreBlob: blobs.coreSize,
    largestCoreBox: unitBox(blobs.coreBox, W, H),
    blobs: blobs.count,
    blobsOver: blobs.over,
    blobMinPixels: blobMin,
    regions,
    grid,
    diffImage,
    ...(opts.keepMask ? { mask } : {}),
  };
}

/** Faded greyscale reference with real differences in red and edge shifts in amber. */
function diffPicture(ref, mask, scale) {
  const W = ref.width, H = ref.height;
  const w = Math.floor(W / scale), h = Math.floor(H / scale);
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let lum = 0, worst = 0;
      for (let yy = 0; yy < scale; yy++) for (let xx = 0; xx < scale; xx++) {
        const sx = x * scale + xx, sy = y * scale + yy;
        const i = (sy * W + sx) * 4;
        const al = ref.data[i + 3] / 255;
        lum += (0.299 * ref.data[i] + 0.587 * ref.data[i + 1] + 0.114 * ref.data[i + 2]) * al + 255 * (1 - al);
        worst = Math.max(worst, mask[sy * W + sx]);
      }
      lum /= scale * scale;
      const o = (y * w + x) * 4;
      const faded = 255 - (255 - lum) * 0.25;
      if (worst === 2) { out[o] = 230; out[o + 1] = 20; out[o + 2] = 40; }
      else if (worst === 1) { out[o] = 245; out[o + 1] = 175; out[o + 2] = 30; }
      else { out[o] = out[o + 1] = out[o + 2] = Math.round(faded); }
      out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

/** Plain downscale for thumbnails (flattened over white). */
function thumbnail(img, maxWidth) {
  const s = Math.min(1, maxWidth / img.width);
  const t = resize(img, Math.max(1, Math.round(img.width * s)), Math.max(1, Math.round(img.height * s)));
  const d = t.data;
  for (let i = 0; i < d.length; i += 4) {
    const al = d[i + 3] / 255;
    d[i] = Math.round(d[i] * al + 255 * (1 - al));
    d[i + 1] = Math.round(d[i + 1] * al + 255 * (1 - al));
    d[i + 2] = Math.round(d[i + 2] * al + 255 * (1 - al));
    d[i + 3] = 255;
  }
  return t;
}

/** 64-bit difference hash (hex) of an image: a tiny fingerprint, not a copy of the picture. */
function dhash(img) {
  const t = thumbnail(img, 9);
  const small = resize(t, 9, 8);
  let bits = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const i = (y * 9 + x) * 4, j = i + 4;
    const l = small.data[i] * 0.299 + small.data[i + 1] * 0.587 + small.data[i + 2] * 0.114;
    const r = small.data[j] * 0.299 + small.data[j + 1] * 0.587 + small.data[j + 2] * 0.114;
    bits += l > r ? '1' : '0';
  }
  return BigInt('0b' + bits).toString(16).padStart(16, '0');
}

module.exports = { compare, resize, thumbnail, dhash, delta };

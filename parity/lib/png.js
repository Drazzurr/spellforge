'use strict';
/**
 * Minimal PNG decode/encode with no dependencies (node:zlib only), so the comparison side of
 * the parity check runs anywhere Node runs, including a Rust engine's CI with no browser.
 *
 * decode: 1/2/4/8/16-bit greyscale, RGB, palette, grey+alpha, RGBA; interlaced or not.
 * encode: 8-bit RGBA, adaptive per-row filter.
 * Images are { width, height, data } with data a Uint8Array of RGBA bytes (row-major).
 */
const zlib = require('node:zlib');

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Undo the per-row filters of one (sub)image; returns the raw scanline bytes. */
function unfilter(src, offset, w, h, bpp, bitsPerPixel) {
  const stride = Math.ceil((w * bitsPerPixel) / 8);
  const out = new Uint8Array(stride * h);
  let p = offset;
  for (let y = 0; y < h; y++) {
    const type = src[p++];
    const row = y * stride;
    const prev = row - stride;
    for (let x = 0; x < stride; x++) {
      const raw = src[p++];
      const a = x >= bpp ? out[row + x - bpp] : 0;
      const b = y > 0 ? out[prev + x] : 0;
      const c = y > 0 && x >= bpp ? out[prev + x - bpp] : 0;
      let v;
      switch (type) {
        case 0: v = raw; break;
        case 1: v = raw + a; break;
        case 2: v = raw + b; break;
        case 3: v = raw + ((a + b) >> 1); break;
        case 4: v = raw + paeth(a, b, c); break;
        default: throw new Error(`PNG: bad filter type ${type}`);
      }
      out[row + x] = v & 0xff;
    }
  }
  return { bytes: out, used: p - offset, stride };
}

/** Expand raw scanlines to RGBA8 into dst at the given pixel positions. */
function expand(raw, stride, w, h, hdr, palette, trns, put) {
  const { depth, colorType } = hdr;
  const ch = CHANNELS[colorType];
  const maxv = (1 << depth) - 1;
  const sample = (row, i) => {
    // i-th sample in the row (for sub-byte and 16-bit depths)
    if (depth === 8) return raw[row + i];
    if (depth === 16) return raw[row + i * 2]; // high byte
    const bit = i * depth;
    const byte = raw[row + (bit >> 3)];
    const shift = 8 - depth - (bit & 7);
    return (byte >> shift) & maxv;
  };
  const scale = depth < 8 ? 255 / maxv : 1;
  for (let y = 0; y < h; y++) {
    const row = y * stride;
    for (let x = 0; x < w; x++) {
      let r, g, b, a = 255;
      if (colorType === 3) {
        const idx = sample(row, x);
        r = palette[idx * 3]; g = palette[idx * 3 + 1]; b = palette[idx * 3 + 2];
        if (trns && idx < trns.length) a = trns[idx];
      } else if (colorType === 0 || colorType === 4) {
        const raw0 = sample(row, x * ch);
        r = g = b = Math.round(raw0 * scale);
        if (colorType === 4) a = sample(row, x * ch + 1);
        else if (trns && trns.length >= 2) {
          const key = depth === 16 ? (trns[0] << 8) | trns[1] : trns[1];
          const v = depth === 16 ? (raw[row + x * 2] << 8) | raw[row + x * 2 + 1] : raw0;
          if (v === key) a = 0;
        }
      } else {
        r = sample(row, x * ch); g = sample(row, x * ch + 1); b = sample(row, x * ch + 2);
        if (colorType === 6) a = sample(row, x * ch + 3);
        else if (trns && trns.length >= 6) {
          const rd = (i) => (depth === 16 ? (raw[row + (x * ch + i) * 2] << 8) | raw[row + (x * ch + i) * 2 + 1] : raw[row + x * ch + i]);
          const key = (i) => (depth === 16 ? (trns[i * 2] << 8) | trns[i * 2 + 1] : trns[i * 2 + 1]);
          if (rd(0) === key(0) && rd(1) === key(1) && rd(2) === key(2)) a = 0;
        }
      }
      put(x, y, r, g, b, a);
    }
  }
}

function decode(buf) {
  buf = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) throw new Error('not a PNG file');
  let p = 8;
  let hdr = null;
  let palette = null;
  let trns = null;
  const idat = [];
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    p += 12 + len;
    if (type === 'IHDR') {
      hdr = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), depth: data[8], colorType: data[9], interlace: data[12] };
      if (!CHANNELS[hdr.colorType]) throw new Error(`PNG: unsupported colour type ${hdr.colorType}`);
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  if (!hdr) throw new Error('PNG: missing IHDR');
  const { width: W, height: H, depth, colorType } = hdr;
  const bitsPerPixel = CHANNELS[colorType] * depth;
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const inflated = zlib.inflateSync(Buffer.concat(idat));
  const data = new Uint8Array(W * H * 4);
  if (!hdr.interlace) {
    const { bytes, stride } = unfilter(inflated, 0, W, H, bpp, bitsPerPixel);
    expand(bytes, stride, W, H, hdr, palette, trns, (x, y, r, g, b, a) => {
      const i = (y * W + x) * 4;
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
    });
  } else {
    const passes = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
    let off = 0;
    for (const [x0, y0, dx, dy] of passes) {
      const pw = Math.ceil((W - x0) / dx);
      const ph = Math.ceil((H - y0) / dy);
      if (pw <= 0 || ph <= 0) continue;
      const { bytes, used, stride } = unfilter(inflated, off, pw, ph, bpp, bitsPerPixel);
      off += used;
      expand(bytes, stride, pw, ph, hdr, palette, trns, (x, y, r, g, b, a) => {
        const i = ((y0 + y * dy) * W + (x0 + x * dx)) * 4;
        data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
      });
    }
  }
  void depth;
  return { width: W, height: H, data };
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** Encodes RGBA8 (or RGB8 with { alpha: false }) as PNG. */
function encode({ width: W, height: H, data }, { alpha = true, level = 6 } = {}) {
  const ch = alpha ? 4 : 3;
  const stride = W * ch;
  const raw = Buffer.alloc((stride + 1) * H);
  const line = new Uint8Array(stride);
  const prevLine = new Uint8Array(stride);
  const cand = [0, 1, 2, 3, 4].map(() => new Uint8Array(stride));
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const s = (y * W + x) * 4;
      const d = x * ch;
      line[d] = data[s]; line[d + 1] = data[s + 1]; line[d + 2] = data[s + 2];
      if (alpha) line[d + 3] = data[s + 3];
    }
    let best = 0;
    let bestSum = Infinity;
    for (let t = 0; t < 5; t++) {
      const o = cand[t];
      let sum = 0;
      for (let x = 0; x < stride; x++) {
        const a = x >= ch ? line[x - ch] : 0;
        const b = y > 0 ? prevLine[x] : 0;
        const c = y > 0 && x >= ch ? prevLine[x - ch] : 0;
        const v = t === 0 ? line[x] : t === 1 ? line[x] - a : t === 2 ? line[x] - b : t === 3 ? line[x] - ((a + b) >> 1) : line[x] - paeth(a, b, c);
        o[x] = v & 0xff;
        sum += o[x] < 128 ? o[x] : 256 - o[x];
        if (sum >= bestSum) break;
      }
      if (sum < bestSum) {
        bestSum = sum;
        best = t;
      }
    }
    // the early break above can leave a candidate half-written; redo the winner in full
    const o = cand[best];
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? line[x - ch] : 0;
      const b = y > 0 ? prevLine[x] : 0;
      const c = y > 0 && x >= ch ? prevLine[x - ch] : 0;
      const v = best === 0 ? line[x] : best === 1 ? line[x] - a : best === 2 ? line[x] - b : best === 3 ? line[x] - ((a + b) >> 1) : line[x] - paeth(a, b, c);
      o[x] = v & 0xff;
    }
    const r = y * (stride + 1);
    raw[r] = best;
    raw.set(o, r + 1);
    prevLine.set(line);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8;
  ihdr[9] = alpha ? 6 : 2;
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level })), chunk('IEND', Buffer.alloc(0))]);
}

/** Reads width/height without decoding. */
function size(buf) {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(SIG)) throw new Error('not a PNG file');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

module.exports = { decode, encode, size, crc32 };

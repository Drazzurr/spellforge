#!/usr/bin/env node
'use strict';
/**
 * Prints text statistics of PNG files (no pictures leave the machine): size, share of transparent
 * pixels, mean colour, and the mean colour of a 3x3 grid. For looking at parity references in CI.
 *
 *   node engine/dev/png-stats.js <dir> <name.png> [more names...]
 * Searches <dir> recursively (skipping node_modules and .git) for files with those names.
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function decode(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let at = 8;
  let w = 0, h = 0, depth = 0, type = 0, interlace = 0;
  const idat = [];
  while (at < buf.length) {
    const len = buf.readUInt32BE(at);
    const kind = buf.toString('latin1', at + 4, at + 8);
    const data = buf.subarray(at + 8, at + 8 + len);
    if (kind === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; type = data[9]; interlace = data[12];
    } else if (kind === 'IDAT') idat.push(data);
    else if (kind === 'IEND') break;
    at += 12 + len;
  }
  if (depth !== 8 || interlace || (type !== 6 && type !== 2)) throw new Error(`unsupported PNG (depth ${depth}, type ${type}, interlace ${interlace})`);
  const ch = type === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  const out = Buffer.alloc(w * h * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? line[i - ch] : 0, b = prev[i], c = i >= ch ? prev[i - ch] : 0;
      let v = line[i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      line[i] = v & 255;
    }
    for (let x = 0; x < w; x++) for (let k = 0; k < 4; k++) out[(y * w + x) * 4 + k] = k < ch ? line[x * ch + k] : 255;
    prev = line;
  }
  return { w, h, data: out };
}

function stats(img) {
  const { w, h, data } = img;
  let clear = 0;
  const cells = Array.from({ length: 9 }, () => [0, 0, 0, 0, 0]);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (data[i + 3] < 8) clear++;
    const c = cells[Math.min(2, Math.floor((y * 3) / h)) * 3 + Math.min(2, Math.floor((x * 3) / w))];
    c[0] += data[i]; c[1] += data[i + 1]; c[2] += data[i + 2]; c[3] += data[i + 3]; c[4]++;
  }
  const m = (c) => c.slice(0, 4).map((v) => Math.round(v / c[4])).join(',');
  return `${w}x${h} transparent ${((clear / (w * h)) * 100).toFixed(1)}% grid rgba: ${cells.map(m).join(' | ')}`;
}

function* walk(dir) {
  let list = [];
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of list) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else yield p;
  }
}

const [dir, ...names] = process.argv.slice(2);
const want = new Set(names);
for (const p of walk(path.resolve(dir || '.'))) {
  if (!want.has(path.basename(p))) continue;
  try {
    console.log(`png-stats ${p}: ${stats(decode(fs.readFileSync(p)))}`);
  } catch (e) {
    console.log(`png-stats ${p}: ${e.message}`);
  }
}

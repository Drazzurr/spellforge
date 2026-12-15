/**
 * Small QR Code encoder (ISO/IEC 18004, byte mode, versions 1-40, error-correction levels L/M/Q/H).
 * Written for Spellforge; returns the module matrix only (drawing is done by the caller).
 *
 * encodeQR(text, level='L') -> { version, size, mask, modules: Uint8Array(size*size) } with
 * modules[y * size + x] === 1 for a dark module. Text is encoded as UTF-8.
 */

// Error-correction codewords per block, and number of blocks, by level and version (index 0 unused).
const ECC_PER_BLOCK = {
  L: [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  M: [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  Q: [0, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  H: [0, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
};
const BLOCKS = {
  L: [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  M: [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  Q: [0, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  H: [0, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
};
const LEVEL_FORMAT = { L: 1, M: 0, Q: 3, H: 2 };

/** Modules available for data and error correction in a version. */
export function rawDataModules(ver) {
  let n = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const align = Math.floor(ver / 7) + 2;
    n -= (25 * align - 10) * align - 55;
    if (ver >= 7) n -= 36;
  }
  return n;
}

export function dataCodewords(ver, level) {
  return Math.floor(rawDataModules(ver) / 8) - ECC_PER_BLOCK[level][ver] * BLOCKS[level][ver];
}

// ---- GF(256) arithmetic with the QR polynomial x^8 + x^4 + x^3 + x^2 + 1 -------------------------
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let v = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = v;
    LOG[v] = i;
    v <<= 1;
    if (v & 0x100) v ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}
const gfMul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

const generators = new Map();
/** Generator polynomial of the given degree, highest power first (leading 1 included). */
export function generatorPoly(degree) {
  let g = generators.get(degree);
  if (g) return g;
  g = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(g.length + 1).fill(0);
    for (let j = 0; j < next.length; j++) {
      const shifted = j < g.length ? g[j] : 0;
      const scaled = j > 0 ? gfMul(g[j - 1], EXP[i]) : 0;
      next[j] = shifted ^ scaled;
    }
    g = next;
  }
  generators.set(degree, g);
  return g;
}

/** Reed-Solomon error-correction codewords for one data block. */
export function rsRemainder(data, degree) {
  const gen = generatorPoly(degree);
  const work = new Uint8Array(data.length + degree);
  work.set(data);
  for (let i = 0; i < data.length; i++) {
    const coef = work[i];
    if (coef === 0) continue;
    for (let j = 1; j <= degree; j++) work[i + j] ^= gfMul(gen[j], coef);
  }
  return Array.from(work.subarray(data.length));
}

function utf8(text) {
  if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(text));
  return Array.from(unescape(encodeURIComponent(text)), (c) => c.charCodeAt(0));
}

/** Alignment-pattern centre coordinates for a version. */
export function alignmentPositions(ver) {
  if (ver === 1) return [];
  const count = Math.floor(ver / 7) + 2;
  const size = ver * 4 + 17;
  const step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (count * 2 - 2)) * 2;
  const out = [6];
  for (let pos = size - 7; out.length < count; pos -= step) out.splice(1, 0, pos);
  return out;
}

function maskBit(mask, x, y) {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

export function formatBits(level, mask) {
  const data = (LEVEL_FORMAT[level] << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

export function versionBits(ver) {
  let rem = ver;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (ver << 12) | rem;
}

class Matrix {
  constructor(size) {
    this.size = size;
    this.dark = new Uint8Array(size * size);
    this.fixed = new Uint8Array(size * size);
  }
  setFixed(x, y, on) {
    const i = y * this.size + x;
    this.dark[i] = on ? 1 : 0;
    this.fixed[i] = 1;
  }
}

function drawFunctionPatterns(m, ver) {
  const size = m.size;
  for (let i = 0; i < size; i++) {
    m.setFixed(6, i, i % 2 === 0);
    m.setFixed(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        m.setFixed(x, y, d !== 2 && d !== 4);
      }
    }
  }
  const pos = alignmentPositions(ver);
  const last = pos.length - 1;
  for (let i = 0; i < pos.length; i++) {
    for (let j = 0; j < pos.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) m.setFixed(pos[i] + dx, pos[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
  }
  drawFormat(m, 'L', 0); // reserve; overwritten once the mask is chosen
  if (ver >= 7) {
    const bits = versionBits(ver);
    for (let i = 0; i < 18; i++) {
      const on = ((bits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      m.setFixed(a, b, on);
      m.setFixed(b, a, on);
    }
  }
}

function drawFormat(m, level, mask) {
  const size = m.size;
  const bits = formatBits(level, mask);
  const bit = (i) => ((bits >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) m.setFixed(8, i, bit(i));
  m.setFixed(8, 7, bit(6));
  m.setFixed(8, 8, bit(7));
  m.setFixed(7, 8, bit(8));
  for (let i = 9; i < 15; i++) m.setFixed(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) m.setFixed(size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) m.setFixed(8, size - 15 + i, bit(i));
  m.setFixed(8, size - 8, true);
}

function placeData(m, codewords) {
  const size = m.size;
  const total = codewords.length * 8;
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let v = 0; v < size; v++) {
      const y = upward ? size - 1 - v : v;
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const idx = y * size + x;
        if (m.fixed[idx]) continue;
        if (i < total) {
          m.dark[idx] = (codewords[i >>> 3] >>> (7 - (i & 7))) & 1;
          i++;
        }
      }
    }
  }
}

function applyMask(m, mask) {
  const size = m.size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      if (!m.fixed[idx] && maskBit(mask, x, y)) m.dark[idx] ^= 1;
    }
  }
}

/** Standard penalty score (runs, 2x2 blocks, finder-like patterns, dark/light balance). */
export function penalty(dark, size) {
  let score = 0;
  const at = (x, y) => dark[y * size + x];
  const line = (k, i, horizontal) => (horizontal ? at(i, k) : at(k, i));
  const A = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const B = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  for (const horizontal of [true, false]) {
    for (let k = 0; k < size; k++) {
      // Rule 1: runs of five or more.
      let run = 1;
      for (let i = 1; i <= size; i++) {
        if (i < size && line(k, i, horizontal) === line(k, i - 1, horizontal)) run++;
        else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
        }
      }
      // Rule 3: 1:1:3:1:1 finder-like pattern with four light modules on one side (outside = light).
      const get = (i) => (i >= 0 && i < size ? line(k, i, horizontal) : 0);
      for (let s = -4; s < size; s++) {
        for (const [pat, coreStart] of [[A, 0], [B, 4]]) {
          if (s + coreStart < 0 || s + coreStart + 6 >= size) continue;
          let ok = true;
          for (let t = 0; t < 11 && ok; t++) if (get(s + t) !== pat[t]) ok = false;
          if (ok) score += 40;
        }
      }
    }
  }
  // Rule 2: 2x2 blocks.
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const c = at(x, y);
      if (c === at(x + 1, y) && c === at(x, y + 1) && c === at(x + 1, y + 1)) score += 3;
    }
  }
  // Rule 4: balance.
  let darkCount = 0;
  for (let i = 0; i < dark.length; i++) darkCount += dark[i];
  const total = size * size;
  const k = Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1;
  score += Math.max(0, k) * 10;
  return score;
}

/** Codeword sequence (data then error correction, interleaved) for a version/level. */
export function buildCodewords(bytes, ver, level) {
  const capacity = dataCodewords(ver, level);
  const bits = [];
  const push = (value, len) => { for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  push(0b0100, 4);
  push(bytes.length, ver <= 9 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  const capBits = capacity * 8;
  for (let i = 0; i < 4 && bits.length < capBits; i++) bits.push(0);
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    data.push(v);
  }
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

  const numBlocks = BLOCKS[level][ver];
  const eccLen = ECC_PER_BLOCK[level][ver];
  const raw = Math.floor(rawDataModules(ver) / 8);
  const numShort = numBlocks - (raw % numBlocks);
  const shortLen = Math.floor(raw / numBlocks);
  const blocks = [];
  for (let i = 0, k = 0; i < numBlocks; i++) {
    const len = shortLen - eccLen + (i < numShort ? 0 : 1);
    const dat = data.slice(k, k + len);
    k += len;
    blocks.push({ dat, ecc: rsRemainder(dat, eccLen) });
  }
  const out = [];
  const maxData = shortLen - eccLen + 1;
  for (let i = 0; i < maxData; i++) for (const b of blocks) if (i < b.dat.length) out.push(b.dat[i]);
  for (let i = 0; i < eccLen; i++) for (const b of blocks) out.push(b.ecc[i]);
  return out;
}

/** Smallest version that holds `byteLength` bytes at `level`, or 0 when none does. */
export function chooseVersion(byteLength, level) {
  for (let ver = 1; ver <= 40; ver++) {
    const need = 4 + (ver <= 9 ? 8 : 16) + 8 * byteLength;
    if (need <= dataCodewords(ver, level) * 8) return ver;
  }
  return 0;
}

/**
 * Encodes text. `opts.mask` forces a mask (0-7); otherwise the lowest-penalty mask is used.
 * Returns null when the text does not fit in version 40.
 */
export function encodeQR(text, level = 'L', opts = {}) {
  const lvl = LEVEL_FORMAT[level] !== undefined ? level : 'L';
  const bytes = utf8(String(text == null ? '' : text));
  const ver = opts.version || chooseVersion(bytes.length, lvl);
  if (!ver) return null;
  const size = ver * 4 + 17;
  const m = new Matrix(size);
  drawFunctionPatterns(m, ver);
  placeData(m, buildCodewords(bytes, ver, lvl));
  let mask = opts.mask;
  if (mask === undefined || mask === null) {
    let best = Infinity;
    for (let candidate = 0; candidate < 8; candidate++) {
      applyMask(m, candidate);
      drawFormat(m, lvl, candidate);
      const p = penalty(m.dark, size);
      if (p < best) {
        best = p;
        mask = candidate;
      }
      applyMask(m, candidate);
    }
  }
  applyMask(m, mask);
  drawFormat(m, lvl, mask);
  return { version: ver, size, mask, level: lvl, modules: m.dark };
}

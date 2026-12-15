'use strict';
/**
 * Makes the sample art for the parity fixtures: original abstract pictures (gradients, rings
 * and bands), so the check covers art scaling, cropping and rotation without anyone's artwork.
 * Deterministic: running it again gives byte-identical files.
 *
 *   node parity/fixtures/make-art.js
 */
const fs = require('node:fs');
const path = require('node:path');
const png = require('../lib/png');

const PALETTES = {
  ember: [[40, 8, 8], [200, 60, 20], [255, 200, 90]],
  tide: [[5, 20, 60], [30, 110, 170], [190, 235, 245]],
  grove: [[10, 35, 15], [60, 130, 50], [220, 230, 140]],
  dusk: [[20, 10, 40], [110, 40, 110], [250, 150, 120]],
  dawn: [[60, 70, 120], [240, 180, 150], [255, 245, 220]],
  storm: [[15, 15, 25], [80, 90, 120], [230, 230, 255]],
  tall: [[30, 10, 50], [170, 90, 40], [250, 230, 160]],
};

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const ramp = (p, t) => (t < 0.5 ? mix(p[0], p[1], t * 2) : mix(p[1], p[2], (t - 0.5) * 2));

function draw(name, w, h, seed) {
  const p = PALETTES[name];
  const data = new Uint8Array(w * h * 4);
  const cx = w * (0.3 + 0.4 * ((seed * 37) % 10) / 10);
  const cy = h * (0.35 + 0.3 * ((seed * 53) % 10) / 10);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sky = 1 - y / h;
      const d = Math.hypot(x - cx, y - cy) / Math.hypot(w, h);
      const ring = 0.5 + 0.5 * Math.cos(d * 60 + seed);
      const band = Math.sin((x + y * 0.6) / (w / 9) + seed) > 0.92 ? 0.25 : 0;
      const ridge = y > h * (0.68 + 0.08 * Math.sin(x / w * 6 + seed)) ? -0.45 : 0;
      let t = sky * 0.55 + ring * 0.25 * Math.max(0, 1 - d * 3) + band + ridge + 0.2;
      t = Math.max(0, Math.min(1, t));
      const c = ramp(p, t);
      const i = (y * w + x) * 4;
      data[i] = Math.round(c[0]);
      data[i + 1] = Math.round(c[1]);
      data[i + 2] = Math.round(c[2]);
      data[i + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

const out = path.join(__dirname, 'assets', 'art');
fs.mkdirSync(out, { recursive: true });
let seed = 1;
for (const name of Object.keys(PALETTES)) {
  const [w, h] = name === 'tall' ? [420, 760] : [880, 640];
  const file = path.join(out, `${name}.png`);
  fs.writeFileSync(file, png.encode(draw(name, w, h, seed++), { alpha: false, level: 9 }));
  console.log(`${name}.png ${w}x${h} ${(fs.statSync(file).size / 1024).toFixed(0)} KB`);
}

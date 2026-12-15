'use strict';
/**
 * Pass/fail rules. Defaults below; parity/thresholds.json can change them for every card
 * ("default") or for single cards ("cards": { key: {...} }).
 */
const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = {
  threshold: 0.1, // colour distance at which a pixel counts as different (0..1)
  maxMismatch: 0.001, // share of the card's pixels that may really differ (0.1%)
  minSsim: 0.995, // structural similarity of the whole card
  maxRegionMismatch: 0.01, // share of any named area (title, rules text, art...) that may differ
  minRegionPixels: 400, // areas smaller than this never fail on their own
  maxShift: 0.05, // share of pixels that may differ by a 1-pixel edge shift
  requireSameSize: true,
};

function loadThresholds(file) {
  const f = file || path.join(__dirname, '..', 'thresholds.json');
  const t = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
  return { default: { ...DEFAULTS, ...(t.default || {}) }, cards: t.cards || {} };
}

const forCard = (t, key, id) => ({ ...t.default, ...(t.cards[id] || {}), ...(t.cards[key] || {}) });

/** Returns { pass, reasons[] } for one comparison result. */
function judge(r, th) {
  const reasons = [];
  const pct = (v) => `${(v * 100).toFixed(v < 0.001 ? 3 : 2)}%`;
  if (th.requireSameSize && !r.sizeMatch) reasons.push(`size ${r.candidateWidth}x${r.candidateHeight}, expected ${r.width}x${r.height}`);
  if (r.mismatch > th.maxMismatch) reasons.push(`${pct(r.mismatch)} of the card differs (limit ${pct(th.maxMismatch)})`);
  if (r.ssim < th.minSsim) reasons.push(`similarity ${r.ssim.toFixed(4)} (limit ${th.minSsim})`);
  if (r.shift > th.maxShift) reasons.push(`${pct(r.shift)} of pixels are shifted by a pixel (limit ${pct(th.maxShift)})`);
  for (const g of r.regions || []) {
    if (g.pixels >= th.minRegionPixels && g.mismatch > th.maxRegionMismatch) reasons.push(`${g.name}: ${pct(g.mismatch)} differs`);
  }
  return { pass: reasons.length === 0, reasons };
}

module.exports = { DEFAULTS, loadThresholds, forCard, judge };

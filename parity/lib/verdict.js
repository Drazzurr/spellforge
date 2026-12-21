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
  // A small change can hide in a large area's share (one wrong letter is 0.03% of the rules text),
  // so connected patches of really differing pixels are judged on their own, in pixels at the
  // reference's size (2010x2814 for a card). Measured with the rules text drawn twice by Chromium:
  // half-pixel offsets and blending differences leave thin patches of up to ~70 pixels with no
  // solid pixels; one wrong letter is 54-470 pixels with 17-340 solid, a missing comma 125-920.
  maxBlobPixels: 150, // any connected patch bigger than this fails
  maxBlobCore: 8, // a patch with more solid pixels (all four neighbours differ too) than this fails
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
  const bigBlob = th.maxBlobPixels != null && r.largestBlob > th.maxBlobPixels;
  if (bigBlob) reasons.push(`${patch(r, r.largestBlob, r.largestBlobBox)} (limit ${th.maxBlobPixels} pixels)`);
  // one line about patches is enough: a patch over the size limit already says where to look
  else if (th.maxBlobCore != null && r.largestCore > th.maxBlobCore) {
    reasons.push(`${patch(r, r.largestCoreBlob, r.largestCoreBox)} with ${r.largestCore} solid pixels (limit ${th.maxBlobCore})`);
  }
  return { pass: reasons.length === 0, reasons };
}

/** "a 354-pixel patch differs in text: rules near (24%, 67%)": the patch's centre, as a share of the card. */
function patch(r, size, box) {
  if (!box) return `a ${size}-pixel patch differs`;
  const cx = box[0] + box[2] / 2, cy = box[1] + box[3] / 2;
  const named = (r.regions || []).filter((g) => g.box && cx >= g.box[0] && cx <= g.box[0] + g.box[2] && cy >= g.box[1] && cy <= g.box[1] + g.box[3]);
  // the smallest named area around the centre is the most specific
  named.sort((a, b) => a.box[2] * a.box[3] - b.box[2] * b.box[3]);
  const where = named.length ? ` in ${named[0].name}` : '';
  return `a ${size}-pixel patch differs${where} near (${Math.round(cx * 100)}%, ${Math.round(cy * 100)}%)`;
}

module.exports = { DEFAULTS, loadThresholds, forCard, judge };

'use strict';
/**
 * Sanity check on the reference images themselves: a reference that is (nearly) empty means
 * today's app failed to draw the card, and the comparison would then demand that the new
 * engine fail the same way. Every card must have a real picture, unless it is listed in
 * fixtures/known-broken.json with the reason today's app draws it wrong.
 */
const fs = require('node:fs');
const path = require('node:path');
const png = require('./png');

const KNOWN_BROKEN_FILE = path.join(__dirname, '..', 'fixtures', 'known-broken.json');
// Borderless presets without art are about half transparent (the art area), the lowest real
// card is 31% opaque; a card that failed to draw is under 1%.
const MIN_OPAQUE = 0.1;

/** Share of pixels that are mostly opaque (alpha >= 128) and nearly transparent (alpha < 16). */
function coverage(img) {
  const { data, width, height } = img;
  let opaque = 0, clear = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] >= 128) opaque++;
    else if (data[i] < 16) clear++;
  }
  const n = width * height;
  return { opaque: opaque / n, transparent: clear / n };
}

function knownBroken() {
  try { return JSON.parse(fs.readFileSync(KNOWN_BROKEN_FILE, 'utf8')).cards || {}; } catch { return {}; }
}

/** Checks every reference listed in <golden>/capture.json. */
function inspectGolden(golden, { minOpaque = MIN_OPAQUE } = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(golden, 'capture.json'), 'utf8'));
  const known = knownBroken();
  const rows = [];
  for (const c of manifest.cards) {
    if (c.error) { rows.push({ key: c.key, status: 'missing', note: c.error }); continue; }
    const img = png.decode(fs.readFileSync(path.join(golden, c.file)));
    const cov = coverage(img);
    const blank = cov.opaque < minOpaque;
    rows.push({ key: c.key, ...cov, missingAssets: c.missingAssets || [], status: !blank ? 'ok' : known[c.key] ? 'known-broken' : 'blank', note: known[c.key]?.reason });
  }
  // a card listed as broken that now draws fine should be taken off the list
  for (const r of rows) if (r.status === 'ok' && known[r.key]) r.status = 'listed-but-ok';
  return { rows, known };
}

module.exports = { coverage, knownBroken, inspectGolden, KNOWN_BROKEN_FILE, MIN_OPAQUE };

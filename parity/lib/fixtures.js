'use strict';
/**
 * The list of cards the parity check draws: every built-in preset (both faces of two-sided
 * ones) plus the sample cards in fixtures/samples.js.
 *
 * Each fixture: { key, id, kind: 'preset' | 'sample', name, category, covers, side, autoFrame,
 *                 card (Card Conjurer card object, or null while a sample is unresolved), sample }
 * key is the file name stem used everywhere (PNG names, report rows): the id, plus "--back"
 * for the back face of a two-sided card.
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const PARITY = path.join(__dirname, '..');
const PRESETS_FILE = path.join(ROOT, 'src', 'presets', 'presets.json');
const CARDS_DIR = path.join(PARITY, 'fixtures', 'cards');
const GOLDEN_CARDS_DIR = path.join(process.env.PARITY_GOLDEN ? path.resolve(process.env.PARITY_GOLDEN) : path.join(PARITY, '.golden'), 'cards');
const ART_DIR = path.join(PARITY, 'fixtures', 'assets', 'art');

function presetFixtures() {
  const file = JSON.parse(fs.readFileSync(PRESETS_FILE, 'utf8'));
  const out = [];
  for (const p of file.presets) {
    const base = { id: p.id, kind: 'preset', name: p.name, category: `Preset: ${p.category}`, covers: presetCovers(p), autoFrame: p.autoFrame, card: p.card };
    out.push({ ...base, key: p.id, side: 'front' });
    if (p.card.sfDFC?.other) out.push({ ...base, key: `${p.id}--back`, name: `${p.name} (back)`, side: 'back' });
  }
  return { ccRef: file.ccRef, fixtures: out };
}

function presetCovers(p) {
  const c = [`preset:${p.id}`];
  if (p.autoFrame && p.autoFrame !== 'false') c.push(`frame:${p.autoFrame}`);
  else if (p.card.version) c.push(`version:${p.card.version}`);
  if (p.card.sfDFC?.other) c.push('two-sided');
  return c;
}

function sampleFixtures() {
  const defs = require('../fixtures/samples');
  return defs.map((s) => {
    // Committed cards first; otherwise the copy kept with the reference images (CI cache).
    const file = [CARDS_DIR, GOLDEN_CARDS_DIR].map((d) => path.join(d, `${s.id}.json`)).find((f) => fs.existsSync(f));
    const saved = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    return {
      key: s.id,
      id: s.id,
      kind: 'sample',
      name: s.name,
      category: s.category,
      covers: s.covers || [],
      side: 'front',
      autoFrame: saved?.autoFrame ?? s.build.autoFrame ?? null,
      card: saved?.card || null,
      sample: s,
    };
  });
}

/** All fixtures, optionally filtered by key/id list (comma string or array) or kind. */
function load({ only, kind } = {}) {
  const { ccRef, fixtures: presets } = presetFixtures();
  let all = [...presets, ...sampleFixtures()];
  const seen = new Set();
  for (const f of all) {
    if (seen.has(f.key)) throw new Error(`duplicate fixture key ${f.key}`);
    seen.add(f.key);
  }
  if (kind) all = all.filter((f) => f.kind === kind);
  if (only) {
    const want = new Set(Array.isArray(only) ? only : String(only).split(',').map((s) => s.trim()).filter(Boolean));
    all = all.filter((f) => want.has(f.key) || want.has(f.id));
  }
  return { ccRef, fixtures: all };
}

/** Writes a resolved sample's card object, and a copy beside the pictures drawn from it. */
function saveResolved(id, autoFrame, card, alsoIn) {
  const body = JSON.stringify({ format: 'spellforge-parity-card', version: 1, id, autoFrame, card }, null, 1) + '\n';
  for (const dir of [CARDS_DIR, alsoIn && path.join(alsoIn, 'cards')].filter(Boolean)) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.json`), body);
  }
}

function artDataUrl(file) {
  return 'data:image/png;base64,' + fs.readFileSync(path.join(ART_DIR, file)).toString('base64');
}

/** The face that a fixture shows: the card itself, or for "back" the other face. */
function faceCard(f) {
  if (f.side === 'back') return f.card?.sfDFC?.other || null;
  return f.card;
}

/**
 * Named areas of the card, in 0..1 card coordinates, for the per-area scores:
 * every text field, the art window, set symbol, watermark, and frame parts with their own bounds.
 */
function regionsFor(card) {
  if (!card) return [];
  const W = card.width || 2010;
  const H = card.height || 2814;
  const mx = (card.marginX || 0), my = (card.marginY || 0);
  // Card Conjurer's scaleX(x) = (x + marginX) * width; the full canvas is width * (1 + 2*margin)
  const fx = (x) => (x + mx) / (1 + 2 * mx);
  const fy = (y) => (y + my) / (1 + 2 * my);
  const fw = (w) => w / (1 + 2 * mx);
  const fh = (h) => h / (1 + 2 * my);
  const out = [];
  const add = (name, kind, b, anchor = {}) => {
    if (!b || !(b.width > 0) || !(b.height > 0)) return;
    let x = b.x, y = b.y;
    const h = anchor.horizontal || b.horizontal;
    const v = anchor.vertical || b.vertical;
    if (h === 'right') x -= b.width;
    else if (h === 'center') x -= b.width / 2;
    if (v === 'bottom') y -= b.height;
    else if (v === 'center') y -= b.height / 2;
    const r = { name, kind, x: fx(x), y: fy(y), width: fw(b.width), height: fh(b.height) };
    // clip to the card
    const x1 = Math.min(1, r.x + r.width), y1 = Math.min(1, r.y + r.height);
    r.x = Math.max(0, r.x); r.y = Math.max(0, r.y);
    r.width = x1 - r.x; r.height = y1 - r.y;
    if (r.width > 0 && r.height > 0) out.push(r);
  };
  for (const [k, t] of Object.entries(card.text || {})) {
    if (!t || typeof t !== 'object') continue;
    if (!String(t.text ?? '').trim()) continue;
    add(`text: ${t.name || k}`, 'text', t);
  }
  if (card.artSource && !/blank\.png$/.test(card.artSource)) add('art', 'art', card.artBounds);
  if (card.setSymbolSource && !/blank\.png$/.test(card.setSymbolSource)) add('set symbol', 'symbol', card.setSymbolBounds);
  if (card.watermarkSource && !/blank\.png$/.test(card.watermarkSource)) add('watermark', 'watermark', card.watermarkBounds, { horizontal: 'center', vertical: 'center' });
  const bottom = Object.values(card.bottomInfo || {}).filter((b) => b && b.width > 0);
  if (bottom.length) {
    const x0 = Math.min(...bottom.map((b) => b.x)), y0 = Math.min(...bottom.map((b) => b.y));
    const x1 = Math.max(...bottom.map((b) => b.x + b.width)), y1 = Math.max(...bottom.map((b) => b.y + b.height));
    add('collector line', 'info', { x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
  }
  for (const fr of card.frames || []) if (fr.bounds && fr.bounds.width < 0.99) add(`frame: ${fr.name}`, 'frame', fr.bounds);
  void W; void H;
  return out;
}

module.exports = { load, saveResolved, artDataUrl, faceCard, regionsFor, ROOT, PARITY, CARDS_DIR, GOLDEN_CARDS_DIR, PRESETS_FILE };

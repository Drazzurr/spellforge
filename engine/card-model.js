/**
 * Spellforge engine: the saved card object, read as-is.
 * See docs/engine/CARD-FORMAT.md.
 *
 * normalizeCard() gives the renderer a view with defaults filled in. It never changes the object it
 * is given and keeps every field, known or not. Envelope helpers read every file shape Spellforge
 * and Card Conjurer have written (.sfcard v1/v2, .cardconjurer arrays, a bare card) and write v2.
 */

export const CARD_FORMAT = 'spellforge-card';
export const ENVELOPE_VERSION = 2;
export const DEFAULT_ENGINE_VERSION = '1.0.0';

/** Defaults of a new Card Conjurer card (its own starting object), plus fields the spec defaults. */
export const CARD_DEFAULTS = Object.freeze({
  width: 2010,
  height: 2814,
  marginX: 0,
  marginY: 0,
  artSource: '/img/blank.png',
  artX: 0,
  artY: 0,
  artZoom: 1,
  artRotate: 0,
  setSymbolSource: '/img/blank.png',
  setSymbolX: 0,
  setSymbolY: 0,
  setSymbolZoom: 1,
  watermarkSource: '/img/blank.png',
  watermarkX: 0,
  watermarkY: 0,
  watermarkZoom: 1,
  watermarkLeft: 'none',
  watermarkRight: 'none',
  watermarkOpacity: 0.4,
  version: '',
  // showsFlavorBar has no default: a card without it draws {flavor} as {oldflavor}, as in Card
  // Conjurer (only loading a frame version sets it to true).
});

/** Top-level fields that are numbers; saved cards sometimes hold them as strings (form values). */
const NUMERIC_FIELDS = [
  'width',
  'height',
  'marginX',
  'marginY',
  'artX',
  'artY',
  'artZoom',
  'artRotate',
  'setSymbolX',
  'setSymbolY',
  'setSymbolZoom',
  'watermarkX',
  'watermarkY',
  'watermarkZoom',
  'watermarkOpacity',
  'bottomInfoRotate',
  'bottomInfoZoom',
];

const NUMBER_TEXT = /^\s*[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?\s*$/i;
const NORMALIZED = Symbol.for('spellforge.normalizedCard');

/** A number from a number or numeric string; otherwise undefined. */
export function toNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string' && NUMBER_TEXT.test(v)) return Number(v);
  return undefined;
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Returns a shallow copy of `card` with defaults for missing fields and numeric strings turned into
 * numbers. Nested objects (text boxes, frame layers, layout data) are shared, not copied: treat the
 * result as read-only. Unknown fields are kept. Calling it on its own result returns that result.
 */
export function normalizeCard(card) {
  if (card && card[NORMALIZED]) return card;
  let src = card;
  // An envelope passed by mistake: use its card.
  if (isPlainObject(src) && src.format === CARD_FORMAT && isPlainObject(src.card)) src = src.card;
  if (!isPlainObject(src)) src = {};

  const out = { ...src };
  for (const [k, def] of Object.entries(CARD_DEFAULTS)) {
    if (out[k] === undefined || out[k] === null || (typeof def === 'number' && out[k] === '')) out[k] = def;
  }
  for (const k of NUMERIC_FIELDS) {
    if (!(k in out)) continue;
    const n = toNumber(out[k]);
    if (n !== undefined) out[k] = n;
    else if (k in CARD_DEFAULTS && typeof out[k] !== 'number') out[k] = CARD_DEFAULTS[k];
  }
  if (!(out.width > 0)) out.width = CARD_DEFAULTS.width;
  if (!(out.height > 0)) out.height = CARD_DEFAULTS.height;
  if (typeof out.version !== 'string') out.version = String(out.version ?? '');
  if (!Array.isArray(out.frames)) out.frames = [];
  if (!isPlainObject(out.text)) out.text = {};
  if (!Array.isArray(out.manaSymbols)) out.manaSymbols = [];
  if (out.bottomInfo !== undefined && !isPlainObject(out.bottomInfo)) out.bottomInfo = {};
  Object.defineProperty(out, NORMALIZED, { value: true, enumerable: false });
  return out;
}

/** True when a value looks like a Card Conjurer / Spellforge card object. */
export function isCardLike(v) {
  if (!isPlainObject(v)) return false;
  if (v.format === CARD_FORMAT) return false;
  return Array.isArray(v.frames) || isPlainObject(v.text) || typeof v.artSource === 'string' || (typeof v.version === 'string' && 'width' in v);
}

/**
 * Reads any saved card file.
 * @param {string|object|Array} json  file text or parsed JSON
 * @returns {{ key: string|null, card: object, source: string, savedAt?: string, engine?: object, version?: number }[]}
 *   one entry per card; throws when nothing in it is a card.
 */
export function readEnvelope(json) {
  let data = json;
  if (typeof data === 'string') {
    const text = data.replace(/^﻿/, '');
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new Error('Not a card file (invalid JSON): ' + (e && e.message ? e.message : e));
    }
  }
  const out = [];
  const pushEnvelope = (env, key) => {
    const version = typeof env.version === 'number' ? env.version : toNumber(env.version);
    out.push({
      key: key ?? null,
      card: env.card,
      source: version === 1 ? 'sfcard-v1' : version === 2 ? 'sfcard-v2' : 'sfcard',
      savedAt: env.savedAt,
      engine: env.engine,
      version,
    });
  };
  if (Array.isArray(data)) {
    data.forEach((item, i) => {
      if (isPlainObject(item) && 'data' in item && ('key' in item || isCardLike(item.data))) {
        let d = item.data;
        if (typeof d === 'string') {
          try {
            d = JSON.parse(d);
          } catch {
            d = null;
          }
        }
        if (isPlainObject(d) && d.format === CARD_FORMAT && isPlainObject(d.card)) pushEnvelope(d, item.key != null ? String(item.key) : null);
        else if (isPlainObject(d)) out.push({ key: item.key != null ? String(item.key) : null, card: d, source: 'cardconjurer' });
      } else if (isPlainObject(item) && item.format === CARD_FORMAT && isPlainObject(item.card)) {
        pushEnvelope(item, null);
      } else if (isCardLike(item)) {
        out.push({ key: null, card: item, source: 'card' });
      }
    });
  } else if (isPlainObject(data) && data.format === CARD_FORMAT && isPlainObject(data.card)) {
    pushEnvelope(data, null);
  } else if (isPlainObject(data) && isCardLike(data)) {
    out.push({ key: null, card: data, source: 'card' });
  }
  if (!out.length) throw new Error('No card found in this file');
  return out;
}

/**
 * Wraps a card for saving as .sfcard v2. The card object itself is not copied or changed.
 * @param {object} card
 * @param {{ savedAt?: string|Date, engineVersion?: string, engine?: object }} [opts]
 */
export function writeEnvelope(card, opts = {}) {
  const savedAt = opts.savedAt instanceof Date ? opts.savedAt.toISOString() : opts.savedAt || new Date().toISOString();
  return {
    format: CARD_FORMAT,
    version: ENVELOPE_VERSION,
    savedAt,
    engine: { name: 'spellforge', version: opts.engineVersion || DEFAULT_ENGINE_VERSION, ...(opts.engine || {}) },
    card,
  };
}

/**
 * JSON text of an envelope. Decoded image objects (`image` keys holding objects, left on layers by
 * the old editor at run time) are dropped, exactly as the old save did; everything else is kept.
 */
export function envelopeToJSON(card, opts = {}, space) {
  return JSON.stringify(writeEnvelope(card, opts), dropRuntimeImages, space);
}

/** JSON.stringify replacer: drops run-time image objects, keeps all data. */
export function dropRuntimeImages(key, value) {
  if (key === 'image' && value !== null && typeof value === 'object') return undefined;
  return value;
}

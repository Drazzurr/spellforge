/**
 * Shared helpers for the layout extras (planeswalker, saga, class, dungeon, station, QR code).
 *
 * Card Conjurer's version scripts keep their state in HTML form inputs and read it back on every redraw,
 * so the numbers they draw with have been through an input's value sanitisation (an integer pixel count
 * for a height, a stepped value for a slider, '' for anything a number field rejects). The helpers here
 * reproduce those round trips from the saved numbers, so the engine draws from the same values.
 */

// ---------------------------------------------------------------------------------------------
// Which layout script a card was made with
// ---------------------------------------------------------------------------------------------

/**
 * Name of the version script in `card.onload`, e.g. '/js/frames/versionSaga.js' -> 'Saga'.
 * Accepts any prefix ('cc://app/js/frames/...', 'https://host/base/js/frames/...') and a query string.
 * Returns '' when there is none.
 */
export function onloadName(card) {
  const raw = card && typeof card.onload === 'string' ? card.onload : '';
  if (!raw) return '';
  const m = /version([A-Za-z0-9_]+)\.js(?:[?#].*)?$/.exec(raw.trim());
  return m ? m[1] : '';
}

/** card.version as a string ('' when missing), the way every check in the old engine sees it. */
export function versionOf(card) {
  const v = card ? card.version : '';
  return v == null ? '' : String(v);
}

// ---------------------------------------------------------------------------------------------
// Card geometry (identical rounding to env.x / env.y / env.w / env.h)
// ---------------------------------------------------------------------------------------------

export function geometry(card) {
  const width = num(card.width, 2010);
  const height = num(card.height, 2814);
  const mx = num(card.marginX, 0);
  const my = num(card.marginY, 0);
  return {
    width, height, marginX: mx, marginY: my,
    W: Math.round(width * (1 + 2 * mx)),
    H: Math.round(height * (1 + 2 * my)),
    x: (f) => Math.round((f + mx) * width),
    y: (f) => Math.round((f + my) * height),
    w: (f) => Math.round(f * width),
    h: (f) => Math.round(f * height),
  };
}

function num(v, dflt) {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : dflt;
}

// ---------------------------------------------------------------------------------------------
// Form-input round trips
// ---------------------------------------------------------------------------------------------

const FLOAT_RE = /^-?(?:\d+|\d*\.\d+)(?:[eE][-+]?\d+)?$/;

/** What `<input type=number>.value` reads back after being set to `v`. */
export function numberField(v) {
  const s = v === null ? '' : String(v);
  return FLOAT_RE.test(s) ? s : '';
}

/** What `<input type=text>.value` reads back after being set to `v` (null -> '', undefined -> 'undefined'). */
export function textField(v) {
  return v === null ? '' : String(v);
}

/**
 * What `<input type=range min=.. max=.. step=..>.value` reads back (as a number) after being set to `v`:
 * invalid -> the midpoint, clamped, snapped to the step (ties upwards), written in shortest decimal.
 */
export function rangeField(v, min, max, step) {
  const s = v === null ? '' : String(v);
  let n = FLOAT_RE.test(s) ? parseFloat(s) : NaN;
  if (!Number.isFinite(n)) n = max < min ? min : min + (max - min) / 2;
  if (n < min) n = min;
  if (n > max) n = max;
  if (step > 0) {
    n = min + Math.round((n - min) / step) * step;
    if (n > max) n -= step;
    n = parseFloat(n.toFixed(10));
  }
  return n;
}

/** `<input type=color>.value` after being set to `v`: a lower-case #rrggbb, or '#000000'. */
export function colorField(v) {
  const s = v == null ? '' : String(v);
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : '#000000';
}

/**
 * A pixel height written into a number field and read back as a card fraction, rounded to
 * four decimals: what every ability-height input does. NaN when the field ends up empty.
 */
export function heightRoundTrip(fraction, cardHeight) {
  const field = numberField(Math.round(fraction * cardHeight));
  return parseFloat((parseInt(field, 10) / cardHeight).toFixed(4));
}

// ---------------------------------------------------------------------------------------------
// Drawing helpers
// ---------------------------------------------------------------------------------------------

export function makeLayer(env) {
  const make = env.assets && env.assets.makeCanvas;
  let canvas;
  if (make) canvas = make(env.W, env.H);
  else if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(env.W, env.H);
  else {
    canvas = document.createElement('canvas');
    canvas.width = env.W;
    canvas.height = env.H;
  }
  return canvas;
}

export function makeCanvas(env, w, h) {
  const make = env.assets && env.assets.makeCanvas;
  if (make) return make(w, h);
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Loads several images at once; missing ones come back as null (and are reported through env.warn). */
export async function loadImages(env, paths) {
  const out = {};
  const keys = Object.keys(paths);
  // env.warn: a missing picture is reported with the render that needed it
  const imgs = await Promise.all(keys.map((k) => (paths[k] ? env.assets.image(paths[k], env.warn) : null)));
  keys.forEach((k, i) => { out[k] = imgs[i] || null; });
  return out;
}

/** True when an image decoded with a size (the old engine skips drawImage until `complete`). */
export function usable(img) {
  if (!img) return false;
  const w = img.naturalWidth !== undefined ? img.naturalWidth : img.width;
  return w > 0;
}

/** True when every image in a loadImages() result decoded (layers drawn without one are not cached). */
export function allUsable(imgs) {
  return Object.values(imgs).every(usable);
}

export async function ensureFonts(env, families) {
  if (!env.assets || !env.assets.ensureFont) return;
  await Promise.all(families.map((f) => Promise.resolve(env.assets.ensureFont(f)).catch(() => {})));
}

/**
 * Small cache of drawn layers, keyed by a string signature of everything that went into them, and kept
 * separately per assets object (two engines with different asset roots never share a layer). Editing
 * text does not change a planeswalker's shaded rows, so they are not redrawn. Layers are full-card
 * canvases, so only the most recent `limit` per layout are kept.
 */
const allCaches = new Set();
export function layerCache(limit = 1) {
  let byAssets = new WeakMap();
  const fallback = {};
  const mapFor = (env) => {
    const owner = (env && env.assets) || fallback;
    let map = byAssets.get(owner);
    if (!map) {
      map = new Map();
      byAssets.set(owner, map);
    }
    return map;
  };
  const cache = {
    get(env, key) {
      const map = mapFor(env);
      if (!map.has(key)) return undefined;
      const v = map.get(key);
      map.delete(key);
      map.set(key, v);
      return v;
    },
    set(env, key, value) {
      const map = mapFor(env);
      map.set(key, value);
      while (map.size > limit) map.delete(map.keys().next().value);
    },
    clear() { byAssets = new WeakMap(); },
  };
  allCaches.add(cache);
  return cache;
}

/** Drops every cached layout layer (call after assets.invalidate()). */
export function clearLayoutCaches() {
  for (const c of allCaches) c.clear();
}

/** A copy of `card` whose `text` is `text` (shallow; nothing in the original is touched). */
export function withText(card, text) {
  return Object.assign({}, card, { text });
}

/**
 * Spellforge engine: frame layer compositing.
 * See engine/CONTRACTS.md ("frames.js") and docs/engine/CARD-FORMAT.md (frame layer fields).
 *
 * card.frames[0] is the TOP layer; layers are drawn from the last one up. Each layer is built on
 * its own scratch surface: an opaque base, narrowed by every mask ('source-in'), then the frame
 * image placed at its bounds ('source-in' again, so only the frame's own pixels inside the masks
 * stay), then an optional colour overlay and HSL shift. The result is drawn onto the frame canvas
 * with the layer's opacity and composite mode (or erases, when `erase` is set). Layers marked
 * `preserveAlpha` instead blend their colours into what is already there, keeping its alpha.
 *
 * Performance: a layer's result depends only on its images, masks, pixel rectangles and colour
 * options, so it is cached by that signature (cropped to the frame image's rectangle). The whole
 * stack is cached too, so a text edit never recomposes frames.
 */
import { normalizePath } from './assets.js';

// ------------------------------------------------------------------------------- pure geometry

/** Canvas geometry of a (normalized) card. */
export function frameGeometry(card) {
  const width = Number(card.width) || 2010;
  const height = Number(card.height) || 2814;
  const marginX = Number(card.marginX) || 0;
  const marginY = Number(card.marginY) || 0;
  return {
    width,
    height,
    marginX,
    marginY,
    W: Math.round(width * (1 + 2 * marginX)),
    H: Math.round(height * (1 + 2 * marginY)),
  };
}

const num = (v) => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};
const px = (f, margin, size) => Math.round((f + margin) * size);
const len = (f, size) => Math.round(f * size);

/** Where the frame image is drawn, in canvas px (a missing or zero size means the whole card). */
export function layerRect(layer, g) {
  const b = (layer && layer.bounds) || {};
  return {
    x: px(num(b.x) || 0, g.marginX, g.width),
    y: px(num(b.y) || 0, g.marginY, g.height),
    w: len(num(b.width) || 1, g.width),
    h: len(num(b.height) || 1, g.height),
  };
}

/**
 * Where each mask is drawn. Masks are authored for `ogBounds` (the layer's original bounds); when
 * the layer was moved or resized, masks are moved and scaled with it.
 */
export function maskRect(layer, g) {
  const b = (layer && layer.bounds) || {};
  const og = (layer && layer.ogBounds) || b;
  const bx = num(b.x) || 0;
  const by = num(b.y) || 0;
  const bw = num(b.width) || 1;
  const bh = num(b.height) || 1;
  const ox = num(og.x) || 0;
  const oy = num(og.y) || 0;
  const sx = bw / (num(og.width) || 1);
  const sy = bh / (num(og.height) || 1);
  return {
    x: px(bx - ox - ox * (sx - 1), g.marginX, g.width),
    y: px(by - oy - oy * (sy - 1), g.marginY, g.height),
    w: len(sx, g.width),
    h: len(sy, g.height),
  };
}

/** Intersection of a (possibly negative-size) rectangle with the canvas; null when empty. */
export function cropRect(r, W, H) {
  const x0 = Math.max(0, Math.min(r.x, r.x + r.w));
  const y0 = Math.max(0, Math.min(r.y, r.y + r.h));
  const x1 = Math.min(W, Math.max(r.x, r.x + r.w));
  const y1 = Math.min(H, Math.max(r.y, r.y + r.h));
  if (!(x1 > x0 && y1 > y0)) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** True when the layer gets an HSL pass (same truthiness rule the old editor used; '0' counts). */
export function hasHSL(layer) {
  return !!(layer.hslHue || layer.hslSaturation || layer.hslLightness);
}

/** Index of the layer the {roll} text is drawn under: the lowest-drawn layer named Power/Toughness. */
export function prePTIndex(card) {
  const frames = (card && card.frames) || [];
  for (let i = frames.length - 1; i >= 0; i--) {
    const f = frames[i];
    if (f && typeof f.name === 'string' && f.name.includes('Power/Toughness')) return i;
  }
  return -1;
}

/** Short stable ids for long strings (data: URLs) so signatures stay small. Ids are never reused. */
export function makeInterner(limit = 4096) {
  const ids = new Map();
  let next = 0;
  return (s) => {
    if (typeof s !== 'string') return String(s);
    if (s.length <= 300) return s;
    let id = ids.get(s);
    if (!id) {
      if (ids.size >= limit) ids.clear(); // old ids are not reused, so stale cache keys can't collide
      id = `#${++next}:${s.length}`;
      ids.set(s, id);
    }
    return id;
  };
}

function hasStretch(layer) {
  return Array.isArray(layer.stretch) && layer.stretch.length > 0;
}

/**
 * Everything a layer's own pixels depend on (not its opacity, mode or erase, which apply when it is
 * drawn onto the stack).
 */
export function layerSignature(layer, g, idOf = (s) => s) {
  const r = layerRect(layer, g);
  const m = maskRect(layer, g);
  const masks = Array.isArray(layer.masks) ? layer.masks.map((k) => idOf(normalizePath(k && k.src))) : [];
  const parts = [
    g.W,
    g.H,
    idOf(normalizePath(layer.src)),
    r.x,
    r.y,
    r.w,
    r.h,
    masks.length ? [m.x, m.y, m.w, m.h, masks.join('|')].join(',') : '',
    layer.preserveAlpha ? 'P' : '',
  ];
  if (!layer.preserveAlpha) {
    parts.push(layer.colorOverlayCheck ? 'O' + String(layer.colorOverlay) : '');
    parts.push(hasHSL(layer) ? ['H', layer.hslHue, layer.hslSaturation, layer.hslLightness].map(String).join(',') : '');
  }
  if (hasStretch(layer)) parts.push('S' + JSON.stringify(layer.stretch) + '@' + g.width + 'x' + g.height);
  return parts.join(';');
}

/** Signature of a composed range of layers (layer signatures plus how each is drawn). */
export function stackSignature(card, g, from, to, idOf) {
  const frames = card.frames || [];
  const parts = [g.W, g.H, from, to];
  for (let i = from; i < to; i++) {
    const f = frames[i];
    if (!f || typeof f !== 'object') {
      parts.push('-');
      continue;
    }
    parts.push(layerSignature(f, g, idOf) + '|' + String(f.mode || '') + '|' + String(f.opacity) + '|' + (f.erase ? 'E' : ''));
  }
  return parts.join('\n');
}

// -------------------------------------------------------------------------------- SVG stretching

/**
 * Reshapes paths of an SVG frame (Mystical Archive, Neo basics). Each stretch entry names a path
 * (`<id>" d="...`), the indexes of its path commands to move (a negative index moves the other way)
 * and a [dx, dy] change as a fraction of card size.
 */
export function applySvgStretch(svg, stretch, g) {
  let out = String(svg);
  for (const st of stretch || []) {
    if (!st || typeof st.name !== 'string') continue;
    const targets = Array.isArray(st.targets) ? st.targets : [];
    const change = Array.isArray(st.change) ? st.change : [0, 0];
    const marker = st.name + '" d="';
    const at = out.indexOf(marker);
    if (at < 0) continue;
    const start = at + marker.length;
    const ends = [out.indexOf('" style=', start), out.indexOf(marker, start)].filter((i) => i >= 0);
    const end = ends.length ? Math.min(...ends) : out.length;
    const oldData = out.slice(start, end);
    if (!oldData) continue;
    const dx = Math.round(num(change[0]) * g.width);
    const dy = Math.round(num(change[1]) * g.height);
    const segments = oldData.split(/(?=[clmz])/gi);
    let newData = '';
    segments.forEach((seg, i) => {
      const moved = targets.includes(i) || targets.includes(-i);
      if (!moved) {
        newData += seg;
        return;
      }
      const sign = i !== 0 && targets.includes(-i) ? -1 : 1;
      const cmd = seg[0];
      if (cmd === 'C' || cmd === 'c') {
        const pairs = seg
          .slice(1)
          .split(' ')
          .map((pair) => {
            const xy = pair.split(',');
            return dx * sign + parseFloat(xy[0]) + ',' + (dy * sign + parseFloat(xy[1]));
          });
        newData += cmd + pairs.join(' ');
      } else {
        const xy = seg.slice(1).split(/[, ]/);
        newData += cmd + (dx * sign + parseFloat(xy[0])) + ',' + (dy * sign + parseFloat(xy[1]));
      }
    });
    out = out.replace(oldData, () => newData);
  }
  return out;
}

function serializeSvg(text) {
  // The old editor reshaped the document as the browser re-serialized it; do the same when we can.
  try {
    if (typeof DOMParser !== 'undefined' && typeof XMLSerializer !== 'undefined') {
      const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
      const root = doc && doc.documentElement;
      if (root && root.nodeName !== 'parsererror' && !doc.getElementsByTagName('parsererror').length) {
        return new XMLSerializer().serializeToString(root);
      }
    }
  } catch {}
  return text;
}

// ------------------------------------------------------------------------------------- pixels

function rgbToHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}

function hueChannel(p, q, t) {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

/**
 * Shifts hue (degrees), saturation and lightness (percent points) of RGBA pixels in place.
 * Inputs are read like form values (parseInt), alpha is untouched.
 */
export function adjustHSL(data, hueIn, satIn, lightIn) {
  const dh = parseInt(hueIn) / 360;
  const ds = parseInt(satIn) / 100;
  const dl = parseInt(lightIn) / 100;
  for (let i = 0; i < data.length; i += 4) {
    let [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    h += dh;
    while (h > 1) h -= 1;
    s = Math.min(Math.max(s + ds, 0), 1);
    l = Math.min(Math.max(l + dl, 0), 1);
    let r, g, b;
    if (s === 0) {
      r = g = b = l;
    } else {
      const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      const p = 2 * l - q;
      r = hueChannel(p, q, h + 1 / 3);
      g = hueChannel(p, q, h);
      b = hueChannel(p, q, h - 1 / 3);
    }
    data[i] = Math.round(r * 255);
    data[i + 1] = Math.round(g * 255);
    data[i + 2] = Math.round(b * 255);
  }
}

/** Composite operations that clear the destination wherever the source is transparent. */
const UNBOUNDED_OPS = new Set(['source-in', 'source-out', 'destination-in', 'destination-atop', 'copy']);

// ------------------------------------------------------------------------------------- caches

// Cached layer pixels kept per engine beyond the card being drawn (~128 MB). The layers of the card
// being drawn are always kept, so drawing one card never evicts its own layers.
const LAYER_PIXEL_BUDGET = 32e6;
const STACK_CACHE_SIZE = 2;
const caches = new WeakMap();

function cacheFor(assets) {
  let c = caches.get(assets);
  if (c) return c;
  c = {
    layers: new Map(), // sig -> { promise, result, pixels, paths }
    pixels: 0,
    stacks: new Map(), // sig -> canvas
    stretched: new Map(), // key -> Promise<string|null> (data URL)
    idOf: makeInterner(),
  };
  caches.set(assets, c);
  if (assets && typeof assets.onInvalidate === 'function') {
    assets.onInvalidate((path) => {
      c.stacks.clear();
      c.stretched.clear();
      if (path === undefined) {
        c.layers.clear();
        c.pixels = 0;
        return;
      }
      for (const [k, e] of c.layers) {
        if (e.paths.has(path)) {
          c.layers.delete(k);
          c.pixels -= e.pixels;
        }
      }
    });
  }
  return c;
}

function touch(map, key, value) {
  map.delete(key);
  map.set(key, value);
}

function trimLayers(c, keep) {
  for (const [k, e] of c.layers) {
    if (c.pixels <= LAYER_PIXEL_BUDGET) break;
    if (!e.result || (keep && keep.has(k))) continue; // still being built, or in use
    c.layers.delete(k);
    c.pixels -= e.pixels;
  }
}

// ------------------------------------------------------------------------------ building layers

function abortIfNeeded(signal) {
  if (signal && signal.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new DOMException('Render aborted', 'AbortError');
  }
}

async function loadFrameImage(c, layer, g, env) {
  const assets = env.assets;
  if (!hasStretch(layer)) return assets.image(layer.src, env.warn);
  const norm = normalizePath(layer.src);
  const key = norm + '|' + JSON.stringify(layer.stretch) + '|' + g.width + 'x' + g.height;
  let p = c.stretched.get(key);
  if (!p) {
    p = (async () => {
      try {
        const text = await assets.text(norm);
        const shaped = applySvgStretch(serializeSvg(text), layer.stretch, g);
        return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(shaped);
      } catch (e) {
        if (env.warn) env.warn(`Frame could not be reshaped: ${norm} (${e && e.message ? e.message : e})`);
        return null;
      }
    })();
    c.stretched.set(key, p);
  }
  const dataUrl = await p;
  return dataUrl ? assets.image(dataUrl, env.warn) : null;
}

function safeDraw(ctx, img, x, y, w, h) {
  try {
    ctx.drawImage(img, x, y, w, h);
  } catch {
    // an image the browser can't draw (no size) draws nothing
  }
}

/**
 * Builds one layer's pixels. Result kinds:
 *  'failed'  an image or mask could not be loaded: the layer is skipped
 *  'empty'   the frame image lies outside the canvas: nothing to draw
 *  'normal'  { canvas, x, y } the masked, coloured layer cropped to the frame image's rectangle
 *  'preserve' { x, y, w, h, color: Uint8ClampedArray, mask: Uint8ClampedArray } for alpha-preserving blend
 */
async function buildLayer(c, layer, g, env) {
  const rect = layerRect(layer, g);
  const crop = cropRect(rect, g.W, g.H);
  const masks = Array.isArray(layer.masks) ? layer.masks : [];
  const [img, ...maskImgs] = await Promise.all([
    typeof layer.src === 'string' && layer.src ? loadFrameImage(c, layer, g, env) : Promise.resolve(null),
    ...masks.map((m) => (m && typeof m.src === 'string' && m.src ? env.assets.image(m.src, env.warn) : Promise.resolve(null))),
  ]);
  if (!img || maskImgs.some((m) => !m)) return { kind: 'failed' };
  if (!crop) return { kind: 'empty' };

  const mr = maskRect(layer, g);
  const cv = env.assets.makeCanvas(crop.w, crop.h);
  const m = cv.getContext('2d');
  // the mask: start fully opaque, keep only what every mask covers
  m.fillStyle = '#000';
  m.fillRect(0, 0, crop.w, crop.h);
  m.globalCompositeOperation = 'source-in';
  for (const mi of maskImgs) safeDraw(m, mi, mr.x - crop.x, mr.y - crop.y, mr.w, mr.h);

  if (layer.preserveAlpha) {
    const mask = m.getImageData(0, 0, crop.w, crop.h).data;
    const ic = env.assets.makeCanvas(crop.w, crop.h);
    const ictx = ic.getContext('2d');
    safeDraw(ictx, img, rect.x - crop.x, rect.y - crop.y, rect.w, rect.h);
    const color = ictx.getImageData(0, 0, crop.w, crop.h).data;
    ic.width = 0;
    cv.width = 0;
    return { kind: 'preserve', x: crop.x, y: crop.y, w: crop.w, h: crop.h, color, mask, pixels: crop.w * crop.h * 2 };
  }

  safeDraw(m, img, rect.x - crop.x, rect.y - crop.y, rect.w, rect.h);
  if (layer.colorOverlayCheck) {
    m.globalCompositeOperation = 'source-in';
    m.fillStyle = layer.colorOverlay; // an invalid colour is ignored and leaves the base colour
    m.fillRect(0, 0, crop.w, crop.h);
  }
  if (hasHSL(layer)) {
    const data = m.getImageData(0, 0, crop.w, crop.h);
    adjustHSL(data.data, layer.hslHue || 0, layer.hslSaturation || 0, layer.hslLightness || 0);
    m.putImageData(data, 0, 0);
  }
  return { kind: 'normal', canvas: cv, x: crop.x, y: crop.y, w: crop.w, h: crop.h, pixels: crop.w * crop.h };
}

function layerResult(c, layer, g, env, sig = layerSignature(layer, g, c.idOf)) {
  let e = c.layers.get(sig);
  if (e) {
    touch(c.layers, sig, e);
    return e.promise;
  }
  const paths = new Set([normalizePath(layer.src)]);
  for (const m of Array.isArray(layer.masks) ? layer.masks : []) paths.add(normalizePath(m && m.src));
  e = { promise: null, result: null, pixels: 0, paths };
  const entry = e;
  entry.promise = buildLayer(c, layer, g, env).then(
    (r) => {
      if (r.kind === 'failed') {
        // don't keep failures: the file may appear later (download finishing, My Frames upload)
        if (c.layers.get(sig) === entry) c.layers.delete(sig);
        return r;
      }
      entry.result = r;
      entry.pixels = r.pixels || 0;
      if (c.layers.get(sig) === entry) c.pixels += entry.pixels;
      return r;
    },
    (err) => {
      if (c.layers.get(sig) === entry) c.layers.delete(sig);
      throw err;
    },
  );
  c.layers.set(sig, entry);
  return entry.promise;
}

/** Starts loading and building every layer of the card (no drawing). */
export function preloadFrames(card, env) {
  const c = cacheFor(env.assets);
  const g = frameGeometry(card);
  return Promise.all((card.frames || []).map((f) => (f && typeof f === 'object' ? layerResult(c, f, g, env) : null)));
}

// ------------------------------------------------------------------------------------ compose

function drawPreserve(ctx, r, W, H) {
  const factor = ctx.globalAlpha / 255;
  const whole = ctx.getImageData(0, 0, W, H);
  const out = whole.data;
  const { color, mask } = r;
  for (let row = 0; row < r.h; row++) {
    let o = ((r.y + row) * W + r.x) * 4;
    let j = row * r.w * 4;
    for (let col = 0; col < r.w; col++, o += 4, j += 4) {
      if (color[j + 3] > 0) {
        const a = mask[j + 3] * factor;
        out[o] = out[o] * (1 - a) + color[j] * a;
        out[o + 1] = out[o + 1] * (1 - a) + color[j + 1] * a;
        out[o + 2] = out[o + 2] * (1 - a) + color[j + 2] * a;
      }
    }
  }
  ctx.putImageData(whole, 0, 0);
}

function clearOutside(ctx, r, W, H) {
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  if (r.y > 0) ctx.clearRect(0, 0, W, r.y);
  if (r.y + r.h < H) ctx.clearRect(0, r.y + r.h, W, H - r.y - r.h);
  if (r.x > 0) ctx.clearRect(0, r.y, r.x, r.h);
  if (r.x + r.w < W) ctx.clearRect(r.x + r.w, r.y, W - r.x - r.w, r.h);
  ctx.restore();
}

/**
 * Composites card.frames[from..to) (drawn from the last up; frames[0] on top).
 * @param {object} card  normalized card
 * @param {object} env   { assets, warn, signal }
 * @param {object} [opts]
 * @param {number} [opts.from=0]
 * @param {number} [opts.to=frames.length]
 * @param {{index:number, canvas:any}} [opts.insert]  a canvas drawn just under layer `index`
 *        (or on top of everything when that layer is not in range): used for {roll} text.
 * @param {any} [opts.target]  canvas to draw into (W x H); otherwise a new or cached canvas
 * @returns {Promise<HTMLCanvasElement|OffscreenCanvas>}  READ-ONLY when no target was given
 *          (it may be the cached stack shared with later renders).
 */
export async function composeFrames(card, env, opts = {}) {
  const frames = Array.isArray(card.frames) ? card.frames : [];
  const from = Math.max(0, Math.min(frames.length, opts.from ?? 0));
  const to = Math.max(from, Math.min(frames.length, opts.to ?? frames.length));
  const g = frameGeometry(card);
  const c = cacheFor(env.assets);
  const insert = opts.insert && opts.insert.canvas ? opts.insert : null;

  const cacheable = !insert && !opts.target;
  const sig = cacheable ? stackSignature(card, g, from, to, c.idOf) : '';
  if (cacheable && c.stacks.has(sig)) {
    const hit = c.stacks.get(sig);
    touch(c.stacks, sig, hit);
    return hit;
  }

  const sigs = new Set();
  const results = await Promise.all(
    frames.slice(from, to).map((f) => {
      if (!f || typeof f !== 'object') return Promise.resolve(null);
      const s = layerSignature(f, g, c.idOf);
      sigs.add(s);
      return layerResult(c, f, g, env, s);
    }),
  );
  trimLayers(c, sigs);
  abortIfNeeded(env.signal);

  const canvas = opts.target || env.assets.makeCanvas(g.W, g.H);
  if (canvas.width !== g.W || canvas.height !== g.H) {
    canvas.width = g.W;
    canvas.height = g.H;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, g.W, g.H);

  let inserted = false;
  const drawInsert = () => {
    inserted = true;
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.drawImage(insert.canvas, 0, 0, g.W, g.H);
  };

  for (let i = to - 1; i >= from; i--) {
    const layer = frames[i];
    const r = results[i - from];
    if (!layer || typeof layer !== 'object') continue;
    if (insert && !inserted && i === insert.index) drawInsert();
    if (!r || r.kind === 'failed') continue;

    ctx.globalCompositeOperation = layer.mode || 'source-over';
    ctx.globalAlpha = layer.opacity / 100 || 1;
    // eslint-disable-next-line eqeqeq
    if (layer.opacity == 0) ctx.globalAlpha = 0;

    if (r.kind === 'preserve') {
      drawPreserve(ctx, r, g.W, g.H);
      continue;
    }
    if (layer.erase) ctx.globalCompositeOperation = 'destination-out';
    const unbounded = UNBOUNDED_OPS.has(ctx.globalCompositeOperation);
    if (r.kind === 'empty') {
      // a fully transparent layer still clears everything under these operations
      if (unbounded) clearOutside(ctx, { x: 0, y: 0, w: 0, h: 0 }, g.W, g.H);
      continue;
    }
    ctx.drawImage(r.canvas, r.x, r.y);
    if (unbounded) clearOutside(ctx, r, g.W, g.H);
  }
  if (insert && !inserted) drawInsert();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;

  // a stack with a missing image is not kept: the file may still arrive (download, upload)
  if (cacheable && !results.some((r) => r && r.kind === 'failed')) {
    c.stacks.set(sig, canvas);
    while (c.stacks.size > STACK_CACHE_SIZE) c.stacks.delete(c.stacks.keys().next().value);
  }
  return canvas;
}

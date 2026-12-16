/**
 * Spellforge text engine: public calls (see engine/CONTRACTS.md).
 *
 *   drawTextBox(ctx, card, box, env, opts?)   one box onto ctx
 *   drawAllText(ctx, card, env, { skip, prePTCtx }?)   every card.text box, in key order
 *   layoutTextBox(card, box, env)              size/fit feedback without drawing
 *   textBetweenFrames(card)                    true when a box uses {roll…}
 *
 * For pixel parity ctx should be a transparent canvas the size of the card canvas that the
 * caller then draws onto the card (Card Conjurer's text layer), not the card itself.
 *
 * Boxes that use {roll…} paint into opts.prePTCtx (or env.prePTCtx) when one is given: Card
 * Conjurer puts those boxes on a layer that sits under the first "Power/Toughness" frame layer.
 *
 * Optional env.options (editor switches Card Conjurer applies at draw time):
 *   { hideReminderText, italicizeReminderText, copyright, collectorInfo }
 *
 * Speed: each finished box is kept (only its painted part) under a signature of everything it
 * depends on, so redrawing a card whose text did not change paints saved pictures, and an edit
 * lays out only the box that changed.
 */
import { prepareRawText, tokenize, classifyCode, codeOf, isCodeToken } from './preprocess.js';
import { prepareSymbols, symbolTable } from '../symbols.js';
import { fieldValues as computeFieldValues } from './fields.js';
import { newShared, fitBox, paintBox, placePainted, paintedBounds, addRect, BASE_MARGIN } from './typeset.js';
import { newCanvas, resize, isSafariBrowser } from './canvas.js';

export { fieldValues } from './fields.js';

// ----------------------------------------------------------------------------- helpers
/** Fraction -> pixel conversions for a card, with Card Conjurer's rounding. */
export function cardScaler(card) {
  const W = card.width ?? 2010;
  const H = card.height ?? 2814;
  const mx = card.marginX ?? 0;
  const my = card.marginY ?? 0;
  return {
    W,
    H,
    mx,
    my,
    x: (f) => Math.round((f + mx) * W),
    y: (f) => Math.round((f + my) * H),
    w: (f) => Math.round(f * W),
    h: (f) => Math.round(f * H),
    canvasW: Math.round(W * (1 + 2 * mx)),
    canvasH: Math.round(H * (1 + 2 * my)),
  };
}

function optionsOf(env) {
  const o = (env && (env.options || env.textOptions)) || {};
  return {
    hideReminderText: !!o.hideReminderText,
    italicizeReminderText: !!o.italicizeReminderText,
    copyright: o.copyright == null ? null : String(o.copyright),
    collectorInfo: o.collectorInfo !== false,
  };
}

const sharedByEnv = new WeakMap();
/** Card Conjurer's between-box state ({savex} positions, …) for one render. */
export function sharedState(env) {
  if (!env || typeof env !== 'object') return newShared();
  let s = sharedByEnv.get(env);
  if (!s) {
    s = newShared();
    sharedByEnv.set(env, s);
  }
  return s;
}

const derivedByEnv = new WeakMap();
/** Per-render facts every box needs (computed once per env and card). */
function derivedFor(env, card) {
  const holder = env && typeof env === 'object' ? env : null;
  const memo = holder ? derivedByEnv.get(holder) : null;
  if (memo && memo.card === card) return memo;
  const frames = Array.isArray(card.frames) ? card.frames : [];
  const framesSig = frames
    .map((f) => String((f && f.name) || '') + '\u0002' + (Array.isArray(f && f.masks) ? f.masks.map((m) => String((m && m.name) || '')).join('\u0003') : ''))
    .join('\u0001');
  const hasPTLayer = frames.some((f) => String((f && f.name) || '').toLowerCase().includes('power/toughness'));
  const fields = (env && env.fieldValues) || computeFieldValues(card);
  const t = card.text || {};
  const naming = JSON.stringify([t.title ? t.title.text : null, t.nickname ? [t.nickname.text] : null]);
  const mid = card.bottomInfo && card.bottomInfo.midLeft ? card.bottomInfo.midLeft.text : null;
  const d = {
    card,
    frames,
    framesSig,
    hasPTLayer,
    fields,
    options: optionsOf(env),
    cardSig: JSON.stringify([
      card.width, card.height, card.marginX, card.marginY, card.version, card.showsFlavorBar, card.margins,
      card.hideBottomInfoBorder, !!card.sfEngraved, card.manaSymbols || null, naming, mid, framesSig, fields,
    ]),
  };
  if (holder) derivedByEnv.set(holder, d);
  return d;
}

function keyInText(card, box) {
  const text = card.text;
  if (!text || typeof text !== 'object') return null;
  for (const k of Object.keys(text)) if (text[k] === box) return k;
  return null;
}

/**
 * Everything the typesetter needs for one box. meta: { key, inText, name }
 *   key    the box's key in card.text (font choice per box), when it is a card.text box
 *   inText true for card.text boxes (custom fonts and the chiseled effect apply only there)
 *   name   overrides box.name (the collector line names its boxes by their keys)
 */
function makeJob(card, rawBox, env, meta, table) {
  const d = derivedFor(env, card);
  let box = rawBox;
  const pick = meta.inText && meta.key != null && card.sfFonts && card.sfFonts[meta.key];
  if (pick && pick.f && !box.manaCost) box = { ...box, font: pick.f, fontStyle: '' };
  if (meta.name !== undefined) box = { ...box, name: meta.name };
  const sc = cardScaler(card);
  const raw = prepareRawText(box, card, { ...d.options, fields: d.fields });
  const startSize = sc.h(box.size) || sc.h(0.038);
  const tokens = tokenize(raw, box, startSize, sc.h(0.01));
  const engraved = !!card.sfEngraved && !!meta.inText && !box.manaCost;
  const safari = isSafariBrowser();
  const job = {
    card,
    box,
    name: box.name,
    sc,
    tokens,
    table,
    fields: d.fields,
    frames: d.frames,
    hasPTLayer: d.hasPTLayer,
    version: String(card.version ?? ''),
    x: sc.x(box.x) || sc.x(0),
    y: sc.y(box.y) || sc.y(0),
    width: sc.w(box.width) || sc.w(1),
    height: sc.h(box.height) || sc.h(1),
    startSize,
    oneLine: box.oneLine || false,
    manaCost: box.manaCost || false,
    manaSpacing: sc.w(box.manaSpacing) || 0,
    engraved,
    safari,
    seed: raw,
  };
  let boxJson;
  try {
    boxJson = JSON.stringify(box);
  } catch {
    boxJson = String(Math.random()); // not serialisable: never reuse
  }
  job.sig = [boxJson, d.cardSig, JSON.stringify(d.options), engraved, safari, tableSig(card, table), fontsEpoch()].join('\u0001');
  return job;
}

const tableIds = new WeakMap();
let tableCounter = 0;
function tableSig(card, table) {
  let id = tableIds.get(table);
  if (!id) {
    id = ++tableCounter;
    tableIds.set(table, id);
  }
  return id;
}
function fontsEpoch() {
  try {
    return typeof document !== 'undefined' && document.fonts ? document.fonts.size : 0;
  } catch {
    return 0;
  }
}
const sharedSig = (s) => JSON.stringify([s.savedX, s.savedX2, s.justifyWidth, s.savedFont]);

// ----------------------------------------------------------------------------- fonts and images
const ensuredByAssets = new WeakMap();
function ensuredSet(assets) {
  let s = ensuredByAssets.get(assets);
  if (!s) {
    s = new Set();
    ensuredByAssets.set(assets, s);
  }
  return s;
}
/** Families a box will probably use, so they can load before the first measurement. */
function likelyFonts(job) {
  const base = job.box.font || 'mplantin';
  const set = new Set([base]);
  let italic = false;
  let bold = false;
  for (const t of job.tokens) {
    if (!t.includes('{')) continue;
    const lower = t.toLowerCase();
    if (lower === '{i}') italic = true;
    else if (lower === '{bold}') bold = true;
    else if (lower.startsWith('{font') && !lower.startsWith('{fontsize') && !lower.startsWith('{fontcolor')) set.add(t.replace('{font', '').replace('}', ''));
    else if (lower.includes('roll') && !lower.includes('rollcolor')) set.add('belerenb');
  }
  for (const f of [...set]) {
    if (italic && f === 'mplantin') set.add('mplantini');
    if (italic && (f === 'gilllsans' || f === 'neosans')) set.add(f + 'italic');
    if (bold && f === 'gillsans') set.add('gillsansbold');
  }
  return set;
}
async function ensureFonts(families, env) {
  const assets = env && env.assets;
  if (!assets || typeof assets.ensureFont !== 'function') return false;
  const done = ensuredSet(assets);
  const todo = [...families].filter((f) => f && !done.has(f));
  if (!todo.length) return false;
  await Promise.all(
    todo.map((f) =>
      Promise.resolve()
        .then(() => assets.ensureFont(f))
        .catch(() => {})
        .then(() => done.add(f)),
    ),
  );
  return true;
}
async function loadImages(paths, env) {
  const out = new Map();
  const assets = env && env.assets;
  let complete = true;
  await Promise.all(
    [...paths].map(async (p) => {
      let img = null;
      try {
        img = assets && typeof assets.image === 'function' ? await assets.image(p) : null;
      } catch {
        img = null;
      }
      if (!img) complete = false;
      out.set(p, img);
    }),
  );
  return { images: out, complete };
}

// ----------------------------------------------------------------------------- working canvases
let measurePen = null;
function freshMeasurePen() {
  if (!measurePen) {
    const canvas = newCanvas(1, 1);
    measurePen = { canvas, ctx: canvas.getContext('2d') };
  }
  resize(measurePen.canvas, 1, 1); // also resets the context's state
  return measurePen;
}
let work = null;
function workCanvases() {
  if (!work) {
    const lc = newCanvas(1, 1);
    const pc = newCanvas(1, 1);
    work = { line: { canvas: lc, ctx: lc.getContext('2d') }, para: { canvas: pc, ctx: pc.getContext('2d') } };
  }
  return work;
}

/** Runs the fitting attempts in measure mode, from a copy of `shared`. */
function measureJob(job, shared) {
  const pen = freshMeasurePen();
  const io = {
    draw: false,
    pen: pen.ctx,
    need: new Set(),
    fonts: new Set(),
    margin: BASE_MARGIN,
    resetPen: () => resize(pen.canvas, 1, 1),
  };
  const fit = fitBox(job, shared, io);
  return { fit, need: io.need, fonts: io.fonts };
}

// ----------------------------------------------------------------------------- cache
const CACHE_LIMIT = 64;
const cache = new Map(); // signature -> entry
function cacheGet(sig) {
  const e = cache.get(sig);
  if (e) {
    cache.delete(sig);
    cache.set(sig, e);
  }
  return e;
}
function cachePut(sig, entry) {
  cache.delete(sig);
  cache.set(sig, entry);
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
}
// Layout-only results (layoutTextBox), by the same signature.
const layoutCache = new Map();
function layoutPut(sig, value) {
  layoutCache.delete(sig);
  layoutCache.set(sig, value);
  while (layoutCache.size > 4 * CACHE_LIMIT) layoutCache.delete(layoutCache.keys().next().value);
}
/** Forgets every kept box picture and layout (after fonts or symbol images changed). */
export function clearTextCache() {
  cache.clear();
  layoutCache.clear();
}

// ----------------------------------------------------------------------------- prepare / paint
/**
 * Lays out one box (async: fonts, symbol sets and images are loaded first) and returns a
 * prepared box that paintPrepared() draws synchronously. Updates the render's between-box
 * state the way drawing the box would.
 */
async function prepareBox(card, box, env, meta, { measureOnly = false, shared: sharedIn } = {}) {
  const warn = (env && env.warn) || (() => {});
  const table = await prepareSymbols(card, env && env.assets, warn);
  const shared = sharedIn || sharedState(env);
  const job = makeJob(card, box, env, meta, table);
  const sig = job.sig + '\u0001' + sharedSig(shared);
  const hit = cacheGet(sig);
  if (hit) {
    Object.assign(shared, hit.endShared, { betweenFrames: shared.betweenFrames || hit.endShared.betweenFrames });
    return { entry: hit, result: hit.result };
  }
  if (measureOnly) {
    const known = layoutCache.get(sig);
    if (known) {
      Object.assign(shared, known.endShared, { betweenFrames: shared.betweenFrames || known.endShared.betweenFrames });
      return { entry: null, result: known.result };
    }
  }
  const startShared = { ...shared };
  await ensureFonts(likelyFonts(job), env);
  let work1 = { ...startShared };
  let m = measureJob(job, work1);
  if (await ensureFonts(m.fonts, env)) {
    work1 = { ...startShared };
    m = measureJob(job, work1);
  }
  const fit = m.fit;
  const r = fit.result;
  const result = {
    fits: fit.start === job.startSize,
    fontSizeUsed: r.baseSize,
    shrink: job.startSize - fit.start,
    lines: r.lines,
    startSize: job.startSize,
    toPrePT: !!r.toPrePT,
  };
  Object.assign(shared, work1, { betweenFrames: shared.betweenFrames || work1.betweenFrames });
  if (measureOnly) {
    layoutPut(sig, { result, endShared: { ...work1 } });
    return { entry: null, result };
  }
  const { images, complete } = await loadImages(m.need, env);
  const entry = { sig, job, fit, images, complete, painted: null, endShared: { ...work1 }, result, warn };
  return { entry, result };
}

/**
 * Draws a prepared box. Painting happens here (synchronously) the first time.
 * With `track` ({ ctx, w, h, rects }), the part of track.ctx the box lands on is added to
 * track.rects (null once it can't be worked out).
 */
function paintPrepared(prep, ctx, prePTCtx, track) {
  const entry = prep.entry;
  if (!entry) return;
  if (!entry.painted) {
    entry.painted = paintBox(entry.job, entry.fit, workCanvases(), entry.images, entry.warn);
    const keep = entry.complete;
    entry.job = null;
    entry.fit = null;
    entry.images = null;
    entry.warn = null;
    if (keep) cachePut(entry.sig, entry);
  }
  const target = entry.result.toPrePT && prePTCtx ? prePTCtx : ctx;
  if (!target) return;
  placePainted(target, entry.painted);
  if (track && target === track.ctx && track.rects) track.rects = addRect(track.rects, paintedBounds(entry.painted, track.w, track.h));
}

/**
 * A tracker for the part of a fresh (clear, untransformed) w x h canvas that boxes are placed on,
 * or null when the context has a transform (then nothing is tracked).
 */
function newTrack(ctx, w, h) {
  if (!ctx || !(w > 0) || !(h > 0)) return null;
  try {
    const m = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
    if (!m || !m.isIdentity) return null;
  } catch {
    return null;
  }
  return { ctx, w, h, rects: [] };
}

// ----------------------------------------------------------------------------- public calls
/**
 * Draws one text box. opts: { key, name, prePTCtx, inText }.
 * Resolves to { fits, fontSizeUsed, lines, shrink, startSize, toPrePT }.
 */
export async function drawTextBox(ctx, card, box, env = {}, opts = {}) {
  if (!box || typeof box !== 'object') return null;
  const key = opts.key !== undefined ? opts.key : keyInText(card, box);
  const inText = opts.inText !== undefined ? !!opts.inText : key != null && card.text && card.text[key] === box;
  const prep = await prepareBox(card, box, env, { key, inText, name: opts.name });
  paintPrepared(prep, ctx, opts.prePTCtx || (env && env.prePTCtx));
  return prep.result;
}

/**
 * Draws every card.text box in key order (opts.skip: keys a layout draws itself).
 * Resolves to a map of key -> layout result. With opts.painted ({ w, h }, ctx a fresh clear canvas
 * of that size), sets opts.painted.rects to the parts of ctx the boxes landed on (rectangles
 * {x, y, w, h} that don't overlap; [] when none) or null when it can't be told.
 */
export async function drawAllText(ctx, card, env = {}, opts = {}) {
  const skip = opts.skip;
  const text = card.text && typeof card.text === 'object' ? card.text : {};
  const preps = [];
  for (const key of Object.keys(text)) {
    const box = text[key];
    if (!box || typeof box !== 'object') continue;
    if (skip && typeof skip.has === 'function' && skip.has(key)) continue;
    preps.push([key, await prepareBox(card, box, env, { key, inText: true })]);
  }
  const prePT = opts.prePTCtx || (env && env.prePTCtx);
  const track = opts.painted ? newTrack(ctx, opts.painted.w, opts.painted.h) : null;
  const results = {};
  for (const [key, prep] of preps) {
    paintPrepared(prep, ctx, prePT, track);
    results[key] = prep.result;
  }
  if (opts.painted) opts.painted.rects = track ? track.rects : null;
  return results;
}

/**
 * Prepares several boxes in order and paints them together (used by the collector line). The
 * returned paint() answers the parts of ctx the boxes landed on, as drawAllText's opts.painted.rects,
 * when `size` ({ w, h }) is given and ctx is a clear untransformed canvas of that size.
 */
export async function drawBoxes(ctx, card, list, env = {}, size = null) {
  const preps = [];
  for (const item of list) {
    if (!item || !item.box || typeof item.box !== 'object') continue;
    preps.push(await prepareBox(card, item.box, env, { key: item.key ?? null, inText: !!item.inText, name: item.name }));
  }
  return () => {
    const track = size ? newTrack(ctx, size.w, size.h) : null;
    for (const prep of preps) paintPrepared(prep, ctx, null, track);
    return track ? track.rects : null;
  };
}

/** Layout feedback for one box (no drawing): { fits, fontSizeUsed, lines, shrink, startSize }. */
export async function layoutTextBox(card, box, env = {}) {
  if (!box || typeof box !== 'object') return null;
  const key = keyInText(card, box);
  const prep = await prepareBox(card, box, env, { key, inText: key != null }, { measureOnly: true, shared: { ...sharedState(null) } });
  return prep.result;
}

/** True when any card.text box uses a {roll…} code (its text then goes under the P/T layer). */
export function textBetweenFrames(card) {
  const text = card && card.text && typeof card.text === 'object' ? card.text : null;
  if (!text) return false;
  for (const box of Object.values(text)) if (boxUsesRoll(card, box)) return true;
  return false;
}

/** True when this box's text has a code Card Conjurer treats as {roll…}. */
export function boxUsesRoll(card, box) {
  if (!box || typeof box !== 'object' || box.text == null) return false;
  const s = String(box.text).toLowerCase();
  if (!s.includes('roll') && !box.manaCost) return false;
  const raw = prepareRawText(box, card, { fields: computeFieldValues(card) });
  for (const t of tokenize(raw, box, 0, 0)) {
    if (isCodeToken(t, box.manaCost, false) && classifyCode(codeOf(t)) === 'roll') return true;
  }
  return false;
}

/** The symbol table a card's text draws with (alternate sets that were loaded included). */
export function textSymbols(card) {
  return symbolTable(card);
}

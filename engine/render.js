/**
 * Spellforge engine: draws one card. See docs/engine/ENGINE.md ("Draw order").
 *
 * Everything that has to load (images, fonts, text layout, frame layers, layout extras) is prepared
 * first on scratch canvases; the visible canvas is only touched at the very end, in one step, so it
 * never shows a half-drawn card. The layers are built the same way the old editor built them (art
 * straight onto the card; frames, watermark, text and collector line each on their own canvas,
 * then drawn onto the card), so the result matches it pixel for pixel.
 *
 * Order: art, layout preFrame, frames ({roll} text inside them, under the first Power/Toughness
 * layer), layout afterFrames, guidelines, watermark, layout afterWatermark, text (+ layout
 * afterText, drawn on the text layer), set symbol, serial plate (bottom-info.js), collector line
 * (bottom-info.js, with its own rotate/translate/zoom), corner cut.
 */
import { normalizeCard } from './card-model.js';
import { withPtBaseline } from './pt-baseline.js';
import { isBlankPath, makeCanvas } from './assets.js';
import { composeFrames, frameGeometry, prePTIndex } from './frames.js';
import * as textModule from './text/index.js';
import * as bottomInfoModule from './bottom-info.js';
import * as layoutsModule from './layouts/index.js';

const SERIAL_PLATE = '/img/frames/serial.png';
const CORNER_CUTOUT = '/img/frames/cornerCutout.png';
const RIGHT_HALF_MASK = '/img/frames/maskRightHalf.png';

/** Latest render started for each target canvas; an older render never paints over a newer one. */
const latestRender = new WeakMap();
let renderCounter = 0;

// ------------------------------------------------------------------------------------- helpers

function abortIfNeeded(signal) {
  if (signal && signal.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new DOMException('Render aborted', 'AbortError');
  }
}

function errText(e) {
  return e && e.message ? e.message : String(e);
}

/**
 * A position the old editor kept in a whole-pixel form field: the saved fraction becomes the field
 * value (card px, margin excluded), and is read back as a fraction before drawing.
 */
export function fieldPosition(frac, margin, size) {
  const f = Number(frac) || 0;
  const fieldValue = Math.round((f + margin) * size) - Math.round(margin * size);
  return Math.round((fieldValue / size + margin) * size);
}

/** A zoom the old editor kept as a percentage field and read back. */
export function fieldZoom(z) {
  const n = Number(z);
  if (!Number.isFinite(n)) return 0;
  return (n * 100) / 100;
}

/**
 * The editor's draw-time switches, always all four: { hideReminderText, italicizeReminderText,
 * copyright (string|null), collectorInfo }. Missing ones get Card Conjurer's defaults (reminder text
 * shown as written, no copyright override, collector line drawn).
 */
export function renderSwitches(o) {
  const src = o && typeof o === 'object' ? o : {};
  return {
    hideReminderText: !!src.hideReminderText,
    italicizeReminderText: !!src.italicizeReminderText,
    copyright: src.copyright == null ? null : String(src.copyright),
    collectorInfo: src.collectorInfo !== false,
  };
}

/**
 * The env object handed to text, bottom-info and layout code (see engine/CONTRACTS.md).
 * @param {object} card  normalized card
 * @param {object} assets
 * @param {object} [opts] { warn, guidelines, signal, options }
 */
export function makeEnv(card, assets, opts = {}) {
  const g = frameGeometry(card);
  const env = {
    card,
    assets,
    warn: typeof opts.warn === 'function' ? opts.warn : () => {},
    W: g.W,
    H: g.H,
    width: g.width,
    height: g.height,
    marginX: g.marginX,
    marginY: g.marginY,
    x: (f) => Math.round(((Number(f) || 0) + g.marginX) * g.width),
    y: (f) => Math.round(((Number(f) || 0) + g.marginY) * g.height),
    w: (f) => Math.round((Number(f) || 0) * g.width),
    h: (f) => Math.round((Number(f) || 0) * g.height),
    fieldValues: {},
    editor: { guidelines: !!opts.guidelines },
    // editor switches the text module and bottom-info apply at draw time
    options: renderSwitches(opts.options),
    signal: opts.signal,
    makeCanvas: (w, h) => (assets && assets.makeCanvas ? assets.makeCanvas(w, h) : makeCanvas(w, h)),
    prePTCtx: null,
    prePTCanvas: null,
  };
  try {
    const fv = typeof bottomInfoModule.fieldValues === 'function' ? bottomInfoModule.fieldValues : textModule.fieldValues;
    if (typeof fv === 'function') env.fieldValues = fv(card) || {};
  } catch (e) {
    env.warn('collector fields: ' + errText(e));
  }
  return env;
}

async function resolveLayout(card, env, mode) {
  try {
    const get = layoutsModule.getLayout;
    if (typeof get !== 'function') return {};
    const l = await get(card, mode ? { drawTextBox: textModule.drawTextBox, mode } : { drawTextBox: textModule.drawTextBox });
    return l && typeof l === 'object' ? l : {};
  } catch (e) {
    env.warn('layout: ' + errText(e));
    return {};
  }
}

async function runHook(hook, name, ctx, env) {
  if (typeof hook !== 'function') return;
  ctx.save();
  try {
    await hook(ctx, env);
  } catch (e) {
    env.warn(`layout ${name}: ${errText(e)}`);
  } finally {
    ctx.restore();
  }
}

function supportsFilter(ctx) {
  if (!('filter' in ctx)) return false;
  const before = ctx.filter;
  ctx.filter = 'grayscale(1)';
  const ok = ctx.filter === 'grayscale(1)';
  ctx.filter = before;
  return ok;
}

/** Grey copy of an image, for browsers whose canvas has no `filter` (same weights as CSS grayscale). */
function grayscaleCopy(img, make) {
  const w = img.width;
  const h = img.height;
  if (!(w > 0 && h > 0)) return img;
  const c = make(w, h);
  const x = c.getContext('2d');
  x.drawImage(img, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h);
  const p = d.data;
  for (let i = 0; i < p.length; i += 4) {
    const v = 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2];
    p[i] = p[i + 1] = p[i + 2] = v;
  }
  x.putImageData(d, 0, 0);
  return c;
}

// ------------------------------------------------------------------------------------- pieces

function drawArt(ctx, card, art, g, grayscale, make) {
  if (!art) return;
  const zoom = fieldZoom(card.artZoom);
  ctx.save();
  ctx.translate(fieldPosition(card.artX, g.marginX, g.width), fieldPosition(card.artY, g.marginY, g.height));
  ctx.rotate((Math.PI / 180) * (Number(card.artRotate) || 0));
  let source = art;
  if (grayscale) {
    if (supportsFilter(ctx)) ctx.filter = 'grayscale(1)';
    else source = grayscaleCopy(art, make);
  }
  ctx.drawImage(source, 0, 0, art.width * zoom, art.height * zoom);
  ctx.restore();
}

function watermarkWanted(card) {
  return (
    card.watermarkLeft !== 'none' &&
    typeof card.watermarkSource === 'string' &&
    !isBlankPath(card.watermarkSource) &&
    !card.watermarkSource.includes('/blank.png') &&
    fieldZoom(card.watermarkZoom) > 0
  );
}

/**
 * Watermark on its own canvas: one colour (or the image's own colours for 'default'), or the left
 * colour with the right colour over the right half, cut to the watermark's shape, at its opacity.
 */
function drawWatermark(wctx, card, wm, rightMask, env) {
  const g = env;
  const zoom = fieldZoom(card.watermarkZoom);
  const x = fieldPosition(card.watermarkX, g.marginX, g.width);
  const y = fieldPosition(card.watermarkY, g.marginY, g.height);
  const w = wm.width * zoom;
  const h = wm.height * zoom;
  const all = () => wctx.fillRect(0, 0, g.W, g.H);
  if (card.watermarkRight !== 'none') {
    if (rightMask) wctx.drawImage(rightMask, env.x(0), env.y(0), env.w(1), env.h(1));
    wctx.globalCompositeOperation = 'source-in';
    if (card.watermarkRight === 'default') wctx.drawImage(wm, x, y, w, h);
    else {
      wctx.fillStyle = card.watermarkRight;
      all();
    }
    wctx.globalCompositeOperation = 'destination-over';
  }
  if (card.watermarkLeft === 'default') wctx.drawImage(wm, x, y, w, h);
  else {
    wctx.fillStyle = card.watermarkLeft;
    all();
  }
  wctx.globalCompositeOperation = 'destination-in';
  wctx.drawImage(wm, x, y, w, h);
  wctx.globalAlpha = Number(card.watermarkOpacity);
  all();
}

function drawSetSymbol(ctx, card, sym, env) {
  const bounds = card.setSymbolBounds;
  const zoom = fieldZoom(card.setSymbolZoom);
  const sw = sym.width * zoom;
  const sh = sym.height * zoom;
  const x = fieldPosition(card.setSymbolX, env.marginX, env.width);
  const y = fieldPosition(card.setSymbolY, env.marginY, env.height);
  const outline = Number(bounds.outlineWidth);
  if (!(outline > 0)) {
    ctx.drawImage(sym, x, y, sw, sh);
    return;
  }
  // Outline: the symbol stamped in a ring of offsets in the outline colour, the symbol on top.
  const ow = env.h(outline);
  const tw = Math.trunc(sw + ow * 2);
  const th = Math.trunc(sh + ow * 2);
  if (!(tw > 0 && th > 0)) return;
  const t = env.makeCanvas(tw, th);
  const tc = t.getContext('2d');
  const colour = bounds.outlineColor || 'black';
  const steps = Math.max(8, Math.ceil(ow * 2));
  for (let i = 0; i < steps; i++) {
    const angle = (i / steps) * Math.PI * 2;
    tc.globalCompositeOperation = 'source-over';
    tc.drawImage(sym, ow + Math.cos(angle) * (ow / 2), ow + Math.sin(angle) * (ow / 2), sw, sh);
    tc.globalCompositeOperation = 'source-in';
    tc.fillStyle = colour;
    tc.fillRect(0, 0, tw, th);
  }
  tc.globalCompositeOperation = 'source-over';
  tc.drawImage(sym, ow, ow, sw, sh);
  ctx.drawImage(t, x - ow, y - ow, tw, th);
}

function serialWanted(card) {
  return !!(card.serialNumber || card.serialTotal);
}

function drawCorners(ctx, card, corner) {
  const base = card.version === 'battle' ? 2100 : 2010;
  const s = Math.round((59 / base) * card.width);
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.drawImage(corner, 0, 0, s, s);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(corner, 0, -card.width, s, s);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(corner, -card.width, -card.height, s, s);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(corner, -card.height, 0, s, s);
  ctx.restore();
}

function cornersWanted(card, opts) {
  // eslint-disable-next-line eqeqeq
  return opts.roundedCorners !== false && !card.noCorners && card.marginX == 0 && card.marginY == 0;
}

/** Editor guidelines: text boxes, art, watermark and set symbol areas plus a 25 px grid. */
function drawGuidelines(gctx, card, env) {
  const box = (b) => b && typeof b === 'object';
  gctx.globalAlpha = 0.25;
  gctx.fillStyle = 'blue';
  for (const t of Object.values(card.text || {})) {
    if (!box(t)) continue;
    gctx.fillRect(env.x(t.x || 0), env.y(t.y || 0), env.w(t.width || 1), env.h(t.height || 1));
  }
  const a = card.artBounds;
  if (box(a)) {
    gctx.fillStyle = 'green';
    gctx.fillRect(env.x(a.x), env.y(a.y), env.w(a.width), env.h(a.height));
  }
  const wb = card.watermarkBounds;
  if (box(wb)) {
    gctx.fillStyle = 'yellow';
    const ww = env.w(wb.width);
    const wh = env.h(wb.height);
    gctx.fillRect(env.x(wb.x) - ww / 2, env.y(wb.y) - wh / 2, ww, wh);
  }
  const sb = card.setSymbolBounds;
  if (box(sb)) {
    let sx = env.x(sb.x);
    let sy = env.y(sb.y);
    const sw = env.w(sb.width);
    const sh = env.h(sb.height);
    if (sb.vertical === 'center') sy -= sh / 2;
    else if (sb.vertical === 'bottom') sy -= sh;
    if (sb.horizontal === 'center') sx -= sw / 2;
    else if (sb.horizontal === 'right') sx -= sw;
    gctx.fillStyle = 'red';
    gctx.fillRect(sx, sy, sw, sh);
  }
  gctx.globalAlpha = 1;
  gctx.beginPath();
  gctx.strokeStyle = 'gray';
  gctx.lineWidth = 1;
  for (let x = 0; x <= card.width; x += 25) {
    gctx.moveTo(x, 0);
    gctx.lineTo(x, card.height);
  }
  for (let y = 0; y <= card.height; y += 25) {
    gctx.moveTo(0, y);
    gctx.lineTo(card.width, y);
  }
  gctx.stroke();
  gctx.beginPath();
  gctx.strokeStyle = 'black';
  gctx.lineWidth = 3;
  gctx.moveTo(card.width / 2, 0);
  gctx.lineTo(card.width / 2, card.height);
  gctx.moveTo(0, card.height / 2);
  gctx.lineTo(card.width, card.height / 2);
  gctx.stroke();
}

// --------------------------------------------------------------------------------------- render

/**
 * Draws a card.
 * @param {object} input  card object (normalized or not; never mutated)
 * @param {object} opts
 * @param {object} opts.assets           from createAssets()
 * @param {(msg:string)=>void} [opts.warn]
 * @param {HTMLCanvasElement|OffscreenCanvas} [opts.canvas]  drawn into (resized to fit) at the end
 * @param {AbortSignal} [opts.signal]
 * @param {boolean} [opts.guidelines=false]
 * @param {object} [opts.options]  editor switches passed to text and bottom-info as env.options:
 *        { hideReminderText, italicizeReminderText, copyright, collectorInfo }
 * @param {boolean} [opts.ptBaseline=true]  in 'load' mode, lower a default P/T box that lacks sfPtBaseline
 * @param {'load'|'saved'} [opts.layoutMode]  layout extras mode (engine/layouts/index.js); default: its own default
 * @param {boolean} [opts.roundedCorners=true]  corner cut unless card.noCorners or margins
 * @param {boolean} [opts.grayscaleArt]  draw the art in grey (also card.artGrayscale)
 * @param {boolean} [opts.legacyWatermarkLeft=false]  reproduce the old editor's reopening quirk:
 *        a watermark whose left colour is 'none' is drawn White
 * @param {boolean} [opts.rotateLandscape=false]  for a landscape card (battle, planechase, tapped),
 *        return it turned a quarter to the left, as the old editor previewed it; exports stay unturned
 * @returns {Promise<HTMLCanvasElement|OffscreenCanvas>}
 */
export async function renderCard(input, opts = {}) {
  const assets = opts.assets;
  if (!assets) throw new Error('renderCard: opts.assets is required');
  let card = normalizeCard(input);
  // 'load' mode draws a saved card as the old app showed it after opening it, which lowered the
  // default P/T box of a card that had not had Spellforge's P/T fix yet (engine/pt-baseline.js).
  // The editor ('saved') applies the fix to the card itself when it opens one.
  if (opts.ptBaseline !== false && (opts.layoutMode || layoutsModule.layoutOptions?.mode) !== 'saved') card = withPtBaseline(card);
  const signal = opts.signal;
  abortIfNeeded(signal);

  const seen = new Set();
  const warn = (m) => {
    const s = String(m);
    if (seen.has(s)) return;
    seen.add(s);
    if (typeof opts.warn === 'function') opts.warn(s);
  };
  const env = makeEnv(card, assets, { warn, guidelines: !!opts.guidelines, signal, options: opts.options });
  const { W, H } = env;
  const target = opts.canvas || null;
  const token = ++renderCounter;
  if (target) latestRender.set(target, token);

  const scratch = [];
  const tasks = []; // async work that draws into scratch canvases
  const track = (p) => {
    p.catch(() => {}); // failures are seen where the promise is awaited; never "unhandled"
    tasks.push(p);
    return p;
  };
  const acquire = () => {
    const c = assets.acquireCanvas ? assets.acquireCanvas(W, H) : makeCanvas(W, H);
    scratch.push(c);
    return c;
  };

  try {
    // ---- start everything that loads
    const img = (path) => assets.image(path, warn);
    const artP = isBlankPath(card.artSource) ? null : img(card.artSource);
    if (opts.legacyWatermarkLeft && card.watermarkLeft === 'none' && !isBlankPath(card.watermarkSource)) {
      // The old editor, on opening a card, replaced a 'none' left colour by its colour menu's
      // starting value (White) whenever the card had a watermark picture.
      card = { ...card, watermarkLeft: '#b79d58' };
      env.card = card;
    }
    const wantWatermark = watermarkWanted(card);
    const wmP = wantWatermark ? img(card.watermarkSource) : null;
    const rightP = wantWatermark && card.watermarkRight !== 'none' ? img(RIGHT_HALF_MASK) : null;
    const symP = card.setSymbolBounds && !isBlankPath(card.setSymbolSource) ? img(card.setSymbolSource) : null;
    const serialP = serialWanted(card) ? img(SERIAL_PLATE) : null;
    const cornerP = cornersWanted(card, opts) ? img(CORNER_CUTOUT) : null;

    let between = false;
    try {
      between = typeof textModule.textBetweenFrames === 'function' && !!textModule.textBetweenFrames(card);
    } catch (e) {
      warn('text: ' + errText(e));
    }
    // frames are the heaviest part: start them now unless they wait for the {roll} text
    let framesP = between ? null : composeFrames(card, env);
    if (framesP) track(framesP);

    const layout = await resolveLayout(card, env, opts.layoutMode);
    abortIfNeeded(signal);

    // ---- text layer (and the {roll} text that sits under the P/T box)
    const textCanvas = acquire();
    const textCtx = textCanvas.getContext('2d');
    if (between) {
      env.prePTCanvas = acquire();
      env.prePTCtx = env.prePTCanvas.getContext('2d');
    }
    // where the text boxes landed on the text layer (null = unknown: the whole layer is copied)
    const textPainted = { w: W, h: H, rects: null };
    const textP = (async () => {
      try {
        if (typeof textModule.drawAllText === 'function') {
          await textModule.drawAllText(textCtx, card, env, { skip: layout.skipText instanceof Set ? layout.skipText : new Set(layout.skipText || []), painted: textPainted });
        }
      } catch (e) {
        if (e && e.name === 'AbortError') throw e;
        warn('text: ' + errText(e));
      }
      await runHook(layout.afterText, 'afterText', textCtx, env);
    })();
    track(textP);

    // ---- frames with the {roll} text between them, once that text is drawn
    if (between) {
      framesP = textP.then(() => composeFrames(card, env, { insert: { index: prePTIndex(card), canvas: env.prePTCanvas } }));
      track(framesP);
    }

    // (the serial plate is only loaded here so it is ready; bottom-info.js draws it)
    const [art, wm, rightMask, sym, , corner, frameCanvas] = await Promise.all([artP, wmP, rightP, symP, serialP, cornerP, framesP, textP]);
    abortIfNeeded(signal);

    // ---- layers that need no loading
    let wmCanvas = null;
    if (wm) {
      wmCanvas = acquire();
      drawWatermark(wmCanvas.getContext('2d'), card, wm, rightMask, env);
    }
    let guideCanvas = null;
    if (opts.guidelines) {
      guideCanvas = acquire();
      drawGuidelines(guideCanvas.getContext('2d'), card, env);
    }

    // ---- the card, bottom to top
    const cardCanvas = target ? acquire() : makeCanvas(W, H, { dom: true });
    const ctx = cardCanvas.getContext('2d');
    drawArt(ctx, card, art, env, !!(opts.grayscaleArt || card.artGrayscale === true), env.makeCanvas);
    await runHook(layout.preFrame, 'preFrame', ctx, env);
    ctx.drawImage(frameCanvas, 0, 0, W, H);
    await runHook(layout.afterFrames, 'afterFrames', ctx, env);
    if (guideCanvas) ctx.drawImage(guideCanvas, Math.round(card.marginX * 2 * card.width) / 2, Math.round(card.marginY * 2 * card.height) / 2, W, H);
    if (wmCanvas) ctx.drawImage(wmCanvas, 0, 0, W, H);
    await runHook(layout.afterWatermark, 'afterWatermark', ctx, env);
    // Only the text boxes draw on the text layer unless the layout has its own afterText step, and
    // the rest of it is clear: then copying just the parts they landed on gives the same card.
    const textParts = !layout.afterText && textCanvas.width === W && textCanvas.height === H && bottomInfoModule.plainContext?.(ctx) ? textPainted.rects : null;
    if (textParts) bottomInfoModule.copyParts(ctx, textCanvas, textParts);
    else ctx.drawImage(textCanvas, 0, 0, W, H);
    if (sym) drawSetSymbol(ctx, card, sym, env);
    // serial plate and its numbers, then the collector line (bottom-info.js draws the collector
    // boxes on its own layer and applies bottomInfoRotate / Translate / Zoom)
    for (const [fn, what] of [
      [bottomInfoModule.drawSerial, 'serial number'],
      [bottomInfoModule.drawBottomInfo, 'collector line'],
    ]) {
      if (typeof fn !== 'function') continue;
      ctx.save();
      try {
        await fn(ctx, card, env);
      } catch (e) {
        if (e && e.name === 'AbortError') throw e;
        warn(what + ': ' + errText(e));
      } finally {
        ctx.restore();
      }
    }
    if (corner) drawCorners(ctx, card, corner);
    abortIfNeeded(signal);

    // ---- hand over
    const turn = !!(opts.rotateLandscape && card.landscape);
    if (!target) {
      if (!turn) return cardCanvas;
      const out = makeCanvas(H, W, { dom: true });
      paintTurned(out.getContext('2d'), cardCanvas, W, H);
      return out;
    }
    if (latestRender.get(target) !== token) return target; // a newer render owns this canvas
    const tw = turn ? H : W;
    const th = turn ? W : H;
    if (target.width !== tw || target.height !== th) {
      target.width = tw;
      target.height = th;
    }
    const tctx = target.getContext('2d');
    tctx.save();
    tctx.setTransform(1, 0, 0, 1, 0, 0);
    tctx.globalCompositeOperation = 'source-over';
    tctx.globalAlpha = 1;
    if (turn) {
      tctx.clearRect(0, 0, tw, th);
      paintTurned(tctx, cardCanvas, W, H);
    } else {
      // 'copy' replaces every pixel with the card's own: the same as clearing and then drawing,
      // in one pass over the canvas instead of two
      tctx.globalCompositeOperation = 'copy';
      tctx.drawImage(cardCanvas, 0, 0);
    }
    tctx.restore();
    return target;
  } finally {
    // Scratch canvases go back to the pool only once nothing can still draw into them (after an
    // abort or error, text or layout work may still be running).
    if (assets.releaseCanvas) {
      const release = () => {
        for (const c of scratch) assets.releaseCanvas(c);
      };
      if (tasks.length) Promise.allSettled(tasks).then(release);
      else release();
    }
  }
}

/** Draws a W x H card turned a quarter to the left into an H x W context. */
function paintTurned(ctx, src, W, H) {
  ctx.save();
  ctx.translate(0, W);
  ctx.rotate(-Math.PI / 2);
  ctx.drawImage(src, 0, 0, W, H);
  ctx.restore();
}

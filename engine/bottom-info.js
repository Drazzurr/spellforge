/**
 * Collector line (card.bottomInfo) and serial-number plate.
 *
 *   fieldValues(card)              values for {elemid…} codes
 *   drawBottomInfo(ctx, card, env) the collector boxes, on their own layer, then that layer
 *                                  onto ctx with bottomInfoRotate / Translate / Zoom
 *   drawSerial(ctx, card, env)     serial plate image and its number / total text
 *
 * The collector boxes carry their own colour (card.bottomInfoColor at the time the layout
 * was chosen); hideBottomInfoBorder turns their outline off.
 */
import { drawBoxes, cardScaler } from './text/index.js';
import { numberFieldValue } from './text/fields.js';
import { newCanvas, resize } from './text/canvas.js';

export { fieldValues } from './text/fields.js';

// Boxes with these words are placeholders of Card Conjurer's default collector line and are
// never drawn.
const PLACEHOLDER_TEXT = ['NOT FOR SALE', 'Wizards of the Coast', 'CardConjurer.com', 'cardconjurer.com'];

// The layer is kept clear between cards; `dirty` lists the parts that may hold pixels (true = all of it).
let layer = null;
function layerCanvas(w, h) {
  if (!layer) {
    const canvas = newCanvas(1, 1);
    layer = { canvas, ctx: canvas.getContext('2d'), dirty: null };
  }
  if (layer.canvas.width !== w || layer.canvas.height !== h) {
    resize(layer.canvas, w, h);
    layer.dirty = null;
  }
  return layer;
}
function clearLayer(lay) {
  const d = lay.dirty;
  lay.dirty = null;
  if (!d) return;
  if (d === true) lay.ctx.clearRect(0, 0, lay.canvas.width, lay.canvas.height);
  else for (const r of d) lay.ctx.clearRect(r.x, r.y, r.w, r.h);
}

/** True when drawing on ctx is a plain copy: normal blending, no transform (transparent pixels then change nothing). */
export function plainContext(ctx) {
  if (!ctx || ctx.globalCompositeOperation !== 'source-over') return false;
  try {
    const m = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
    return !!(m && m.isIdentity);
  } catch {
    return false;
  }
}

/** Copies the given parts (rectangles that don't overlap) of src onto ctx at the same place. */
export function copyParts(ctx, src, rects) {
  for (const r of rects) ctx.drawImage(src, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
}

/** The collector boxes Card Conjurer would draw for this card, in order. */
export function collectorBoxes(card, env) {
  const info = card && card.bottomInfo;
  if (!info || typeof info !== 'object') return [];
  const opts = (env && (env.options || env.textOptions)) || {};
  if (opts.collectorInfo === false) return [];
  const list = [];
  for (const key of Object.keys(info)) {
    const box = info[key];
    if (!box || typeof box !== 'object') continue;
    const text = box.text == null ? '' : String(box.text);
    if (PLACEHOLDER_TEXT.some((v) => text.includes(v))) continue;
    list.push({ key, box, name: key, inText: false });
  }
  return list;
}

export async function drawBottomInfo(ctx, card, env = {}) {
  const list = collectorBoxes(card, env);
  if (!list.length) return;
  const sc = cardScaler(card);
  const W = sc.canvasW;
  const H = sc.canvasH;
  const lay = layerCanvas(W, H);
  const paint = await drawBoxes(lay.ctx, card, list, env, { w: lay.canvas.width, h: lay.canvas.height });
  // From here on everything is synchronous, so the shared layer cannot be used by two cards at once.
  // Only the part the boxes land on is cleared, copied and cleared again (the rest stays clear).
  clearLayer(lay);
  lay.dirty = true;
  const painted = paint();
  if (painted) lay.dirty = painted;
  // A collector line that is not moved, turned or zoomed (what nearly every card saves) is copied
  // pixel for pixel, so only its painted part needs copying.
  const t0 = card.bottomInfoTranslate;
  const inPlace =
    (!t0 || (!(t0.x || 0) && !(t0.y || 0))) && !(card.bottomInfoRotate || 0) && (card.bottomInfoZoom || 1) === 1 && lay.canvas.width === W && lay.canvas.height === H;
  if (painted && inPlace && plainContext(ctx)) {
    copyParts(ctx, lay.canvas, painted);
  } else if (card.bottomInfoTranslate) {
    const t = card.bottomInfoTranslate;
    const zoom = card.bottomInfoZoom || 1;
    ctx.save();
    ctx.rotate((Math.PI / 180) * (card.bottomInfoRotate || 0));
    ctx.translate(t.x || 0, t.y || 0);
    ctx.drawImage(lay.canvas, 0, 0, W * zoom, H * zoom);
    ctx.restore();
  } else {
    ctx.drawImage(lay.canvas, 0, 0, W, H);
  }
  clearLayer(lay);
}

/** The serial plate's two text boxes, placed from the plate position (px on a 2010 x 2814 card) and scale. */
export function serialBoxes(card) {
  const number = numberFieldValue(card.serialNumber);
  const total = numberFieldValue(card.serialTotal);
  if (!(number || total)) return null;
  const x = parseInt(numberFieldValue(card.serialX)) || 172;
  const y = parseInt(numberFieldValue(card.serialY)) || 1383;
  const scale = parseFloat(numberFieldValue(card.serialScale)) || 1.0;
  const common = {
    name: 'Number',
    y: (y + 52 * scale) / 2814,
    width: (190 * scale) / 2010,
    height: (55 * scale) / 2814,
    oneLine: true,
    font: 'gothambold',
    color: 'white',
    size: (55 * scale) / 2010,
    align: 'center',
  };
  return {
    x,
    y,
    scale,
    number: { ...common, text: '{kerning3}' + number, x: (x + 30 * scale) / 2010 },
    total: { ...common, text: '{kerning3}' + total, x: (x + 251 * scale) / 2010 },
  };
}

export async function drawSerial(ctx, card, env = {}) {
  const s = serialBoxes(card);
  if (!s) return;
  const sc = cardScaler(card);
  const assets = env.assets;
  let plate = null;
  try {
    plate = assets && typeof assets.image === 'function' ? await assets.image('/img/frames/serial.png') : null;
  } catch {
    plate = null;
  }
  if (!plate && env.warn) env.warn('serial plate image missing');
  const paint = await drawBoxes(ctx, card, [{ box: s.number }, { box: s.total }], env);
  if (plate) ctx.drawImage(plate, sc.x(s.x / 2010), sc.y(s.y / 2814), sc.w(464 / 2010) * s.scale, sc.h(143 / 2814) * s.scale);
  paint();
}

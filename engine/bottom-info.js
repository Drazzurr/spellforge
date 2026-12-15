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

let layer = null;
function layerCanvas(w, h) {
  if (!layer) {
    const canvas = newCanvas(1, 1);
    layer = { canvas, ctx: canvas.getContext('2d') };
  }
  if (layer.canvas.width !== w || layer.canvas.height !== h) resize(layer.canvas, w, h);
  return layer;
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
  const paint = await drawBoxes(lay.ctx, card, list, env);
  // From here on everything is synchronous, so the shared layer cannot be used by two cards at once.
  lay.ctx.clearRect(0, 0, lay.canvas.width, lay.canvas.height);
  paint();
  if (card.bottomInfoTranslate) {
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
  lay.ctx.clearRect(0, 0, lay.canvas.width, lay.canvas.height);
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

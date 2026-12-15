/**
 * Saga layout (cards made with versionSaga.js): chapter dividers, chapter hexagons with Roman
 * numerals, and the chapter text boxes restacked from the first box's top.
 *
 * When the old engine opens a saved saga it first shares the space between the first chapter box and
 * the type line out again by word count (each chapter gets 15% of it plus a share by its word count,
 * reminder text in parentheses not counted), then snaps every height to whole pixels. `mode: 'load'`
 * does the same; `mode: 'saved'` keeps the heights as they were saved.
 */
import { geometry, versionOf, numberField, heightRoundTrip, makeLayer, loadImages, usable,
  allUsable, ensureFonts, layerCache } from './common.js';

const cache = layerCache(1);

/** Roman numeral as the old engine writes it (0 and below are returned unchanged; NaN gives ''). */
export function romanNumeral(n) {
  if (n <= 0) return n;
  const table = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'],
    [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let out = '';
  for (const [value, letters] of table) {
    while (n >= value) {
      out += letters;
      n -= value;
    }
  }
  return out;
}

function wordCount(s) {
  return String(s == null ? '' : s).replace(/\([^)]*\)/g, '').trim().split(/\s+/).length;
}

/**
 * Heights by word count, as the old engine sets them on opening a saga. Returns the four heights,
 * or null when it would fail (a chapter box it needs is missing).
 */
export function wordCountHeights(card, saga) {
  const text = card.text;
  if (!text.type || !text.ability0) return null;
  const heights = [0, 1, 2, 3].map((i) => text['ability' + i].height);
  const maxHeight = text.type.y - text.ability0.y;
  const counted = [];
  const n = saga.count;
  for (let i = 0; i < n; i++) {
    const box = text['ability' + i];
    if (!box) return null;
    counted.push({ i, words: wordCount(box.text) });
  }
  const total = counted.reduce((s, a) => s + a.words, 0);
  const minHeight = maxHeight * 0.15;
  const available = maxHeight - minHeight * counted.length;
  for (const a of counted) heights[a.i] = minHeight + (a.words / total) * available;
  for (let i = n; i < 4; i++) heights[i] = 0;
  return heights;
}

export function sagaState(card, mode = 'load') {
  const version = versionOf(card);
  const text = card.text || {};
  for (let i = 0; i < 4; i++) if (!text['ability' + i] || typeof text['ability' + i] !== 'object') return null;
  const g = geometry(card);
  const old = version === 'oldSaga';
  const saga = card.saga ? Object.assign({}, card.saga) : { abilities: [1, 1, 1, 0], count: 3 };
  saga.x = old ? 0.1114 : 0.1;
  saga.width = old ? 0.3727 : 0.3947;
  if (!saga.abilities) return null;

  let heights = [0, 1, 2, 3].map((i) => text['ability' + i].height);
  if (mode !== 'saved') {
    heights = wordCountHeights(card, saga);
    if (!heights) return null;
  }

  // Chapter counts go through number fields; heights through the pixel round trip.
  const chapters = [0, 1, 2, 3].map((i) => numberField(saga.abilities[i]));
  const boxes = {};
  let count = 0;
  let lastY = text.ability0.y;
  for (let i = 0; i < 4; i++) {
    const box = Object.assign({}, text['ability' + i]);
    box.y = lastY;
    const h = heightRoundTrip(heights[i], g.height);
    if (h > 0) count++;
    box.height = h;
    lastY += h;
    boxes['ability' + i] = box;
  }

  // Drawing order matters where a tall stack of chapter marks overlaps the next divider:
  // per chapter box, its divider first, then its marks.
  const ops = [];
  let chapterNo = 1;
  for (let i = 0; i < count; i++) {
    const b = boxes['ability' + i];
    const x = g.x(saga.x);
    const y = g.y(b.y);
    const width = g.w(saga.width);
    const height = g.h(b.height);
    ops.push({ divider: [x, y - g.h(0.0029) / 2, width, g.h(0.0029)] });
    const nx = x - g.w(0.0614);
    const nw = g.w(0.0787);
    const nh = g.h(0.0629);
    const ny = y + (height - nh) / 2;
    const tx = nx + g.w(0.0394);
    const ty = ny + g.h(0.0429);
    const n = parseInt(chapters[i], 10);
    const step = g.h(0.0358);
    const centre = (n - 1) / 2;
    for (let j = 0; j < n; j++) {
      const shift = (j - centre) * step * 2;
      ops.push({ img: [nx, ny + shift, nw, nh], label: String(romanNumeral(chapterNo + j)), x: tx, y: ty + shift });
    }
    chapterNo += n;
  }

  return {
    count, boxes, ops,
    font: 'normal normal 550 ' + g.h(0.0324) + 'px plantinsemibold',
    draw: version.toLowerCase().includes('saga'),
  };
}

async function drawSaga(ctx, env, s) {
  const key = JSON.stringify([env.W, env.H, s.ops, s.font]);
  let layer = cache.get(env, key);
  if (!layer) {
    const [imgs] = await Promise.all([
      loadImages(env, { chapter: '/img/frames/saga/sagaChapter.png', divider: '/img/frames/saga/sagaDivider.png' }),
      ensureFonts(env, ['plantinsemibold']),
    ]);
    layer = makeLayer(env);
    const c = layer.getContext('2d');
    c.font = s.font;
    c.textAlign = 'center';
    const dividerOk = usable(imgs.divider);
    const chapterOk = usable(imgs.chapter);
    for (const op of s.ops) {
      if (op.divider) {
        if (dividerOk) c.drawImage(imgs.divider, ...op.divider);
      } else if (chapterOk) {
        c.drawImage(imgs.chapter, ...op.img);
        c.fillText(op.label, op.x, op.y);
      }
    }
    if (allUsable(imgs)) cache.set(env, key, layer);
  }
  ctx.drawImage(layer, 0, 0, env.W, env.H);
}

export function sagaLayout(card, mode) {
  const s = sagaState(card, mode);
  if (!s) return null;
  return {
    state: s,
    movedBoxes: s.boxes,
    afterWatermark: s.draw ? (ctx, env) => drawSaga(ctx, env, s) : undefined,
  };
}

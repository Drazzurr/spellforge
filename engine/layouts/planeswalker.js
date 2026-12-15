/**
 * Planeswalker loyalty layout (cards made with versionPlaneswalker.js).
 *
 * Draws, as the old engine does:
 * - before the frames: the alternating light/dark shaded ability rows with their soft transition
 *   strips, clipped to the planeswalker text-box mask (tall and transform variants use their own mask);
 * - after the frames: each ability's loyalty-cost badge (+N, -N or neutral) with its cost written on it;
 * - the ability text boxes restacked from the first box's top, each height snapped to whole pixels,
 *   and widened by 0.044 to the left when the ability has no cost.
 *
 * Variant rules (by card.version): 'Tall' / 'Compleated' -> tall badge spacing and tall mask;
 * 'planeswalkerTransformFront' -> transform mask; 'planeswalkerSDCC15' -> SVG badge set and no shaded
 * rows; 'planeswalkerSeventh' -> no shaded rows and every badge 40 px (0.0143) higher.
 */
import { geometry, versionOf, textField, numberField, heightRoundTrip, makeLayer, loadImages,
  usable, allUsable, ensureFonts, layerCache } from './common.js';

const ROW_X = 0.1167;
const ROW_WIDTH = 0.8094;
const NO_ROWS = new Set(['planeswalkerSDCC15', 'planeswalkerSeventh']);

// Badge centre lines (card fractions) by [tall][count - 1][ability index].
const BADGE_Y = [
  [[0.7467], [0.6953, 0.822], [0.6639, 0.7467, 0.8362], [0.6505, 0.72, 0.7905, 0.861]],
  [[0.72], [0.6391, 0.801], [0.5986, 0.72, 0.8415], [0.5986, 0.6796, 0.7605, 0.8415]],
];

const DIR = '/img/frames/planeswalker';
const preCache = layerCache(1);
const postCache = layerCache(1);

/** Default planeswalker data the old engine adds to a card that has none. */
function defaultData(version) {
  return version.includes('Compleated')
    ? { abilities: ['+1', '0', '-7', ''], abilityAdjust: [0, 0, 0, 0], count: 3, x: ROW_X, width: ROW_WIDTH }
    : { abilities: ['', '+1', '0', '-7'], abilityAdjust: [0, 0, 0, 0], count: 3, x: ROW_X, width: ROW_WIDTH };
}

/**
 * Pure part: everything the planeswalker layout draws, worked out from the card.
 * Returns null when the old engine would stop with an error before drawing (missing ability boxes or
 * missing ability arrays): then nothing extra is drawn and the text boxes are left as saved.
 */
export function planeswalkerState(card, mode = 'load') {
  const version = versionOf(card);
  const text = card.text || {};
  const g = geometry(card);
  const pw = card.planeswalker || defaultData(version);
  let adjustSource = pw.abilityAdjust;
  if (version === 'planeswalkerSeventh') adjustSource = [-0.0143, -0.0143, -0.0143, -0.0143];
  for (let i = 0; i < 4; i++) if (!text['ability' + i] || typeof text['ability' + i] !== 'object') return null;
  if (!pw.abilities || !adjustSource) return null;

  const tall = version.includes('Tall') || version.includes('Compleated') ? 1 : 0;
  let maskPath = `${DIR}/text.svg`;
  if (tall) maskPath = `${DIR}/tall/planeswalkerTallMaskRules.png`;
  else if (version === 'planeswalkerTransformFront') maskPath = `${DIR}/transform/textFront.svg`;

  // The costs and shifts go through the tab's text and number fields.
  const costs = [0, 1, 2, 3].map((i) => textField(pw.abilities[i]));
  const adjust = [0, 1, 2, 3].map((i) => Number(numberField(Math.round(adjustSource[i] * g.height))) / g.height);

  // Restack the ability boxes.
  let origX = pw.orig_ability_textbox_x;
  let origW = pw.orig_ability_textbox_width;
  const boxes = {};
  let count = 0;
  let lastY = text.ability0.y;
  for (let i = 0; i < 4; i++) {
    const saved = text['ability' + i];
    const box = Object.assign({}, saved);
    box.y = lastY;
    const height = heightRoundTrip(saved.height, g.height);
    if (height > 0) count++;
    if (costs[i] === '') {
      if (!origX) {
        origX = saved.x;
        origW = saved.width;
      }
      box.x = origX - 0.044;
      box.width = origW + 0.044;
    } else if (origX) {
      box.x = origX;
      box.width = origW;
    }
    box.height = height;
    lastY += height;
    boxes['ability' + i] = box;
  }

  // Shaded rows (pre-frame layer).
  const sdcc = version === 'planeswalkerSDCC15';
  const folder = sdcc ? `${DIR}/sdcc15` : DIR;
  const ext = sdcc ? 'svg' : 'png';
  const inverted = mode === 'saved' && !!pw.invert;
  const rows = [];
  if (!NO_ROWS.has(version)) {
    const t = g.h(0.0048);
    for (let i = 0; i < count; i++) {
      const b = boxes['ability' + i];
      let y = g.y(b.y);
      let h = g.h(b.height);
      if (i === 0) {
        y -= g.h(0.1);
        h += g.h(0.1);
      } else if (i === count - 1) {
        h += g.h(0.5);
      }
      rows.push({ x: g.x(ROW_X), y, w: g.w(ROW_WIDTH), h, t, light: i % 2 === 0 });
    }
  }
  const pre = {
    rows,
    lightColor: inverted ? 'black' : 'white',
    darkColor: inverted ? '#5b5b5b' : '#a4a4a4',
    lightToDark: inverted ? `${DIR}/abilityLineOddDarkened.png` : `${folder}/abilityLineOdd.${ext}`,
    darkToLight: inverted ? `${DIR}/abilityLineEvenDarkened.png` : `${folder}/abilityLineEven.${ext}`,
    mask: maskPath,
    maskRect: [g.x(0), g.y(0), g.w(1), g.h(1)],
  };

  // Loyalty badges (post-frame layer).
  const badges = [];
  for (let i = 0; i < count; i++) {
    const value = costs[i];
    const centre = g.y(BADGE_Y[tall][count - 1][i] + adjust[i]);
    if (value.includes('+')) {
      badges.push({ kind: 'plus', value, img: [g.x(0.0294), centre - g.h(0.0258), g.w(0.14), g.h(0.0724)], textX: g.x(0.1027), textY: centre + g.h(0.0172) });
    } else if (value.includes('-')) {
      badges.push({ kind: 'minus', value, img: [g.x(0.028), centre - g.h(0.0153), g.w(0.1414), g.h(0.0705)], textX: g.x(0.1027), textY: centre + g.h(0.0181) });
    } else if (value !== '') {
      badges.push({ kind: 'neutral', value, img: [g.x(0.028), centre - g.h(0.0153), g.w(0.1414), g.h(0.061)], textX: g.x(0.1027), textY: centre + g.h(0.0191) });
    }
  }
  const post = {
    badges,
    font: g.h(0.0286) + 'px belerenbsc',
    images: {
      plus: `${folder}/planeswalkerPlus.${ext}`,
      minus: `${folder}/planeswalkerMinus.${ext}`,
      neutral: `${folder}/planeswalkerNeutral.${ext}`,
    },
  };

  return {
    count, boxes, pre, post,
    drawPre: version.includes('planeswalker'),
    drawPost: version.toLowerCase().includes('planeswalker'),
  };
}

async function drawPre(ctx, env, pre) {
  const key = JSON.stringify([env.W, env.H, pre]);
  let layer = preCache.get(env, key);
  if (!layer) {
    const imgs = await loadImages(env, { l2d: pre.lightToDark, d2l: pre.darkToLight, mask: pre.mask });
    layer = makeLayer(env);
    const c = layer.getContext('2d');
    c.globalCompositeOperation = 'source-over';
    for (const r of pre.rows) {
      c.fillStyle = r.light ? pre.lightColor : pre.darkColor;
      c.globalAlpha = r.light ? 0.608 : 0.706;
      c.fillRect(r.x, r.y + r.t, r.w, r.h - 2 * r.t);
      c.globalAlpha = 1;
      const strip = r.light ? imgs.l2d : imgs.d2l;
      if (usable(strip)) c.drawImage(strip, r.x, r.y + r.h - r.t, r.w, 2 * r.t);
    }
    c.globalCompositeOperation = 'destination-in';
    if (usable(imgs.mask)) c.drawImage(imgs.mask, ...pre.maskRect);
    c.globalCompositeOperation = 'source-over';
    if (allUsable(imgs)) preCache.set(env, key, layer);
  }
  ctx.drawImage(layer, 0, 0, env.W, env.H);
}

async function drawPost(ctx, env, post) {
  const key = JSON.stringify([env.W, env.H, post]);
  let layer = postCache.get(env, key);
  if (!layer) {
    const [imgs] = await Promise.all([loadImages(env, post.images), ensureFonts(env, ['belerenbsc'])]);
    layer = makeLayer(env);
    const c = layer.getContext('2d');
    c.globalCompositeOperation = 'source-over';
    c.fillStyle = 'white';
    c.font = post.font;
    c.textAlign = 'center';
    for (const b of post.badges) {
      const img = imgs[b.kind];
      if (usable(img)) c.drawImage(img, ...b.img);
      c.fillText(b.value, b.textX, b.textY);
    }
    if (allUsable(imgs)) postCache.set(env, key, layer);
  }
  ctx.drawImage(layer, 0, 0, env.W, env.H);
}

export function planeswalkerLayout(card, mode) {
  const s = planeswalkerState(card, mode);
  if (!s) return null;
  return {
    state: s,
    movedBoxes: s.boxes,
    preFrame: s.drawPre ? (ctx, env) => drawPre(ctx, env, s.pre) : undefined,
    afterFrames: s.drawPost ? (ctx, env) => drawPost(ctx, env, s.post) : undefined,
  };
}

export const _test = { BADGE_Y, defaultData };

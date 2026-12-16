/**
 * Class layout (cards made with versionClass.js): a level header bar above each level after the
 * first, and the level boxes (cost a, name b, text c) restacked down the right-hand column.
 *
 * Each level's text height is snapped to whole pixels; a level with no height is moved off the card
 * (y = 2). Level 1's text with no height becomes a full-card-height box (the old engine's fallback).
 * The last shown level's text box stretches down to 0.8368 of the card (0.05 tall when it would not fit).
 */
import { geometry, versionOf, heightRoundTrip, makeLayer, loadImages, usable, allUsable, layerCache } from './common.js';

const cache = layerCache(1);
const HEADER_H = 0.0481;

function placement(version) {
  if (version === 'classStoneCutterDeluxe') return { x: 0.524, width: 0.4 };
  return { x: 0.5014, width: 0.422 };
}

function headerPath(version) {
  if (version === 'classStoneCutterDeluxe') return '/img/frames/custom/stoneCutter/stoneCutterDeluxe/class/headerGold.png';
  return '/img/frames/class/header.png';
}

const KEYS = ['level0c', 'level1a', 'level1b', 'level1c', 'level2a', 'level2b', 'level2c', 'level3a', 'level3b', 'level3c'];

export function classState(card) {
  const version = versionOf(card);
  const text = card.text || {};
  for (const k of KEYS) if (!text[k] || typeof text[k] !== 'object') return null;
  const g = geometry(card);
  const place = placement(version);

  const boxes = {};
  for (const k of KEYS) boxes[k] = Object.assign({}, text[k]);
  const heights = [0, 1, 2, 3].map((i) => heightRoundTrip(text['level' + i + 'c'].height, g.height));

  let shown = 0;
  let lastY = text.level0c.y;
  for (let i = 0; i < 4; i++) {
    const h = heights[i];
    const c = boxes['level' + i + 'c'];
    c.height = h || (i === 0 ? 1 : 0);
    if (i > 0) {
      const a = boxes['level' + i + 'a'];
      const b = boxes['level' + i + 'b'];
      if (h > 0) {
        shown++;
        a.y = lastY - 0.0361;
        b.y = lastY - 0.0361;
        c.y = lastY;
      } else {
        a.y = 2;
        b.y = 2;
        c.y = 2;
      }
    }
    lastY += h + HEADER_H;
  }

  const headers = [];
  for (let i = 1; i <= shown; i++) {
    const c = boxes['level' + i + 'c'];
    if (i === shown) {
      let finalHeight = 0.8368 - c.y;
      if (finalHeight <= 0) finalHeight = 0.05;
      c.height = finalHeight;
    }
    headers.push([g.x(place.x), g.y(c.y) - g.h(HEADER_H), g.w(place.width), g.h(HEADER_H)]);
  }

  return {
    shown, boxes, headers,
    header: headerPath(version),
    draw: version.includes('class') && !version.includes('classic'),
  };
}

async function drawClass(ctx, env, s) {
  const key = JSON.stringify([env.W, env.H, s.headers, s.header]);
  let layer = cache.get(env, key);
  if (!layer) {
    const imgs = await loadImages(env, { header: s.header });
    layer = makeLayer(env);
    const c = layer.getContext('2d');
    if (usable(imgs.header)) for (const r of s.headers) c.drawImage(imgs.header, ...r);
    if (allUsable(imgs)) cache.set(env, key, layer);
  }
  ctx.drawImage(layer, 0, 0, env.W, env.H);
}

export function classLayout(card) {
  const s = classState(card);
  if (!s) return null;
  return {
    state: s,
    movedBoxes: s.boxes,
    afterWatermark: s.draw ? (ctx, env) => drawClass(ctx, env, s) : undefined,
  };
}

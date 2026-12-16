/**
 * Station layout (cards made with versionStation.js): two tinted squares behind the station
 * abilities, the station-threshold badges, the P/T plate, and ability 1/2 text boxes fitted inside
 * their squares.
 *
 * All square/badge measurements in card.station are absolute canvas pixels (designed for 2010x2814),
 * as in the old engine. The second square always runs from the bottom of the first down to a fixed
 * distance above the card's bottom edge.
 *
 * Badge and P/T plate colours: when the old engine opens a saved station card its badge and plate
 * images are the colourless ('a') ones until the mana cost is edited again. `mode: 'load'` draws that;
 * `mode: 'saved'` picks the colour the card had while it was edited (its colour mode, or the colours
 * in the mana cost when the mode is auto).
 */
import { geometry, versionOf, numberField, textField, rangeField, colorField, makeLayer,
  loadImages, usable, allUsable, ensureFonts, layerCache } from './common.js';

const cache = layerCache(1);

/** A fresh station object, as the old engine creates for a card without one. */
export function stationDefaults() {
  return {
    abilityCount: 3, x: 0.1167, width: 0.8094, badgeX: 0.066, badgeValues: ['', '', ''],
    disableFirstAbility: false, disabledTextX: 0.087, disabledTextWidth: 0.825,
    importSettings: {
      singleAbility: { yOffset: -250, height1: 550 },
      versionOverrides: {
        stationRegular: { yOffset: -275, height1: 525, minDistanceFromBottom: 163 },
        stationBorderless: { yOffset: -275, height1: 525, minDistanceFromBottom: 163 },
      },
    },
    badgeSettings: { fontSize: 0.0245, width: 162, height: 162, x: -94, y: 0 },
    squares: {
      1: { width: 1714, height: 300, x: 0, y: 76, enabled: true, color: '#e6ecf2', opacity: 0.2 },
      2: { width: 1714, height: 250, x: 0, y: 0, enabled: true, color: '#e6ecf2', opacity: 0.4 },
    },
    minDistanceFromBottom: 150,
    baseTextPositions: { ability1: { x: 0.18, y: 0.7 }, ability2: { x: 0.18, y: 0.83 } },
    textOffsets: { 1: { x: 85, y: 15 }, 2: { x: 85, y: 12 } },
    ptSettings: { fontSize: 0.032, width: 306, height: 148, x: 0, y: 0 },
  };
}

/** Filled in for any of these keys that is missing or empty. */
export function fillStationDefaults(st) {
  const d = {
    badgeValues: ['', '', ''],
    badgeSettings: { fontSize: 0.025, width: 162, height: 162 },
    colorModes: { 1: 'auto', 2: 'auto' },
    ptColorMode: 'auto',
    badgeColorMode: 'auto',
    colorSettings: {
      default: { square1: '#e6ecf2', square2: '#e6ecf2', square2OpacityOffset: 0.2 },
      w: { square1: '#4a4a4a', square2: '#4a4a4a', square2OpacityOffset: 0.2 },
      u: { square1: '#0075be', square2: '#0075be', square2OpacityOffset: 0.2 },
      b: { square1: '#272624', square2: '#272624', square2OpacityOffset: 0.15 },
      r: { square1: '#ef3827', square2: '#ef3827', square2OpacityOffset: 0.2 },
      g: { square1: '#007b43', square2: '#007b43', square2OpacityOffset: 0.45 },
      m: { square1: '#bc932e', square2: '#bc932e', square2OpacityOffset: 0.25 },
      a: { square1: '#416c77', square2: '#416c77', square2OpacityOffset: 0.2 },
      l: { square1: '#7c5439', square2: '#7c5439', square2OpacityOffset: 0.2 },
    },
    packDefaults: { ability: { x: 175 / 2010, y: 1775 / 2814, width: 1660 / 2010, height: 280 / 2814 } },
  };
  for (const k of Object.keys(d)) if (!st[k]) st[k] = d[k];
}

/** The distinct coloured mana letters ({w}{u}{b}{r}{g}, any case) in a mana cost, in first-seen order. */
export function manaColors(manaText) {
  const found = [];
  const re = /\{([wubrg])\}/gi;
  let m;
  while ((m = re.exec(String(manaText || ''))) !== null) {
    const c = m[1].toLowerCase();
    if (!found.includes(c)) found.push(c);
  }
  return found;
}

function colorKeyFromMana(manaText) {
  const c = manaColors(manaText);
  return c.length === 1 ? c[0] : c.length > 1 ? 'm' : 'default';
}

const MODE_LETTER = { white: 'w', blue: 'u', black: 'b', red: 'r', green: 'g', multi: 'm', colorless: 'a', artifact: 'a', land: 'l' };

function imageLetter(mode, manaText) {
  if (mode === 'auto') {
    const c = manaColors(manaText);
    return c.length === 1 ? c[0] : c.length > 1 ? 'm' : 'a';
  }
  return MODE_LETTER[mode] || 'a';
}

function textOf(box) {
  if (!box) return '';
  const t = box.text;
  return t == null ? '' : String(t);
}

export function stationState(card, mode = 'load') {
  const version = versionOf(card);
  const text = card.text || {};
  const g = geometry(card);
  const st = card.station ? JSON.parse(JSON.stringify(card.station)) : stationDefaults();
  fillStationDefaults(st);
  const sq = st.squares;
  if (!sq || !sq[1] || !sq[2] || !st.ptSettings || typeof st.badgeValues !== 'object') return null;

  // The tab's fields, as filled in from the card...
  const offset = st.borderlessXOffset || 0;
  const field = {
    disable: !!(st.disableFirstAbility || false),
    badge1: textField(st.badgeValues[1] || ''),
    badge2: textField(st.badgeValues[2] || ''),
    ptX: numberField(st.ptSettings.x || 0),
    ptY: numberField(st.ptSettings.y || 0),
    width: numberField(sq[1].width),
    height1: numberField(sq[1].height),
    height2: numberField(sq[2].height),
    x: numberField(sq[1].x - offset),
    y: numberField(sq[1].y - 76),
    color: colorField(sq[1].color || '#e6ecf2'),
    opacity1: rangeField(sq[1].opacity || 0.7, 0, 1, 0.05),
    opacity2: rangeField(sq[2].opacity || 0.7, 0, 1, 0.05),
  };
  // ...and read back by the redraw.
  if (!st.baseTextPositions) st.baseTextPositions = { ability1: { x: 0.18, y: 0.7 }, ability2: { x: 0.18, y: 0.83 } };
  st.badgeValues[1] = field.badge1;
  st.badgeValues[2] = field.badge2;
  st.disableFirstAbility = field.disable;
  st.ptSettings.x = parseInt(field.ptX, 10) || 0;
  st.ptSettings.y = parseInt(field.ptY, 10) || 0;
  sq[1].width = sq[2].width = parseInt(field.width, 10) || 0;
  sq[1].x = sq[2].x = (parseInt(field.x, 10) || 0) + offset;
  sq[1].height = parseInt(field.height1, 10) || 0;
  sq[2].height = parseInt(field.height2, 10) || 0;
  sq[1].y = (parseInt(field.y, 10) || 0) + 76;
  sq[1].opacity = field.opacity1;
  sq[2].opacity = field.opacity2;
  const modes = st.colorModes || {};
  if (modes[1] === 'custom') sq[1].color = sq[2].color = field.color;
  const manaText = textOf(text.mana);
  if (modes[1] === 'auto' && modes[2] === 'auto') {
    const set = st.colorSettings[colorKeyFromMana(manaText)];
    if (set) {
      const off = set.square2OpacityOffset || 0.2;
      sq[2].opacity = st.disableFirstAbility ? sq[1].opacity : Math.min(1, sq[1].opacity + off);
    }
  }

  // Second square: from the bottom of the first to a fixed distance above the card's bottom.
  const base1 = st.baseTextPositions.ability1;
  const base2 = st.baseTextPositions.ability2;
  if (!base1 || !base2) return null;
  sq[2].y = g.y(base1.y) + sq[1].y + sq[1].height - g.y(base2.y);
  let minDistance = st.minDistanceFromBottom || 300;
  const override = st.importSettings && st.importSettings.versionOverrides && st.importSettings.versionOverrides[version];
  if (override && override.minDistanceFromBottom) minDistance = override.minDistanceFromBottom;
  if (card.margins) minDistance += 60;
  const maxHeight = g.H - g.h(minDistance / 2100) - (g.y(base2.y) + sq[2].y);
  sq[2].height = Math.max(50, maxHeight);

  // Ability 1 and 2 text boxes inside their squares.
  const boxes = {};
  const ptText = textOf(text.pt);
  if (text.ability1 && typeof text.ability1 === 'object') {
    const s = sq[1];
    if (!st.textOffsets) st.textOffsets = { 1: { x: s.width * 0.05, y: s.height * 0.05 }, 2: { x: s.width * 0.05, y: s.height * 0.05 } };
    const off = st.textOffsets[1];
    if (!off) return null;
    let w = (s.width * 0.9) / g.width;
    const h = (s.height * 0.9) / g.height;
    let x;
    if (st.disableFirstAbility) {
      x = st.disabledTextX || 0.087;
      w = st.disabledTextWidth || 0.825;
    } else {
      x = base1.x + (s.x + off.x - 214) / g.width;
    }
    const y = base1.y + (s.y + off.y) / g.height;
    boxes.ability1 = Object.assign({}, text.ability1, { x, y, width: w, height: h });
  }
  if (text.ability2 && typeof text.ability2 === 'object') {
    const s = sq[2];
    if (!st.textOffsets) st.textOffsets = { 1: { x: s.width * 0.05, y: s.height * 0.05 }, 2: { x: s.width * 0.05, y: s.height * 0.05 } };
    const off = st.textOffsets[2];
    if (!off) return null;
    let w = (s.width * 0.9) / g.width;
    const h = (s.height * 0.9) / g.height;
    if (ptText.trim()) w *= 0.865;
    const x = base2.x + (s.x + off.x - 214) / g.width;
    const y = base2.y + (s.y + off.y) / g.height;
    boxes.ability2 = Object.assign({}, text.ability2, { x, y, width: w, height: h });
  }

  // Squares (drawn under the badges, after the frames).
  const squares = [];
  for (const i of [1, 2]) {
    if (i === 1 && st.disableFirstAbility) continue;
    const s = sq[i];
    if (s.enabled && text['ability' + i]) {
      const base = st.baseTextPositions['ability' + i];
      squares.push({ x: g.x(base.x) + (s.x - 214), y: g.y(base.y) + s.y, w: s.width, h: s.height, color: s.color, alpha: s.opacity });
    }
  }

  // Badges and P/T plate.
  const bs = st.badgeSettings;
  const ps = st.ptSettings;
  const elements = [];
  for (const i of [1, 2]) {
    const v = st.badgeValues[i];
    if (!(v && v.trim() && /\d/.test(v))) continue;
    const s = sq[i];
    const base = st.baseTextPositions['ability' + i];
    const sx = g.x(base.x) + (s.x - 214);
    const sy = g.y(base.y) + s.y;
    const ex = sx + (bs.x || -81);
    const ey = sy + s.height / 2 + (bs.y || 0);
    elements.push({ kind: 'badge', img: [ex, ey - bs.height / 2, bs.width, bs.height], label: v, x: ex + bs.width / 2 + 3, y: ey + 5 });
  }
  const ptFont = g.h(ps.fontSize) + 'px belerenbsc';
  if (ptText.trim()) {
    const s = sq[2];
    const sx = g.x(base2.x) + (s.x - 214);
    const sy = g.y(base2.y) + s.y;
    const ex = sx + s.width + (ps.x - 266);
    const ey = sy + s.height / 2 + (ps.y || 0);
    elements.push({ kind: 'pt', img: [ex, ey - ps.height / 2, ps.width, ps.height], label: ptText, x: ex + ps.width / 2 + 3, y: ey + 7 });
  }
  const badgeLetter = mode === 'saved' ? imageLetter(st.badgeColorMode, manaText) : 'a';
  const ptLetter = mode === 'saved' ? imageLetter(st.ptColorMode, manaText) : 'a';

  const show = version.toLowerCase().includes('station');
  return {
    station: st, boxes, squares, elements,
    badgeFont: g.h(bs.fontSize) + 'px belerenbsc',
    ptFont,
    images: { badge: `/img/frames/station/badges/${badgeLetter}.png`, pt: `/img/frames/station/pt/${ptLetter}.png` },
    drawPre: show,
    drawPost: show,
  };
}

async function drawStation(ctx, env, s) {
  const key = JSON.stringify([env.W, env.H, s.squares, s.elements, s.badgeFont, s.ptFont, s.images, s.drawPre, s.drawPost]);
  let layers = cache.get(env, key);
  if (!layers) {
    layers = {};
    let complete = true;
    if (s.drawPre) {
      layers.pre = makeLayer(env);
      const c = layers.pre.getContext('2d');
      for (const q of s.squares) {
        c.fillStyle = q.color;
        c.globalAlpha = q.alpha;
        c.fillRect(q.x, q.y, q.w, q.h);
      }
    }
    if (s.drawPost) {
      const needImages = {};
      if (s.elements.some((e) => e.kind === 'badge')) needImages.badge = s.images.badge;
      if (s.elements.some((e) => e.kind === 'pt')) needImages.pt = s.images.pt;
      const [imgs] = await Promise.all([loadImages(env, needImages), ensureFonts(env, ['belerenbsc'])]);
      complete = allUsable(imgs);
      layers.post = makeLayer(env);
      const c = layers.post.getContext('2d');
      c.globalCompositeOperation = 'source-over';
      c.globalAlpha = 1;
      c.fillStyle = 'white';
      c.font = s.badgeFont;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      let ptFontSet = false;
      for (const e of s.elements) {
        if (e.kind === 'pt' && !ptFontSet) {
          c.font = s.ptFont;
          ptFontSet = true;
        }
        const img = imgs[e.kind];
        if (usable(img)) c.drawImage(img, ...e.img);
        c.fillText(e.label, e.x, e.y);
      }
    }
    if (complete) cache.set(env, key, layers);
  }
  if (layers.pre) ctx.drawImage(layers.pre, 0, 0, env.W, env.H);
  if (layers.post) ctx.drawImage(layers.post, 0, 0, env.W, env.H);
}

export function stationLayout(card, mode) {
  const s = stationState(card, mode);
  if (!s) return null;
  return {
    state: s,
    movedBoxes: s.boxes,
    afterFrames: s.drawPre || s.drawPost ? (ctx, env) => drawStation(ctx, env, s) : undefined,
  };
}

/** @deprecated tests only; use the named exports. */
export const _test = { fillDefaults: fillStationDefaults, imageLetter, colorKeyFromMana };

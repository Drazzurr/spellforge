/**
 * Spellforge frame catalog: applying a pack's "Load Frame Version" to a card.
 *
 * A catalog pack carries its version as recorded operations (see driver.js). This module
 * replays them on a copy of a card with the same effects as Card Conjurer's button:
 * card size reset, bounds, art / set symbol / watermark fitting, text boxes (keeping the
 * card's text), collector-info boxes, version-script data (planeswalker, saga, ...).
 */

import { settleLayoutData } from './layout-data.js';

const STANDARD_W = 2010;
const STANDARD_H = 2814;
const MARGIN_X = 0.044;
const MARGIN_Y = 1 / 35;
/** Collector-info boxes whose text holds one of these are not drawn as collector info and keep no name. */
const FIXED_INFO_TEXTS = ['NOT FOR SALE', 'Wizards of the Coast', 'CardConjurer.com', 'cardconjurer.com'];

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

// Card-size helpers, the same rounding the editor uses for its inputs.
const px = {
  x: (c, f) => Math.round((f + c.marginX) * c.width),
  y: (c, f) => Math.round((f + c.marginY) * c.height),
  w: (c, f) => Math.round(f * c.width),
  h: (c, f) => Math.round(f * c.height),
};

/** Converts a number to the string a number input would hold, then back (the editor reads inputs). */
const viaInput = (n) => Number(String(n));

/**
 * Fits the art into card.artBounds (Card Conjurer's automatic art fit).
 * size: { width, height } of the art image. Mutates and returns the card.
 */
export function fitArt(card, size) {
  const b = card.artBounds;
  if (!b || !size || !(size.width > 0) || !(size.height > 0)) return card;
  let x;
  let y;
  let zoom;
  if (size.width / size.height > px.w(card, b.width) / px.h(card, b.height)) {
    y = Math.round(px.y(card, b.y) - px.h(card, card.marginY));
    zoom = ((px.h(card, b.height) / size.height) * 100).toFixed(1);
    x = Math.round(px.x(card, b.x) - ((Number(zoom) / 100) * size.width - px.w(card, b.width)) / 2 - px.w(card, card.marginX));
  } else {
    x = Math.round(px.x(card, b.x) - px.w(card, card.marginX));
    zoom = ((px.w(card, b.width) / size.width) * 100).toFixed(1);
    y = Math.round(px.y(card, b.y) - ((Number(zoom) / 100) * size.height - px.h(card, b.height)) / 2 - px.h(card, card.marginY));
  }
  card.artX = viaInput(x) / card.width;
  card.artY = viaInput(y) / card.height;
  card.artZoom = Number(zoom) / 100;
  card.artRotate = '0';
  return card;
}

/** Fits the set symbol into card.setSymbolBounds. size: { width, height } of the symbol image. */
export function fitSetSymbol(card, size) {
  const b = card.setSymbolBounds;
  if (b == undefined || !size || !(size.width > 0) || !(size.height > 0)) return card;
  let x = Math.round(px.x(card, b.x));
  let y = Math.round(px.y(card, b.y));
  const zoom =
    size.width / size.height > px.w(card, b.width) / px.h(card, b.height)
      ? ((px.w(card, b.width) / size.width) * 100).toFixed(1)
      : ((px.h(card, b.height) / size.height) * 100).toFixed(1);
  const z = Number(zoom);
  if (b.horizontal == 'center') x = Math.round(px.x(card, b.x) - (size.width * z) / 100 / 2 - px.w(card, card.marginX));
  else if (b.horizontal == 'right') x = Math.round(px.x(card, b.x) - (size.width * z) / 100 - px.w(card, card.marginX));
  if (b.vertical == 'center') y = Math.round(px.y(card, b.y) - (size.height * z) / 100 / 2 - px.h(card, card.marginY));
  else if (b.vertical == 'bottom') y = Math.round(px.y(card, b.y) - (size.height * z) / 100 - px.h(card, card.marginY));
  card.setSymbolX = x / card.width;
  card.setSymbolY = y / card.height;
  card.setSymbolZoom = z / 100;
  return card;
}

/**
 * Fits the watermark into card.watermarkBounds. size: { width, height } of the watermark image.
 * leftDefault: the editor's watermark colour choice, taken when the card's is 'none'.
 */
export function fitWatermark(card, size, leftDefault = '#b79d58') {
  const b = card.watermarkBounds;
  if (b && size && size.width > 0 && size.height > 0) {
    const zoom =
      size.width / size.height > px.w(card, b.width) / px.h(card, b.height)
        ? ((px.w(card, b.width) / size.width) * 100).toFixed(1)
        : ((px.h(card, b.height) / size.height) * 100).toFixed(1);
    const z = Number(zoom);
    card.watermarkX = Math.round(px.x(card, b.x) - (size.width * z) / 200 - px.w(card, card.marginX)) / card.width;
    card.watermarkY = Math.round(px.y(card, b.y) - (size.height * z) / 200 - px.h(card, card.marginY)) / card.height;
    card.watermarkZoom = z / 100;
  }
  if (card.watermarkLeft == 'none' && leftDefault != null && leftDefault != 'none') card.watermarkLeft = leftDefault;
  return card;
}

/** The collector-info boxes Card Conjurer sets up for a card of this size. */
export function collectorInfoBoxes(card, { newCollectorStyle = false } = {}) {
  const color = card.bottomInfoColor;
  const base = { x: 0.0647, width: 0.8707, oneLine: true, color, outlineWidth: 0.003 };
  const small = { ...base, height: 0.0171, font: 'gothammedium', size: 0.0171 };
  const midLeft = `{elemidinfo-set} • {elemidinfo-language}  {savex}{fontbelerenbsc}{fontsize${px.h(card, 0.001)}}{upinline${px.h(card, 0.0005)}}￮{savex2}{elemidinfo-artist}`;
  const boxes = { midLeft: { text: midLeft, ...small, y: 0.9548 } };
  if (newCollectorStyle) {
    boxes.topLeft = { text: '{elemidinfo-rarity} {kerning3}{elemidinfo-number}{kerning0}', ...small, y: 0.9377 };
    boxes.note = { text: '{loadx}{elemidinfo-note}', ...small, y: 0.9377 };
  } else {
    boxes.topLeft = { text: '{elemidinfo-number}', ...small, y: 0.9377 };
    boxes.note = { text: '{loadx2}{elemidinfo-note}', ...small, y: 0.9377 };
    boxes.rarity = { text: '{loadx}{elemidinfo-rarity}', ...small, y: 0.9377 };
  }
  boxes.bottomLeft = { text: 'NOT FOR SALE', ...base, y: 0.9719, height: 0.0143, font: 'gothammedium', size: 0.0143 };
  boxes.wizards = {
    name: 'wizards',
    text: '{ptshift0,0.0172}™ & © {elemidinfo-year} Wizards of the Coast',
    ...base,
    y: 0.9377,
    height: 0.0167,
    font: 'mplantin',
    size: 0.0162,
    align: 'right',
  };
  boxes.bottomRight = { text: '{ptshift0,0.0172}CardConjurer.com', ...base, y: 0.9548, height: 0.0143, font: 'mplantin', size: 0.0143, align: 'right' };
  // Same key order as Card Conjurer's boxes (it matters when the card is saved and compared).
  for (const k of Object.keys(boxes)) boxes[k] = orderBox(boxes[k]);
  return boxes;
}
const BOX_ORDER = ['name', 'text', 'x', 'y', 'width', 'height', 'oneLine', 'font', 'size', 'color', 'align', 'outlineWidth'];
function orderBox(b) {
  const out = {};
  if ('name' in b) out.name = b.name;
  for (const k of BOX_ORDER) if (k !== 'name' && k in b) out[k] = b[k];
  return out;
}

/** Puts collector-info boxes on the card, naming the ones the editor draws as collector info. */
function setBottomInfo(card, boxes, collectorInfo) {
  card.bottomInfo = clone(boxes);
  if (collectorInfo) {
    for (const [k, box] of Object.entries(card.bottomInfo)) {
      if (box && typeof box.text === 'string' && !FIXED_INFO_TEXTS.some((t) => box.text.includes(t))) box.name = k;
    }
  }
}

/**
 * Text boxes, the way the editor loads them: replacing (or adding) boxes keeps each key's
 * current text, or the text last seen under that key in this editing session (`saved`).
 */
function loadText(card, boxes, replace, saved, fixes) {
  const old = card.text || {};
  for (const [k, box] of Object.entries(old)) saved[k] = box ? box.text : undefined;
  if (!replace) {
    // Merging adds into the same set of boxes: every box keeps the text it was given.
    const next = card.text && typeof card.text === 'object' ? card.text : {};
    for (const [k, box] of Object.entries(boxes)) next[k] = clone(box);
    card.text = next;
    return;
  }
  const next = clone(boxes);
  for (const k of Object.keys(next)) {
    if (!next[k] || typeof next[k] !== 'object') continue;
    if (old[k]) {
      next[k].text = old[k].text;
      if (fixes.carryFontSizes && old[k].fontSize !== undefined) next[k].fontSize = old[k].fontSize;
    } else if (saved[k]) next[k].text = saved[k];
  }
  card.text = next;
}

/** Spellforge's power/toughness baseline fix: the default P/T box sits 0.003 lower. */
export function lowerDefaultPT(card) {
  for (const [k, box] of Object.entries(card.text || {})) {
    if (!/^pt\d*$/.test(k) || !box || box.sfPtBaseline) continue;
    if (box.font !== 'belerenbsc' || !box.oneLine) continue;
    const rot = Number(box.rotation || 0);
    if (rot !== 0 && rot !== 180) continue;
    if (!(box.height >= 0.035 && box.height <= 0.047) || !(box.width <= 0.17)) continue;
    if (typeof box.y !== 'number' || Math.abs(box.y * 1e4 - Math.round(box.y * 1e4)) > 1e-9) continue;
    box.y = Math.round((box.y + (rot === 180 ? -0.003 : 0.003)) * 1e6) / 1e6;
    box.sfPtBaseline = 1;
  }
  return card;
}

/** Resolves what to apply: a catalog pack, its version, or { catalog, pack }. */
function versionOf(v) {
  if (!v) return null;
  if (v.version && v.frames) return v.version; // a pack
  if (v.kind) return v;
  return null;
}

/**
 * Applies a frame version and reports what happened.
 *
 * @param {object} card
 * @param {object} version   a catalog pack, or its `version` ({ kind, ops })
 * @param {object} [o]
 * @param {object} [o.sizes]  { art, setSymbol, watermark }: { width, height } of the card's images
 *        (a missing or unknown size leaves that image's position as it is and lists it in `needsFit`)
 * @param {boolean} [o.preserveArtPosition=false]  the editor's "keep art position" option
 * @param {object} [o.savedText]  text last seen per box key in this session (updated in place)
 * @param {boolean} [o.newCollectorStyle=false]  the editor's new collector-info style option
 * @param {boolean} [o.collectorInfo=true]  the editor's "show collector info" option
 * @param {string} [o.watermarkLeft='#b79d58']  the editor's watermark colour choice
 * @param {boolean|object} [o.spellforgeFixes=false]  true, or { lowerDefaultPT, carryFontSizes }
 * @param {object} [o.catalog]  catalog, for the data of version scripts (planeswalker, saga, ...)
 * @param {boolean} [o.stopWhenBoxMissing=true]  stop where Card Conjurer's handler fails because the
 *        card lacks a text box it reads (a few saga packs); false applies the rest anyway
 * @returns {{ card, replacementMasks, scripts, needsFit: string[], stopped: string|null }}
 */
export function applyFrameVersionDetailed(card, version, o = {}) {
  const v = versionOf(version);
  const out = clone(card) || {};
  const result = { card: out, replacementMasks: {}, scripts: [], needsFit: [], stopped: null };
  if (!v || v.kind === 'none') return result;
  const fixes =
    o.spellforgeFixes === true
      ? { lowerDefaultPT: true, carryFontSizes: true }
      : { lowerDefaultPT: false, carryFontSizes: false, ...(o.spellforgeFixes || {}) };
  const saved = o.savedText || {};
  const sizes = o.sizes || {};
  const collectorInfo = o.collectorInfo !== false;
  const wmLeft = o.watermarkLeft === undefined ? '#b79d58' : o.watermarkLeft;
  const need = (what) => {
    if (!result.needsFit.includes(what)) result.needsFit.push(what);
  };
  const fit = {
    art() {
      if (o.preserveArtPosition) return;
      if (sizes.art) fitArt(out, sizes.art);
      else need('art');
    },
    setSymbol() {
      if (out.setSymbolBounds == undefined) return;
      if (sizes.setSymbol) fitSetSymbol(out, sizes.setSymbol);
      else need('setSymbol');
    },
    watermark() {
      if (sizes.watermark) fitWatermark(out, sizes.watermark, wmLeft);
      else {
        need('watermark');
        fitWatermark(out, null, wmLeft);
      }
    },
  };
  const reset = (canvas, resetOthers) => {
    const size = canvas || [STANDARD_W, STANDARD_H, 0, 0];
    out.margins = false;
    out.bottomInfoTranslate = { x: 0, y: 0 };
    out.bottomInfoRotate = 0;
    out.bottomInfoZoom = 1;
    out.bottomInfoColor = 'white';
    result.replacementMasks = {};
    if (out.landscape) out.landscape = false;
    out.width = size[0];
    out.height = size[1];
    out.marginX = size[2];
    out.marginY = size[3];
    if (resetOthers) {
      setBottomInfo(out, collectorInfoBoxes(out, o), collectorInfo);
      out.onload = null;
      out.hideBottomInfoBorder = false;
      out.showsFlavorBar = true;
    }
  };

  if (v.kind === 'margin') {
    reset([STANDARD_W, STANDARD_H, MARGIN_X, MARGIN_Y], false);
    out.margins = true;
    const b = out.artBounds;
    let changed = false;
    if (b) {
      if (b.width == 1) {
        b.width += MARGIN_X;
        changed = true;
      }
      if (b.x == 0) {
        b.x = -MARGIN_X;
        b.width += MARGIN_X;
        changed = true;
      }
      if (b.height == 1) {
        b.height += MARGIN_Y;
        changed = true;
      }
      if (b.y == 0) {
        b.y = -MARGIN_Y;
        b.height += MARGIN_Y;
        changed = true;
      }
    }
    if (changed) fit.art();
    if (out.bottomInfo) setBottomInfo(out, out.bottomInfo, collectorInfo);
    fitWatermark(out, null, wmLeft);
  } else {
    for (const op of v.ops || []) {
      if (result.stopped) break;
      switch (op.op) {
        case 'reset':
          reset(op.canvas, op.resetOthers);
          break;
        case 'bottomInfoStyle':
          setBottomInfo(out, collectorInfoBoxes(out, o), collectorInfo);
          break;
        case 'set':
          out[op.key] = clone(op.value);
          break;
        case 'fitArt':
          fit.art();
          break;
        case 'fitSetSymbol':
          fit.setSymbol();
          break;
        case 'fitWatermark':
          fit.watermark();
          break;
        case 'requireText':
          if (!(out.text && out.text[op.key]) && o.stopWhenBoxMissing !== false) {
            result.stopped = `the card has no "${op.key}" text box`;
          }
          break;
        case 'setText': {
          const box = out.text && out.text[op.key];
          if (!box) break;
          if (op.when && !op.when.some((w) => box.text === w)) break;
          box.text = op.value;
          break;
        }
        case 'text':
          loadText(out, op.boxes || {}, op.replace !== false, saved, fixes);
          break;
        case 'bottomInfo':
          setBottomInfo(out, op.boxes || {}, collectorInfo);
          break;
        case 'script':
          result.scripts.push(op.path);
          break;
        case 'replacementMasks':
          result.replacementMasks = clone(op.value);
          break;
        case 'addTextbox':
          // Editor action (e.g. a nickname box); the text module owns those box shapes.
          result.addTextbox = (result.addTextbox || []).concat(op.type);
          break;
        default:
          break;
      }
    }
    if (!result.stopped) {
      applyVersionScripts(out, result.scripts, o.catalog);
      // The layout scripts then settle their layout (planeswalker abilities, saga chapters, class levels).
      settleLayoutData(out, result.scripts);
    }
  }
  if (fixes.lowerDefaultPT) lowerDefaultPT(out);
  return result;
}

/** Data the version scripts set up on first load (card.planeswalker, card.saga, ...). */
function applyVersionScripts(card, scripts, catalog) {
  if (!catalog || !catalog.versionScripts) return;
  for (const p of scripts) {
    const key = `/${String(p).replace(/^\/+/, '')}`;
    const vs = catalog.versionScripts[key];
    if (!vs) continue;
    const d = vs.defaults[card.version] || vs.defaults[''];
    if (!d) continue;
    const onExisting = d.__onExisting || {};
    for (const [field, value] of Object.entries(d)) {
      if (field === '__onExisting') continue;
      if (card[field] === undefined || card[field] === null || card[field] === false) {
        card[field] = clone(value);
        continue;
      }
      const rule = onExisting[field];
      if (!rule) continue;
      if (rule.mode === 'replace') card[field] = clone(rule.value);
      else if (rule.mode === 'update' && card[field] && typeof card[field] === 'object') Object.assign(card[field], clone(rule.set));
    }
  }
}

/** Applies a frame version; returns the new card (the input card is not changed). */
export function applyFrameVersion(card, version, o = {}) {
  return applyFrameVersionDetailed(card, version, o).card;
}

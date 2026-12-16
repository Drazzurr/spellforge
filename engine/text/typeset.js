/**
 * The typesetter: walks a box's words and codes, wraps lines, shrinks the text one pixel at a
 * time until it fits, and (in draw mode) paints exactly what Card Conjurer paints, on the same
 * two working canvases it uses (a line canvas copied into a paragraph canvas, which is then
 * placed on the card). Every behaviour, including odd ones that saved cards depend on, follows
 * Card Conjurer's renderer; the code is Spellforge's own.
 *
 * One attempt = one try at one starting size. Measure mode runs attempts with nothing drawn
 * (for finding the size, the fonts and images a box needs, and the editor's size feedback);
 * draw mode replays the final attempt with drawing on.
 */
import { classifyCode, codeOf, isCodeToken } from './preprocess.js';
import { isSymbolCode, pickSymbol } from '../symbols.js';
import { fillCarved, carvedDepth } from './engrave.js';
import { newCanvas, resize, symbolTint, whole } from './canvas.js';

export const BASE_MARGIN = 300;
const BORDER_BOXES = new Set(['midLeft', 'topLeft', 'note', 'bottomLeft', 'wizards', 'bottomRight', 'rarity']);
const PT_LAYOUT_VERSIONS = ['commanderLegends', 'm21', 'mysticalArchive', 'customDualLands', 'feuerAmeiseKaldheim'];
// Beleren Bold has swash forms of these letters at the end of a word, in private-use slots.
const BELEREN_ENDINGS = [
  ['f', '\uE006'],
  ['h', '\uE007'],
  ['m', '\uE008'],
  ['n', '\uE009'],
  ['k', '\uE00A'],
].map(([ch, glyph]) => [new RegExp(ch + '(?:\\s|$)', 'g'), glyph]);
const LONG_VOWEL_MARK = '\u30FC';
const PEN_KEYS = ['font', 'letterSpacing', 'fillStyle', 'strokeStyle', 'shadowColor', 'shadowBlur', 'shadowOffsetX', 'shadowOffsetY', 'lineWidth', 'lineCap', 'lineJoin'];

/** State Card Conjurer keeps between text boxes (and between tries of one box). */
export function newShared() {
  return { savedX: 0, savedX2: 0, justifyWidth: 90, savedFont: null, betweenFrames: false };
}

/**
 * The marked part [x0, y0, x1, y1] of a w x h working canvas as whole pixels with a clear border
 * (EDGE px), or null when it covers (nearly) the whole canvas or isn't a usable rectangle.
 */
const EDGE = 4;
export function markedPart(b, w, h) {
  if (!(Number.isFinite(b[0]) && Number.isFinite(b[1]) && Number.isFinite(b[2]) && Number.isFinite(b[3]))) return null;
  const x0 = Math.max(0, Math.floor(b[0]) - EDGE);
  const y0 = Math.max(0, Math.floor(b[1]) - EDGE);
  const x1 = Math.min(w, Math.ceil(b[2]) + EDGE);
  const y1 = Math.min(h, Math.ceil(b[3]) + EDGE);
  if (!(x1 > x0 && y1 > y0)) return null;
  if ((x1 - x0) * (y1 - y0) >= 0.9 * w * h) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The drawing state of a 2D context that text measurement or drawing depends on. */
export function penState(ctx) {
  const s = {};
  for (const k of PEN_KEYS) s[k] = ctx[k];
  return s;
}
export function setPenState(ctx, s) {
  if (!s) return;
  for (const k of PEN_KEYS) if (s[k] !== undefined) ctx[k] = s[k];
}

/**
 * Colour chosen by a conditional-colour rule list: "<frame>[*mask][*!mask],...".
 * A rule matches a frame layer whose name contains <frame> (underscores = spaces) and, when
 * that layer has masks, whose mask names include every *mask and none of the *!mask.
 * Every matching layer sets the colour (the last match wins).
 */
export function conditionalColor(frames, tagList, color, current) {
  let result = current;
  let matched = false;
  for (const part of String(tagList).split(',')) {
    const [rawName, ...rules] = part.split('*');
    const frameName = rawName.replace(/_/g, ' ').toLowerCase();
    const need = [];
    const avoid = [];
    for (const r of rules) {
      if (!r) continue;
      if (r.startsWith('!')) avoid.push(r.substring(1).replace(/_/g, ' ').toLowerCase());
      else need.push(r.replace(/_/g, ' ').toLowerCase());
    }
    for (const layer of frames) {
      if (!String((layer && layer.name) || '').toLowerCase().includes(frameName)) continue;
      const masks = Array.isArray(layer.masks) ? layer.masks : [];
      if (masks.length === 0) {
        result = color;
        matched = true;
        continue;
      }
      const names = masks.map((m) => String((m && m.name) || '').toLowerCase());
      if (need.length && !need.every((n) => names.some((m) => m.includes(n)))) continue;
      if (avoid.length && avoid.some((n) => names.some((m) => m.includes(n)))) continue;
      result = color;
      matched = true;
    }
  }
  return { color: result, matched };
}

/** Small stable hash, for picking a symbol's background variant the same way every time. */
function hashOf(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const finite = (v) => (Number.isFinite(v) ? Math.abs(v) : 0);
const pxOf = (font) => {
  const m = /(\d+(?:\.\d+)?)px/.exec(font || '');
  return m ? parseFloat(m[1]) : 0;
};

/**
 * Words joined by spaces spread to `width`: Card Conjurer's justified collector number.
 * paint(text, x, y) draws a piece; returns the width covered.
 */
function paintJustified(pen, text, x, y, width, paint) {
  const words = text.split(' ');
  let wordsWidth = 0;
  const widths = words.map((w) => {
    const v = pen.measureText(w).width;
    wordsWidth += v;
    return v;
  });
  const gaps = words.length - 1;
  const space = pen.measureText(' ').width;
  const stretched = Math.max(space * 0, (width - wordsWidth) / gaps);
  const gap = stretched > space * 6 ? space : stretched;
  if (paint) {
    if (gap === space) paint(text, x, y);
    else {
      for (let i = 0; i < words.length; i++) {
        paint(words[i], x, y);
        x += widths[i];
        x += gap;
      }
    }
  }
  return wordsWidth + gap * gaps;
}

/**
 * Runs one attempt at starting size `start`.
 * job:    prepared box (see text/index.js prepareJob)
 * shared: cross-box state, changed in place
 * queue:  pending mana symbols (kept across attempts, as Card Conjurer keeps them), changed in place
 * io:     { draw, pen, line?, para?, images?, margin, need?, fonts?, warn? }
 * Returns { retry: true } or { done: true, ... }.
 */
export function runAttempt(job, start, shared, queue, io) {
  const { card, box, sc, tokens, table } = job;
  const TW = job.width;
  const TH = job.height;
  const oneLine = job.oneLine;
  const manaCost = job.manaCost;
  const draw = !!io.draw;
  const pen = io.pen;
  const lastIndex = tokens.length - 1;
  const lineSpacing = box.lineSpacing || 0;

  // ---- per-attempt settings
  let color = box.color || 'black';
  if (box.conditionalColor != undefined) {
    const parts = String(box.conditionalColor).split(':');
    color = conditionalColor(job.frames, parts[0], parts[1], color).color;
  }
  let font = box.font || 'mplantin';
  let align = box.align || 'left';
  let justify = box.justify || 'left';
  let shadowColor = box.shadow || 'black';
  let shadowX = sc.w(box.shadowX) || 0;
  let shadowY = sc.h(box.shadowY) || 0;
  let shadowBlur = sc.h(box.shadowBlur) || 0;
  let arcRadius = sc.h(box.arcRadius) || 0;
  let manaColor = box.manaSymbolColor || null;
  let rotation = box.rotation || 0;
  if (arcRadius > 0) {
    io.margin = BASE_MARGIN + arcRadius;
    if (draw) {
      resize(io.para.canvas, TW + 2 * io.margin, TH + 2 * io.margin);
      resize(io.line.canvas, TW + 2 * io.margin, start + 2 * io.margin);
    } else if (io.resetPen) io.resetPen();
  }
  const margin = io.margin;
  let arcStart = box.arcStart || 0;
  let cx = 0;
  let startX = 0;
  let cy = 0;
  let lineY = 0;
  let newLine = false;
  let ext = '';
  let style = box.fontStyle || '';
  let placeIndex = 0;
  let realAlign = align;
  let rollY = null;
  let rollColor = 'black';
  let toPrePT = false;
  let widest = 0;
  let size = start;
  let gapNext = lineSpacing * size;
  let ptShift = [0, 0];
  let permaShift = [0, 0];
  let justified = false;
  let lines = 0;
  let symbolCount = 0;

  const line = io.line;
  const para = io.para;
  if (draw) {
    // (canvases that paintBox has just resized are clear already)
    if (!io.fresh) {
      para.ctx.clearRect(0, 0, para.canvas.width, para.canvas.height);
      line.ctx.clearRect(0, 0, line.canvas.width, line.canvas.height);
    }
    io.fresh = false;
    io.lineBox = null;
    io.paraBox = null;
  }
  const setFont = () => {
    pen.font = style + size + 'px ' + font + ext;
    if (io.fonts) io.fonts.add(font + ext);
  };
  pen.letterSpacing = (sc.w(box.kerning) || 0) + 'px';
  size += parseInt(box.fontSize || '0');
  const baseSize = size;
  setFont();
  pen.fillStyle = color;
  pen.shadowColor = shadowColor;
  pen.shadowOffsetX = shadowX;
  pen.shadowOffsetY = shadowY;
  pen.shadowBlur = shadowBlur;
  pen.strokeStyle = box.outlineColor || 'black';
  let outlineWidth = sc.h(box.outlineWidth) || 0;
  if (card.hideBottomInfoBorder && BORDER_BOXES.has(job.name)) outlineWidth = 0;
  pen.lineWidth = outlineWidth;
  pen.lineCap = box.lineCap || 'round';
  pen.lineJoin = box.lineJoin || 'round';
  const rubySize = rubyAnnotationSize();

  // ---- painted-area bookkeeping (draw mode): lets the caller keep only the painted part
  const mark = (x0, y0, x1, y1) => {
    if (!draw) return;
    if (!(Number.isFinite(x0) && Number.isFinite(y0) && Number.isFinite(x1) && Number.isFinite(y1))) return;
    const b = io.lineBox;
    if (!b) io.lineBox = [x0, y0, x1, y1];
    else {
      if (x0 < b[0]) b[0] = x0;
      if (y0 < b[1]) b[1] = y0;
      if (x1 > b[2]) b[2] = x1;
      if (y1 > b[3]) b[3] = y1;
    }
  };
  const markWholeLine = () => {
    if (draw) mark(0, 0, line.canvas.width, line.canvas.height);
  };
  const effectPad = () => finite(outlineWidth) + finite(shadowX) + finite(shadowY) + 3 * finite(shadowBlur) + (job.engraved ? carvedDepth(pen.font) : 0) + 4;
  const markText = (x, y, width) => {
    const px = Math.max(pxOf(pen.font), finite(size));
    const pad = effectPad();
    mark(x - px - pad, y - 2 * px - pad, x + finite(width) + px + pad, y + 1.2 * px + pad);
  };
  const paraMark = (x0, y0, x1, y1) => {
    if (!(Number.isFinite(x0) && Number.isFinite(y0) && Number.isFinite(x1) && Number.isFinite(y1))) return;
    const b = io.paraBox;
    if (!b) io.paraBox = [x0, y0, x1, y1];
    else {
      if (x0 < b[0]) b[0] = x0;
      if (y0 < b[1]) b[1] = y0;
      if (x1 > b[2]) b[2] = x1;
      if (y1 > b[3]) b[3] = y1;
    }
  };
  /** Copies the line canvas into the paragraph at (dx, dy) and clears it. */
  const placeLine = (dx, dy) => {
    if (!draw) return;
    const b = io.lineBox;
    // Everything drawn on the line canvas is marked and the rest of it is clear, so copy only the
    // marked part (whole pixels plus a clear border, so edge sampling sees the same transparency).
    // The paragraph gets the same pixels; the full-canvas copy was mostly margin.
    const part = b ? markedPart(b, line.canvas.width, line.canvas.height) : null;
    if (part) para.ctx.drawImage(line.canvas, part.x, part.y, part.w, part.h, dx + part.x, dy + part.y, part.w, part.h);
    else para.ctx.drawImage(line.canvas, dx, dy);
    if (b && Number.isFinite(dx) && Number.isFinite(dy)) {
      const x0 = Math.max(0, b[0]);
      const y0 = Math.max(0, b[1]);
      const x1 = Math.min(line.canvas.width, b[2]);
      const y1 = Math.min(line.canvas.height, b[3]);
      if (x1 > x0 && y1 > y0) paraMark(x0 + dx, y0 + dy, x1 + dx, y1 + dy);
    }
    io.lineBox = null;
    // (clearing all of it stays: browsers drop a wholly cleared canvas instead of copying it)
    line.ctx.clearRect(0, 0, line.canvas.width, line.canvas.height);
  };
  const fillOnLine = (text, x, y) => {
    if (job.engraved) fillCarved(line.ctx, text, x, y);
    else line.ctx.fillText(text, x, y);
  };
  const needImage = (path) => {
    if (io.need && path) io.need.add(path);
  };
  const image = (path) => (io.images && path ? io.images.get(path) || null : null);

  // ---- ruby (furigana): annotation size shared by every ruby code in the box
  function rubyAnnotationSize() {
    let ann = box.vertical ? size * 0.35 : size * 0.5;
    for (const token of tokens) {
      if (!token || !token.toLowerCase().startsWith('{ruby:')) continue;
      const parts = token.replace(/[{}]/g, '').split(':');
      const base = parts[1] || '';
      const note = parts[2] || '';
      if (base.length == 0) continue;
      if (box.vertical) {
        const per = Math.ceil(note.length / base.length);
        for (let j = 0; j < base.length; j++) {
          const n = Math.min(per, note.length - j * per);
          if (n > 0) ann = Math.min(ann, size / n);
        }
      } else {
        const baseWidth = pen.measureText(base).width;
        pen.font = style + ann + 'px ' + font + ext;
        const noteWidth = pen.measureText(note).width;
        if (noteWidth > baseWidth && baseWidth > 0) ann = Math.min(ann, ann * (baseWidth / noteWidth));
        pen.font = style + size + 'px ' + font + ext;
      }
    }
    return ann;
  }
  // A line break made by ruby text: like a normal break, minus symbols, roll shading and newLine.
  const rubyBreak = (alignNow, firstX) => {
    let dx = 0;
    if (alignNow == 'center') dx = (TW - cx) / 2;
    else if (alignNow == 'right') dx = TW - cx;
    if (cx > widest) widest = cx;
    placeLine(dx, cy);
    lineY = 0;
    cx = firstX;
    cy += size + gapNext;
    gapNext = lineSpacing * size;
    lines++;
  };
  const annFont = () => style + rubySize + 'px ' + font + ext;
  function writeRuby(token) {
    const parts = token.replace(/[{}]/g, '').split(':');
    const base = parts[1] || '';
    const note = parts[2] || '';
    const fontBefore = pen.font;
    const alignNow = align;
    const firstX = startX;
    if (box.vertical) {
      const per = Math.ceil(note.length / base.length);
      for (let i = 0; i < base.length; i++) {
        const ch = base[i];
        const notePart = note.substring(i * per, Math.min(i * per + per, note.length));
        if (i > 0) rubyBreak(alignNow, firstX);
        const chWidth = pen.measureText(ch).width;
        const baseY = margin + size * 0.7 + lineY;
        if (draw) {
          if (outlineWidth >= 1) line.ctx.strokeText(ch, cx + margin, baseY);
          fillOnLine(ch, cx + margin, baseY);
          markText(cx + margin, baseY, chWidth);
          if (notePart.length > 0) {
            line.ctx.font = annFont();
            const nx = cx + margin + chWidth;
            const total = notePart.length * rubySize;
            const top = margin + lineY;
            const ny0 = top + (size - total) / 2 + rubySize * 0.7 - size * 0.08;
            for (let j = 0; j < notePart.length; j++) {
              const ny = ny0 + j * rubySize;
              if (outlineWidth >= 1) line.ctx.strokeText(notePart[j], nx, ny);
              fillOnLine(notePart[j], nx, ny);
              markText(nx, ny, rubySize * 2);
            }
            line.ctx.font = fontBefore;
          }
        }
        cx += chWidth;
      }
      return;
    }
    const baseWidth = pen.measureText(base).width;
    pen.font = annFont();
    const noteWidth = pen.measureText(note).width;
    pen.font = fontBefore;
    const total = Math.max(baseWidth, noteWidth);
    if (total + cx >= TW && arcRadius == 0 && !oneLine) rubyBreak(alignNow, firstX);
    if (draw) {
      const ctx = line.ctx;
      const baseShift = (total - baseWidth) / 2;
      const baseY = margin + size * 0.7 + lineY;
      const baseAscent = ctx.measureText(base).fontBoundingBoxAscent || size * 0.7;
      ctx.font = annFont();
      const noteMetrics = ctx.measureText(note);
      const noteDescent = noteMetrics.fontBoundingBoxDescent || rubySize * 0.1;
      const noteY = baseY - baseAscent - noteDescent;
      if (note.length > 1 && baseWidth > noteWidth) {
        const widths = [];
        let sum = 0;
        for (let i = 0; i < note.length; i++) {
          const w = ctx.measureText(note[i]).width;
          widths.push(w);
          sum += w;
        }
        const spacing = (baseWidth - sum) / (note.length + 1);
        let x = cx + margin + baseShift + spacing;
        for (let i = 0; i < note.length; i++) {
          if (outlineWidth >= 1) ctx.strokeText(note[i], x, noteY);
          fillOnLine(note[i], x, noteY);
          x += widths[i] + spacing;
        }
      } else {
        const noteShift = (total - noteWidth) / 2;
        if (outlineWidth >= 1) ctx.strokeText(note, cx + margin + noteShift, noteY);
        fillOnLine(note, cx + margin + noteShift, noteY);
      }
      ctx.font = fontBefore;
      if (outlineWidth >= 1) ctx.strokeText(base, cx + margin + baseShift, baseY);
      fillOnLine(base, cx + margin + baseShift, baseY);
      const px = Math.max(pxOf(fontBefore), finite(size));
      const pad = effectPad();
      mark(cx + margin - px - pad, baseY - 3 * px - pad, cx + margin + total + px + pad, baseY + 1.2 * px + pad);
    }
    cx += total;
  }

  // ---- mana symbols: queued while a line is built, painted when the line is placed
  function paintSymbols() {
    if (!draw) {
      queue.length = 0;
      return;
    }
    const ctx = line.ctx;
    const prepared = queue.map((q) => {
      let img = image(q.symbol.path);
      let back = q.backPath ? image(q.backPath) : null;
      if (job.safari && img && (q.symbol.path.includes('.svg') || (q.backPath && q.backPath.includes('.svg')))) {
        const joined = newCanvas(q.width, q.height);
        const jctx = joined.getContext('2d');
        if (q.symbol.backs && back) jctx.drawImage(back, 0, 0, q.width, q.height);
        jctx.drawImage(img, 0, 0, q.width, q.height);
        img = joined;
        back = null;
      }
      return { q, img, back };
    });
    const paintOne = (target, { q, img, back }) => {
      if (!img) return;
      if (q.radius > 0) {
        if (q.symbol.backs && back) imageOnArc(target, back, q);
        imageOnArc(target, img, q);
      } else if (q.color) {
        tintedImage(target, img, q.x, q.y, q.width, q.height, q.color);
      } else {
        if (q.symbol.backs && back) target.drawImage(back, q.x, q.y, q.width, q.height);
        target.drawImage(img, q.x, q.y, q.width, q.height);
      }
    };
    for (const p of prepared) {
      const q = p.q;
      if (!p.img && io.warn) io.warn('text: mana symbol image missing: ' + q.symbol.path);
      if (q.radius > 0) markWholeLine();
      else {
        const ow = finite(q.outlineWidth);
        const pad = Math.max(q.width, q.height) / 2 + ow + 12 + finite(pen.shadowOffsetX) + finite(pen.shadowOffsetY) + 3 * finite(pen.shadowBlur);
        mark(q.x - pad, q.y - pad, q.x + q.width + pad, q.y + q.height + pad);
      }
    }
    if (!queue.some((q) => q.hasOutline)) {
      for (const p of prepared) paintOne(ctx, p);
      queue.length = 0;
      return;
    }
    // Outlined symbols: dark discs under the symbols, the line's text over the discs, the
    // symbols on top. Each layer is copied with the line's shadow, as Card Conjurer does.
    const w = line.canvas.width;
    const h = line.canvas.height;
    const discs = newCanvas(w, h);
    const discCtx = discs.getContext('2d');
    const symbols = newCanvas(w, h);
    const symbolCtx = symbols.getContext('2d');
    symbolCtx.shadowColor = ctx.shadowColor;
    symbolCtx.shadowOffsetX = ctx.shadowOffsetX;
    symbolCtx.shadowOffsetY = ctx.shadowOffsetY;
    symbolCtx.shadowBlur = ctx.shadowBlur;
    const textCopy = newCanvas(w, h);
    textCopy.getContext('2d').drawImage(line.canvas, 0, 0);
    ctx.clearRect(0, 0, w, h);
    for (const q of queue) {
      if (!q.hasOutline) continue;
      discCtx.fillStyle = 'black';
      discCtx.beginPath();
      const r = Math.max(q.width, q.height) / 2 + (q.outlineWidth || 0) / 2;
      discCtx.arc(q.x + q.width / 2, q.y + q.height / 2 + (q.radius ?? 0), r, 0, 2 * Math.PI);
      discCtx.fill();
    }
    ctx.drawImage(discs, 0, 0);
    ctx.drawImage(textCopy, 0, 0);
    for (const p of prepared) paintOne(symbolCtx, p);
    ctx.drawImage(symbols, 0, 0);
    queue.length = 0;
  }
  function imageOnArc(target, img, q) {
    target.save();
    target.translate(q.x - q.cx + sc.w(0.5), q.y + q.radius);
    target.rotate(q.arcStart + q.cx / q.radius);
    target.drawImage(img, 0, -q.radius, q.width, q.height);
    target.restore();
  }
  function tintedImage(target, img, x, y, w, h, tint) {
    const pad = 10;
    const c = newCanvas(w + pad * 2, h + pad * 2);
    const cctx = c.getContext('2d');
    cctx.drawImage(img, pad, pad, w, h);
    cctx.globalCompositeOperation = 'source-in';
    cctx.fillStyle = symbolTint(tint);
    cctx.fillRect(0, 0, w + pad * 2, h + pad * 2);
    target.drawImage(c, x - pad, y - pad, w + pad * 2, h + pad * 2);
  }
  function textOnArc(text, x, y) {
    const ctx = line.ctx;
    ctx.save();
    ctx.translate(x - cx + sc.w(0.5), y + arcRadius);
    ctx.rotate(arcStart + cx / arcRadius);
    for (let i = 0; i < text.length; i++) {
      const letter = text[i];
      if (outlineWidth >= 1) ctx.strokeText(letter, 0, -arcRadius);
      fillOnLine(letter, 0, -arcRadius);
      ctx.rotate(ctx.measureText(letter).width / arcRadius);
    }
    ctx.restore();
  }

  // ---- the walk
  for (let index = 0; index <= lastIndex; index++) {
    const token = tokens[index];
    const isLast = index === lastIndex;
    let out = token;
    if (isCodeToken(token, manaCost, shared.savedFont)) {
      let code = codeOf(token);
      out = null;
      const kind = classifyCode(code, !!shared.savedFont);
      switch (kind) {
        case 'line':
          newLine = true;
          startX = 0;
          gapNext = size * 0.35;
          break;
        case 'lns':
          newLine = true;
          break;
        case 'bullet':
          out = '•';
          break;
        case 'bar': {
          let barWidth = TW * 0.96;
          let barHeight = sc.h(0.03);
          let barName = 'bar';
          let barDrop = 0;
          realAlign = align;
          align = 'left';
          if (card.version == 'cartoony') {
            barName = 'cflavor';
            barWidth = sc.w(0.8547);
            barHeight = sc.h(0.0458);
            barDrop = -0.23;
            gapNext = size * -0.23;
            size -= sc.h(0.0086);
          }
          const sym = table.get(barName);
          if (!sym) {
            if (io.warn && draw) io.warn('text: no "' + barName + '" image for {bar}');
            break;
          }
          needImage(sym.path);
          if (draw) {
            const img = image(sym.path);
            const bx = margin + (TW - barWidth) / 2;
            const by = margin + barDrop * size;
            if (img) line.ctx.drawImage(img, bx, by, barWidth, barHeight);
            mark(bx - 2, by - 2, bx + barWidth + 2, by + barHeight + 2);
          }
          break;
        }
        case 'italic':
          if (font == 'gilllsans' || font == 'neosans') ext = 'italic';
          else if (font == 'mplantin') {
            ext = 'i';
            style = style.replace('italic ', '');
          } else {
            ext = '';
            if (!style.includes('italic')) style += 'italic ';
          }
          setFont();
          break;
        case '/italic':
          ext = '';
          style = style.replace('italic ', '');
          setFont();
          break;
        case 'bold':
          if (font == 'gillsans') ext = 'bold';
          else if (!style.includes('bold')) style += 'bold ';
          setFont();
          break;
        case '/bold':
          if (font == 'gillsans') ext = '';
          else style = style.replace('bold ', '');
          setFont();
          break;
        case 'alignleft':
          align = 'left';
          break;
        case 'aligncenter':
          align = 'center';
          break;
        case 'alignright':
          align = 'right';
          break;
        case 'justifyleft':
          justify = 'left';
          break;
        case 'justifycenter':
          justify = 'center';
          break;
        case 'justifyright':
          justify = 'right';
          break;
        case 'ruby':
          writeRuby(token);
          out = null;
          break;
        case 'conditionalcolor': {
          const parts = code.split(':');
          if (parts[1] == null) break;
          const r = conditionalColor(job.frames, parts[1], parts[2], color);
          if (r.matched) {
            color = r.color;
            pen.fillStyle = color;
          }
          break;
        }
        case 'fontcolor':
          color = code.replace('fontcolor', '');
          pen.fillStyle = color;
          break;
        case 'fontsize':
          if (code.slice(-2) === 'pt') size = (parseInt(code.replace('fontsize', '').replace('pt', '')) * 600) / 72 || 0;
          else size += parseInt(code.replace('fontsize', '')) || 0;
          setFont();
          break;
        case 'font':
          font = token.replace('{font', '').replace('}', '');
          if (shared.savedFont) {
            font = shared.savedFont;
            out = token;
          }
          ext = '';
          style = '';
          setFont();
          shared.savedFont = null;
          break;
        case 'outlinecolor':
          pen.strokeStyle = code.replace('outlinecolor', '');
          break;
        case 'outline':
          outlineWidth = parseInt(code.replace('outline', ''));
          pen.lineWidth = outlineWidth;
          break;
        case 'linecap':
          pen.lineCap = code.replace('linecap', '').trim();
          break;
        case 'linejoin':
          pen.lineJoin = code.replace('linejoin', '').trim();
          break;
        case 'upinline':
          lineY -= parseInt(code.replace('upinline', '')) || 0;
          break;
        case 'up':
          cy -= parseInt(code.replace('up', '')) || 0;
          break;
        case 'down':
          cy += parseInt(code.replace('down', '')) || 0;
          break;
        case 'moveleft':
          cx -= parseInt(code.replace('left', '')) || 0;
          break;
        case 'moveright':
          cx += parseInt(code.replace('right', '')) || 0;
          break;
        case 'shadow':
          if (code.includes('color')) {
            shadowColor = code.replace('shadowcolor', '');
            pen.shadowColor = shadowColor;
          } else if (code.includes('blur')) {
            shadowBlur = parseInt(code.replace('shadowblur', '')) || 0;
            pen.shadowBlur = shadowBlur;
          } else if (code.includes('shadowx')) {
            shadowX = parseInt(code.replace('shadowx', '')) || 0;
            pen.shadowOffsetX = shadowX;
          } else if (code.includes('shadowy')) {
            shadowY = parseInt(code.replace('shadowy', '')) || 0;
            pen.shadowOffsetY = shadowY;
          } else {
            shadowX = parseInt(code.replace('shadow', '')) || 0;
            shadowY = shadowX;
            pen.shadowOffsetX = shadowX;
            pen.shadowOffsetY = shadowY;
          }
          break;
        case 'planechase': {
          const h = size * 1.8;
          const sym = table.get('chaos');
          if (sym) {
            needImage(sym.path);
            if (draw) {
              const img = image(sym.path);
              if (img) line.ctx.drawImage(img, cx + margin, margin, h * 1.2, h);
              mark(cx + margin - 2, margin - 2, cx + margin + h * 1.2 + 2, margin + h + 2);
            }
          }
          cx += h * 1.3;
          startX += h * 1.3;
          break;
        }
        case 'indent':
          startX += cx;
          cy -= 10;
          break;
        case '/indent':
          startX = 0;
          break;
        case 'elemid': {
          const id = token.replace('{elemid', '').replace('}', '');
          const fields = job.fields || {};
          if (Object.prototype.hasOwnProperty.call(fields, id)) out = fields[id] || '';
          if (token.includes('set')) {
            const mid = card.bottomInfo && card.bottomInfo.midLeft;
            const midText = mid && typeof mid.text === 'string' ? mid.text : '';
            const lead = midText
              .substring(0, midText.indexOf('  {savex}'))
              .replace('{elemidinfo-set}', fields['info-set'] || '')
              .replace('{elemidinfo-language}', fields['info-language'] || '');
            shared.justifyWidth = pen.measureText(lead).width;
          } else if (token.includes('number') && out != null && out.includes('/') && !['pokemon', '8thPlaytest'].includes(card.version)) {
            justified = true;
            out = Array.from(out).join(' ');
          }
          break;
        }
        case 'savex':
          shared.savedX = cx;
          break;
        case 'loadx':
          if (shared.savedX > cx) cx = shared.savedX;
          break;
        case 'savex2':
          shared.savedX2 = cx;
          break;
        case 'loadx2':
          if (shared.savedX2 > cx) cx = shared.savedX2;
          break;
        case 'ptshift':
          if (job.hasPTLayer || job.version.includes('planeswalker') || PT_LAYOUT_VERSIONS.includes(card.version)) {
            ptShift[0] = sc.w(parseFloat(code.replace('ptshift', '').split(',')[0]));
            ptShift[1] = sc.h(parseFloat(code.split(',')[1]));
          }
          break;
        case 'rollcolor':
          rollColor = code.replace('rollcolor', '') || 'black';
          break;
        case 'roll':
          shared.betweenFrames = true;
          toPrePT = true;
          rollY = rollY == null ? cy : -1;
          shared.savedFont = font;
          pen.font = style + size + 'px ' + 'belerenb' + ext;
          if (io.fonts) io.fonts.add('belerenb' + ext);
          out = code.replace('roll', '');
          break;
        case 'permashift':
          permaShift = [parseFloat(code.replace('permashift', '').split(',')[0]), parseFloat(code.split(',')[1])];
          break;
        case 'arcradius':
          arcRadius = parseInt(code.replace('arcradius', '')) || 0;
          break;
        case 'arcstart':
          arcStart = parseFloat(code.replace('arcstart', '')) || 0;
          break;
        case 'rotate':
          rotation = parseInt(code.replace('rotate', '')) % 360;
          break;
        case 'manacolordefault':
          manaColor = null;
          break;
        case 'manacolor':
          manaColor = code.replace('manacolor', '') || 'white';
          break;
        case 'fixtextalign':
          align = realAlign;
          break;
        case 'kerning':
          pen.letterSpacing = code.replace('kerning', '') + 'px';
          pen.font = pen.font;
          break;
        default: {
          // 'other': a mana symbol when the table knows it, else plain text
          if (!isSymbolCode(table, code)) {
            out = token;
            break;
          }
          code = code.replaceAll('/', '');
          const symbol = pickSymbol(table, code, box.manaPrefix, color);
          if (!symbol) break;
          const keepColor = manaColor;
          if (symbol.matchColor && !manaColor && color !== 'black') manaColor = color;
          const spacing = size * 0.04 + job.manaSpacing;
          let w = symbol.width * size * 0.78;
          let h = symbol.height * size * 0.78;
          let x = cx + margin + spacing;
          let y = margin + size * 0.34 - h / 2;
          if (box.manaPlacement) {
            const place = box.manaPlacement;
            x = sc.w((place.x && place.x[placeIndex]) || 0) + margin;
            y = margin;
            cy = sc.h((place.y && place.y[placeIndex]) || 0);
            placeIndex++;
            newLine = true;
          } else if (box.manaLayout) {
            const layouts = box.manaLayout;
            let option = 0;
            const count = tokens.length - 1;
            while (layouts[option].max < count && option < layouts.length - 1) option++;
            const layout = layouts[option];
            const pos = (layout.pos && layout.pos[placeIndex]) || [0, 0];
            x = sc.w(pos[0] || 0) + margin;
            y = margin;
            cy = sc.h(pos[1] || 0);
            placeIndex++;
            w *= layout.size;
            h *= layout.size;
            newLine = true;
          }
          if (box.manaImageScale) {
            const s = box.manaImageScale;
            cx -= (s - 1) * w;
            x -= ((s - 1) / 2) * w;
            y -= ((s - 1) / 2) * h;
            w *= s;
            h *= s;
          }
          let backPath = null;
          if (symbol.backs) {
            const pick = hashOf(job.seed + ':' + symbolCount) % Math.max(1, Math.floor(symbol.backs));
            const back = table.get('back' + pick + symbol.back);
            backPath = back ? back.path : null;
          }
          symbolCount++;
          needImage(symbol.path);
          needImage(backPath);
          queue.push({
            symbol,
            x,
            y,
            width: w,
            height: h,
            hasOutline: outlineWidth > 0,
            color: manaColor,
            radius: arcRadius,
            arcStart,
            cx,
            backPath,
            outlineWidth,
          });
          cx += w + spacing * 2;
          manaColor = keepColor;
        }
      }
    }

    if (out && pen.font.endsWith('belerenb')) {
      for (const [pattern, glyph] of BELEREN_ENDINGS) out = out.replace(pattern, glyph);
    }

    // word wider than what is left: next line (or, on one-line boxes, a smaller size)
    if (out && pen.measureText(out).width + cx >= TW && arcRadius == 0) {
      if (oneLine && start > 1) return { retry: true };
      newLine = true;
    }

    if ((newLine && !oneLine) || isLast) {
      let dx = 0;
      if (align == 'center') dx = (TW - cx) / 2;
      else if (align == 'right') dx = TW - cx;
      if (cx > widest) widest = cx;
      if (queue.length > 0) paintSymbols();
      placeLine(dx, cy);
      lineY = 0;
      // shaded band behind a d20 table row
      if (rollY != null && (gapNext != 0 || !(newLine && !oneLine))) {
        if (rollY != -1) {
          if (draw) {
            const ctx = para.ctx;
            ctx.globalCompositeOperation = 'destination-over';
            ctx.globalAlpha = 0.25;
            ctx.fillStyle = rollColor;
            const rx = margin - size * 0.1;
            const ry = rollY + margin - size * 0.28;
            const rw = para.canvas.width - 2 * margin + size * 0.2;
            const rh = cy - rollY + size * 1.3;
            ctx.fillRect(rx, ry, rw, rh);
            ctx.globalCompositeOperation = 'source-over';
            ctx.globalAlpha = 1;
            paraMark(Math.min(rx, rx + rw) - 2, Math.min(ry, ry + rh) - 2, Math.max(rx, rx + rw) + 2, Math.max(ry, ry + rh) + 2);
          }
          rollY = -1;
        } else rollY = null;
      }
      cx = startX;
      cy += size + gapNext;
      gapNext = lineSpacing * size;
      newLine = false;
      lines++;
    }

    if (out && (cx != startX || out != ' ') && !manaCost) {
      if (draw) {
        const ctx = line.ctx;
        const bx = cx + margin;
        const by = margin + size * 0.7 + lineY;
        const turn = box.vertical && out === LONG_VOWEL_MARK;
        if (turn) {
          const half = ctx.measureText(out).width / 2;
          const px = bx + half;
          const py = margin + size * 0.7 + lineY - size * 0.3;
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(Math.PI / 2);
          ctx.translate(-px, -py);
        }
        if (arcRadius > 0) {
          textOnArc(out, bx, by);
          markWholeLine();
        } else {
          let covered;
          if (outlineWidth >= 1) {
            if (justified) paintJustified(ctx, out, bx, by, shared.justifyWidth, (t, x, y) => ctx.strokeText(t, x, y));
            else ctx.strokeText(out, bx, by);
          }
          if (justified) covered = paintJustified(ctx, out, bx, by, shared.justifyWidth, fillOnLine);
          else {
            fillOnLine(out, bx, by);
            covered = ctx.measureText(out).width;
          }
          markText(bx, by, Math.max(finite(covered), finite(shared.justifyWidth) * (justified ? 1 : 0)));
        }
        if (turn) ctx.restore();
      }
      // a justified collector number leaves the pen position undefined (nothing after it on the line shows)
      cx += justified ? NaN : pen.measureText(out).width;
    }

    // ran past the bottom of the box: try again one pixel smaller
    if (cy > TH && !oneLine && start > 1 && arcRadius == 0) return { retry: true };

    if (isLast) {
      const lift = box.noVerticalCenter ? 0 : (TH - cy + size * 0.15) / 2;
      let shiftX = 0;
      const unit = (TW - widest) / 2;
      if (justify == 'right' && align != 'right') shiftX = align == 'center' ? unit : 2 * unit;
      else if (justify == 'center' && align != 'center') shiftX = align == 'right' ? -unit : unit;
      const place = rotation
        ? {
            rotate: true,
            tx: job.x + ptShift[0],
            ty: job.y + ptShift[1],
            angle: (Math.PI * rotation) / 180,
            dx: permaShift[0] - margin + shiftX,
            dy: lift - margin + permaShift[1],
          }
        : {
            rotate: false,
            dx: job.x - margin + ptShift[0] + permaShift[0] + shiftX,
            dy: job.y - margin + lift + ptShift[1] + permaShift[1],
          };
      return { done: true, lines, size, baseSize, toPrePT, place };
    }
  }
  return { done: true, lines, size, baseSize, toPrePT, place: null };
}

/**
 * Lays a box out: tries sizes from the box's own size down until the text fits.
 * Returns { start, attempts: [{ start, shared, queue, pen }], result } where each attempt
 * records the state it started from (so the last one can be replayed with drawing on).
 */
export function fitBox(job, shared, io) {
  const queue = [];
  const attempts = [];
  let start = job.startSize;
  io.margin = BASE_MARGIN;
  for (let guard = 0; guard < 100000; guard++) {
    attempts.push({ start, shared: { ...shared }, queue: queue.map((q) => ({ ...q })), pen: penState(io.pen) });
    if (attempts.length > 2) attempts.splice(0, attempts.length - 2);
    const r = runAttempt(job, start, shared, queue, io);
    if (r.done) return { start, attempt: attempts[attempts.length - 1], result: r };
    start -= 1;
  }
  throw new Error('text: layout did not finish');
}

/**
 * Paints a laid-out box: replays its last attempt with drawing on, onto the two working
 * canvases, and returns the painted part of the paragraph as its own canvas plus where it goes.
 * Returns { canvas|null, x, y, place, result, shared }.
 */
export function paintBox(job, fit, work, images, warn) {
  const { line, para } = work;
  const shared = { ...fit.attempt.shared };
  const queue = fit.attempt.queue.map((q) => ({ ...q }));
  let start = fit.start;
  const io = { draw: true, pen: line.ctx, line, para, images, margin: BASE_MARGIN, warn };
  resize(para.canvas, job.width + 2 * BASE_MARGIN, job.height + 2 * BASE_MARGIN);
  resize(line.canvas, job.width + 2 * BASE_MARGIN, job.startSize + 2 * BASE_MARGIN);
  io.fresh = true; // setting a canvas's size clears it
  setPenState(line.ctx, fit.attempt.pen);
  let result = null;
  for (let guard = 0; guard < 100000 && !result; guard++) {
    const r = runAttempt(job, start, shared, queue, io);
    if (r.done) result = r;
    else start -= 1;
  }
  if (!result) throw new Error('text: painting did not finish');
  let canvas = null;
  let ox = 0;
  let oy = 0;
  const b = io.paraBox;
  if (b) {
    const x0 = Math.max(0, Math.floor(b[0]) - 2);
    const y0 = Math.max(0, Math.floor(b[1]) - 2);
    const x1 = Math.min(para.canvas.width, Math.ceil(b[2]) + 2);
    const y1 = Math.min(para.canvas.height, Math.ceil(b[3]) + 2);
    if (x1 > x0 && y1 > y0) {
      // keep a clear 2 px border round the painted part so edge sampling sees transparency
      canvas = newCanvas(x1 - x0 + 4, y1 - y0 + 4);
      canvas.getContext('2d').drawImage(para.canvas, x0, y0, x1 - x0, y1 - y0, 2, 2, x1 - x0, y1 - y0);
      ox = x0 - 2;
      oy = y0 - 2;
    }
  }
  return { canvas, ox, oy, place: result.place, result, shared, start };
}

/**
 * Where placePainted puts a painted box on a w x h target with no transform: whole pixels with a
 * clear border, clamped to the target. { x, y, w, h } (w or h 0 when nothing lands on it), or
 * null when it can't be worked out (the caller then treats the whole target as painted).
 */
export function paintedBounds(painted, w, h) {
  const p = painted && painted.place;
  if (!painted || !painted.canvas || !p) return { x: 0, y: 0, w: 0, h: 0 };
  const x = p.dx + painted.ox;
  const y = p.dy + painted.oy;
  const cw = painted.canvas.width;
  const ch = painted.canvas.height;
  let xs = [x, x + cw];
  let ys = [y, y + ch];
  if (p.rotate) {
    const cos = Math.cos(p.angle);
    const sin = Math.sin(p.angle);
    const corners = [
      [x, y],
      [x + cw, y],
      [x, y + ch],
      [x + cw, y + ch],
    ].map(([u, v]) => [p.tx + u * cos - v * sin, p.ty + u * sin + v * cos]);
    xs = corners.map((c) => c[0]);
    ys = corners.map((c) => c[1]);
  }
  if (![...xs, ...ys].every(Number.isFinite)) return null;
  const x0 = Math.max(0, Math.floor(Math.min(...xs)) - EDGE);
  const y0 = Math.max(0, Math.floor(Math.min(...ys)) - EDGE);
  const x1 = Math.min(w, Math.ceil(Math.max(...xs)) + EDGE);
  const y1 = Math.min(h, Math.ceil(Math.max(...ys)) + EDGE);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 0, h: 0 };
}

/**
 * Adds rectangle r to a list of rectangles that don't overlap, merging it with any it overlaps
 * (so each pixel is in at most one of them: copying each once copies every pixel once).
 * A null list (unknown) stays null.
 */
export function addRect(rects, r) {
  if (!rects) return null;
  if (!r) return null;
  if (!r.w || !r.h) return rects;
  let cur = r;
  let list = rects;
  for (let merged = true; merged; ) {
    merged = false;
    const keep = [];
    for (const q of list) {
      if (q.x < cur.x + cur.w && cur.x < q.x + q.w && q.y < cur.y + cur.h && cur.y < q.y + q.h) {
        const x0 = Math.min(q.x, cur.x);
        const y0 = Math.min(q.y, cur.y);
        cur = { x: x0, y: y0, w: Math.max(q.x + q.w, cur.x + cur.w) - x0, h: Math.max(q.y + q.h, cur.y + cur.h) - y0 };
        merged = true;
      } else keep.push(q);
    }
    list = keep;
  }
  list.push(cur);
  return list;
}

/** Draws a painted box onto a target context. */
export function placePainted(target, painted) {
  const p = painted.place;
  if (!painted.canvas || !p) return;
  if (p.rotate) {
    target.save();
    target.translate(p.tx, p.ty);
    target.rotate(p.angle);
    target.drawImage(painted.canvas, p.dx + painted.ox, p.dy + painted.oy);
    target.restore();
  } else {
    target.drawImage(painted.canvas, p.dx + painted.ox, p.dy + painted.oy);
  }
}

export { whole };

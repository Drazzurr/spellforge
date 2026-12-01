import type { Ctx, FontFaceSpec, FontSet } from './env.ts';
import { fontString } from './env.ts';
import { drawSymbol, type SymbolDrawOptions } from './symbols.ts';

/**
 * Rich text for the rules box: words, inline mana symbols, italic/bold runs,
 * auto-italic reminder text, paragraphs, and flavour text under a divider.
 */

type Style = 'regular' | 'italic' | 'bold';
type Seg = { kind: 'run'; text: string; style: Style } | { kind: 'sym'; code: string };
/** A word is an unbreakable group of segments, e.g. "{T}:" or "{2}{W}". */
type Word = Seg[];
interface Paragraph {
  words: Word[];
  flavor: boolean;
}

export interface ParsedText {
  paragraphs: Paragraph[];
}

const SYMBOL_RE = /^[0-9XYZWUBRGCSETQP/]+$|^tap$|^untap$/i;

export function parseRichText(rules: string, flavor: string | undefined, cardName: string): ParsedText {
  const paragraphs: Paragraph[] = [];
  const named = rules.replace(/CARDNAME|~/g, cardName || 'this card');
  parseInto(named, false, paragraphs);
  if (flavor && flavor.trim()) parseInto(flavor, true, paragraphs);
  return { paragraphs };
}

function parseInto(src: string, flavor: boolean, out: Paragraph[]) {
  let italic = flavor ? 1 : 0;
  let bold = 0;
  let paren = 0;
  for (const line of src.replace(/\r/g, '').split('\n')) {
    const para: Paragraph = { words: [], flavor };
    let word: Word = [];
    let buf = '';
    const style = (): Style => {
      const it = italic > 0 || paren > 0;
      // Flavour text is italic; {i} inside flavour flips back to roman, like real cards.
      if (flavor) return italic % 2 === 1 && !bold ? 'italic' : bold ? 'bold' : 'regular';
      return bold ? 'bold' : it ? 'italic' : 'regular';
    };
    const flushRun = () => {
      if (buf) word.push({ kind: 'run', text: buf, style: style() });
      buf = '';
    };
    const flushWord = () => {
      flushRun();
      if (word.length) para.words.push(word);
      word = [];
    };
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '{') {
        const end = line.indexOf('}', i);
        if (end > i) {
          const code = line.slice(i + 1, end).trim();
          const lc = code.toLowerCase();
          if (lc === 'i' || lc === '/i' || lc === 'b' || lc === '/b' || lc === 'bold' || lc === '/bold') {
            flushRun();
            if (lc === 'i') italic++;
            else if (lc === '/i') italic = Math.max(flavor ? 0 : 0, italic - 1);
            else if (lc === 'b' || lc === 'bold') bold++;
            else bold = Math.max(0, bold - 1);
            i = end;
            continue;
          }
          if (SYMBOL_RE.test(code)) {
            flushRun();
            word.push({ kind: 'sym', code });
            i = end;
            continue;
          }
        }
      }
      if (ch === ' ' || ch === '\t') {
        flushWord();
        continue;
      }
      if (ch === '(' && !flavor) {
        flushRun();
        paren++;
        buf += ch;
        continue;
      }
      if (ch === ')' && !flavor && paren > 0) {
        buf += ch;
        flushRun();
        paren--;
        continue;
      }
      buf += ch;
    }
    flushWord();
    out.push(para);
  }
}

export interface RulesLayoutOptions {
  fonts: FontSet;
  box: { x: number; y: number; w: number; h: number };
  /** Starting (largest) font size in px. */
  size: number;
  /** If set, use exactly this size and skip auto-fit. */
  fixedSize?: number | null;
  align?: 'left' | 'center';
  symbols: Omit<SymbolDrawOptions, 'fonts' | 'shadow'>;
  ink?: string;
}

const SYM_EM = 0.78; // inline symbol diameter, in ems
const SYM_PAD = 0.05; // ems either side of an inline symbol
const LINE_H = 1.13;
const PARA_GAP = 0.32;
const FLAVOR_GAP = 0.62; // gap above and below the divider

function faceFor(fonts: FontSet, style: Style): FontFaceSpec {
  return style === 'italic' ? fonts.rulesItalic : style === 'bold' ? fonts.rulesBold : fonts.rules;
}

function segWidth(ctx: Ctx, seg: Seg, size: number, fonts: FontSet): number {
  if (seg.kind === 'sym') return size * (SYM_EM + SYM_PAD * 2);
  ctx.font = fontString(faceFor(fonts, seg.style), size);
  return ctx.measureText(seg.text).width;
}

interface Line { words: { word: Word; width: number }[]; width: number; flavor: boolean; paraStart: boolean; barBefore: boolean }

function layoutAt(ctx: Ctx, parsed: ParsedText, size: number, maxW: number, fonts: FontSet) {
  ctx.font = fontString(fonts.rules, size);
  const space = ctx.measureText(' ').width;
  const lines: Line[] = [];
  let sawFlavor = false;
  let first = true;
  for (const para of parsed.paragraphs) {
    const barBefore = para.flavor && !sawFlavor && !first;
    if (para.flavor) sawFlavor = true;
    let line: Line = { words: [], width: 0, flavor: para.flavor, paraStart: true, barBefore };
    for (const word of para.words) {
      const w = word.reduce((s, seg) => s + segWidth(ctx, seg, size, fonts), 0);
      const extra = line.words.length ? space : 0;
      if (line.words.length && line.width + extra + w > maxW) {
        lines.push(line);
        line = { words: [], width: 0, flavor: para.flavor, paraStart: false, barBefore: false };
      }
      line.width += (line.words.length ? space : 0) + w;
      line.words.push({ word, width: w });
    }
    lines.push(line);
    first = false;
  }
  let height = 0;
  lines.forEach((l, i) => {
    if (i > 0 && l.barBefore) height += size * FLAVOR_GAP * 2;
    else if (i > 0 && l.paraStart) height += size * PARA_GAP;
    height += size * LINE_H;
  });
  const widest = Math.max(0, ...lines.map((l) => l.width));
  return { lines, height, space, widest };
}

/** Fits and draws the rules + flavour text into the box. Returns the font size used. */
export function drawRulesText(ctx: Ctx, parsed: ParsedText, opts: RulesLayoutOptions): number {
  const { box, fonts } = opts;
  const padX = box.w * 0.012;
  const maxW = box.w - padX * 2;
  const maxH = box.h * 0.94;
  let size = opts.fixedSize ?? opts.size;
  let lay = layoutAt(ctx, parsed, size, maxW, fonts);
  if (!opts.fixedSize) {
    while ((lay.height > maxH || lay.widest > maxW) && size > opts.size * 0.35) {
      size *= 0.97;
      lay = layoutAt(ctx, parsed, size, maxW, fonts);
    }
  }
  const ink = opts.ink ?? '#111';
  // Vertically centre the block. Optical tweak: the first line's ascent is smaller than LINE_H.
  let y = box.y + (box.h - lay.height) / 2 + size * 0.86;
  ctx.save();
  ctx.fillStyle = ink;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  lay.lines.forEach((line, i) => {
    if (i > 0) {
      if (line.barBefore) {
        drawFlavorBar(ctx, box.x + box.w * 0.05, box.x + box.w * 0.95, y + size * (0.22 + FLAVOR_GAP));
        y += size * FLAVOR_GAP * 2;
      } else if (line.paraStart) y += size * PARA_GAP;
      y += size * LINE_H;
    }
    const align = opts.align ?? 'left';
    let x = align === 'center' ? box.x + (box.w - line.width) / 2 : box.x + padX;
    for (const { word } of line.words) {
      for (const seg of word) {
        if (seg.kind === 'sym') {
          const d = size * SYM_EM;
          drawSymbol(ctx, seg.code, x + size * SYM_PAD + d / 2, y - size * 0.31, d, {
            ...opts.symbols,
            fonts,
            shadow: false,
          });
          x += size * (SYM_EM + SYM_PAD * 2);
        } else {
          ctx.font = fontString(faceFor(fonts, seg.style), size);
          ctx.fillStyle = ink;
          ctx.fillText(seg.text, x, y);
          x += ctx.measureText(seg.text).width;
        }
      }
      x += lay.space;
    }
  });
  ctx.restore();
  return size;
}

function drawFlavorBar(ctx: Ctx, x0: number, x1: number, y: number) {
  const g = ctx.createLinearGradient(x0, 0, x1, 0);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(0.12, 'rgba(0,0,0,0.75)');
  g.addColorStop(0.88, 'rgba(0,0,0,0.75)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.save();
  ctx.fillStyle = g;
  ctx.fillRect(x0, y - 1.6, x1 - x0, 3.2);
  ctx.restore();
}

/**
 * Draws single-line text (title, type line, P/T), shrinking it to fit maxW.
 * align: 'left' | 'center' | 'right' relative to x / x+w.
 */
export function drawFittedLine(
  ctx: Ctx,
  text: string,
  face: FontFaceSpec,
  opts: { x: number; w: number; cy: number; size: number; align?: 'left' | 'center' | 'right'; color?: string; maxW?: number; capHeightRatio?: number },
): number {
  const maxW = opts.maxW ?? opts.w;
  let size = opts.size;
  ctx.font = fontString(face, size);
  let w = ctx.measureText(text).width;
  if (w > maxW && w > 0) {
    size = Math.max(size * 0.45, (size * maxW) / w);
    ctx.font = fontString(face, size);
    w = ctx.measureText(text).width;
  }
  ctx.save();
  ctx.fillStyle = opts.color ?? '#111';
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const x = opts.align === 'center' ? opts.x + (opts.w - w) / 2 : opts.align === 'right' ? opts.x + opts.w - w : opts.x;
  // Centre on cap height (about 0.68em for these faces).
  ctx.fillText(text, x, opts.cy + size * (opts.capHeightRatio ?? 0.34));
  ctx.restore();
  return w;
}

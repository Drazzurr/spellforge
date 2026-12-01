import type { Ctx, FontSet, ImageLike } from './env.ts';
import { fontString } from './env.ts';
import { normalizeSymbol } from './mana.ts';

/**
 * Original, procedurally drawn mana / tap symbols. Imported frame packs can
 * replace these with their own symbol images (see pack.ts).
 */

const FILL: Record<string, string> = {
  W: '#f8f4d6',
  U: '#a9d5ef',
  B: '#c8c0bc',
  R: '#f2a083',
  G: '#9dd1ad',
  generic: '#cfc7c2',
};
const INK = '#151312';

export interface SymbolDrawOptions {
  shadow?: boolean;
  fonts: FontSet;
  /** Pack-provided symbol images keyed by normalized code (e.g. "W/U"). */
  images?: Map<string, ImageLike>;
}

type Glyph = (ctx: Ctx) => void; // draws in a 100x100 box, centred at 50,50

function poly(ctx: Ctx, pts: [number, number][]) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

const glyphs: Record<string, Glyph> = {
  // Sun: disc with eight tapering rays.
  W(ctx) {
    ctx.beginPath();
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 - Math.PI / 2;
      const r = i % 2 === 0 ? 40 : 21;
      const x = 50 + Math.cos(a) * r;
      const y = 50 + Math.sin(a) * r;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.closePath();
    ctx.fill();
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath();
    ctx.arc(50, 50, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.beginPath();
    ctx.arc(50, 50, 9, 0, Math.PI * 2);
    ctx.fill();
  },
  // Water drop with an inner highlight cut out.
  U(ctx) {
    ctx.beginPath();
    ctx.moveTo(50, 10);
    ctx.bezierCurveTo(58, 30, 78, 46, 78, 64);
    ctx.bezierCurveTo(78, 80, 66, 90, 50, 90);
    ctx.bezierCurveTo(34, 90, 22, 80, 22, 64);
    ctx.bezierCurveTo(22, 46, 42, 30, 50, 10);
    ctx.closePath();
    ctx.moveTo(36, 62);
    ctx.bezierCurveTo(36, 74, 42, 80, 50, 82);
    ctx.bezierCurveTo(40, 76, 40, 68, 42, 58);
    ctx.closePath();
    ctx.fill('evenodd');
  },
  // Skull.
  B(ctx) {
    ctx.beginPath();
    ctx.moveTo(50, 13);
    ctx.bezierCurveTo(29, 13, 17, 28, 17, 46);
    ctx.bezierCurveTo(17, 58, 23, 66, 31, 70);
    ctx.lineTo(31, 86);
    ctx.lineTo(69, 86);
    ctx.lineTo(69, 70);
    ctx.bezierCurveTo(77, 66, 83, 58, 83, 46);
    ctx.bezierCurveTo(83, 28, 71, 13, 50, 13);
    ctx.closePath();
    ctx.moveTo(46, 48); ctx.ellipse(38, 48, 8, 9, 0, 0, Math.PI * 2);
    ctx.moveTo(70, 48); ctx.ellipse(62, 48, 8, 9, 0, 0, Math.PI * 2);
    ctx.moveTo(50, 58); ctx.lineTo(55, 67); ctx.lineTo(45, 67); ctx.closePath();
    for (const x of [40, 48.5, 57]) ctx.rect(x, 75, 3, 11);
    ctx.fill('evenodd');
  },
  // Fireball.
  R(ctx) {
    ctx.beginPath();
    ctx.moveTo(56, 8);
    ctx.bezierCurveTo(60, 24, 78, 34, 77, 58);
    ctx.bezierCurveTo(76, 76, 64, 90, 48, 90);
    ctx.bezierCurveTo(33, 90, 23, 78, 23, 62);
    ctx.bezierCurveTo(23, 50, 29, 42, 37, 34);
    ctx.bezierCurveTo(36, 44, 40, 52, 46, 54);
    ctx.bezierCurveTo(42, 40, 48, 22, 56, 8);
    ctx.closePath();
    ctx.moveTo(50, 60);
    ctx.bezierCurveTo(44, 66, 41, 72, 44, 79);
    ctx.bezierCurveTo(50, 84, 60, 80, 61, 71);
    ctx.bezierCurveTo(61, 66, 57, 63, 55, 57);
    ctx.bezierCurveTo(54, 62, 52, 63, 50, 60);
    ctx.closePath();
    ctx.fill('evenodd');
  },
  // Tree.
  G(ctx) {
    ctx.beginPath();
    ctx.arc(50, 32, 19, 0, Math.PI * 2);
    ctx.moveTo(51, 50); ctx.arc(34, 50, 17, 0, Math.PI * 2);
    ctx.moveTo(83, 50); ctx.arc(66, 50, 17, 0, Math.PI * 2);
    ctx.fill();
    poly(ctx, [[44, 52], [56, 52], [59, 80], [68, 88], [32, 88], [41, 80]]);
    ctx.fill();
  },
  // Colourless: faceted diamond.
  C(ctx) {
    ctx.beginPath();
    ctx.moveTo(50, 12); ctx.lineTo(80, 50); ctx.lineTo(50, 88); ctx.lineTo(20, 50); ctx.closePath();
    ctx.moveTo(50, 30); ctx.lineTo(64, 50); ctx.lineTo(50, 70); ctx.lineTo(36, 50); ctx.closePath();
    ctx.fill('evenodd');
  },
  // Tap: curved arrow.
  T(ctx) {
    ctx.lineWidth = 11;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.arc(46, 58, 24, Math.PI * 1.05, Math.PI * 0.08, false);
    ctx.strokeStyle = INK;
    ctx.stroke();
    poly(ctx, [[22, 20], [38, 44], [14, 50]]);
    ctx.fill();
    ctx.fillRect(16, 76, 22, 8);
  },
  // Energy: lightning bolt.
  E(ctx) {
    poly(ctx, [[60, 8], [26, 56], [47, 56], [38, 92], [74, 40], [53, 40], [64, 8]]);
    ctx.fill();
  },
  // Snow: six-armed flake.
  S(ctx) {
    ctx.strokeStyle = INK;
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const dx = Math.cos(a), dy = Math.sin(a);
      ctx.beginPath();
      ctx.moveTo(50, 50);
      ctx.lineTo(50 + dx * 36, 50 + dy * 36);
      const bx = 50 + dx * 24, by = 50 + dy * 24;
      for (const s of [-1, 1]) {
        const b = a + s * 0.7;
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + Math.cos(b) * 12, by + Math.sin(b) * 12);
      }
      ctx.stroke();
    }
  },
  // Phyrexian: circle with a vertical stroke.
  P(ctx) {
    ctx.strokeStyle = INK;
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.ellipse(50, 52, 20, 18, 0, 0, Math.PI * 2);
    ctx.moveTo(50, 14);
    ctx.lineTo(50, 90);
    ctx.stroke();
  },
};

function drawGlyph(ctx: Ctx, code: string, cx: number, cy: number, size: number, fonts: FontSet) {
  ctx.save();
  ctx.fillStyle = INK;
  const g = glyphs[code];
  if (g) {
    ctx.translate(cx - size / 2, cy - size / 2);
    ctx.scale(size / 100, size / 100);
    g(ctx);
  } else {
    // Numbers, X/Y/Z, and anything unknown: draw the characters.
    const text = code.length > 3 ? '?' : code;
    let fs = size * (text.length > 1 ? 0.78 : 0.92);
    ctx.font = fontString(fonts.title, fs);
    const w = ctx.measureText(text).width;
    if (w > size * 0.9) {
      fs *= (size * 0.9) / w;
      ctx.font = fontString(fonts.title, fs);
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(text, cx, cy + fs * 0.34);
  }
  ctx.restore();
}

function fillFor(code: string): string {
  return FILL[code] ?? FILL.generic;
}

/** Draws one symbol (e.g. "W", "2", "W/U", "G/P", "T") as a circle of diameter d centred at cx,cy. */
export function drawSymbol(ctx: Ctx, rawCode: string, cx: number, cy: number, d: number, opts: SymbolDrawOptions) {
  const code = normalizeSymbol(rawCode);
  const r = d / 2;
  ctx.save();
  if (opts.shadow) {
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.arc(cx - d * 0.045, cy + d * 0.07, r, 0, Math.PI * 2);
    ctx.fill();
  }
  const img = opts.images?.get(code);
  if (img) {
    ctx.drawImage(img as CanvasImageSource, cx - r, cy - r, d, d);
    ctx.restore();
    return;
  }

  const parts = code.split('/');
  if (code === 'Q') {
    // Untap: black disc, white glyph.
    ctx.fillStyle = INK;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
    ctx.save();
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = d * 0.1;
    ctx.beginPath(); ctx.arc(cx + d * 0.04, cy + d * 0.08, d * 0.24, Math.PI * 1.92, Math.PI * 0.95, false); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx + d * 0.28, cy - d * 0.3); ctx.lineTo(cx + d * 0.12, cy - d * 0.06); ctx.lineTo(cx + d * 0.36, cy); ctx.closePath(); ctx.fill();
    ctx.restore();
    ctx.restore();
    return;
  }

  if (parts.length === 2 && parts[1] !== 'P') {
    // Hybrid / two-brid: diagonal split, each half with a small glyph.
    const [a, b] = parts;
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.clip();
    ctx.fillStyle = fillFor(a);
    ctx.fillRect(cx - r, cy - r, d, d);
    ctx.fillStyle = fillFor(b);
    ctx.beginPath(); ctx.moveTo(cx + r, cy - r); ctx.lineTo(cx + r, cy + r); ctx.lineTo(cx - r, cy + r); ctx.closePath(); ctx.fill();
    ctx.restore();
    drawGlyph(ctx, a, cx - d * 0.2, cy - d * 0.2, d * 0.46, opts.fonts);
    drawGlyph(ctx, b, cx + d * 0.2, cy + d * 0.2, d * 0.46, opts.fonts);
  } else if (parts.length === 2 && parts[1] === 'P') {
    ctx.fillStyle = fillFor(parts[0]);
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
    drawGlyph(ctx, 'P', cx, cy, d * 0.8, opts.fonts);
  } else {
    ctx.fillStyle = fillFor(code);
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
    drawGlyph(ctx, code, cx, cy, d * 0.8, opts.fonts);
  }
  ctx.restore();
}

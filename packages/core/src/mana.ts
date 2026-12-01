import type { CardSpec, FrameColor } from './spec.ts';

export type ColorLetter = 'W' | 'U' | 'B' | 'R' | 'G';
export const WUBRG: ColorLetter[] = ['W', 'U', 'B', 'R', 'G'];

/** Splits "{2}{W/U}{G}" into ["2","W/U","G"]. Unknown text outside braces is ignored. */
export function parseManaCost(cost: string): string[] {
  const out: string[] = [];
  const re = /\{([^}]+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cost))) out.push(normalizeSymbol(m[1]));
  // Allow lazy input like "2WU" with no braces.
  if (!out.length && /^[0-9XYZWUBRGC]+$/i.test(cost.trim())) {
    const s = cost.trim().toUpperCase();
    const num = s.match(/^\d+/);
    if (num) out.push(num[0]);
    for (const ch of s.slice(num ? num[0].length : 0)) out.push(ch);
  }
  return out;
}

export function normalizeSymbol(raw: string): string {
  const s = raw.trim().toUpperCase().replace(/\s+/g, '');
  if (s === 'TAP') return 'T';
  if (s === 'UNTAP') return 'Q';
  return s;
}

export function symbolColors(sym: string): ColorLetter[] {
  return WUBRG.filter((c) => sym.split('/').includes(c));
}

export function colorsOfCost(cost: string): ColorLetter[] {
  const set = new Set<ColorLetter>();
  for (const s of parseManaCost(cost)) for (const c of symbolColors(s)) set.add(c);
  return WUBRG.filter((c) => set.has(c));
}

export interface ResolvedFrame {
  primary: Exclude<FrameColor, 'auto'>;
  secondary: Exclude<FrameColor, 'auto'> | null;
  legendary: boolean;
  /** Colour used for the PT box / crown on gold-hybrid style cards. */
  ptColor: Exclude<FrameColor, 'auto'>;
}

/** Works out which frame colours to draw from the spec (auto-detection lives here). */
export function resolveFrame(card: CardSpec): ResolvedFrame {
  const type = card.typeLine.toLowerCase();
  const legendary = card.frame.legendary === 'auto' ? /^\s*legendary\b/.test(type) : card.frame.legendary;
  if (card.frame.color !== 'auto') {
    const p = card.frame.color;
    const s = card.frame.secondaryColor ?? null;
    return { primary: p, secondary: s, legendary, ptColor: s ? 'M' : p };
  }
  const colors = colorsOfCost(card.manaCost);
  const syms = parseManaCost(card.manaCost);
  if (colors.length === 1) return { primary: colors[0], secondary: null, legendary, ptColor: colors[0] };
  if (colors.length === 2) {
    // Pure hybrid costs (every coloured symbol is a two-colour hybrid) get a split frame.
    const coloured = syms.filter((s) => symbolColors(s).length > 0);
    const allHybrid = coloured.length > 0 && coloured.every((s) => symbolColors(s).length === 2);
    if (allHybrid) return { primary: colors[0], secondary: colors[1], legendary, ptColor: 'M' };
    return { primary: 'M', secondary: null, legendary, ptColor: 'M' };
  }
  if (colors.length > 2) return { primary: 'M', secondary: null, legendary, ptColor: 'M' };
  if (/\bvehicle\b/.test(type)) return { primary: 'V', secondary: null, legendary, ptColor: 'V' };
  if (/\bland\b/.test(type)) return { primary: 'L', secondary: null, legendary, ptColor: 'L' };
  if (/\bartifact\b/.test(type)) return { primary: 'A', secondary: null, legendary, ptColor: 'A' };
  return { primary: 'C', secondary: null, legendary, ptColor: 'C' };
}

/** All symbol codes the renderer understands, for UI palettes and AI docs. */
export const KNOWN_SYMBOLS = [
  'W', 'U', 'B', 'R', 'G', 'C', 'X', 'Y', 'Z', 'S', 'E', 'T', 'Q',
  ...Array.from({ length: 21 }, (_, i) => String(i)),
  'W/U', 'W/B', 'U/B', 'U/R', 'B/R', 'B/G', 'R/G', 'R/W', 'G/W', 'G/U',
  '2/W', '2/U', '2/B', '2/R', '2/G',
  'W/P', 'U/P', 'B/P', 'R/P', 'G/P',
];

/**
 * The card spec: a plain JSON description of one card.
 * Everything (web app, CLI, MCP server) renders from this one format.
 */

export type Rarity = 'common' | 'uncommon' | 'rare' | 'mythic' | 'special';

/** Frame colour identity. 'auto' derives it from mana cost and type line. */
export type FrameColor =
  | 'auto'
  | 'W' | 'U' | 'B' | 'R' | 'G'
  | 'M' // multicolour / gold
  | 'A' // artifact
  | 'L' // land
  | 'C' // colourless (devoid-ish grey)
  | 'V'; // vehicle

export type BorderColor = 'black' | 'white' | 'silver' | 'gold';

export interface ArtSpec {
  /** data: URL, http(s) URL, or (CLI only) a file path. */
  src: string;
  /** Pan offset as a fraction of the art box size (0 = centered). */
  x?: number;
  y?: number;
  /** Zoom multiplier on top of "cover" fit. 1 = fills the art box. */
  zoom?: number;
}

export interface FrameSpec {
  /** 'modern' = built-in original frame. 'pack:<id>' = an imported frame pack. */
  style: string;
  color: FrameColor;
  /**
   * Optional second colour. With two colours the frame is split left/right
   * like a hybrid or two-colour gold card.
   */
  secondaryColor?: Exclude<FrameColor, 'auto'> | null;
  /** 'auto' adds a crown when the type line starts with "Legendary". */
  legendary: boolean | 'auto';
  border: BorderColor;
}

export interface CardSpec {
  /** Schema version, for future migrations. */
  v: 1;
  id?: string;
  name: string;
  /** Mana cost in brace notation: "{2}{W}{U}", "{X}{R}{R}", "{W/U}", "{G/P}". */
  manaCost: string;
  typeLine: string;
  /**
   * Rules text. Newlines separate paragraphs. Inline codes:
   *   {T} {Q} {W} {2} {W/U} {G/P} ... mana and tap symbols
   *   {i}...{/i} italic, {b}...{/b} bold
   *   ~ or CARDNAME is replaced with the card name
   *   Text in (parentheses) is italicised automatically as reminder text.
   */
  rules: string;
  /** Italic flavour text under a divider bar. */
  flavor?: string;
  power?: string;
  toughness?: string;
  /** Planeswalker-style loyalty in the PT corner (MVP: drawn in a shield). */
  loyalty?: string;
  rarity: Rarity;
  artist?: string;
  setCode?: string;
  collectorNumber?: string;
  language?: string;
  /** Small text at the bottom right, e.g. "Not for sale". */
  footer?: string;
  frame: FrameSpec;
  art?: ArtSpec | null;
  /** Custom set symbol image. When absent a rarity-coloured emblem is drawn. */
  setSymbol?: { src: string } | null;
  /** Override auto-fit rules font size, in px at 2100px card height. */
  rulesFontSize?: number | null;
  /** Rules-text alignment: centre is nice for short vanilla text. */
  rulesAlign?: 'left' | 'center';
}

export const DEFAULT_CARD: CardSpec = {
  v: 1,
  name: 'Untitled Card',
  manaCost: '{1}{W}',
  typeLine: 'Creature — Human Soldier',
  rules: 'Vigilance',
  flavor: '',
  power: '2',
  toughness: '2',
  rarity: 'common',
  artist: '',
  setCode: 'CUS',
  collectorNumber: '001',
  language: 'EN',
  footer: '',
  frame: { style: 'modern', color: 'auto', secondaryColor: null, legendary: 'auto', border: 'black' },
  art: null,
  setSymbol: null,
  rulesFontSize: null,
  rulesAlign: 'left',
};

const RARITIES: Rarity[] = ['common', 'uncommon', 'rare', 'mythic', 'special'];
const COLORS: FrameColor[] = ['auto', 'W', 'U', 'B', 'R', 'G', 'M', 'A', 'L', 'C', 'V'];
const BORDERS: BorderColor[] = ['black', 'white', 'silver', 'gold'];

export interface ValidationResult {
  card: CardSpec;
  warnings: string[];
}

const str = (v: unknown, fallback = ''): string =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : fallback;

/**
 * Accepts loose input (e.g. JSON written by hand or by an AI) and returns a
 * complete, safe CardSpec plus warnings for anything that was fixed up.
 * Common aliases are accepted: mana_cost, type, text, oracle_text, pt "2/3".
 */
export function normalizeCard(input: unknown): ValidationResult {
  const warnings: string[] = [];
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, any>;
  if (!input || typeof input !== 'object') warnings.push('Input was not an object; using defaults.');

  const frameIn = (o.frame && typeof o.frame === 'object' ? o.frame : {}) as Record<string, any>;
  let color = str(frameIn.color ?? o.color, 'auto') as FrameColor;
  if (!COLORS.includes(color)) {
    warnings.push(`Unknown frame color "${color}", using auto.`);
    color = 'auto';
  }
  let secondary = frameIn.secondaryColor ?? null;
  if (secondary != null && (!COLORS.includes(secondary) || secondary === 'auto')) {
    warnings.push(`Unknown secondaryColor "${secondary}", ignoring.`);
    secondary = null;
  }
  let border = str(frameIn.border, 'black') as BorderColor;
  if (!BORDERS.includes(border)) border = 'black';

  let rarity = str(o.rarity, 'common').toLowerCase() as Rarity;
  if (rarity === ('mythic rare' as Rarity)) rarity = 'mythic';
  if (!RARITIES.includes(rarity)) {
    warnings.push(`Unknown rarity "${o.rarity}", using common.`);
    rarity = 'common';
  }

  let power = str(o.power, '');
  let toughness = str(o.toughness, '');
  if (!power && !toughness && typeof o.pt === 'string' && o.pt.includes('/')) {
    [power, toughness] = o.pt.split('/').map((s: string) => s.trim());
  }

  const art = o.art && typeof o.art === 'object' && typeof o.art.src === 'string'
    ? { src: o.art.src, x: num(o.art.x, 0), y: num(o.art.y, 0), zoom: Math.max(0.1, num(o.art.zoom, 1)) }
    : typeof o.art === 'string' && o.art ? { src: o.art, x: 0, y: 0, zoom: 1 } : null;

  const legendaryIn = frameIn.legendary;
  const card: CardSpec = {
    v: 1,
    id: typeof o.id === 'string' ? o.id : undefined,
    name: str(o.name, DEFAULT_CARD.name),
    manaCost: str(o.manaCost ?? o.mana_cost ?? o.cost, ''),
    typeLine: str(o.typeLine ?? o.type_line ?? o.type, ''),
    rules: str(o.rules ?? o.oracle_text ?? o.text, ''),
    flavor: str(o.flavor ?? o.flavor_text, ''),
    power,
    toughness,
    loyalty: str(o.loyalty, ''),
    rarity,
    artist: str(o.artist, ''),
    setCode: str(o.setCode ?? o.set, 'CUS').toUpperCase().slice(0, 5),
    collectorNumber: str(o.collectorNumber ?? o.collector_number, ''),
    language: str(o.language ?? o.lang, 'EN').toUpperCase().slice(0, 3),
    footer: str(o.footer, ''),
    frame: {
      style: str(frameIn.style, 'modern') || 'modern',
      color,
      secondaryColor: secondary,
      legendary: legendaryIn === true || legendaryIn === false ? legendaryIn : 'auto',
      border,
    },
    art,
    setSymbol: o.setSymbol && typeof o.setSymbol.src === 'string' ? { src: o.setSymbol.src } : null,
    rulesFontSize: typeof o.rulesFontSize === 'number' && o.rulesFontSize > 10 ? o.rulesFontSize : null,
    rulesAlign: o.rulesAlign === 'center' ? 'center' : 'left',
  };
  if (!card.typeLine) warnings.push('typeLine is empty.');
  return { card, warnings };
}

function num(v: unknown, d: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
}

/** JSON Schema of the card spec, handed to AI tools (MCP) so they can author cards. */
export const CARD_JSON_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'Spellforge card',
  type: 'object',
  required: ['name', 'typeLine'],
  properties: {
    name: { type: 'string' },
    manaCost: { type: 'string', description: 'Brace notation, e.g. "{2}{W}{U}", "{X}{R}", "{W/U}", "{G/P}", "{C}".' },
    typeLine: { type: 'string', description: 'e.g. "Legendary Creature — Elf Druid". Use an em dash (—).' },
    rules: {
      type: 'string',
      description:
        'Rules text. Newline = new paragraph. Symbols: {T} {Q} {E} {S} {X} {0}-{20} {W}{U}{B}{R}{G}{C} hybrid {W/U} {2/W} phyrexian {W/P}. ' +
        '{i}..{/i} italic, {b}..{/b} bold. "~" becomes the card name. (Parenthesised text) is auto-italic reminder text.',
    },
    flavor: { type: 'string', description: 'Flavour text, drawn in italics under a divider.' },
    power: { type: 'string' },
    toughness: { type: 'string' },
    loyalty: { type: 'string' },
    rarity: { enum: RARITIES },
    artist: { type: 'string' },
    setCode: { type: 'string', maxLength: 5 },
    collectorNumber: { type: 'string' },
    footer: { type: 'string' },
    frame: {
      type: 'object',
      properties: {
        style: { type: 'string', description: '"modern" (built in) or "pack:<id>" for an imported frame pack.' },
        color: { enum: COLORS, description: 'auto, W U B R G, M (gold), A (artifact), L (land), C (colourless), V (vehicle).' },
        secondaryColor: { enum: [...COLORS.filter((c) => c !== 'auto'), null], description: 'Second colour for a split hybrid frame.' },
        legendary: { oneOf: [{ type: 'boolean' }, { const: 'auto' }] },
        border: { enum: BORDERS },
      },
    },
    art: {
      type: 'object',
      properties: {
        src: { type: 'string', description: 'Image path, URL or data URL.' },
        x: { type: 'number' },
        y: { type: 'number' },
        zoom: { type: 'number' },
      },
      required: ['src'],
    },
    rulesFontSize: { type: 'number', description: 'Optional fixed rules text size (px at 2100px card height).' },
    rulesAlign: { enum: ['left', 'center'] },
  },
} as const;

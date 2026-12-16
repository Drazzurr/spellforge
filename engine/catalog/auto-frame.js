/**
 * Spellforge auto-frame: builds a card's frame layers from its colours and type line, for the
 * 21 frame styles of Card Conjurer's "Automatically update frame" menu, with the same layers,
 * order, masks and bounds.
 *
 * Styles are stored per card in `card.sfAutoFrame` with Card Conjurer's own option values
 * ('M15Regular-1', 'Borderless', 'M15BoxTopper', 'FullArtNew', ...; 'false' = off).
 */

// ---------------------------------------------------------------------------- frame names
const COLOR_NAMES = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', M: 'Multicolored', A: 'Artifact', L: 'Land', C: 'Colorless', V: 'Vehicle' };
const BASIC_NAMES = { ...COLOR_NAMES };
for (const c of 'WUBRGM') BASIC_NAMES[`${c}L`] = `${COLOR_NAMES[c]} Land`;
const ENCHANTMENT_NAMES = { ...BASIC_NAMES };
for (const c of 'WUBRGMA') ENCHANTMENT_NAMES[`${c}E`] = `${COLOR_NAMES[c]} Enchantment`;

const RIGHT_HALF = () => ({ src: '/img/frames/maskRightHalf.png', name: 'Right Half' });

// Bounds shared by most families (fractions of the card).
const B = {
  cover: () => ({ height: 0.0177, width: 0.9214, x: 0.0394, y: 0.0277 }),
  crown: () => ({ height: 0.1667, width: 0.9454, x: 0.0274, y: 0.0191 }),
  floatingCrown: () => ({ height: 0.1024, width: 0.9387, x: 0.0307, y: 0.0191 }),
  innerCrown: () => ({ height: 0.0239, width: 0.672, x: 0.164, y: 0.0239 }),
  pt: () => ({ height: 0.0733, width: 0.188, x: 0.7573, y: 0.8848 }),
  ptXY: () => ({ x: 0.7573, y: 0.8848, width: 0.188, height: 0.0733 }),
  stamp: () => ({ height: 0.0486, width: 0.1494, x: 0.4254, y: 0.9005 }),
};

const lc = (s) => String(s).toLowerCase();
const hasLand = (l) => l.includes('L') && l.length > 1;
/** First letter of a two-letter land code (or any code, where `cond` holds). */
const landToColor = (l, cond = true) => (cond && hasLand(l) ? l[0] : l);

/**
 * Frame families. Each has:
 *  names: letter -> colour name used in layer names
 *  base: folder all paths are relative to
 *  bounds: { cover, crown, innerCrown, pt, stamp, plainStamp }
 *  file(letter, part, style, extra): image path for a part ('' part = the frame itself)
 *  mask(part, extra): mask image path, or null when the family has no such mask
 *  adapt(letter, part, style): { letter, style?, nameKey? } adjustments before building
 */
const FAMILIES = {
  M15: {
    names: BASIC_NAMES,
    base: '/img/frames/m15/',
    bounds: { cover: B.cover(), crown: B.crown(), innerCrown: B.innerCrown(), pt: B.pt() },
    file(L, part, style) {
      if (part === 'Crown') return `crowns/m15Crown${L}.png`;
      if (part === 'Inner Crown') return `innerCrowns/m15InnerCrown${L}${style}.png`;
      if (part === 'PT') return `regular/m15PT${L}.png`;
      let name = `m15Frame${L}`;
      if (style === 'snow') name = lc(L);
      else if (hasLand(L)) name = `l${lc(L[0])}`;
      return `${lc(style)}/${name}${style === 'Nyx' ? 'Nyx' : ''}.png`;
    },
    mask: (part) => `regular/m15Mask${part}.png`,
    adapt(L, part, style) {
      if ((part === 'Crown' || part === 'Inner Crown') && hasLand(L)) return { letter: L[0] };
      if (L === 'L' && style === 'Nyx') return { letter: L, style: 'regular' };
      return { letter: L };
    },
  },
  M15New: {
    names: ENCHANTMENT_NAMES,
    base: '/img/frames/m15/',
    bounds: {
      cover: { x: 0, y: 0, width: 1, height: 137 / 2814 },
      crown: { x: 44 / 2010, y: 53 / 2814, width: 1922 / 2010, height: 493 / 2814 },
      innerCrown: { x: 329 / 2010, y: 70 / 2814, width: 1353 / 2010, height: 64 / 2814 },
      pt: B.pt(),
      stamp: { x: 857 / 2015, y: 2534 / 2814, width: 299 / 2015, height: 137 / 2814 },
    },
    file(L, part, style) {
      const l = lc(L);
      if (part === 'Crown') return `${style === 'ub' ? 'ub/' : ''}crowns/new/${l}.png`;
      if (part === 'Inner Crown') return `innerCrowns/new/${lc(style)}/${l}.png`;
      if (part === 'Stamp' && style === 'ub') return `new/ub/stamp/${l}.png`;
      if (part === 'PT') return style === 'ub' ? `ub/pt/${l}.png` : `regular/m15PT${L}.png`;
      return `new/${style !== 'regular' ? `${lc(style)}/` : ''}${l}.png`;
    },
    mask: (part) => `new/${lc(part)}.png`,
    adapt(L0, part, style0) {
      let L = L0;
      let style = style0;
      if (style === 'ubnyx') {
        L += 'E';
        style = part === 'Inner Crown' ? 'nyx' : 'ub';
      }
      // This family's two-letter codes are written land/enchantment first ("LW" = white land).
      if (L.length === 2) L = L[1] + L[0];
      const flips = part === 'Crown' || part === 'PT' || (typeof part === 'string' && part.includes('Stamp'));
      if (flips && (L.includes('L') || L.includes('E')) && L.length > 1) L = L[1];
      return { letter: L, style, nameKey: L.split('').reverse().join('') };
    },
  },
  M15Eighth: {
    names: BASIC_NAMES,
    base: '/img/frames/',
    bounds: { cover: B.cover(), crown: B.crown(), innerCrown: B.innerCrown(), pt: { x: 0.7573, y: 1901 / 2100, width: 0.188, height: 0.0733 } },
    file(L, part, style) {
      if (part === 'Crown') return `m15/crowns/m15Crown${L}.png`;
      if (part === 'Inner Crown') return `m15/innerCrowns/m15InnerCrown${L}${style}.png`;
      if (part === 'PT') return `m15/regular/m15PT${L}.png`;
      return `custom/m15-eighth/${lc(style)}/${lc(L)}.png`;
    },
    mask: (part) => (lc(part) === 'border' || lc(part) === 'frame' ? `custom/m15-eighth/regular/${part}.png` : `m15/regular/m15Mask${part}.png`),
    adapt(L, part, style) {
      return FAMILIES.M15.adapt(L, part, style);
    },
  },
  M15EighthUB: {
    names: ENCHANTMENT_NAMES,
    base: '/img/frames/',
    bounds: {
      cover: B.cover(),
      crown: B.crown(),
      innerCrown: B.innerCrown(),
      pt: { height: 0.0733, width: 0.188, x: 0.7573, y: 1901 / 2100 },
      stamp: { x: 0.4254, y: 0.9005, width: 0.1494, height: 0.0486 },
    },
    file(L, part, style) {
      if (part === 'Crown') return `m15/ub/crowns/m15Crown${L}.png`;
      if (part === 'Inner Crown') return `m15/innerCrowns/m15InnerCrown${L}${style}UB.png`;
      if (part === 'PT') return `m15/ub/pt/${L}.png`;
      if (part === 'Stamp') return `custom/m15-eighth/ub/stamp/${L.length > 1 ? 'm' : lc(L)}.png`;
      return `custom/m15-eighth/ub/${lc(L)}.png`;
    },
    mask: (part) => FAMILIES.M15Eighth.mask(part),
    adapt(L0, part, style) {
      const L = style === 'Nyx' ? `${L0}E` : L0;
      return { letter: (L.includes('L') || L.includes('E')) && L.length > 1 ? L[0] : L };
    },
  },
  Borderless: {
    names: BASIC_NAMES,
    base: '/img/frames/',
    bounds: { cover: B.cover(), crown: B.floatingCrown(), pt: { height: 140 / 2100, width: 274 / 1500, x: 1146 / 1500, y: 1861 / 2100 }, stamp: B.stamp() },
    file(L, part, style, ub) {
      if (part === 'Crown') return ub ? `m15/ub/crowns/floating/${lc(L)}.png` : `m15/crowns/m15Crown${L}Floating.png`;
      if (part === 'PT') return `m15/borderless/pt/${lc(L)}.png`;
      if (part === 'Stamp' && ub) return `m15/ub/regular/stamp/${lc(L)}.png`;
      return `m15/borderless/m15GenericShowcaseFrame${L}.png`;
    },
    mask: (part) => `m15/regular/m15Mask${part}.png`,
    adapt: (L) => ({ letter: landToColor(L) }),
  },
  Eighth: {
    names: BASIC_NAMES,
    base: '/img/frames/8th/',
    bounds: { pt: { x: 1461 / 2010, y: 2481 / 2814, width: 414 / 2010, height: 218 / 2814 } },
    file(L, part, style) {
      if (part === 'PT') return `pt/${lc(L)}.png`;
      if (style === 'Nyx') return `nyx/${lc(L)}.png`;
      return `${lc(L)}.png`;
    },
    mask: (part) => `${lc(part)}.png`,
    adapt: (L, part, style) => ({ letter: landToColor(L, part === 'PT' || style === 'Nyx') }),
  },
  ExtendedArt: {
    names: BASIC_NAMES,
    base: '/img/frames/',
    bounds: { cover: B.cover(), crown: B.floatingCrown(), innerCrown: B.innerCrown(), pt: B.pt() },
    file(L, part, style, short) {
      if (part === 'Crown') return `m15/crowns/m15Crown${L}Floating.png`;
      if (part === 'Inner Crown') return `m15/innerCrowns/m15InnerCrown${L}${style}.png`;
      if (part === 'PT') return `m15/regular/m15PT${L}.png`;
      if (style !== 'regular') return `extended/${short ? 'shorter' : 'regular'}/${lc(style)}/${lc(L)}.png`;
      return short ? `m15/boxTopper/short/${lc(L)}.png` : `m15/boxTopper/m15BoxTopperFrame${L}.png`;
    },
    mask(part, short) {
      if (part === 'Title Cutout') return short ? 'extended/shorter/titleCutout.png' : 'm15/boxTopper/m15BoxTopperTitleCutout.png';
      if (short && ['Frame', 'Rules', 'Type', 'Pinline'].includes(part)) {
        return `m15/boxTopper/short/${lc(part).replace('rules', 'text')}${part === 'Type' ? '.png' : '.svg'}`;
      }
      return `m15/regular/m15Mask${part}.png`;
    },
    adapt: (L) => ({ letter: landToColor(L) }),
  },
  UB: {
    names: ENCHANTMENT_NAMES,
    base: '/img/frames/m15/',
    bounds: { cover: B.cover(), crown: B.crown(), innerCrown: B.innerCrown(), pt: B.pt(), stamp: B.stamp() },
    file(L, part, style) {
      if (part === 'Crown') return `ub/crowns/m15Crown${L}.png`;
      if (part === 'Inner Crown') return `innerCrowns/m15InnerCrown${L}${style}UB.png`;
      if (part === 'Stamp') return `ub/regular/stamp/${lc(L)}.png`;
      if (part === 'PT') return `ub/pt/${lc(L === 'L' ? 'C' : L)}.png`;
      return `ub/regular/${lc(L)}.png`;
    },
    mask: (part) => `regular/m15Mask${part}.png`,
    adapt(L0, part, style) {
      let L = L0 === 'C' ? 'L' : L0;
      if (style === 'Nyx') L += 'E';
      return { letter: (L.includes('L') || L.includes('E')) && L.length > 1 ? L[0] : L };
    },
  },
  Circuit: {
    names: BASIC_NAMES,
    base: '/img/frames/',
    bounds: { cover: B.cover(), crown: B.crown(), pt: B.pt() },
    file(L, part) {
      if (part === 'Crown') return `m15/ub/crowns/m15Crown${L}.png`;
      if (part === 'PT') return `m15/ub/pt/${lc(L)}.png`;
      return `custom/circuit/${lc(L)}.png`;
    },
    mask: (part) => `m15/regular/m15Mask${part}.png`,
    adapt: (L) => ({ letter: landToColor(L) }),
  },
  Etched: {
    names: BASIC_NAMES,
    base: '/img/frames/etched/',
    bounds: { cover: B.cover(), crown: { x: 0.0307, y: 0.0191, width: 0.9387, height: 0.092 }, pt: B.pt(), stamp: { x: 0.42, y: 0.9062, width: 0.16, height: 0.0453 } },
    file(L, part) {
      if (part === 'Crown') return `regular/crowns/${L}.png`;
      if (part === 'PT') return `regular/pt/${L}.png`;
      if (part === 'Stamp') return `regular/holo/${L}.png`;
      return `regular/${lc(L)}.png`;
    },
    mask: (part) => (part === 'Pinline' ? null : `regular/${lc(part)}.svg`),
    adapt: (L) => ({ letter: landToColor(L) }),
  },
  Phyrexian: {
    names: BASIC_NAMES,
    base: '/img/frames/m15/praetors/',
    bounds: { cover: B.cover(), crown: { x: 0, y: 0, width: 1, height: 0.0476 }, pt: { x: 0.746, y: 0.8858, width: 0.212, height: 0.0772 } },
    file(L, part) {
      if (part === 'Crown') return `${lc(L)}Crown.png`;
      if (part === 'PT') return `${lc(L)}pt.png`;
      return `${lc(L)}.png`;
    },
    mask(part) {
      if (part === 'Pinline') return 'pinline.png';
      if (part === 'Rules') return 'text.svg';
      if (part === 'Frame') return 'frame.svg';
      if (part === 'Border') return 'border.png';
      if (part === 'Title' || part === 'Type') return `../regular/m15Mask${part}.png`;
      return `${lc(part)}.svg`;
    },
    adapt: (L) => ({ letter: landToColor(L) }),
  },
  Seventh: {
    names: BASIC_NAMES,
    base: '/img/frames/seventh/',
    bounds: {},
    file: (L) => `regular/${lc(L)}.png`,
    mask: (part) => (part === 'Textbox Pinline' ? 'regular/trim.svg' : `regular/${lc(part)}.svg`),
    adapt: (L) => ({ letter: L === 'V' ? 'A' : L === 'ML' ? 'L' : L }),
  },
  JapanShowcase: {
    names: { ...BASIC_NAMES, bAlt: 'Black (Alt)' },
    base: '/img/frames/m15/japanShowcase/',
    bounds: { cover: B.cover(), crown: B.crown(), pt: { x: 0.7771, y: 0.8876, width: 0.172, height: 0.0593 }, stamp: { x: 877 / 2010, y: 2537 / 2814, width: 0.1264, height: 0.0452 } },
    file(L, part) {
      const c = L === 'bAlt' ? 'bAlt' : lc(L);
      if (part === 'PT') return `pt/${c}.png`;
      if (part === 'Stamp') return `stamp/${c}.png`;
      if (L === 'L') return 'Land.png';
      return `${c}.png`;
    },
    mask(part) {
      const known = {
        Pinline: 'mask/MaskPinline.png',
        Title: 'mask/MaskTitle.png',
        Type: 'mask/MaskType.png',
        Rules: 'mask/MaskBottom.png',
        'Border Pinline': 'mask/MaskBottomPinline.png',
        Border: 'mask/MaskBottom.png',
        Frame: 'border.png',
        'PT Box Pinline': 'mask/MaskPtBoxPinline.png',
      };
      return known[part] || `mask/Mask${part}.png`;
    },
    adapt: (L, part) => ({ letter: hasLand(L) && part ? L[0] : L === 'V' ? 'A' : L }),
  },
  Vault: {
    names: BASIC_NAMES,
    base: '/img/frames/vault/',
    bounds: {
      crown: { x: -88 / 2010, y: -80 / 2814, width: 2187 / 2010, height: 2975 / 2814 },
      cover: B.cover(),
      pt: { x: 0, y: 0, width: 1, height: 1 },
      stamp: { x: 835 / 2010, y: 2507 / 2814, width: 341 / 2010, height: 151 / 2814 },
      plainStamp: { x: 917 / 2010, y: 2563 / 2814, width: 0.0894, height: 0.032 },
    },
    file(L, part) {
      const c = lc(L);
      if (part === 'Crown') return `crown/${c}.png`;
      if (part === 'PT') return `pt/${c}.png`;
      if (part === 'Stamp') return `stamp/${c}.png`;
      if (part === 'Plain Stamp') return '../m15/holoStamps/stamp.png';
      return `${c}.png`;
    },
    mask(part) {
      const known = {
        Pinline: 'masks/maskPinlines.png',
        Title: 'masks/maskTitle.png',
        Type: 'masks/maskType.png',
        Rules: 'masks/maskRules.png',
        'Text Boxes': 'masks/maskTextBoxes.png',
        Frame: 'masks/maskFrame.png',
        Borderless: 'masks/maskBorderless.png',
        'Bottom Frame': 'masks/maskBottomFrame.png',
        'Bottom Frame No Border': 'masks/maskBottomFrameNoBorder.png',
        'No Border': 'masks/maskNoBorder.png',
        Border: 'masks/maskBorder.png',
      };
      return known[part] || `masks/mask${part}.png`;
    },
    adapt: (L, part) => ({ letter: hasLand(L) && part ? L[0] : L === 'V' ? 'A' : L }),
  },
  Adventure: {
    names: BASIC_NAMES,
    base: '/img/frames/adventure/',
    bounds: { cover: B.cover(), crown: B.crown(), innerCrown: B.innerCrown(), pt: B.ptXY() },
    file(L, part, style) {
      if (part === 'Crown') return `../m15/crowns/m15Crown${L}.png`;
      if (part === 'Inner Crown') return `../m15/innerCrowns/m15InnerCrown${L}${style}.png`;
      if (part === 'PT') return `../m15/regular/m15PT${L}.png`;
      if (style === 'Nyx' && L !== 'L') return `nyx/${lc(L)}.png`;
      return `regular/${lc(L)}.png`;
    },
    mask(part) {
      const known = {
        Pinline: 'regular/pinline.svg',
        Title: '../m15/regular/m15MaskTitle.png',
        Type: '../m15/regular/m15MaskType.png',
        Rules: 'regular/book.svg',
        'Rules (Left)': 'regular/bookLeft.png',
        'Rules (Left, Multicolor)': 'regular/bookLeftMulticolor.png',
        'Rules (Right)': 'regular/bookRight.png',
        'Rules (Right, Multicolor)': 'regular/bookRightMulticolor.png',
        Frame: 'regular/maskFrame.png',
        Border: '../m15/regular/m15MaskBorder.png',
      };
      return known[part] || null;
    },
    adapt: (L, part) => ({ letter: hasLand(L) && part ? L[0] : L === 'V' ? 'A' : L }),
  },
  Omen: {
    names: BASIC_NAMES,
    base: '/img/frames/omen/',
    bounds: { cover: B.cover(), crown: B.crown(), pt: B.ptXY() },
    file(L, part, style) {
      if (part === 'Crown') return `../m15/crowns/m15Crown${L}.png`;
      if (part === 'PT') return `../m15/regular/m15PT${L}.png`;
      // (This family checks a lower-case "nyx" style, which the builder never passes.)
      return style === 'nyx' ? `nyx/${lc(L)}.png` : `regular/${lc(L)}.png`;
    },
    mask(part) {
      const known = {
        Pinline: 'regular/pinline.png',
        Title: '../m15/regular/m15MaskTitle.png',
        Type: '../m15/regular/m15MaskType.png',
        Rules: 'regular/rules.png',
        Frame: 'regular/maskFrame.png',
        'Rules (Right Half)': 'regular/rulesRight.png',
        Omen: 'regular/omen.png',
        'Omen (Right Half)': 'regular/omenRight.png',
        'Omen Type/Title': 'regular/omenTypeTitle.png',
        Border: '../m15/regular/m15MaskBorder.png',
      };
      return known[part] || null;
    },
    adapt: (L, part) => ({ letter: hasLand(L) && part ? L[0] : L === 'V' ? 'A' : L }),
  },
  Prepare: {
    names: BASIC_NAMES,
    base: '/img/frames/prepare/',
    bounds: { cover: B.cover(), crown: B.crown(), pt: B.ptXY() },
    file(L, part, style) {
      if (part === 'Crown') return `../m15/crowns/m15Crown${L}.png`;
      if (part === 'PT') return `../m15/regular/m15PT${L}.png`;
      return style === 'nyx' ? `nyx/${lc(L)}.png` : `regular/${lc(L)}.png`;
    },
    mask(part) {
      const known = {
        Pinline: 'regular/pinline.png',
        Title: '../m15/regular/m15MaskTitle.png',
        Type: '../m15/regular/m15MaskType.png',
        Rules: 'regular/rules.png',
        Frame: 'regular/frame.png',
        'Rules (Right Half)': 'regular/rulesRight.png',
        'Prepare Spell': 'regular/prepare.png',
        'Prepare Spell (Right Half)': 'regular/prepareRight.png',
        'Prepare Spell Pinline': 'regular/preparePinline.png',
        'Prepare Spell Type/Title': 'regular/prepareTypeTitle.png',
        Border: '../m15/regular/m15MaskBorder.png',
      };
      return known[part] || null;
    },
    adapt: (L, part) => ({ letter: hasLand(L) && part ? L[0] : L === 'V' ? 'A' : L }),
  },
};

const DEFAULT_COVER = () => B.cover();

/**
 * One layer of a family: the frame image for `letter`, cut by `part` (a mask name), or one of
 * the special parts ('Crown', 'Inner Crown', 'PT', 'Stamp', 'Plain Stamp', 'Stamp Pinline',
 * 'Crown Border Cover', 'Omen', 'Omen (Right Half)'). Returns null when the family has no
 * such mask.
 */
export function familyLayer(familyId, letter0, part = false, rightHalf = false, style0 = 'regular', extra = false) {
  const fam = FAMILIES[familyId];
  if (!fam) return {};
  let L = String(letter0).toUpperCase();
  let style = style0;
  const a = fam.adapt ? fam.adapt(L, part, style) : { letter: L };
  L = a.letter || L;
  if (a.style !== undefined) style = a.style;
  const name = fam.names[a.nameKey || L];
  const withHalf = (layer) => {
    if (rightHalf) layer.masks.push(RIGHT_HALF());
    return layer;
  };
  const src = (p, l = L, s = style) => fam.base + fam.file(l, p, s, extra);
  switch (part) {
    case 'Crown Border Cover':
      return { name: 'Legend Crown Border Cover', src: '/img/black.png', masks: [], bounds: clone(fam.bounds.cover || DEFAULT_COVER()) };
    case 'Crown':
      return withHalf({ name: `${name} Legend Crown`, src: src('Crown'), masks: [], bounds: clone(fam.bounds.crown) });
    case 'Inner Crown':
      return withHalf({ name: `${name} Inner Crown (${style})`, src: src('Inner Crown'), masks: [], bounds: clone(fam.bounds.innerCrown) });
    case 'Stamp': {
      const stampLetter = familyId === 'M15EighthUB' && (extra || L).length > 1 ? 'm' : L;
      return withHalf({ name: `${name} Holo Stamp`, src: src('Stamp', stampLetter), masks: [], bounds: clone(fam.bounds.stamp) });
    }
    case 'Plain Stamp':
      return { name: 'Plain Holo Stamp', src: src('Plain Stamp'), masks: [], bounds: clone(fam.bounds.plainStamp) };
    case 'Stamp Pinline':
      return withHalf({
        name: `${name} Stamp`,
        src: `${fam.base}custom/m15-eighth/ub/stamp/${lc(L)}.png`,
        masks: [{ src: `${fam.base}custom/m15-eighth/ub/stamp/pinline.png`, name: 'Pinline' }],
        bounds: clone(fam.bounds.stamp),
      });
    case 'PT':
      return { name: `${name} Power/Toughness`, src: src('PT'), masks: [], bounds: clone(fam.bounds.pt) };
    case 'Omen':
    case 'Omen (Right Half)': {
      const m = fam.mask(part);
      if (!m) return null;
      return { name: `${name} Frame`, src: src(false), masks: [{ src: fam.base + m, name: part }], bounds: { x: 0, y: 0, width: 1, height: 1 } };
    }
    default: {
      const layer = { name: `${name} Frame`, src: src(false) };
      if (!part) {
        layer.masks = [];
        return layer;
      }
      const m = fam.mask(part, extra);
      if (!m) return null;
      layer.masks = [{ src: fam.base + m, name: part }];
      return withHalf(layer);
    }
  }
}

function clone(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

// ---------------------------------------------------------------------------- the 21 styles
const KEEP_EXTENSION = ['Extension'];
const KEEP_UB = ['Extension', 'Gray Holo Stamp', 'Gold Holo Stamp'];

/**
 * id: Card Conjurer's option value (stored in card.sfAutoFrame). family: layer family and its
 * fixed style / extra argument. pack: the frame pack auto-frame loads (and whose Load Frame
 * Version applies). keep: names of existing layers kept on top when rebuilding.
 */
const STYLES = [
  { id: 'M15Regular-1', label: 'Regular', group: 'Standard-3', family: 'M15', crown: true, pt: true, stamp: false, keep: KEEP_EXTENSION },
  { id: 'M15BoxTopper', label: 'Extended Art', group: 'Showcase-5', family: 'ExtendedArt', extra: false, crown: true, pt: true, stamp: false, keep: KEEP_EXTENSION },
  { id: 'M15ExtendedArtShort', label: 'Extended Art (Shorter Textbox)', group: 'Showcase-5', family: 'ExtendedArt', extra: true, crown: true, pt: true, stamp: false, keep: KEEP_EXTENSION },
  { id: 'UB', label: 'Universes Beyond', group: 'Showcase-5', family: 'UB', crown: true, pt: true, stamp: true, keep: KEEP_UB },
  { id: 'Etched', label: 'Etched', group: 'Showcase-5', family: 'Etched', crown: true, pt: true, stamp: true, keep: KEEP_EXTENSION },
  { id: 'Borderless', label: 'Borderless (Alt)', group: 'Showcase-5', family: 'Borderless', extra: false, crown: true, pt: true, stamp: false, keep: KEEP_EXTENSION },
  { id: 'BorderlessUB', label: 'Borderless (Alt) (Universes Beyond)', group: 'Showcase-5', family: 'Borderless', extra: true, pack: 'Borderless', crown: true, pt: true, stamp: false, keep: KEEP_UB },
  { id: 'Praetors', label: 'Phyrexian', group: 'Showcase-5', family: 'Phyrexian', fixedStyle: 'regular', crown: true, pt: true, stamp: false, keep: KEEP_EXTENSION },
  { id: '8th', label: 'Eighth Edition', group: 'Misc-2', family: 'Eighth', crown: false, pt: true, stamp: false, keep: KEEP_EXTENSION },
  { id: 'Seventh', label: 'Seventh Edition', group: 'Misc-2', family: 'Seventh', fixedStyle: 'regular', crown: false, pt: false, stamp: false, keep: ['Extension', 'DCI Star'] },
  { id: 'JapanShowcase', label: 'Japan Showcase', group: 'Showcase-5', family: 'JapanShowcase', crown: false, pt: true, stamp: true, keep: KEEP_EXTENSION },
  { id: 'Vault', label: 'Vault (BIG)', group: 'Showcase-5', family: 'Vault', crown: true, pt: true, stamp: true, keep: KEEP_EXTENSION },
  { id: 'Adventure', label: 'Adventure', group: 'Showcase-5', family: 'Adventure', crown: true, pt: true, stamp: false, keep: KEEP_EXTENSION },
  { id: 'Omen', label: 'Omen', group: 'Showcase-5', family: 'Omen', crown: true, pt: true, stamp: false, keep: KEEP_EXTENSION },
  { id: 'Prepare', label: 'Prepare', group: 'Standard-3', family: 'Prepare', crown: true, pt: true, stamp: false, keep: KEEP_EXTENSION },
  { id: 'M15RegularNew', label: 'Regular (Accurate)', group: 'Accurate', family: 'M15New', crown: true, pt: true, stamp: false, keep: KEEP_EXTENSION },
  { id: 'FullArtNew', label: 'Full art (Accurate)', group: 'Accurate', family: 'M15New', fixedStyle: 'fullart', crown: true, pt: true, stamp: false, keep: KEEP_EXTENSION },
  { id: 'UBNew', label: 'Universes Beyond (Accurate)', group: 'Accurate', family: 'M15New', fixedStyle: 'ub', crown: true, pt: true, stamp: true, keep: KEEP_UB },
  { id: 'Circuit', label: 'Circuit', group: 'Custom', family: 'Circuit', fixedStyle: 'regular', crown: true, pt: true, stamp: false, keep: KEEP_EXTENSION },
  { id: 'M15Eighth', label: 'M15-Eighth', group: 'Custom', family: 'M15Eighth', crown: true, pt: true, stamp: false, keep: KEEP_EXTENSION },
  { id: 'M15EighthUB', label: 'M15-Eighth Universes Beyond', group: 'Custom', family: 'M15EighthUB', crown: true, pt: true, stamp: true, keep: KEEP_UB },
];
const STYLE_BY_ID = new Map(STYLES.map((s) => [s.id, s]));

/** Every auto-frame style, in the menu's order: { id, label, group, pack }. */
export function autoFrameStyles() {
  const order = ['M15Regular-1', 'M15BoxTopper', 'M15ExtendedArtShort', 'UB', 'Etched', 'Borderless', 'BorderlessUB', 'Praetors', '8th', 'Seventh', 'JapanShowcase', 'Vault', 'Adventure', 'Omen', 'Prepare', 'M15RegularNew', 'FullArtNew', 'UBNew', 'Circuit', 'M15Eighth', 'M15EighthUB'];
  return order.map((id) => frameStyleConfig(id));
}

/**
 * Configuration of a style id (a card.sfAutoFrame value). null for 'false', '' or unknown ids.
 * { id, label, group, pack, family, supportsCrown, supportsPT, supportsStamp, keepNames }
 */
export function frameStyleConfig(style) {
  const s = STYLE_BY_ID.get(String(style));
  if (!s) return null;
  return {
    id: s.id,
    label: s.label,
    group: s.group,
    pack: s.pack || s.id,
    family: s.family,
    supportsCrown: s.crown,
    supportsPT: s.pt,
    supportsStamp: s.stamp,
    keepNames: s.keep.slice(),
  };
}

/** True when a layer is one auto-frame keeps when it rebuilds (by layer name). */
export function keptByStyle(style, layer) {
  const s = STYLE_BY_ID.get(String(style));
  return !!(s && layer && typeof layer.name === 'string' && s.keep.some((k) => layer.name.includes(k)));
}

// ---------------------------------------------------------------------------- colour rules
const SWAPPED_PAIRS = new Set(['UW', 'BW', 'RB', 'GB', 'BU', 'RU', 'GR', 'WR', 'WG', 'UG']);

/**
 * Which frame colour goes to which part ("W", "WL" = white land, "M" = gold, "A" = artifact, ...).
 * variant: 'Borderless' | 'Etched' | 'Seventh' | undefined.
 */
export function frameProperties(colors0, manaCost, typeLine, power, variant) {
  let colors = (colors0 || []).map((c) => String(c).toUpperCase());
  // Two-colour pairs are put in the order the frames expect (e.g. W before U).
  if (colors.length === 2 && SWAPPED_PAIRS.has(colors.join(''))) colors = [colors[1], colors[0]];
  const n = colors.length;
  const land = typeLine.includes('Land');
  const artifact = typeLine.includes('Artifact');
  const vehicle = typeLine.includes('Vehicle');
  const hybrid = manaCost.includes('/');
  const seventh = variant === 'Seventh';
  const etched = variant === 'Etched';
  const borderless = variant === 'Borderless';

  let rules;
  if (seventh) {
    if (land) rules = n === 0 || n > 2 ? 'L' : `${colors[0]}L`;
    else if (n === 1) rules = colors[0];
    else if (n >= 2) rules = 'M';
    else rules = artifact ? 'A' : 'C';
  } else if (land) rules = n === 0 ? 'L' : n > 2 ? 'ML' : `${colors[0]}L`;
  else if (n > 2) rules = etched && artifact ? 'A' : 'M';
  else if (n !== 0) rules = colors[0];
  else rules = borderless && !artifact ? 'C' : 'A';

  let rulesRight;
  if (n === 2) {
    if (land) rulesRight = `${colors[1]}L`;
    else if (!seventh) rulesRight = colors[1];
  }
  let pinline = rules;
  let pinlineRight = rulesRight;
  if (seventh && land && n >= 2) {
    pinline = 'L';
    pinlineRight = null;
  }

  let typeTitle;
  if (n >= 2) typeTitle = hybrid || land ? (n >= 3 ? 'M' : 'L') : 'M';
  else if (land) {
    if (n === 0) typeTitle = 'L';
    else if (etched) typeTitle = n === 1 ? colors[0] : 'L';
    else typeTitle = `${colors[0]}L`;
  } else if (n === 1) typeTitle = colors[0];
  else typeTitle = borderless && !artifact ? 'C' : 'A';

  let pt;
  if (power) pt = vehicle ? 'V' : typeTitle === 'L' ? 'C' : typeTitle;

  let frame;
  if (seventh) frame = land ? 'L' : pinline;
  else if (land) frame = etched ? (n > 2 ? 'M' : n > 0 ? colors[0] : 'L') : 'L';
  else if (vehicle) frame = 'V';
  else if (artifact) frame = 'A';
  else if (n > 2) frame = 'M';
  else if (n === 2) frame = hybrid || etched ? colors[0] : 'M';
  else if (n === 1) frame = colors[0];
  else frame = 'L';

  let frameRight;
  if (!(vehicle || artifact) && n === 2 && (hybrid || etched)) frameRight = colors[1];

  return { pinline, pinlineRight, rules, rulesRight, typeTitle, pt, frame, frameRight };
}

const WUBRG = ['W', 'U', 'B', 'R', 'G'];
const colorLetters = (text) => String(text).toUpperCase().split('').filter((ch) => WUBRG.includes(ch));
const unique = (list) => [...new Set(list)];

// ---------------------------------------------------------------------------- the builder
/**
 * The frame layers (top first) auto-frame builds for a card.
 *
 * @param {string} style  a style id (card.sfAutoFrame)
 * @param {object} o
 * @param {string[]} o.colors     frame colours (see detectColors)
 * @param {string} o.manaCost     mana cost text
 * @param {string} o.typeLine     type line text
 * @param {string} [o.power]      power/toughness text (any non-empty value = has a P/T box);
 *                                `pt`, or `toughness` when power is absent, are read as aliases
 * @param {string} [o.manaCost2]  second face's mana cost (Adventure, Omen, Prepare)
 * @param {boolean} [o.alwaysNyx=true]  "Use Nyx frame for all Enchantments"
 * @returns {object[]}
 */
export function buildAutoFrame(style, o = {}) {
  const s = STYLE_BY_ID.get(String(style));
  if (!s) return [];
  const colors = o.colors || [];
  const manaCost = o.manaCost || '';
  const typeLine = o.typeLine || '';
  const power = o.power ?? o.pt ?? o.toughness;
  const mana2 = o.manaCost2 || '';
  const alwaysNyx = o.alwaysNyx !== false;
  const id = s.id;
  const variant = id === 'Borderless' || id === 'BorderlessUB' ? 'Borderless' : id === 'Etched' ? 'Etched' : id === 'Seventh' ? 'Seventh' : undefined;
  const p = frameProperties(colors, manaCost, typeLine, power, variant);
  if (id === 'Vault' && colors.length === 2) {
    p.frame = colors[0];
    p.frameRight = colors[1];
    p.rules = colors[0];
    p.rulesRight = colors[1];
  }
  if (id === 'JapanShowcase' && colors.length === 2) p.pt = colors[1];

  const type = typeLine.toLowerCase();
  const nyx = type.includes('enchantment creature') || type.includes('enchantment artifact') || (alwaysNyx && type.includes('enchantment'));
  let look = 'regular';
  if (id === 'UB' || id === 'UBNew') look = nyx ? 'Nyx' : false;
  else if (id === '8th') look = nyx ? 'Nyx' : 'regular';
  else if (!['Seventh', '8th', 'Borderless', 'BorderlessUB'].includes(id)) {
    if (type.includes('snow')) look = 'snow';
    else if (nyx) look = 'Nyx';
  }
  // The family may draw with a fixed look of its own; crown and stamp choices still follow `look`.
  const make = (letter, part, half, lookOverride) => {
    const st = s.fixedStyle !== undefined ? s.fixedStyle : lookOverride === undefined ? look : lookOverride;
    return familyLayer(s.family, letter, part, half, st, s.extra === undefined ? false : s.extra);
  };

  const out = [];
  if (s.crown && type.includes('legendary')) {
    if (look === 'Nyx') {
      if (p.pinlineRight) out.push(make(p.pinlineRight, 'Inner Crown', true));
      out.push(make(p.pinline, 'Inner Crown', false));
    }
    if (p.pinlineRight) out.push(make(p.pinlineRight, 'Crown', true));
    out.push(make(p.pinline, 'Crown', false));
    if (['Borderless', 'BorderlessUB', 'M15BoxTopper', 'M15ExtendedArtShort'].includes(id)) {
      out.push({ name: 'Legend Crown Outline', src: '/img/frames/m15/crowns/m15CrownFloatingOutline.png', masks: [], bounds: { x: 0.028, y: 0.0172, width: 0.944, height: 0.1062 } });
    }
    if (id !== 'Vault') {
      const cover = make(p.pinline, 'Crown Border Cover', false);
      if (id === 'Borderless' || id === 'BorderlessUB') cover.erase = true;
      out.push(cover);
    }
  }
  if (s.stamp) {
    if (id === 'M15EighthUB') {
      const land = type.includes('land');
      const multi = p.pinlineRight;
      if (land || multi) {
        if (multi) out.push(make(p.pinlineRight.replace(/L/gi, ''), 'Stamp Pinline', true));
        out.push(make(p.pinline.replace(/L/gi, ''), 'Stamp Pinline', false));
        out.push(make(land ? 'l' : p.pinline + p.pinlineRight, 'Stamp', false));
      } else out.push(make(p.pinline, 'Stamp', false));
    } else {
      if (id === 'Vault') out.push(make('plain', 'Plain Stamp', false));
      if (p.pinlineRight) out.push(make(p.pinlineRight, 'Stamp', true));
      out.push(make(p.pinline, 'Stamp', false));
    }
  }
  if (s.pt && p.pt) out.push(make(p.pt, 'PT', false));
  if (p.pinlineRight) out.push(make(p.pinlineRight, 'Pinline', true));
  out.push(make(p.pinline, 'Pinline', false));

  if (id === 'Seventh') {
    if (p.rulesRight) out.push(make(p.rulesRight, 'Rules', true));
    out.push(make(p.rules, 'Rules', false));
    out.push(make(p.frame, 'Frame', false));
    out.push(make(p.pinline, 'Textbox Pinline', false));
    out.push(make(p.frame, 'Border', false));
  } else {
    out.push(make(p.typeTitle, 'Type', false));
    out.push(make(p.typeTitle, 'Title', false));
    if (id === 'Adventure') out.push(...adventureLayers(mana2, make));
    if (id === 'Omen') out.push(...secondSpellLayers(mana2, make, 'Omen', 'Omen Type/Title', 'Omen (Right Half)', null));
    if (id === 'Prepare') out.push(...secondSpellLayers(mana2, make, 'Prepare Spell', 'Prepare Spell Type/Title', 'Prepare Spell (Right Half)', 'Prepare Spell Pinline'));
    if (p.pinlineRight) out.push(make(p.rulesRight, 'Rules', true));
    out.push(make(p.rules, 'Rules', false));
    if (p.frameRight) out.push(make(p.frameRight, 'Frame', true));
    out.push(make(p.frame, 'Frame', false));
    out.push(make(p.frame, 'Border', false));
  }
  // A part the family has no mask for builds nothing.
  return out.filter((l) => l);
}

/** The adventure page's colour (from the second mana cost). */
function adventureLayers(mana2, make) {
  let colors = [];
  if (mana2) {
    const letters = colorLetters(mana2);
    if (mana2.includes('/')) {
      // Hybrid: every coloured letter counts, repeats included.
      colors = letters.length > 2 ? ['M'] : letters.length === 1 ? [letters[0]] : ['L'];
    } else {
      const u = unique(letters);
      colors = u.length > 2 ? ['M'] : u;
    }
  }
  if (colors.length === 1) return [make(colors[0], 'Rules (Left)', false)];
  if (colors.length >= 2) return [make(colors[1], 'Rules (Left, Multicolor)', false), make(colors[0], 'Rules (Left)', false)];
  return [];
}

/** The omen / prepare spell section's colours (from the second mana cost). */
function secondSpellLayers(mana2, make, part, typeTitlePart, rightPart, pinlinePart) {
  const hybrid = !!mana2 && mana2.includes('/');
  let colors = mana2 ? unique(colorLetters(mana2)) : [];
  if (!colors.length) colors = ['A'];
  const out = [];
  if (colors.length === 1) {
    out.push(make(colors[0], part, false));
    if (hybrid) out.push(make('L', typeTitlePart, false));
  } else {
    out.push(make(hybrid && colors.length === 2 ? 'L' : 'M', typeTitlePart, false));
    out.push(make(colors[1], rightPart, false));
    out.push(make(colors[0], part, false));
  }
  if (pinlinePart) out.push(make(colors[0], pinlinePart, false));
  return out;
}

// ---------------------------------------------------------------------------- reading a card
const BASIC_TYPES = [
  ['W', 'plains'],
  ['U', 'island'],
  ['B', 'swamp'],
  ['R', 'mountain'],
  ['G', 'forest'],
];

/**
 * Frame colours of a card from its text: the mana cost's colours, or for lands the mana they
 * produce (rules text "Add {G}", basic land types, fetch lands, "any color").
 */
export function detectColors(card) {
  const t = (k) => (card.text && card.text[k] && typeof card.text[k].text === 'string' ? card.text[k].text : '');
  const type = t('type');
  if (!type.toLowerCase().includes('land')) return unique(colorLetters(t('mana')));
  let rules = t('rules');
  let cut = rules.indexOf('{flavor}');
  if (cut === -1) cut = rules.indexOf('{oldflavor}');
  if (cut !== -1) rules = rules.slice(0, cut);
  let colors = [];
  for (const line of rules.split('\n')) {
    let at = line.indexOf('Add');
    let len = 3;
    if (at === -1) {
      at = line.toLowerCase().indexOf(' add');
      len = 4;
    }
    if (at === -1) continue;
    const after = line.slice(at + len).toLowerCase();
    for (const c of WUBRG) if (after.includes(`{${c.toLowerCase()}}`)) colors.push(c);
  }
  const lowRules = rules.toLowerCase();
  const lowType = type.toLowerCase();
  for (const [c, basic] of BASIC_TYPES) if (!colors.includes(c) && (lowRules.includes(basic) || lowType.includes(basic))) colors.push(c);
  if (lowRules.includes('search') && colors.length === 0) {
    const toHand = rules.includes('into your hand');
    const tapped = rules.includes('tapped') && !lowRules.includes('enters the battlefield tapped') && !lowRules.includes('untap');
    colors = toHand || tapped ? [] : WUBRG.slice();
  }
  if (colors.length === 0 && ['any color', 'any one color', 'choose a color', 'any combination of colors'].some((s) => rules.includes(s))) colors = WUBRG.slice();
  return colors;
}

/** Arguments auto-frame reads from a card: colours, mana cost, type line, power, second mana cost. */
export function autoFrameInputs(card) {
  const t = (k) => (card.text && card.text[k] && card.text[k].text) || '';
  return { colors: detectColors(card), manaCost: t('mana'), typeLine: t('type'), power: t('pt'), manaCost2: t('mana2') };
}

const HAND_LAYER_SRC = /\/ciPips\/|\/transform\/icons\/|\/stamp\//;
const HAND_LAYER_NAME = /\bPip\b|Pip Base|Holo Stamp|Transform Icon/;
/** Layers Spellforge keeps through an auto-frame rebuild (colour pips, transform icons, holo stamps). */
export function isHandLayer(layer) {
  return !!layer && (HAND_LAYER_SRC.test(layer.src || '') || HAND_LAYER_NAME.test(layer.name || ''));
}

const layerSig = (frames) => JSON.stringify(frames, (k, v) => (k === 'image' ? undefined : v));

/**
 * Rebuilds a card's frame layers with auto-frame. Returns a new card (the input is not changed);
 * the same card object when the style is off or unknown.
 *
 * Layers the style keeps (by name, e.g. "Extension") stay on top. A Vehicle's P/T text gets
 * white text. With `spellforge` (default true), Spellforge's own rules apply as well: colour
 * pips, transform icons and holo stamps are kept, and nothing changes when the rebuild would
 * give the same layers.
 *
 * @param {object} card
 * @param {string} [style=card.sfAutoFrame]
 * @param {{ alwaysNyx?: boolean, spellforge?: boolean }} [o]
 */
export function autoFrameCard(card, style = card && card.sfAutoFrame, o = {}) {
  const s = STYLE_BY_ID.get(String(style));
  if (!s || !card) return card;
  const inputs = autoFrameInputs(card);
  const built = buildAutoFrame(s.id, { ...inputs, alwaysNyx: o.alwaysNyx });
  const frames = Array.isArray(card.frames) ? card.frames : [];
  const preserved = frames.filter((f) => keptByStyle(s.id, f));
  const spellforge = o.spellforge !== false;
  const hand = spellforge ? frames.filter(isHandLayer).filter((f) => !preserved.includes(f)) : [];
  const vehicleText = card.text && card.text.pt && inputs.typeLine.includes('Vehicle') && !String(card.text.pt.text).includes('fff');
  const next = [...hand, ...preserved, ...built];
  if (spellforge && !vehicleText && layerSig(next) === layerSig(frames)) return card;
  const out = clone(card);
  out.frames = clone(next);
  if (vehicleText) out.text.pt.text = `{fontcolor#fff}${out.text.pt.text}`;
  return out;
}

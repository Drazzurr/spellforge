/**
 * Card geometry in pixels on a 1500 x 2100 canvas (63 x 88 mm at ~605 dpi).
 * Positions follow the modern (2015+) card layout. Values were measured from the
 * layout Card Conjurer uses, so imported Card Conjurer frame packs line up exactly.
 */
export const CARD_W = 1500;
export const CARD_H = 2100;

const fx = (v: number) => v * CARD_W;
const fy = (v: number) => v * CARD_H;

export interface Box { x: number; y: number; w: number; h: number }
const box = (x: number, y: number, w: number, h: number): Box => ({ x: fx(x), y: fy(y), w: fx(w), h: fy(h) });

export const M15 = {
  /** Coloured frame panel (inside the black border). */
  panel: box(0.04, 0.0284, 0.92, 0.9275 - 0.0284),
  titleBar: box(0.0517, 0.0476, 0.8966, 0.1038 - 0.0476),
  typeBar: box(0.0517, 0.5625, 0.8966, 0.6187 - 0.5625),
  artWindow: box(0.0736, 0.1109, 0.8528, 0.5547 - 0.1109),
  /** Where art is fitted ("cover"); slightly inside the window like real cards. */
  art: box(0.0767, 0.1129, 0.8476, 0.4429),
  textBox: box(0.0736, 0.6254, 0.8528, 0.9225 - 0.6254),
  ptBox: box(0.7573, 0.8848, 0.188, 0.0733),
  crown: box(0.0274, 0.0191, 0.9454, 0.1667),
  crownCover: box(0.0394, 0.0277, 0.9214, 0.0177),

  title: { ...box(0.0854, 0.0522, 0.8292, 0.0543), size: fy(0.0381) },
  type: { ...box(0.0854, 0.5664, 0.8292, 0.0543), size: fy(0.0324) },
  rules: { ...box(0.086, 0.6303, 0.828, 0.2875), size: fy(0.0362) },
  pt: { ...box(0.7928, 0.902, 0.1367, 0.0372), size: fy(0.0372) },
  /** Mana cost: right edge and vertical centre, symbol diameter. */
  mana: { right: fx(0.9292), cy: fy(0.0757), d: fy(0.0336), gap: fy(0.0026) },
  /** Set symbol: right edge, vertical centre, max size. */
  setSymbol: { right: fx(0.9213), cy: fy(0.5906), maxW: fx(0.12), maxH: fy(0.041) },
  info: {
    x: fx(0.0647),
    line1: fy(0.9505),
    line2: fy(0.9672),
    right: fx(0.9353),
    size: fy(0.0148),
  },
};

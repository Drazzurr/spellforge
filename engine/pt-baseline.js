/**
 * Spellforge's power/toughness baseline fix (the old app's bridge.js did it in loadTextOptions).
 *
 * Card Conjurer centres P/T text in its box, a little higher than on printed cards. Spellforge lowers
 * the frame pack's default P/T box by 0.003 of the card height, once per box: the box is then marked
 * `sfPtBaseline: 1`. Only the standard box qualifies (one line of Beleren small caps, box-sized,
 * upright or upside down); a y set by hand (more than 4 decimals) is marked but left where it is.
 * The old app did this on every frame-pack load and every card it opened, so a saved card without
 * the mark is drawn lowered.
 */
export const PT_LOWER = 0.003;

const isPtKey = (k) => /^pt\d*$/.test(k);
const isPackDefault = (v) => typeof v === 'number' && Math.abs(v * 1e4 - Math.round(v * 1e4)) < 1e-6;

/** True when the box is a standard P/T box that has not been through the fix yet. */
export function ptBoxNeedsBaseline(key, box) {
  if (!isPtKey(key) || !box || typeof box !== 'object' || box.sfPtBaseline) return false;
  const rot = Number(box.rotation) || 0;
  return box.font === 'belerenbsc' && !!box.oneLine && (rot === 0 || rot === 180) && box.height >= 0.035 && box.height <= 0.047 && box.width <= 0.17;
}

/** The box after the fix (a new object; the given one is not changed). */
export function ptBoxWithBaseline(box) {
  const out = { ...box, sfPtBaseline: 1 };
  const rot = Number(box.rotation) || 0;
  // Upside-down text is drawn rotated about (x, y), so "lower" on it means a smaller y.
  if (isPackDefault(box.y)) out.y = Math.round((box.y + (rot === 180 ? -PT_LOWER : PT_LOWER)) * 1e6) / 1e6;
  return out;
}

/** Applies the fix in place to card.text (the editor's loadTextOptions and opening a card). */
export function lowerDefaultPT(card) {
  const text = card && card.text;
  if (!text || typeof text !== 'object') return card;
  for (const [k, box] of Object.entries(text)) {
    if (ptBoxNeedsBaseline(k, box)) Object.assign(box, ptBoxWithBaseline(box));
  }
  return card;
}

/**
 * The card as the old app showed it after opening it: a shallow copy with the fix applied to the
 * P/T boxes that need it. Returns the card itself when nothing changes. Never mutates.
 */
export function withPtBaseline(card) {
  const text = card && card.text;
  if (!text || typeof text !== 'object') return card;
  let next = null;
  for (const [k, box] of Object.entries(text)) {
    if (!ptBoxNeedsBaseline(k, box)) continue;
    if (!next) next = { ...text };
    next[k] = ptBoxWithBaseline(box);
  }
  return next ? { ...card, text: next } : card;
}

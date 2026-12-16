/**
 * Layout extras: what a card's layout script draws on top of frames and text.
 *
 * getLayout(card, opts?) -> { preFrame?, afterFrames?, afterWatermark?, afterText?, skipText?: Set,
 *                             name, text }
 * - hooks are `async (ctx, env) => void` (see engine/CONTRACTS.md for when the core calls each);
 * - `skipText`: text boxes the core must not draw, because the layout moved/resized them (or, for a
 *   dungeon, replaced the whole set); `afterText` draws them in their new places with drawTextBox;
 * - `name`: the layout script name ('Planeswalker', 'Saga', ...; '' for none);
 * - `text`: the card's text map as the layout leaves it (same object as card.text when untouched),
 *   for editor feedback such as engine.layoutText().
 *
 * The layout is chosen by the script the card was made with (card.onload), because that is what
 * decides it in the old engine; whether each extra is drawn then also depends on card.version, again
 * as in the old engine. A card without an onload script gets nothing here.
 *
 * opts.mode (default layoutOptions.mode):
 * - 'load'  : exactly what the old engine shows when a saved card is opened (the parity target);
 * - 'saved' : what it showed while the card was being made, where opening it again loses something
 *             (planeswalker colour inversion, saga chapter heights, station badge colours, QR code,
 *             dungeon room plan). See each layout file for details.
 * opts.drawTextBox: overrides the text module's drawTextBox (tests).
 */
import { onloadName, withText } from './common.js';
export { clearLayoutCaches } from './common.js';
import { planeswalkerLayout } from './planeswalker.js';
import { sagaLayout } from './saga.js';
import { classLayout } from './class.js';
import { dungeonLayout } from './dungeon.js';
import { stationLayout } from './station.js';
import { qrLayout } from './qrcode.js';

export const layoutOptions = { mode: 'load' };

/** Every layout script the old engine has, and what the new engine does for it. */
export const LAYOUT_SCRIPTS = Object.freeze({
  Planeswalker: 'preFrame (shaded ability rows) + afterFrames (loyalty badges) + ability boxes restacked',
  Saga: 'afterWatermark (dividers, chapter marks) + ability boxes restacked',
  Class: 'afterWatermark (level headers) + level boxes restacked',
  Dungeon: 'afterWatermark (rooms, doorways) + title/room text boxes',
  Station: 'afterFrames (squares, badges, P/T plate) + ability 1/2 boxes fitted',
  QRCode: 'afterFrames (QR code, saved mode only)',
  MysticalArchiveJP: 'nothing here: frame stretch (frames) + Japanese mana symbols (text, via card.manaSymbols)',
  MysticalArchiveJPHorizontal: 'nothing here: frame stretch (frames) + Japanese mana symbols (text, via card.manaSymbols)',
  NeoBasics: 'nothing here: frame stretch (frames) + Japanese mana symbols (text, via card.manaSymbols)',
  PlaneswalkerBoxTopper: 'nothing: the script is missing in Card Conjurer, so it draws no planeswalker extras',
});

const MA_SYMBOLS = '/js/frames/manaSymbolsMysticalArchiveJP.js';

/**
 * Mana-symbol scripts the card's layout script loads by itself. The old engine also adds this path to
 * card.manaSymbols, so saved cards normally carry it already; the text module should treat a card as
 * if its card.manaSymbols included these.
 */
export function impliedManaSymbols(card) {
  const name = onloadName(card);
  return name === 'MysticalArchiveJP' || name === 'MysticalArchiveJPHorizontal' || name === 'NeoBasics' ? [MA_SYMBOLS] : [];
}

let drawTextBoxPromise = null;
function loadDrawTextBox() {
  if (!drawTextBoxPromise) {
    drawTextBoxPromise = import('../text/index.js').then((m) => m.drawTextBox);
    drawTextBoxPromise.catch(() => { drawTextBoxPromise = null; });
  }
  return drawTextBoxPromise;
}

function pick(name, card, mode) {
  switch (name) {
    case 'Planeswalker': return planeswalkerLayout(card, mode);
    case 'Saga': return sagaLayout(card, mode);
    case 'Class': return classLayout(card);
    case 'Dungeon': return dungeonLayout(card, mode);
    case 'Station': return stationLayout(card, mode);
    case 'QRCode': return qrLayout(card, mode);
    default: return null;
  }
}

const GEOMETRY = ['x', 'y', 'width', 'height'];

/** Which boxes changed, the order to draw them in, and the resulting text map. */
function textPlan(card, part) {
  const saved = card.text && typeof card.text === 'object' ? card.text : {};
  if (part.replaceText) {
    const keys = Object.keys(part.replaceText);
    return { skip: new Set(Object.keys(saved)), order: keys, boxes: part.replaceText, text: part.replaceText };
  }
  if (!part.movedBoxes) return null;
  const changed = {};
  for (const [key, box] of Object.entries(part.movedBoxes)) {
    const old = saved[key];
    if (!old || GEOMETRY.some((f) => !Object.is(old[f], box[f]))) changed[key] = box;
  }
  const keys = Object.keys(saved).filter((k) => changed[k]);
  if (!keys.length) return null;
  return { skip: new Set(keys), order: keys, boxes: changed, text: Object.assign({}, saved, changed) };
}

export function getLayout(card, opts = {}) {
  const result = { name: '', text: card && card.text };
  if (!card || typeof card !== 'object') return result;
  const name = onloadName(card);
  result.name = name;
  const part = pick(name, card, opts.mode || layoutOptions.mode);
  if (!part) return result;
  if (part.preFrame) result.preFrame = part.preFrame;
  if (part.afterFrames) result.afterFrames = part.afterFrames;
  if (part.afterWatermark) result.afterWatermark = part.afterWatermark;
  const plan = textPlan(card, part);
  if (plan) {
    result.skipText = plan.skip;
    result.text = plan.text;
    const injected = opts.drawTextBox;
    result.afterText = async (ctx, env) => {
      let drawTextBox = injected;
      if (!drawTextBox) {
        try {
          drawTextBox = await loadDrawTextBox();
        } catch (err) {
          if (env && env.warn) env.warn(`layout ${name}: text module unavailable: ${err && err.message ? err.message : err}`);
          return;
        }
      }
      if (typeof drawTextBox !== 'function') {
        if (env && env.warn) env.warn(`layout ${name}: text module has no drawTextBox; moved text boxes not drawn`);
        return;
      }
      const textCard = withText(card, plan.text);
      for (const key of plan.order) {
        try {
          await drawTextBox(ctx, textCard, plan.boxes[key], env);
        } catch (err) {
          if (env && env.warn) env.warn(`layout ${name}: text box ${key}: ${err && err.message ? err.message : err}`);
        }
      }
    };
  }
  return result;
}

/** The card's text map as its layout leaves it (for text-fit feedback in the editor). */
export function layoutText(card, opts = {}) {
  return getLayout(card, opts).text;
}

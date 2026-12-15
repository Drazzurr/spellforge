/**
 * Spellforge frame catalog: layout data the editor settles when a layout script loads or its
 * inputs change (planeswalker abilities, saga chapters, class levels).
 *
 * The editor keeps these layouts in number inputs (heights in px). Every change goes through
 * them, so values are rounded to whole px and back to 4 decimals each time; these functions
 * reproduce that, so cards come out with the same numbers.
 */

/** px of a card-height fraction, rounded the way the editor's inputs are. */
export const hPx = (card, f) => Math.round(f * card.height);
/** A px input read back as a fraction of the card height, to 4 decimals. */
const fromPx = (card, v) => parseFloat((parseInt(v, 10) / card.height).toFixed(4));

/**
 * Planeswalker ability layout from the editor's per-ability inputs (heights in px, costs,
 * shifts in px). Updates card.planeswalker and the ability boxes' y / height (and x / width of
 * cost-less abilities).
 */
export function applyPlaneswalkerInputs(card, inputs) {
  const pw = card.planeswalker;
  if (!pw || !card.text || !card.text.ability0) return card;
  pw.x = 0.1167;
  pw.width = 0.8094;
  pw.count = 0;
  let y = card.text.ability0.y;
  for (let i = 0; i < 4; i++) {
    pw.abilities[i] = String(inputs.costs[i]);
    pw.abilityAdjust[i] = Number(inputs.shifts[i]) / card.height;
    const box = card.text[`ability${i}`];
    if (!box) continue;
    box.y = y;
    const h = fromPx(card, inputs.heights[i]);
    if (h > 0) pw.count++;
    if (String(inputs.costs[i]) === '') {
      if (!pw.orig_ability_textbox_x) {
        pw.orig_ability_textbox_x = box.x;
        pw.orig_ability_textbox_width = box.width;
      }
      box.x = pw.orig_ability_textbox_x - 0.044;
      box.width = pw.orig_ability_textbox_width + 0.044;
    } else if (pw.orig_ability_textbox_x) {
      box.x = pw.orig_ability_textbox_x;
      box.width = pw.orig_ability_textbox_width;
    }
    box.height = h;
    y += h;
  }
  return card;
}

/** The editor's planeswalker inputs as they stand for this card. */
export function planeswalkerInputs(card) {
  const pw = card.planeswalker || { abilities: ['', '', '', ''], abilityAdjust: [0, 0, 0, 0] };
  const heights = [];
  const costs = [];
  const shifts = [];
  for (let i = 0; i < 4; i++) {
    const box = card.text && card.text[`ability${i}`];
    heights.push(box ? hPx(card, box.height) : 0);
    costs.push(pw.abilities[i] ?? '');
    shifts.push(hPx(card, pw.abilityAdjust[i] || 0));
  }
  return { heights, costs, shifts };
}

/** Saga chapter layout from the editor's inputs (heights in px, chapter counts). */
export function applySagaInputs(card, inputs) {
  const saga = card.saga;
  if (!saga || !card.text || !card.text.ability0) return card;
  saga.count = 0;
  let y = card.text.ability0.y;
  for (let i = 0; i < 4; i++) {
    saga.abilities[i] = String(inputs.chapters[i]);
    const box = card.text[`ability${i}`];
    if (!box) continue;
    box.y = y;
    const h = fromPx(card, inputs.heights[i]);
    if (h > 0) saga.count++;
    box.height = h;
    y += h;
  }
  return card;
}

/**
 * Shares the saga's height between its chapters by word count (each gets at least 15%), the
 * editor's automatic chapter sizing, then settles the layout as the editor's inputs would.
 */
export function sizeSagaChapters(card) {
  const saga = card.saga;
  const t = card.text || {};
  if (!saga || !t.ability0 || !t.type) return card;
  const max = t.type.y - t.ability0.y;
  const words = [];
  for (let i = 0; i < saga.count; i++) {
    const box = t[`ability${i}`];
    if (!box) continue;
    words.push({ i, n: String(box.text).replace(/\([^)]*\)/g, '').trim().split(/\s+/).length });
  }
  const total = words.reduce((s, w) => s + w.n, 0);
  const min = max * 0.15;
  const free = max - min * words.length;
  for (const w of words) t[`ability${w.i}`].height = min + (w.n / total) * free;
  for (let i = saga.count; i < 4; i++) if (t[`ability${i}`]) t[`ability${i}`].height = 0;
  const heights = [0, 1, 2, 3].map((i) => (t[`ability${i}`] ? hPx(card, t[`ability${i}`].height) : 0));
  return applySagaInputs(card, { heights, chapters: [0, 1, 2, 3].map((i) => saga.abilities[i]) });
}

/** The editor's class-level height inputs as they stand for this card (px). */
export function classInputs(card) {
  return [0, 1, 2, 3].map((i) => {
    const box = card.text && card.text[`level${i}c`];
    return box ? hPx(card, box.height) : 0;
  });
}

/** Header placement of a class layout, by card version. */
export function classHeader(version) {
  return version === 'classStoneCutterDeluxe' ? { x: 0.524, width: 0.4 } : { x: 0.5014, width: 0.422 };
}

/**
 * Class level layout from the editor's height inputs (px): stacks the levels under level 1,
 * hides levels with no height, and stretches the last level down to the type line. Replaces
 * card.class with the header placement, as the editor does.
 */
export function applyClassInputs(card, heights) {
  const T = card.text;
  if (!T || !T.level0c) return card;
  card.class = classHeader(card.version);
  let count = 0;
  let y = T.level0c.y;
  for (let i = 0; i < 4; i++) {
    const c = T[`level${i}c`];
    const h = fromPx(card, heights[i]);
    if (c) c.height = h || (i === 0 ? 1 : 0);
    if (i > 0) {
      const a = T[`level${i}a`];
      const b = T[`level${i}b`];
      const shown = h > 0;
      if (shown) count++;
      if (a) a.y = shown ? y - 0.0361 : 2;
      if (b) b.y = shown ? y - 0.0361 : 2;
      if (c) c.y = shown ? y : 2;
    }
    y += h + 0.0481;
  }
  const last = T[`level${count}c`];
  if (count > 0 && last) {
    const fill = 0.8368 - last.y;
    last.height = fill <= 0 ? 0.05 : fill;
  }
  return card;
}

const SCRIPT_KINDS = [
  ['versionPlaneswalker.js', 'planeswalker'],
  ['versionSaga.js', 'saga'],
  ['versionClass.js', 'class'],
];

/**
 * Settles a card's planeswalker / saga / class layout as the editor does when the layout script
 * loads (after "Load Frame Version", and when a saved card is opened). `scripts` are the layout
 * script paths the version loaded (default: the card's `onload`). Returns the card (changed in place).
 */
export function settleLayoutData(card, scripts) {
  const list = scripts && scripts.length ? scripts : card && card.onload ? [card.onload] : [];
  for (const path of list) {
    const kind = (SCRIPT_KINDS.find(([file]) => String(path).endsWith(file)) || [])[1];
    if (kind === 'planeswalker' && card.planeswalker && card.text && card.text.ability0) {
      applyPlaneswalkerInputs(card, planeswalkerInputs(card));
    } else if (kind === 'saga' && card.saga && card.text && card.text.ability0) {
      sizeSagaChapters(card);
    } else if (kind === 'class' && card.text && card.text.level0c) {
      applyClassInputs(card, classInputs(card));
    }
  }
  return card;
}

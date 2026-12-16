'use strict';
/**
 * Small, deliberate changes to a card's text, for the mutation test: today's app draws each
 * changed card and the check must call every one of them different from its reference.
 * Only visible characters are changed, never Card Conjurer's {codes}.
 */

/** Positions of characters outside {...} codes. */
function visible(text) {
  const out = [];
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    else if (!depth) out.push(i);
  }
  return out;
}

const KINDS = {
  // one letter of a word of five or more letters, near the middle of the text: "vigilance" -> "vigilancf"
  letter: { field: 'rules', apply(t) {
    const pos = visible(t);
    const words = [];
    for (const m of t.matchAll(/[a-z]{5,}/g)) if (pos.includes(m.index) && !t.slice(0, m.index).endsWith('{')) words.push(m);
    if (!words.length) return null;
    const w = words[Math.floor(words.length / 2)];
    const i = w.index + w[0].length - 1;
    return t.slice(0, i) + (t[i] === 'e' ? 'f' : 'e') + t.slice(i + 1);
  } },
  // the first comma goes missing
  comma: { field: 'rules', apply(t) {
    const i = visible(t).find((p) => t[p] === ',');
    return i == null ? null : t.slice(0, i) + t.slice(i + 1);
  } },
  // one digit of power/toughness changes: 3/3 -> 3/4
  pt: { field: 'pt', apply(t) {
    const i = visible(t).reverse().find((p) => /[0-9]/.test(t[p]));
    if (i == null) return null;
    return t.slice(0, i) + (t[i] === '9' ? '8' : String(Number(t[i]) + 1)) + t.slice(i + 1);
  } },
  // one letter of the name
  title: { field: 'title', apply(t) {
    const i = visible(t).filter((p) => /[a-z]/.test(t[p])).pop();
    if (i == null) return null;
    return t.slice(0, i) + (t[i] === 'o' ? 'a' : 'o') + t.slice(i + 1);
  } },
};

/** The face whose text the fixture shows. */
function face(card, side) {
  return side === 'back' ? card?.sfDFC?.other : card;
}

/**
 * Changed copies of the fixtures: up to `per` cards for each kind of change, spread across the list.
 * Each copy keeps its fixture's key (so it is compared with that fixture's reference) and says what changed.
 */
function mutations(list, { per = 25, kinds = Object.keys(KINDS) } = {}) {
  const out = [];
  for (const kind of kinds) {
    const k = KINDS[kind];
    const candidates = [];
    for (const f of list) {
      const text = face(f.card, f.side)?.text?.[k.field]?.text;
      if (typeof text !== 'string' || !text.trim()) continue;
      const changed = k.apply(text);
      if (changed != null && changed !== text) candidates.push({ f, changed });
    }
    const step = Math.max(1, candidates.length / per);
    for (let n = 0; n < Math.min(per, candidates.length); n++) {
      const { f, changed } = candidates[Math.floor(n * step)];
      const card = JSON.parse(JSON.stringify(f.card));
      face(card, f.side).text[k.field].text = changed;
      out.push({ ...f, card, mutation: { kind, field: k.field, from: face(f.card, f.side).text[k.field].text, to: changed } });
    }
  }
  return out;
}

module.exports = { mutations, KINDS, visible };

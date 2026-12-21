/*
 * Deck overview: colour donut, mana curve, card types and averages for one deck, in the
 * dashboard's style. Plain DOM and SVG, no libraries; a 100-card deck draws in well under a
 * millisecond of script time.
 *
 * The numbers come from SpellforgeCore.deckStats (studio-core.js), so the panel always agrees
 * with the deck list. The few extra numbers it needs (on-curve chances, donut slices) are the
 * pure functions below, exported for the unit tests (test/deck-stats.test.js).
 *
 *   const panel = SpellforgeDeckStats.render(containerEl, cards, { onFilter, filter });
 *   panel.update(cards);        // after the deck changes
 *   panel.setFilter({ mv: 3 }); // keep the panel in step with a filter set elsewhere
 *   panel.destroy();
 *
 * cards: [{ key, name, count, manaCost: '{2}{w}', type: 'Creature — Elf', board, mv?, colors? }]
 * (board 'commander' | 'main' or missing | 'side' | 'maybe'; side and maybe are not counted).
 * onFilter({ mv } | { color } | null) runs when a curve bar or a colour is tapped (tap again
 * to clear). mv 7 means 7 or more; color is W, U, B, R, G or C.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SpellforgeDeckStats = api;
})(typeof self !== 'undefined' ? self : this, (root) => {
  'use strict';
  const COLORS = ['W', 'U', 'B', 'R', 'G', 'C'];
  const NAMES = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colorless', M: 'Multicolor' };
  // Swatches that read on the dark surface; black is a warm grey so it does not vanish.
  const SWATCH = { W: '#efe3bd', U: '#5fa8de', B: '#a89a94', R: '#e3705a', G: '#62b072', C: '#8b93a0', M: '#d7ab58' };
  const TYPE_ORDER = ['Creature', 'Planeswalker', 'Battle', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Land', 'Other'];
  const TYPE_PLURAL = { Creature: 'Creatures', Planeswalker: 'Planeswalkers', Battle: 'Battles', Instant: 'Instants', Sorcery: 'Sorceries', Artifact: 'Artifacts', Enchantment: 'Enchantments', Land: 'Lands', Other: 'Other' };

  // ------------------------------------------------------------------ pure helpers
  /** ln(n choose k). */
  function lnChoose(n, k) {
    if (k < 0 || k > n) return -Infinity;
    k = Math.min(k, n - k);
    let s = 0;
    for (let i = 1; i <= k; i++) s += Math.log((n - k + i) / i);
    return s;
  }
  /** Chance of at least `need` hits in `draws` cards from a deck of `size` with `hits` successes. */
  function atLeast(size, hits, draws, need) {
    size = Math.floor(size);
    hits = Math.max(0, Math.min(size, Math.floor(hits)));
    draws = Math.max(0, Math.min(size, Math.floor(draws)));
    if (need <= 0) return 1;
    if (need > draws || need > hits) return 0;
    const total = lnChoose(size, draws);
    let p = 0;
    for (let k = need; k <= Math.min(hits, draws); k++) p += Math.exp(lnChoose(hits, k) + lnChoose(size - hits, draws - k) - total);
    return Math.max(0, Math.min(1, p));
  }
  /**
   * Chance to have `mv` lands by turn `mv` (opening 7, plus a draw each turn after the first
   * on the play, every turn on the draw). Mana value 0 is always castable.
   */
  function onCurveChance(deckSize, lands, mv, { onDraw = false } = {}) {
    mv = Math.max(0, Math.ceil(mv));
    if (mv === 0) return 1;
    if (!deckSize || !lands) return 0;
    return atLeast(deckSize, lands, 7 + mv - 1 + (onDraw ? 1 : 0), mv);
  }
  /**
   * Donut slices from counts { W: 12, U: 0, ... }: [{ key, value, share, start, end }] with
   * start/end as fractions of the circle (0..1). Empty colours are left out.
   */
  function donut(counts, keys = COLORS) {
    const total = keys.reduce((s, k) => s + (counts[k] || 0), 0);
    const out = [];
    let at = 0;
    if (!total) return out;
    for (const k of keys) {
      const v = counts[k] || 0;
      if (!v) continue;
      const share = v / total;
      out.push({ key: k, value: v, share, start: at, end: at + share });
      at += share;
    }
    return out;
  }
  /** Whole-number percentages that add up to 100 (largest remainder), keyed like the input. */
  function percents(counts, keys = Object.keys(counts)) {
    const total = keys.reduce((s, k) => s + (counts[k] || 0), 0);
    const out = {};
    if (!total) {
      for (const k of keys) out[k] = 0;
      return out;
    }
    const raw = keys.map((k) => ({ k, v: ((counts[k] || 0) * 100) / total }));
    let left = 100;
    for (const r of raw) left -= out[r.k] = Math.floor(r.v);
    raw.sort((a, b) => (b.v - Math.floor(b.v)) - (a.v - Math.floor(a.v)));
    for (const r of raw) if (left > 0 && counts[r.k]) (out[r.k] += 1), left--;
    return out;
  }
  /** One decimal, no trailing ".0": 2.25 -> "2.3", 2 -> "2". */
  const num = (v) => {
    const s = (Math.round(v * 10) / 10).toFixed(1);
    return s.endsWith('.0') ? s.slice(0, -2) : s;
  };
  const sameFilter = (a, b) => (!a && !b) || (!!a && !!b && a.mv === b.mv && a.color === b.color);

  /** Stats for card objects, through SpellforgeCore.deckStats. */
  function statsFor(cards, core) {
    const byKey = new Map();
    const entries = [];
    (cards || []).forEach((c, i) => {
      const key = c.key != null ? String(c.key) : `#${i}`;
      if (!byKey.has(key)) byKey.set(key, { type: c.type || '', mana: c.manaCost || c.mana || '', mv: typeof c.mv === 'number' ? c.mv : undefined, colors: c.colors || [], rarity: c.rarity || '' });
      entries.push({ key, count: c.count == null ? 1 : c.count, board: c.board });
    });
    return core.deckStats(entries, (k) => byKey.get(k) || null);
  }

  const GROUPS = ['W', 'U', 'B', 'R', 'G', 'M', 'C'];
  const BASIC = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G', Wastes: 'C' };
  /**
   * The colours of mana a land can make: from "Add {G}" / "Add {C}" / "any color" in its rules
   * text when the card object has it, otherwise from basic land types on the type line.
   * "Any color" lands count for anyColor (the deck's own colours, from extras()).
   */
  function landColors(card, core, anyColor = COLORS.slice(0, 5)) {
    const out = new Set();
    const rules = String(card.rules || '');
    for (const m of rules.matchAll(/\badd\b([^.\n]*)/gi)) {
      if (/any (one )?colou?r|mana of any type/i.test(m[1])) anyColor.forEach((k) => out.add(k));
      for (const sym of core.manaSymbols(m[1])) {
        const cs = core.symbolColors(sym);
        if (sym === 'c') out.add('C');
        cs.forEach((k) => out.add(k));
      }
    }
    if (!out.size) for (const [t, k] of Object.entries(BASIC)) if (new RegExp(`\\b${t}\\b`, 'i').test(card.type || '')) out.add(k);
    return COLORS.filter((k) => out.has(k));
  }
  /**
   * Numbers deckStats does not give: the curve split by colour group (W/U/B/R/G, M = gold,
   * C = colourless; nonland, 0..7+) and how many lands make each colour. Main deck and commander.
   */
  function extras(cards, core) {
    const curveColors = Array.from({ length: 8 }, () => ({ W: 0, U: 0, B: 0, R: 0, G: 0, M: 0, C: 0 }));
    const landMana = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    const deckColors = new Set();
    const lands = [];
    for (const c of cards || []) {
      const n = Math.max(0, Math.floor(Number(c.count == null ? 1 : c.count) || 0));
      if (!n || c.board === 'side' || c.board === 'maybe') continue;
      const type = String(c.type || '');
      if (/\bLand\b/i.test(type)) {
        lands.push([c, n]);
        continue;
      }
      const syms = core.manaSymbols(c.manaCost || c.mana || '');
      const mv = typeof c.mv === 'number' ? c.mv : core.manaValue(syms);
      const colors = c.colors && c.colors.length ? c.colors : COLORS.slice(0, 5).filter((k) => syms.some((x) => core.symbolColors(x).includes(k)));
      colors.forEach((k) => deckColors.add(k));
      curveColors[Math.min(7, Math.max(0, Math.floor(mv)))][colors.length > 1 ? 'M' : colors[0] || 'C'] += n;
    }
    const any = COLORS.slice(0, 5).filter((k) => deckColors.has(k));
    for (const [c, n] of lands) for (const k of landColors(c, core, any)) landMana[k] += n;
    return { curveColors, landMana };
  }

  // ------------------------------------------------------------------ DOM
  const CSS = `
.sf-ds { container-type: inline-size; width: 100%; color: var(--sf-text); font: 400 .9375rem/1.45 var(--sf-font); }
.sf-ds *, .sf-ds *::before, .sf-ds *::after { box-sizing: border-box; }
.sf-ds button { font: inherit; color: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
.sf-ds :focus-visible { outline: 2px solid var(--sf-accent); outline-offset: 2px; }
.sf-ds-grid { display: grid; gap: 12px; grid-template-columns: 1fr; }
@container (min-width: 700px) {
  .sf-ds-grid { grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr); }
  .sf-ds-wide { grid-column: 1 / -1; }
}
.sf-ds-box { background: var(--sf-surface); border: 1px solid var(--sf-border-soft); border-radius: var(--sf-r); padding: 14px 16px 16px; min-width: 0; }
.sf-ds-h { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin: 0 0 12px; }
.sf-ds-h b { font: 700 .9375rem/1.2 var(--sf-font-head); letter-spacing: .01em; }
.sf-ds-h small { color: var(--sf-text-3); font-size: .75rem; }
.sf-ds-clear { border: 0; background: none; padding: 2px 4px; margin: -2px -4px; border-radius: 6px; color: var(--sf-accent); font-size: .75rem !important; font-weight: 600; }
/* key numbers */
.sf-ds-kpis { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-bottom: 12px; }
@container (min-width: 520px) { .sf-ds-kpis { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
.sf-ds-kpi { background: var(--sf-surface); border: 1px solid var(--sf-border-soft); border-radius: var(--sf-r-sm); padding: 10px 12px; min-width: 0; }
.sf-ds-kpi b { display: block; font: 700 1.375rem/1.15 var(--sf-font-head); font-variant-numeric: tabular-nums; }
.sf-ds-kpi span { display: block; color: var(--sf-text-2); font-size: .75rem; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sf-ds-pips { display: flex; gap: 4px; height: 1.6rem; align-items: center; }
.sf-ds-pip { width: 18px; height: 18px; border-radius: 50%; display: grid; place-items: center; font: 800 .625rem/1 var(--sf-font-head); color: #15151a; flex: none; }
/* mana curve */
.sf-ds-curve { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 4px; align-items: end; }
.sf-ds-col { display: flex; flex-direction: column; align-items: stretch; gap: 6px; border: 0; background: none; padding: 6px 2px 4px; border-radius: 10px; min-width: 0; transition: background var(--sf-fast) var(--sf-ease); }
.sf-ds-col:hover { background: #ffffff08; }
.sf-ds-col[aria-pressed="true"] { background: var(--sf-accent-soft); }
.sf-ds-col:disabled { cursor: default; }
.sf-ds-n { font: 700 .75rem/1 var(--sf-font-head); color: var(--sf-text-2); text-align: center; font-variant-numeric: tabular-nums; min-height: 12px; }
.sf-ds-bar { position: relative; height: 132px; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; }
.sf-ds-stack { width: min(34px, 78%); display: flex; flex-direction: column-reverse; border-radius: 6px 6px 3px 3px; overflow: hidden; }
.sf-ds-perm { background: #8d8a98; }
.sf-ds-spell { background: #55535f; }
.sf-ds-col[aria-pressed="true"] .sf-ds-perm { background: var(--sf-accent); }
.sf-ds-col[aria-pressed="true"] .sf-ds-spell { background: #9c7d43; }
.sf-ds-col[aria-pressed="true"] .sf-ds-n { color: var(--sf-accent); }
.sf-ds-base { border-top: 1px solid var(--sf-border); margin-top: -1px; }
.sf-ds-mv { text-align: center; font: 700 .8125rem/1 var(--sf-font-head); color: var(--sf-text); }
.sf-ds-col:disabled .sf-ds-mv { color: var(--sf-text-3); opacity: .6; }
.sf-ds-mv small { display: block; font: 600 .5625rem/1 var(--sf-font); color: var(--sf-text-3); letter-spacing: .06em; margin-bottom: 2px; }
.sf-ds-legend { display: flex; flex-wrap: wrap; gap: 6px 14px; margin-top: 10px; color: var(--sf-text-2); font-size: .75rem; }
.sf-ds-legend i { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 6px; vertical-align: -1px; }
.sf-ds .sf-ds-note { margin-top: 10px; padding: 10px 12px; border-radius: var(--sf-r-sm); background: var(--sf-raised); color: var(--sf-text-2); font-size: .8125rem; }
.sf-ds-note b { color: var(--sf-text); font-weight: 700; }
.sf-ds-seg { display: inline-flex; padding: 2px; border-radius: 9px; background: var(--sf-raised); border: 1px solid var(--sf-border-soft); margin-left: auto; }
.sf-ds-seg button { border: 0; background: none; padding: 4px 10px; min-height: 28px; border-radius: 7px; font-size: .75rem; font-weight: 600; color: var(--sf-text-2); }
.sf-ds-seg button[aria-pressed="true"] { background: var(--sf-raised-2); color: var(--sf-text); }
.sf-ds-h .sf-ds-clear { margin-left: auto; }
.sf-ds-h .sf-ds-clear + .sf-ds-seg { margin-left: 4px; }
.sf-ds-h { align-items: center; }
.sf-ds-bycolor i + i { box-shadow: 0 -1px 0 #0006 inset; }
.sf-ds .sf-ds-cap { margin-top: 10px; color: var(--sf-text-3); font-size: .75rem; }
/* colours */
.sf-ds-colors { display: flex; align-items: center; gap: 16px; }
.sf-ds-donut { flex: none; width: 128px; height: 128px; position: relative; }
.sf-ds-donut svg { width: 100%; height: 100%; transform: rotate(-90deg); overflow: visible; }
.sf-ds-donut circle { fill: none; transition: stroke-width var(--sf-fast) var(--sf-ease), opacity var(--sf-fast) var(--sf-ease); }
.sf-ds-donut .sf-ds-dim { opacity: .3; }
.sf-ds-mid { position: absolute; inset: 0; display: grid; place-content: center; text-align: center; pointer-events: none; }
.sf-ds-mid b { font: 800 1.375rem/1 var(--sf-font-head); font-variant-numeric: tabular-nums; }
.sf-ds-mid span { color: var(--sf-text-3); font-size: .6875rem; margin-top: 3px; }
.sf-ds-clist { list-style: none; margin: 0; padding: 0; flex: 1; min-width: 0; display: grid; gap: 2px; }
.sf-ds-crow { width: 100%; display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; gap: 10px; align-items: center; border: 0; background: none; padding: 6px 8px; border-radius: 8px; text-align: left; min-height: 36px; }
.sf-ds-crow:hover { background: #ffffff08; }
.sf-ds-crow[aria-pressed="true"] { background: var(--sf-accent-soft); }
.sf-ds-crow span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: .8125rem; }
.sf-ds-crow span small { color: var(--sf-text-3); font-size: .6875rem; margin-left: 6px; }
.sf-ds-crow b { font: 700 .875rem/1 var(--sf-font-head); font-variant-numeric: tabular-nums; }
.sf-ds .sf-ds-none { color: var(--sf-text-3); font-size: .8125rem; padding: 18px 0; text-align: center; }
@container (max-width: 420px) {
  .sf-ds-colors { gap: 10px; }
  .sf-ds-donut { width: 104px; height: 104px; }
  .sf-ds-crow { gap: 8px; padding: 6px 4px; }
  .sf-ds-crow span { white-space: normal; line-height: 1.2; }
  .sf-ds-crow span small { display: block; margin: 2px 0 0; }
}
/* types */
.sf-ds-types { display: grid; gap: 8px; }
@container (min-width: 700px) { .sf-ds-types { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px 24px; } }
.sf-ds-type { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 8px; font-size: .8125rem; }
.sf-ds-type b { font: 700 .8125rem/1.2 var(--sf-font-head); font-variant-numeric: tabular-nums; }
.sf-ds-type span:first-child { color: var(--sf-text-2); }
.sf-ds-track { grid-column: 1 / -1; height: 6px; border-radius: 3px; background: var(--sf-raised-2); overflow: hidden; }
.sf-ds-track i { display: block; height: 100%; border-radius: 3px; background: var(--sf-accent); }
.sf-ds .sf-ds-avg { grid-column: 1 / -1; color: var(--sf-text-2); font-size: .8125rem; margin-top: 12px; }
.sf-ds-avg b { color: var(--sf-text); }
`;
  function injectCss(doc) {
    if (doc.getElementById('sf-ds-css')) return;
    const st = doc.createElement('style');
    st.id = 'sf-ds-css';
    st.textContent = CSS;
    doc.head.append(st);
  }
  function el(doc, tag, attrs, ...kids) {
    const e = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k === 'html') e.innerHTML = v;
      else if (k === 'style') e.style.cssText = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : doc.createTextNode(String(k)));
    return e;
  }
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const pct = (p) => `${Math.round(p * 100)}%`;

  function render(container, cards, opts = {}) {
    const doc = container.ownerDocument || document;
    const core = opts.core || root.SpellforgeCore;
    if (!core || !core.deckStats) throw new Error('deck-stats.js needs studio-core.js loaded first');
    injectCss(doc);
    let list = cards || [];
    let filter = opts.filter && (opts.filter.mv != null || opts.filter.color) ? { ...opts.filter } : null;
    let s = null;
    let x = null;
    let mode = 'type';
    try { mode = root.localStorage?.getItem('sf-ds-curve') === 'color' ? 'color' : 'type'; } catch {}
    const setMode = (m) => {
      mode = m;
      try { root.localStorage?.setItem('sf-ds-curve', m); } catch {}
      draw();
    };
    const rootEl = el(doc, 'section', { class: 'sf-ds', 'aria-label': 'Deck overview' });
    container.replaceChildren(rootEl);

    const pick = (f) => {
      filter = sameFilter(filter, f) ? null : f;
      draw();
      opts.onFilter?.(filter ? { ...filter } : null);
    };

    function kpis() {
      const nonland = s.main - s.lands - s.missing;
      const colorPips = s.colors.length
        ? el(doc, 'div', { class: 'sf-ds-pips', 'aria-label': s.colors.map((k) => NAMES[k]).join(', ') }, s.colors.map((k) => el(doc, 'i', { class: 'sf-ds-pip', style: `background:${SWATCH[k]}`, text: k })))
        : el(doc, 'b', { text: '\u2014' });
      const kpi = (value, label, cls) => el(doc, 'div', { class: `sf-ds-kpi ${cls || ''}` }, value.nodeType ? value : el(doc, 'b', { text: value }), el(doc, 'span', { text: label }));
      return el(doc, 'div', { class: 'sf-ds-kpis' },
        kpi(String(s.main), s.side ? `Cards \u00b7 ${s.side} in sideboard` : 'Cards in deck', 'sf-ds-k-cards'),
        kpi(String(s.lands), `Lands \u00b7 ${plural(Math.max(0, nonland), 'spell')}`, 'sf-ds-k-lands'),
        kpi(num(s.avgMv), 'Average mana value', 'sf-ds-k-avg'),
        kpi(colorPips, s.colors.length ? s.colors.map((k) => NAMES[k]).join(' \u00b7 ') : 'No colours yet', 'sf-ds-k-colors'));
    }

    function curve() {
      const box = el(doc, 'div', { class: 'sf-ds-box sf-ds-curvebox' });
      const top = Math.max(1, ...s.curve.map((b) => b.permanents + b.spells));
      const byColor = mode === 'color';
      const seg = el(doc, 'div', { class: 'sf-ds-seg', role: 'group', 'aria-label': 'Color the curve by' },
        ...[['type', 'Type'], ['color', 'Color']].map(([m, t]) => el(doc, 'button', { type: 'button', 'data-mode': m, 'aria-pressed': String(mode === m), text: t, onclick: () => setMode(m) })));
      const head = el(doc, 'div', { class: 'sf-ds-h' }, el(doc, 'b', { text: 'Mana curve' }), seg);
      if (filter && filter.mv != null) seg.before(el(doc, 'button', { type: 'button', class: 'sf-ds-clear', text: 'Show all', onclick: () => pick(null) }));
      box.append(head);
      const row = el(doc, 'div', { class: 'sf-ds-curve', role: 'group', 'aria-label': 'Mana curve' });
      s.curve.forEach((b, mv) => {
        const n = b.permanents + b.spells;
        const label = mv === 7 ? '7+' : String(mv);
        const on = !!filter && filter.mv === mv;
        const cc = x.curveColors[mv];
        const cn = GROUPS.reduce((a, k) => a + cc[k], 0) || 1;
        const stack = el(doc, 'div', { class: `sf-ds-stack${byColor ? ' sf-ds-bycolor' : ''}`, style: `height:${n ? Math.max(4, Math.round((n / top) * 100)) : 0}%` },
          byColor
            ? GROUPS.slice().reverse().map((k) => (cc[k] ? el(doc, 'i', { style: `height:${(cc[k] / cn) * 100}%;background:${SWATCH[k]}`, title: `${NAMES[k]}: ${cc[k]}` }) : null))
            : [b.permanents ? el(doc, 'i', { class: 'sf-ds-perm', style: `height:${(b.permanents / n) * 100}%` }) : null,
              b.spells ? el(doc, 'i', { class: 'sf-ds-spell', style: `height:${(b.spells / n) * 100}%` }) : null]);
        row.append(el(doc, 'button', {
          type: 'button', class: 'sf-ds-col', 'data-mv': mv, 'aria-pressed': String(on), disabled: !n && !on,
          'aria-label': `Mana value ${label}: ${plural(n, 'card')} (${b.permanents} permanents, ${b.spells} spells)`,
          onclick: () => pick({ mv }),
        }, el(doc, 'span', { class: 'sf-ds-n', text: n ? String(n) : '' }), el(doc, 'div', { class: 'sf-ds-bar' }, stack), el(doc, 'div', { class: 'sf-ds-base' }), el(doc, 'span', { class: 'sf-ds-mv', html: `<small>MV</small>${label}` })));
      });
      const legend = byColor
        ? GROUPS.filter((k) => x.curveColors.some((c) => c[k])).map((k) => el(doc, 'span', { html: `<i style="background:${SWATCH[k]}"></i>${k === 'M' ? 'Gold' : NAMES[k]}` }))
        : [el(doc, 'span', { html: '<i style="background:#8d8a98"></i>Permanents' }), el(doc, 'span', { html: '<i style="background:#55535f"></i>Spells' })];
      box.append(row, el(doc, 'div', { class: 'sf-ds-legend' }, legend, el(doc, 'span', { text: 'Lands are not on the curve' })));
      if (filter && filter.mv != null) {
        const b = s.curve[filter.mv];
        const n = b.permanents + b.spells;
        const label = filter.mv === 7 ? '7 or more' : String(filter.mv);
        const chance = onCurveChance(s.main - s.missing, s.lands, filter.mv);
        const parts = [`<b>${plural(n, 'card')}</b> at mana value ${label}: ${b.permanents} permanent${b.permanents === 1 ? '' : 's'}, ${b.spells} spell${b.spells === 1 ? '' : 's'}.`];
        if (filter.mv === 0) parts.push('These can always be cast on turn 0.');
        else if (s.lands) parts.push(`With ${plural(s.lands, 'land')}, you have a <b>${pct(chance)}</b> chance to hit ${filter.mv} land${filter.mv === 1 ? '' : 's'} by turn ${filter.mv} on the play.`);
        box.append(el(doc, 'p', { class: 'sf-ds-note', 'aria-live': 'polite', html: parts.join(' ') }));
      }
      return box;
    }

    function colors() {
      const box = el(doc, 'div', { class: 'sf-ds-box sf-ds-colorbox' });
      const head = el(doc, 'div', { class: 'sf-ds-h' }, el(doc, 'b', { text: 'Colors' }));
      if (filter && filter.color) head.append(el(doc, 'button', { type: 'button', class: 'sf-ds-clear', text: 'Show all', onclick: () => pick(null) }));
      else head.append(el(doc, 'small', { text: 'Mana symbols in costs' }));
      box.append(head);
      const pips = s.pips;
      const totalPips = COLORS.reduce((a, k) => a + (pips[k] || 0), 0);
      const shown = COLORS.filter((k) => pips[k] || s.cardsByColor[k] || x.landMana[k]);
      if (!shown.length) {
        box.append(el(doc, 'p', { class: 'sf-ds-none', text: 'No mana costs yet.' }));
        return box;
      }
      const share = percents(pips, COLORS);
      const wrap = el(doc, 'div', { class: 'sf-ds-colors' });
      // donut
      const R = 54, C = 2 * Math.PI * R, GAP = 0.006;
      const slices = donut(pips);
      const lands = x.landMana;
      const landTotal = COLORS.reduce((a, k) => a + lands[k], 0);
      const ns = 'http://www.w3.org/2000/svg';
      const svgEl = doc.createElementNS(ns, 'svg');
      svgEl.setAttribute('viewBox', '0 0 128 128');
      svgEl.setAttribute('aria-hidden', 'true');
      const ring = (stroke, w, from, len, dim, r = R) => {
        const c = doc.createElementNS(ns, 'circle');
        for (const [k, v] of Object.entries({ cx: 64, cy: 64, r, stroke, 'stroke-width': w, 'stroke-dasharray': `${len} ${C}`, 'stroke-dashoffset': String(-from) })) c.setAttribute(k, v);
        if (dim) c.setAttribute('class', 'sf-ds-dim');
        svgEl.append(c);
      };
      ring('var(--sf-raised-2)', 12, 0, C);
      for (const sl of slices) {
        const gap = slices.length > 1 ? GAP * C : 0;
        const on = filter && filter.color === sl.key;
        ring(SWATCH[sl.key], on ? 17 : 12, sl.start * C + gap / 2, Math.max(0.5, sl.share * C - gap), filter && filter.color && !on);
      }
      if (landTotal) {
        // Inner ring: the mana the lands make (a dual land counts for both colours).
        const R2 = 40, C2 = 2 * Math.PI * R2;
        for (const sl of donut(lands)) {
          const gap = GAP * C2;
          ring(SWATCH[sl.key], 7, sl.start * C2 + gap / 2, Math.max(0.5, sl.share * C2 - gap), filter && filter.color && filter.color !== sl.key, R2);
        }
      }
      const mid = el(doc, 'div', { class: 'sf-ds-mid' }, el(doc, 'b', { text: String(totalPips) }), el(doc, 'span', { text: totalPips === 1 ? 'symbol' : 'symbols' }));
      wrap.append(el(doc, 'div', { class: 'sf-ds-donut' }, svgEl, mid));
      // legend (each row filters the list)
      const ul = el(doc, 'ul', { class: 'sf-ds-clist' });
      for (const k of shown) {
        const on = !!filter && filter.color === k;
        const cardsN = s.cardsByColor[k] || 0;
        const landsN = x.landMana[k] || 0;
        ul.append(el(doc, 'li', null, el(doc, 'button', {
          type: 'button', class: 'sf-ds-crow', 'data-color': k, 'aria-pressed': String(on),
          'aria-label': `${NAMES[k]}: ${share[k]}% of mana symbols, ${plural(cardsN, 'card')}${landsN ? `, ${plural(landsN, 'land')} make it` : ''}`,
          onclick: () => pick({ color: k }),
        }, el(doc, 'i', { class: 'sf-ds-pip', style: `background:${SWATCH[k]}`, text: k }), el(doc, 'span', { html: `${NAMES[k]}<small>${plural(cardsN, 'card')}${landsN ? ` \u00b7 ${plural(landsN, 'land')}` : ''}</small>` }), el(doc, 'b', { text: pips[k] ? `${share[k]}%` : '\u2013' }))));
      }
      wrap.append(ul);
      box.append(wrap);
      if (landTotal) box.append(el(doc, 'p', { class: 'sf-ds-cap', text: 'Outer ring: mana symbols in your costs. Inner ring: the colours your lands make.' }));
      return box;
    }

    function types() {
      const box = el(doc, 'div', { class: 'sf-ds-box sf-ds-typebox sf-ds-wide' });
      box.append(el(doc, 'div', { class: 'sf-ds-h' }, el(doc, 'b', { text: 'Card types' }), el(doc, 'small', { text: s.missing ? `${plural(s.missing, 'card')} not in your library` : '' })));
      const counted = TYPE_ORDER.filter((t) => s.types[t]);
      const top = Math.max(1, ...counted.map((t) => s.types[t]));
      const grid = el(doc, 'div', { class: 'sf-ds-types' });
      if (!counted.length) grid.append(el(doc, 'p', { class: 'sf-ds-none', text: 'Add cards to see the breakdown.' }));
      for (const t of counted) {
        const n = s.types[t];
        grid.append(el(doc, 'div', { class: 'sf-ds-type', 'aria-label': `${TYPE_PLURAL[t]}: ${n}` }, el(doc, 'span', { text: TYPE_PLURAL[t] }), el(doc, 'b', { text: String(n) }), el(doc, 'div', { class: 'sf-ds-track' }, el(doc, 'i', { style: `width:${(n / top) * 100}%` }))));
      }
      box.append(grid);
      if (s.main - s.missing > 0) {
        box.append(el(doc, 'p', { class: 'sf-ds-avg', html: `Average mana value <b>${num(s.avgMvWithLands)}</b> with lands and <b>${num(s.avgMv)}</b> without. Median <b>${num(s.medianMv)}</b> without lands. Total mana value <b>${num(s.totalMv)}</b>.` }));
      }
      return box;
    }

    function draw() {
      s = statsFor(list, core);
      x = extras(list, core);
      // A filter for a bar or colour that no longer has cards is dropped quietly.
      if (filter && filter.mv != null && !(s.curve[filter.mv] && s.curve[filter.mv].permanents + s.curve[filter.mv].spells)) filter = null;
      if (filter && filter.color && !(s.pips[filter.color] || s.cardsByColor[filter.color])) filter = null;
      rootEl.replaceChildren(kpis(), el(doc, 'div', { class: 'sf-ds-grid' }, curve(), colors(), types()));
    }
    draw();

    return {
      el: rootEl,
      get stats() { return s; },
      get filter() { return filter ? { ...filter } : null; },
      update(next) {
        const before = filter;
        list = next || [];
        draw();
        if (!sameFilter(before, filter)) opts.onFilter?.(filter ? { ...filter } : null);
      },
      setFilter(f) {
        filter = f && (f.mv != null || f.color) ? { ...f } : null;
        draw();
      },
      destroy() {
        rootEl.remove();
      },
    };
  }

  return { render, statsFor, extras, landColors, onCurveChance, atLeast, donut, percents, num, SWATCH, NAMES };
});

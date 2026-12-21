/*
 * Spellforge decks: the Decks area of the Sets tab, and a deck's own page.
 *
 * A deck is a list of library cards with copies, split into commander, main deck, sideboard
 * and maybeboard (studio-store.js keeps them in localStorage 'sf-decks', the same list the
 * editor's deck list import, its Print / Tabletop Simulator deck bar and Sync use). A deck page
 * shows the overview (deck-stats.js: colours, mana curve, types), the list grouped by type with
 * copy counts, and adds cards from the library by tapping or by pasting a list.
 *
 * Registered into the dashboard (dash.js) like dash-screens.js.
 */
(() => {
  const CSS = `
.sf-dash .sf-k-seg { display: inline-flex; gap: 2px; padding: 3px; margin: 0 0 16px; border-radius: 12px; background: var(--sf-surface); border: 1px solid var(--sf-border-soft); }
.sf-dash .sf-k-seg button { min-height: 36px; padding: 0 16px; border: 0; border-radius: 9px; background: none; color: var(--sf-text-2); font: 600 .875rem var(--sf-font); }
.sf-dash .sf-k-seg button[aria-pressed="true"] { background: var(--sf-raised-2); color: var(--sf-text); box-shadow: 0 1px 0 rgba(255,255,255,.04) inset; }
.sf-dash .sf-k-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
@media (min-width: 560px) { .sf-dash .sf-k-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (min-width: 900px) { .sf-dash .sf-k-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
.sf-dash .sf-k-tile { position: relative; display: flex; flex-direction: column; padding: 0; overflow: hidden; text-align: left; border-radius: var(--sf-r); border: 1px solid var(--sf-border-soft); background: var(--sf-surface); color: var(--sf-text); font: inherit; }
.sf-dash .sf-k-tile:hover { border-color: var(--sf-border); }
.sf-dash .sf-k-tile:focus-visible { outline: 2px solid var(--sf-accent); outline-offset: 2px; }
.sf-dash .sf-k-cover { position: relative; aspect-ratio: 4 / 3; background: var(--sf-raised) center / cover no-repeat; display: grid; place-items: center; color: var(--sf-text-3); overflow: hidden; }
.sf-dash .sf-k-cover img { position: absolute; inset: 0; width: 100%; height: 160%; object-fit: cover; object-position: 50% 12%; }
.sf-dash .sf-k-cover::after { content: ""; position: absolute; inset: 0; background: linear-gradient(180deg, transparent 45%, rgba(20,20,25,.85)); }
.sf-dash .sf-k-cover .sf-i { width: 34px; height: 34px; }
.sf-dash .sf-k-tile-pips { position: absolute; z-index: 1; left: 10px; bottom: 8px; display: flex; gap: 3px; }
.sf-dash .sf-k-tile-txt { display: flex; flex-direction: column; gap: 2px; padding: 10px 12px 12px; min-width: 0; }
.sf-dash .sf-k-tile-name { font-weight: 650; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sf-dash .sf-k-tile-sub { font-size: .8125rem; color: var(--sf-text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sf-dash .sf-k-new .sf-k-cover { background: var(--sf-bg); border-bottom: 1px dashed var(--sf-border); }
.sf-dash .sf-k-new .sf-k-cover::after { display: none; }

.sf-k-pip { display: inline-grid; place-items: center; flex: none; width: var(--sf-k-pip, 16px); height: var(--sf-k-pip, 16px); border-radius: 50%; font: 800 calc(var(--sf-k-pip, 16px) * .62)/1 var(--sf-font); color: #16161a; box-shadow: 0 1px 1px rgba(0,0,0,.45); }
.sf-k-pip-W { background: #f3e9c8; } .sf-k-pip-U { background: #6fb3e8; } .sf-k-pip-B { background: #a99bb1; } .sf-k-pip-R { background: #ec7f5f; } .sf-k-pip-G { background: #6cc08d; } .sf-k-pip-C, .sf-k-pip-N { background: #c9c4bb; }
.sf-k-pip-S { background: #dfe8ee; }
.sf-k-cost { display: inline-flex; gap: 2px; align-items: center; }
.sf-dash .sf-k-tile-pips .sf-k-pip { --sf-k-pip: 18px; }

.sf-dash .sf-k-hero { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; margin: -4px 0 16px; color: var(--sf-text-2); font-size: .875rem; }
.sf-dash .sf-k-hero .sf-k-cost { --sf-k-pip: 20px; gap: 4px; }
.sf-dash .sf-k-hero p { flex-basis: 100%; margin: 0; color: var(--sf-text-2); }
.sf-dash .sf-k-format { padding: 3px 10px; border-radius: 999px; background: var(--sf-accent-soft); color: var(--sf-accent); font-weight: 650; font-size: .75rem; letter-spacing: .02em; }
.sf-dash .sf-k-goal.sf-k-off { color: var(--sf-danger); }
.sf-dash .sf-k-overview { margin-bottom: 22px; border-radius: var(--sf-r-lg); background: var(--sf-surface); border: 1px solid var(--sf-border-soft); padding: 16px; min-height: 60px; }
.sf-dash .sf-k-overview:empty { display: none; }
.sf-dash .sf-k-basic { display: flex; flex-wrap: wrap; gap: 10px 22px; }
.sf-dash .sf-k-basic b { display: block; font: 750 1.25rem var(--sf-font-head); color: var(--sf-text); }
.sf-dash .sf-k-basic span { font-size: .75rem; color: var(--sf-text-2); text-transform: uppercase; letter-spacing: .06em; }

.sf-dash .sf-k-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0 0 12px; }
.sf-dash .sf-k-bar .sf-d-grow { flex: 1; }
.sf-dash .sf-k-filter { display: flex; align-items: center; gap: 10px; margin: 0 0 12px; padding: 8px 8px 8px 14px; border-radius: 12px; background: var(--sf-accent-soft); color: var(--sf-text); font-size: .875rem; }
.sf-dash .sf-k-filter b { color: var(--sf-accent); }
.sf-dash .sf-k-filter .sf-d-btn { margin-left: auto; }

.sf-dash .sf-k-body { display: grid; gap: 20px; }
@media (min-width: 900px) { .sf-dash .sf-k-body.sf-k-has-peek { grid-template-columns: 210px minmax(0, 1fr); align-items: start; } }
.sf-dash .sf-k-peek { display: none; }
@media (min-width: 900px) and (hover: hover) {
  .sf-dash .sf-k-peek { display: block; position: sticky; top: 12px; }
  .sf-dash .sf-k-peek .sf-d-thumb { width: 100%; border-radius: 10px; box-shadow: 0 10px 30px rgba(0,0,0,.45); }
  .sf-dash .sf-k-peek p { margin: 8px 2px 0; font-size: .8125rem; color: var(--sf-text-2); }
}
.sf-dash .sf-k-board + .sf-k-board { margin-top: 8px; }
.sf-dash .sf-k-boardhead { display: flex; align-items: baseline; gap: 10px; margin: 6px 2px 10px; padding-bottom: 6px; border-bottom: 1px solid var(--sf-border-soft); }
.sf-dash .sf-k-boardhead h2 { font: 700 1.05rem var(--sf-font-head); margin: 0; }
.sf-dash .sf-k-boardhead span { color: var(--sf-text-2); font-size: .8125rem; }
.sf-dash .sf-k-cols { columns: 1; column-gap: 22px; }
@media (min-width: 640px) { .sf-dash .sf-k-cols { columns: 2; } }
@media (min-width: 1100px) { .sf-dash .sf-k-body:not(.sf-k-has-peek) .sf-k-cols { columns: 3; } }
.sf-dash .sf-k-group { break-inside: avoid; margin: 0 0 16px; }
.sf-dash .sf-k-group h3 { display: flex; align-items: center; gap: 8px; margin: 0 2px 4px; font: 650 .8125rem var(--sf-font); color: var(--sf-text-2); text-transform: uppercase; letter-spacing: .06em; }
.sf-dash .sf-k-group ul { list-style: none; margin: 0; padding: 0; }
.sf-dash .sf-k-row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto; align-items: center; gap: 6px; min-height: 40px; padding: 0 2px 0 4px; border-radius: 10px; }
.sf-dash .sf-k-row:hover, .sf-dash .sf-k-row:focus-within { background: var(--sf-surface); }
.sf-dash .sf-k-row.sf-k-missing .sf-k-name { color: var(--sf-text-3); text-decoration: line-through; }
.sf-dash .sf-k-count { display: inline-flex; align-items: center; }
.sf-dash .sf-k-count b { min-width: 22px; text-align: center; font-variant-numeric: tabular-nums; font-weight: 650; }
.sf-dash .sf-k-step { display: grid; place-items: center; width: 26px; height: 26px; padding: 0; border: 0; border-radius: 7px; background: none; color: var(--sf-text-2); font: 600 1rem/1 var(--sf-font); opacity: 0; }
.sf-dash .sf-k-row:hover .sf-k-step, .sf-dash .sf-k-row:focus-within .sf-k-step { opacity: 1; }
.sf-dash .sf-k-step:hover { background: var(--sf-raised-2); color: var(--sf-text); }
@media (hover: none) { .sf-dash .sf-k-step { opacity: 1; width: 32px; height: 32px; } .sf-dash .sf-k-row { min-height: 46px; } }
.sf-dash .sf-k-name { min-width: 0; padding: 6px 4px; border: 0; background: none; color: var(--sf-text); font: inherit; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; }
.sf-dash .sf-k-name:hover { color: var(--sf-accent-hover); }
.sf-dash .sf-k-row .sf-d-icon { width: 34px; height: 34px; min-width: 34px; min-height: 34px; color: var(--sf-text-3); }
.sf-dash .sf-k-visual { list-style: none; margin: 0 0 16px; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(118px, 1fr)); gap: 12px; }
.sf-dash .sf-k-vcard { position: relative; }
.sf-dash .sf-k-vcard > button { display: block; width: 100%; padding: 0; border: 0; background: none; border-radius: 9px; overflow: hidden; }
.sf-dash .sf-k-vcard .sf-d-thumb { width: 100%; display: block; }
.sf-dash .sf-k-vcard .sf-k-badge { position: absolute; top: 6px; left: 6px; min-width: 26px; padding: 2px 7px; border-radius: 999px; background: rgba(20,20,25,.88); border: 1px solid var(--sf-border); font-weight: 700; font-size: .8125rem; text-align: center; }
.sf-dash .sf-k-vcard.sf-k-missing { opacity: .45; }
.sf-dash .sf-k-empty-board { margin: 0 2px 16px; color: var(--sf-text-3); font-size: .875rem; }

.sf-k-add .sf-k-addtabs { margin-bottom: 10px; }
.sf-k-add .sf-k-addbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 10px; }
.sf-k-add .sf-k-addbar .sf-d-input { flex: 1 1 180px; margin: 0; }
.sf-k-add .sf-d-pick .sf-k-badge { position: absolute; top: 8px; left: 8px; min-width: 24px; padding: 1px 6px; border-radius: 999px; background: var(--sf-accent); color: var(--sf-on-accent); font-weight: 800; font-size: .75rem; text-align: center; }
.sf-k-add .sf-d-pick .sf-k-minus { position: absolute; top: 6px; right: 6px; display: grid; place-items: center; width: 26px; height: 26px; border-radius: 50%; background: rgba(20,20,25,.85); border: 1px solid var(--sf-border); color: var(--sf-text); font-weight: 700; }
.sf-k-add textarea.sf-d-input { min-height: 180px; font-family: ui-monospace, Consolas, monospace; font-size: .875rem; }
.sf-k-add .sf-k-note { color: var(--sf-text-2); font-size: .8125rem; margin: 0 0 8px; }
.sf-k-add .sf-k-note.sf-k-bad { color: var(--sf-danger); }
.sf-k-big { display: flex; flex-direction: column; align-items: center; gap: 10px; }
.sf-k-big .sf-d-thumb { width: min(300px, 72vw); border-radius: 12px; }
`;
  const FORMATS = [
    ['', 'No format', 0],
    ['commander', 'Commander', 100],
    ['brawl', 'Brawl', 60],
    ['standard', 'Standard', 60],
    ['pioneer', 'Pioneer', 60],
    ['modern', 'Modern', 60],
    ['legacy', 'Legacy', 60],
    ['vintage', 'Vintage', 60],
    ['pauper', 'Pauper', 60],
    ['limited', 'Limited (draft / sealed)', 40],
  ];
  const formatOf = (id) => FORMATS.find((f) => f[0] === id) || FORMATS[0];
  const GROUP_PLURAL = { Creature: 'Creatures', Planeswalker: 'Planeswalkers', Battle: 'Battles', Instant: 'Instants', Sorcery: 'Sorceries', Artifact: 'Artifacts', Enchantment: 'Enchantments', Land: 'Lands', Other: 'Other' };

  window.SpellforgeDash.screens((ctx) => {
    const { h, svg, esc, plural, core, studio, A, state, screens } = ctx;
    const { header, iconBtn, sectionHead, empty, thumbEl, lazyList, overlay } = ctx;
    const { go, goBack, render, toast, ask, promptText, actionSheet, openCard, rowOf } = ctx;

    if (!document.getElementById('sf-k-css')) {
      const st = document.createElement('style');
      st.id = 'sf-k-css';
      st.textContent = CSS;
      document.head.append(st);
    }

    // ---------------------------------------------------------------- helpers
    const metaOf = (key) => rowOf(key)?.meta || null;
    const statsOf = (deck) => core.deckStats(deck.cards, metaOf);
    const deckView = { view: studio.prefs().deckView || 'list', group: studio.prefs().deckGroup || 'type', filter: null, peek: null };

    /** Mana cost as coloured pips: '{2}{w}{wu}' -> [2][W][W/U]. */
    function costEl(mana) {
      const box = h('span', { class: 'sf-k-cost' });
      for (const s of core.manaSymbols(mana || '')) {
        const cs = core.symbolColors(s);
        const pip = h('span', { class: 'sf-k-pip' });
        if (/^\d+$/.test(s) || /^[xyz]$/.test(s)) {
          pip.classList.add('sf-k-pip-N');
          pip.textContent = s.toUpperCase();
        } else if (s === 'c') pip.classList.add('sf-k-pip-C');
        else if (s === 's') pip.classList.add('sf-k-pip-S');
        else if (cs.length === 1) {
          pip.classList.add(`sf-k-pip-${cs[0]}`);
          if (/^2/.test(s)) pip.textContent = '2';
          if (/p$/.test(s)) pip.textContent = 'ϕ';
        } else if (cs.length > 1) {
          const col = (k) => getComputedStyle(document.documentElement).getPropertyValue(`--sf-k-${k}`) || { W: '#f3e9c8', U: '#6fb3e8', B: '#a99bb1', R: '#ec7f5f', G: '#6cc08d' }[k];
          pip.style.background = `linear-gradient(135deg, ${col(cs[0])} 50%, ${col(cs[1])} 50%)`;
        } else pip.classList.add('sf-k-pip-N');
        pip.title = `{${s.toUpperCase()}}`;
        box.append(pip);
      }
      return box;
    }
    const colorPips = (colors) => {
      const box = h('span', { class: 'sf-k-cost', 'aria-label': colors.length ? colors.map((c) => core.COLOR_NAMES[c]).join(', ') : 'Colorless' });
      for (const c of colors.length ? colors : ['C']) box.append(h('span', { class: `sf-k-pip sf-k-pip-${c}` }));
      return box;
    };
    function coverOf(deck) {
      const pick = (key) => (key && rowOf(key)?.thumb) || null;
      if (deck.cover) {
        const t = pick(deck.cover);
        if (t) return t;
      }
      const cmd = deck.cards.find((c) => c.board === 'commander' && pick(c.key));
      if (cmd) return pick(cmd.key);
      const main = deck.cards.filter((c) => (c.board || 'main') === 'main' && pick(c.key));
      const nonland = main.find((c) => !/\bLand\b/i.test(metaOf(c.key)?.type || ''));
      return pick((nonland || main[0] || {}).key);
    }
    function deckSub(deck, s = statsOf(deck), { short = false } = {}) {
      const f = formatOf(deck.format);
      const parts = [f[0] === 'commander' || f[0] === 'brawl' ? `${s.main} / ${f[2]} cards` : plural(s.main, 'card')];
      if (s.side && !short) parts.push(`${s.side} sideboard`);
      if (f[0]) parts.push(f[1]);
      return parts.join(' · ');
    }
    function segmented(active) {
      const seg = h('div', { class: 'sf-k-seg', role: 'group', 'aria-label': 'Show' });
      for (const [id, label] of [['sets', 'Collections'], ['decks', 'Decks']]) {
        seg.append(h('button', { type: 'button', 'aria-pressed': String(id === active), text: label, onclick: () => id !== active && go(id, null, { replace: true }) }));
      }
      return seg;
    }
    const save = (deck) => {
      try {
        return studio.putDeck(deck);
      } catch (err) {
        toast(`Couldn't save the deck: ${err.message || err}`, true);
        return deck;
      }
    };
    const copiesOf = (deck, board) => deck.cards.filter((c) => (c.board || 'main') === board).reduce((a, c) => a + (c.count || 0), 0);

    // ---------------------------------------------------------------- Sets tab: Collections | Decks
    const setsScreen = screens.sets;
    screens.sets = (arg) => {
      const page = setsScreen(arg);
      // The Decks list moved to its own area; keep the collections page about collections.
      const head = page.querySelector('.sf-d-pagehead');
      head?.after(segmented('sets'));
      [...page.querySelectorAll('.sf-d-sechead')].filter((s) => s.textContent === 'Decks').forEach((s) => (s.nextElementSibling?.remove(), s.remove()));
      return page;
    };

    screens.decks = () => {
      const page = h('div', { class: 'sf-d-page' });
      const decks = studio.decks();
      page.append(header('Sets', { sub: decks.length ? plural(decks.length, 'deck') : 'Decks of your cards', actions: [iconBtn('import', 'Import a deck list (real cards from Scryfall)', () => A.editor?.('import-deck')), iconBtn('plus', 'New deck', () => newDeck())] }));
      page.append(segmented('decks'));
      if (!decks.length) {
        page.append(empty('No decks yet', 'Build a deck from the cards you made: see its colors and mana curve, then print it or send it to Tabletop Simulator.', h('div', { class: 'sf-d-btnrow' }, h('button', { type: 'button', class: 'sf-d-btn sf-d-btn-primary', html: `${svg('plus')}<span>New deck</span>`, onclick: () => newDeck() }), A.editor ? h('button', { type: 'button', class: 'sf-d-btn', html: `${svg('import')}<span>Import a deck list</span>`, onclick: () => A.editor('import-deck') }) : null)));
        return page;
      }
      const g = h('div', { class: 'sf-k-grid' });
      const sorted = decks.slice().sort((a, b) => (Date.parse(b.updatedAt || b.createdAt || '') || 0) - (Date.parse(a.updatedAt || a.createdAt || '') || 0));
      for (const d of sorted) g.append(deckTile(d));
      g.append(h('button', { type: 'button', class: 'sf-k-tile sf-k-new', onclick: () => newDeck(), html: `<div class="sf-k-cover">${svg('plus')}</div><div class="sf-k-tile-txt"><span class="sf-k-tile-name">New deck</span><span class="sf-k-tile-sub">From your saved cards</span></div>` }));
      page.append(g);
      return page;
    };
    function deckTile(d) {
      const s = statsOf(d);
      const cover = coverOf(d);
      const b = h('button', { type: 'button', class: 'sf-k-tile', 'aria-label': `${d.name}, ${deckSub(d, s)}`, onclick: () => go('deck', d.id) });
      const pic = h('div', { class: 'sf-k-cover' });
      if (cover) pic.append(h('img', { src: cover, alt: '', loading: 'lazy', decoding: 'async' }));
      else pic.innerHTML = svg('deck');
      const pips = h('span', { class: 'sf-k-tile-pips' });
      pips.append(...colorPips(s.colors).childNodes);
      pic.append(pips);
      b.append(pic, h('div', { class: 'sf-k-tile-txt' }, h('span', { class: 'sf-k-tile-name', text: d.name }), h('span', { class: 'sf-k-tile-sub', text: deckSub(d, s, { short: true }) })));
      b.addEventListener('contextmenu', (e) => (e.preventDefault(), deckMenu(d)));
      return b;
    }

    // ---------------------------------------------------------------- new / edit / delete
    function deckDialog(existing) {
      return new Promise((resolve) => {
        let out = null;
        const d = existing ? JSON.parse(JSON.stringify(existing)) : { id: studio.newDeckId(), name: '', cards: [], createdAt: new Date().toISOString(), format: '' };
        const name = h('input', { type: 'text', class: 'sf-d-input', value: d.name, maxlength: '60', 'aria-label': 'Deck name', placeholder: 'Shadow Monarch', autofocus: true });
        const fmt = h('select', { class: 'sf-d-input', 'aria-label': 'Format' });
        for (const [v, t, n] of FORMATS) fmt.append(h('option', { value: v, text: n ? `${t} (${n} cards)` : t }));
        fmt.value = d.format || '';
        const desc = h('textarea', { class: 'sf-d-input', rows: '2', maxlength: '400', 'aria-label': 'Notes (optional)', placeholder: 'Optional: game plan, combos, who it is for' });
        desc.value = d.description || '';
        const err = h('p', { class: 'sf-d-field-error', role: 'alert' });
        let o = null;
        const ok = () => {
          d.name = name.value.trim();
          if (!d.name) {
            err.textContent = 'Give the deck a name.';
            return void name.focus();
          }
          d.format = fmt.value;
          d.description = desc.value.trim();
          out = save(d);
          o.close();
        };
        const box = h(
          'form',
          { class: 'sf-d-ask sf-d-form', onsubmit: (e) => (e.preventDefault(), ok()) },
          h('h2', { class: 'sf-d-dialog-title', text: existing ? 'Edit deck' : 'New deck' }),
          h('label', { class: 'sf-d-field' }, h('span', { text: 'Name' }), name),
          h('label', { class: 'sf-d-field' }, h('span', { text: 'Format' }), fmt),
          h('label', { class: 'sf-d-field' }, h('span', { text: 'Notes' }), desc),
          err,
          h('div', { class: 'sf-d-ask-btns' }, h('button', { type: 'button', class: 'sf-d-btn', text: 'Cancel', onclick: () => o.close() }), h('button', { type: 'submit', class: 'sf-d-btn sf-d-btn-primary', text: existing ? 'Save' : 'Create deck' })),
        );
        o = overlay(box, { label: existing ? 'Edit deck' : 'New deck', kind: 'dialog', onClose: () => resolve(out) });
      });
    }
    async function newDeck() {
      const d = await deckDialog(null);
      if (d) go('deck', d.id);
    }
    async function deleteDeck(d) {
      const pick = await ask(`Delete the deck "${d.name}"?`, [{ id: 'del', label: 'Delete deck', danger: true, primary: true }, { id: 'no', label: 'Cancel' }], 'Its cards stay in your library.');
      if (pick !== 'del') return;
      studio.removeDeck(d.id);
      toast(`Deleted "${d.name}". Its cards are still in your library.`);
      if (state.route.name === 'deck') goBack();
      else render();
    }
    function deckText(d) {
      const line = (c) => `${c.count} ${c.key}`;
      const by = (b) => d.cards.filter((c) => (c.board || 'main') === b && c.count > 0);
      const out = [];
      if (by('commander').length) out.push('Commander', ...by('commander').map(line), '');
      out.push('Deck', ...by('main').map(line));
      if (by('side').length) out.push('', 'Sideboard', ...by('side').map(line));
      if (by('maybe').length) out.push('', 'Maybeboard', ...by('maybe').map(line));
      return out.join('\n');
    }
    async function copyList(d) {
      const text = deckText(d);
      try {
        await navigator.clipboard.writeText(text);
        toast('Deck list copied.');
      } catch {
        // No clipboard (older WebView): show it to copy by hand.
        const ta = h('textarea', { class: 'sf-d-input', rows: '12', readonly: true });
        ta.value = text;
        let o = null;
        o = overlay(h('div', { class: 'sf-d-ask' }, h('h2', { class: 'sf-d-dialog-title', text: 'Deck list' }), ta, h('div', { class: 'sf-d-ask-btns' }, h('button', { type: 'button', class: 'sf-d-btn sf-d-btn-primary', text: 'Done', onclick: () => o.close() }))), { label: 'Deck list', kind: 'dialog' });
        requestAnimationFrame(() => ta.select());
      }
    }
    function chooseCover(d) {
      const keys = [...new Set(d.cards.map((c) => c.key))].filter((k) => rowOf(k)?.thumb);
      if (!keys.length) return toast('None of the cards has a preview yet. Open a card once to make its preview.');
      let o = null;
      const ul = h('ul', { class: 'sf-d-pickgrid' });
      lazyList(ul, keys.map(rowOf), (r) => {
        const b = h('button', { type: 'button', class: `sf-d-pick${d.cover === r.key ? ' sf-d-sel' : ''}`, 'aria-label': r.key });
        b.append(thumbEl(r, { label: false }), h('span', { class: 'sf-d-pick-name', text: r.key }), h('span', { class: 'sf-d-pick-check', html: svg('check') }));
        b.onclick = () => (o.close(), save({ ...studio.getDeck(d.id), cover: r.key }), render());
        return h('li', {}, b);
      });
      o = overlay(h('div', { class: 'sf-d-ask sf-d-picker' }, h('h2', { class: 'sf-d-dialog-title', text: 'Cover card' }), ul, h('div', { class: 'sf-d-ask-btns' }, h('button', { type: 'button', class: 'sf-d-btn', text: 'Automatic', onclick: () => (o.close(), save({ ...studio.getDeck(d.id), cover: null }), render()) }), h('button', { type: 'button', class: 'sf-d-btn', text: 'Cancel', onclick: () => o.close() }))), { label: 'Cover card', kind: 'dialog' });
    }
    async function duplicateDeck(d) {
      const name = await promptText('Duplicate deck', `${d.name} (copy)`, { label: 'Name', okLabel: 'Duplicate' });
      if (!name) return;
      const copy = save({ ...JSON.parse(JSON.stringify(d)), id: studio.newDeckId(), name, createdAt: new Date().toISOString() });
      go('deck', copy.id);
    }
    function exportTo(d, mode) {
      if (!d.cards.some((c) => c.count > 0 && (c.board || 'main') !== 'maybe' && rowOf(c.key))) return toast('Add some cards from your library first.');
      if (A.deckExport) return A.deckExport(d.id, mode);
      A.openDeck?.(d.id);
    }
    function deckMenu(d) {
      actionSheet(d.name, [
        { label: 'Open', icon: 'deck', run: () => go('deck', d.id) },
        { label: 'Edit name, format and notes', icon: 'edit', run: async () => (await deckDialog(d), render()) },
        { label: 'Cover card', icon: 'image', run: () => chooseCover(d) },
        { label: 'Tabletop Simulator', icon: 'cards', hint: 'The whole deck, with your art', run: () => exportTo(d, 'tts') },
        { label: 'Print sheets', icon: 'exports', hint: 'PDF, 9 real-size cards per page', run: () => exportTo(d, 'print') },
        { label: 'Copy deck list', icon: 'copy', hint: '"4 Card name" lines', run: () => copyList(d) },
        { label: 'Duplicate deck', icon: 'copy', run: () => duplicateDeck(d) },
        { label: 'Delete deck', icon: 'trash', danger: true, hint: 'Its cards stay in your library', run: () => deleteDeck(d) },
      ]);
    }

    // ---------------------------------------------------------------- deck page
    screens.deck = (id) => {
      const page = h('div', { class: 'sf-d-page sf-k-page' });
      const d = studio.getDeck(id);
      if (!d) {
        page.append(header('Deck', { back: true }), empty('This deck is gone', 'It may have been deleted.', null));
        return page;
      }
      if (deckView.deckId !== d.id) Object.assign(deckView, { deckId: d.id, filter: null, peek: null });
      const s = statsOf(d);
      const f = formatOf(d.format);
      page.append(header(d.name, { back: true, sub: deckSub(d, s), actions: [iconBtn('more', 'Deck actions', () => deckMenu(d))] }));
      const hero = h('div', { class: 'sf-k-hero' }, colorPips(s.colors));
      if (f[0]) hero.append(h('span', { class: 'sf-k-format', text: f[1] }));
      if (f[2]) hero.append(h('span', { class: `sf-k-goal${s.main === f[2] || (f[0] !== 'commander' && f[0] !== 'brawl' && s.main >= f[2]) ? '' : ' sf-k-off'}`, text: f[0] === 'commander' || f[0] === 'brawl' ? `${s.main} of ${f[2]}` : `${s.main} cards, at least ${f[2]}` }));
      if (s.missing) hero.append(h('span', { class: 'sf-k-goal sf-k-off', text: `${s.missing} not in your library` }));
      if (d.description) hero.append(h('p', { text: d.description }));
      page.append(hero);
      page.append(
        h('div', { class: 'sf-d-btnrow' },
          h('button', { type: 'button', class: 'sf-d-btn sf-d-btn-primary', html: `${svg('plus')}<span>Add cards</span>`, onclick: () => addCards(d) }),
          h('button', { type: 'button', class: 'sf-d-btn', html: `${svg('cards')}<span>Tabletop Simulator</span>`, title: 'Send the whole deck, with your art, to Tabletop Simulator', onclick: () => exportTo(d, 'tts') }),
          h('button', { type: 'button', class: 'sf-d-btn', html: `${svg('exports')}<span>Print</span>`, title: 'Print sheets: 9 real-size cards per page', onclick: () => exportTo(d, 'print') }),
          h('button', { type: 'button', class: 'sf-d-btn', html: `${svg('copy')}<span>Copy list</span>`, onclick: () => copyList(d) }),
        ),
      );
      if (!d.cards.length) {
        page.append(empty('This deck is empty', 'Add cards from your library: tap them to add copies, or paste a list of names.', h('button', { type: 'button', class: 'sf-d-btn sf-d-btn-primary', html: `${svg('plus')}<span>Add cards</span>`, onclick: () => addCards(d) })));
        return page;
      }

      // Overview (deck-stats.js draws it; a plain summary if it isn't on this page).
      const overview = h('section', { class: 'sf-k-overview', 'aria-label': 'Deck overview' });
      page.append(overview);
      const cardsForStats = d.cards.map((c) => {
        const r = rowOf(c.key);
        return { key: c.key, name: r?.meta?.title || c.key, count: c.count, board: c.board || 'main', manaCost: r?.meta?.mana || '', type: r?.meta?.type || '', mv: r?.meta?.mv, colors: r?.meta?.colors, rules: r?.meta?.adds || '', thumb: r?.thumb || null, missing: !r };
      });
      const Stats = window.SpellforgeDeckStats;
      let panel = null;
      if (Stats?.render) {
        try {
          panel = Stats.render(overview, cardsForStats.filter((c) => !c.missing), {
            stats: s,
            filter: deckView.filter,
            onFilter: (flt) => ((deckView.filter = flt || null), drawList()),
            onCardClick: (card) => peekCard(card.key),
          });
        } catch (err) {
          console.warn('[spellforge] deck stats', err);
          overview.replaceChildren(basicStats(s));
        }
      } else overview.append(basicStats(s));

      // Toolbar: view and grouping.
      const bar = h('div', { class: 'sf-k-bar' });
      const viewBtn = iconBtn(deckView.view === 'grid' ? 'list' : 'grid', deckView.view === 'grid' ? 'Show as a list' : 'Show card pictures', () => {
        deckView.view = deckView.view === 'grid' ? 'list' : 'grid';
        studio.setPref('deckView', deckView.view);
        render();
      });
      const group = h('select', { class: 'sf-d-chip sf-d-on', 'aria-label': 'Group cards by' });
      for (const [v, t] of [['type', 'Group: Type'], ['mv', 'Group: Mana value'], ['color', 'Group: Color']]) group.append(h('option', { value: v, text: t }));
      group.value = deckView.group;
      group.onchange = () => ((deckView.group = group.value), studio.setPref('deckGroup', group.value), drawList());
      bar.append(group, h('span', { class: 'sf-d-grow' }), viewBtn);
      page.append(bar);
      const filterBox = h('div');
      page.append(filterBox);
      const body = h('div', { class: 'sf-k-body' });
      const peek = h('aside', { class: 'sf-k-peek', 'aria-hidden': 'true' });
      const listBox = h('div', { class: 'sf-k-list' });
      const canPeek = matchMedia('(min-width: 900px) and (hover: hover)').matches && deckView.view === 'list';
      if (canPeek) body.classList.add('sf-k-has-peek'), body.append(peek);
      body.append(listBox);
      page.append(body);

      const showPeek = (key) => {
        if (!canPeek) return;
        const r = rowOf(key);
        peek.replaceChildren();
        if (!r) return;
        peek.append(thumbEl(r, { label: false }), h('p', { text: [r.meta?.type, r.meta?.mv != null && !/\bLand\b/i.test(r.meta?.type || '') ? `Mana value ${r.meta.mv}` : ''].filter(Boolean).join(' · ') }));
      };
      function drawList() {
        const cur = studio.getDeck(d.id) || d;
        const flt = deckView.filter;
        filterBox.replaceChildren();
        if (flt) {
          const label = flt.mv != null ? `mana value ${flt.mv >= 7 ? '7 or more' : flt.mv}` : flt.color ? (flt.color === 'M' ? 'more than one color' : `${core.COLOR_NAMES[flt.color] || flt.color}`.toLowerCase()) : flt.type ? flt.type : '';
          filterBox.append(h('div', { class: 'sf-k-filter' }, h('span', { html: `Cards with <b>${esc(label)}</b>` }), h('button', { type: 'button', class: 'sf-d-btn sf-d-btn-sm', text: 'Show all', onclick: () => ((deckView.filter = null), panel?.setFilter?.(null), drawList()) })));
        }
        const pass = (c) => {
          if (!flt) return true;
          const m = metaOf(c.key);
          if (!m) return false;
          const land = /\bLand\b/i.test(m.type || '');
          if (flt.mv != null) return !land && Math.min(7, Math.floor(m.mv || 0)) === flt.mv;
          if (flt.color) {
            if (land) return false;
            if (flt.color === 'M') return (m.colors || []).length > 1;
            if (flt.color === 'C') return !(m.colors || []).length;
            return (m.colors || []).includes(flt.color);
          }
          if (flt.type) return core.deckGroup(m) === flt.type;
          return true;
        };
        listBox.replaceChildren();
        let first = null;
        for (const board of core.BOARDS) {
          const entries = cur.cards.filter((c) => (c.board || 'main') === board && c.count > 0 && pass(c));
          if (!entries.length && board !== 'main') continue;
          if (flt && (board === 'side' || board === 'maybe')) continue; // the overview counts the main deck only
          if (!entries.length && flt) continue;
          const sec = h('section', { class: 'sf-k-board' });
          const n = entries.reduce((a, c) => a + c.count, 0);
          sec.append(h('div', { class: 'sf-k-boardhead' }, h('h2', { text: core.BOARD_NAMES[board] }), h('span', { text: plural(n, 'card') })));
          if (!entries.length) sec.append(h('p', { class: 'sf-k-empty-board', text: 'No cards in the main deck yet.' }));
          if (deckView.view === 'grid') {
            const ul = h('ul', { class: 'sf-k-visual' });
            for (const c of sortEntries(entries)) ul.append(visualCard(cur, c));
            sec.append(ul);
          } else {
            const cols = h('div', { class: 'sf-k-cols' });
            for (const [title, list] of groups(entries)) {
              const g = h('div', { class: 'sf-k-group' });
              if (board !== 'commander') g.append(h('h3', { text: `${title} (${list.reduce((a, c) => a + c.count, 0)})` }));
              const ul = h('ul');
              for (const c of list) {
                ul.append(rowEl(cur, c));
                first ||= c.key;
              }
              g.append(ul);
              cols.append(g);
            }
            sec.append(cols);
          }
          listBox.append(sec);
        }
        if (flt && !listBox.childElementCount) listBox.append(h('p', { class: 'sf-k-empty-board', text: 'No cards match.' }));
        if (canPeek && !deckView.peek) showPeek(cur.cover || cur.cards.find((c) => c.board === 'commander')?.key || first);
      }
      const sortEntries = (list) =>
        list.slice().sort((a, b) => {
          const ma = metaOf(a.key);
          const mb = metaOf(b.key);
          return (ma ? 0 : 1) - (mb ? 0 : 1) || (ma?.mv || 0) - (mb?.mv || 0) || a.key.localeCompare(b.key, undefined, { sensitivity: 'base', numeric: true });
        });
      function groups(entries) {
        const map = new Map();
        const add = (k, c) => (map.has(k) ? map.get(k).push(c) : map.set(k, [c]));
        for (const c of entries) {
          const m = metaOf(c.key);
          if (!m) add('Not in your library', c);
          else if (deckView.group === 'mv') add(/\bLand\b/i.test(m.type || '') ? 'Lands' : `Mana value ${Math.floor(m.mv || 0)}`, c);
          else if (deckView.group === 'color') add(/\bLand\b/i.test(m.type || '') ? 'Lands' : core.COLOR_NAMES[core.colorGroup(m)], c);
          else add(GROUP_PLURAL[core.deckGroup(m)] || 'Other', c);
        }
        const order = (k) => {
          if (k === 'Not in your library') return 999;
          if (k === 'Lands') return 900;
          if (deckView.group === 'mv') return Number(k.replace(/\D/g, '')) || 0;
          if (deckView.group === 'color') return ['White', 'Blue', 'Black', 'Red', 'Green', 'Multicolor', 'Colorless'].indexOf(k);
          return core.DECK_GROUPS.map((g) => GROUP_PLURAL[g]).indexOf(k);
        };
        return [...map].sort((a, b) => order(a[0]) - order(b[0])).map(([k, list]) => [k, sortEntries(list)]);
      }
      function setCount(cur, c, n) {
        const deck = studio.getDeck(cur.id);
        if (!deck) return;
        const e = deck.cards.find((x) => x.key === c.key && (x.board || 'main') === (c.board || 'main'));
        if (!e) return;
        if (n <= 0) deck.cards = deck.cards.filter((x) => x !== e);
        else e.count = Math.min(99, n);
        save(deck);
        rerender();
      }
      function rowEl(cur, c) {
        const r = rowOf(c.key);
        const li = h('li', { class: `sf-k-row${r ? '' : ' sf-k-missing'}` });
        const cnt = h('span', { class: 'sf-k-count' },
          h('button', { type: 'button', class: 'sf-k-step', 'aria-label': `One fewer ${c.key}`, text: '−', onclick: () => setCount(cur, c, c.count - 1) }),
          h('b', { text: String(c.count) }),
          h('button', { type: 'button', class: 'sf-k-step', 'aria-label': `One more ${c.key}`, text: '+', onclick: () => setCount(cur, c, c.count + 1) }),
        );
        const name = h('button', { type: 'button', class: 'sf-k-name', text: c.key, title: r ? c.key : `${c.key} is not in your library (renamed or deleted)`, onclick: () => peekCard(c.key, () => entryMenu(cur, c)) });
        name.addEventListener('mouseenter', () => showPeek(c.key));
        name.addEventListener('focus', () => showPeek(c.key));
        li.append(cnt, name, r ? costEl(r.meta?.mana) : h('span'), iconBtn('more', `More for ${c.key}`, () => entryMenu(cur, c)));
        return li;
      }
      function visualCard(cur, c) {
        const r = rowOf(c.key);
        const li = h('li', { class: `sf-k-vcard${r ? '' : ' sf-k-missing'}` });
        const b = h('button', { type: 'button', 'aria-label': `${c.count} ${c.key}`, onclick: () => peekCard(c.key, () => entryMenu(cur, c)) });
        b.append(r ? thumbEl(r, { label: false }) : h('div', { class: 'sf-d-thumb sf-d-nothumb', html: svg('cards') }));
        li.append(b, h('span', { class: 'sf-k-badge', text: `${c.count}` }));
        return li;
      }
      function entryMenu(cur, c) {
        const b = c.board || 'main';
        const moves = core.BOARDS.filter((x) => x !== b).map((x) => ({ label: `Move to ${core.BOARD_NAMES[x].toLowerCase()}`, icon: 'arrow', run: () => moveEntry(cur, c, x) }));
        const r = rowOf(c.key);
        actionSheet(c.key, [
          r ? { label: 'Open in the editor', icon: 'edit', run: () => openCard(r) } : null,
          { label: 'One more copy', icon: 'plus', run: () => setCount(cur, c, c.count + 1) },
          ...moves,
          r?.thumb ? { label: 'Use as the deck cover', icon: 'image', run: () => (save({ ...studio.getDeck(cur.id), cover: c.key }), render()) } : null,
          { label: 'Remove from deck', icon: 'trash', danger: true, run: () => setCount(cur, c, 0) },
        ]);
      }
      function moveEntry(cur, c, to) {
        const deck = studio.getDeck(cur.id);
        if (!deck) return;
        const from = c.board || 'main';
        const e = deck.cards.find((x) => x.key === c.key && (x.board || 'main') === from);
        if (!e) return;
        const move = to === 'commander' ? 1 : e.count;
        const there = deck.cards.find((x) => x.key === c.key && (x.board || 'main') === to);
        if (there) there.count = Math.min(99, there.count + move);
        else deck.cards.push(to === 'main' ? { key: c.key, count: move } : { key: c.key, count: move, board: to });
        e.count -= move;
        if (e.count <= 0) deck.cards = deck.cards.filter((x) => x !== e);
        save(deck);
        rerender();
      }
      // Count changes redraw this page in place (keeping the scroll), not the whole route.
      const rerender = () => render();
      drawList();
      return page;
    };
    function basicStats(s) {
      const box = h('div', { class: 'sf-k-basic' });
      const stat = (v, label) => box.append(h('div', {}, h('b', { text: v }), h('span', { text: label })));
      stat(String(s.main), 'Main deck');
      stat(String(s.lands), 'Lands');
      stat(s.avgMv.toFixed(2), 'Average mana value');
      if (s.side) stat(String(s.side), 'Sideboard');
      return box;
    }
    function peekCard(key, onMore) {
      const r = rowOf(key);
      const box = h('div', { class: 'sf-d-ask sf-k-big' });
      box.append(r ? thumbEl(r, { label: false }) : h('p', { class: 'sf-d-ask-detail', text: `"${key}" is not in your library any more. It was renamed or deleted (Settings may have it in Recently deleted).` }));
      if (r?.meta?.type) box.append(h('p', { class: 'sf-d-ask-detail', text: r.meta.type }));
      let o = null;
      const btns = h('div', { class: 'sf-d-ask-btns' });
      if (onMore) btns.append(h('button', { type: 'button', class: 'sf-d-btn', html: `${svg('more')}<span>More</span>`, onclick: () => (o.close(), setTimeout(onMore, 0)) }));
      if (r) btns.append(h('button', { type: 'button', class: 'sf-d-btn', html: `${svg('edit')}<span>Edit card</span>`, onclick: () => (o.close(), openCard(r)) }));
      btns.append(h('button', { type: 'button', class: 'sf-d-btn sf-d-btn-primary', text: 'Close', onclick: () => o.close() }));
      box.append(btns);
      o = overlay(box, { label: key, kind: 'dialog' });
    }

    // ---------------------------------------------------------------- adding cards
    function addCards(deck) {
      if (!state.rows.length) return toast('Save some cards first: your decks are built from your library.');
      let board = 'main';
      let mode = 'pick';
      let o = null;
      const working = studio.getDeck(deck.id) || deck;
      const countIn = (key) => working.cards.filter((c) => c.key === key && (c.board || 'main') === board).reduce((a, c) => a + c.count, 0);
      const bump = (key, by) => {
        let e = working.cards.find((c) => c.key === key && (c.board || 'main') === board);
        if (!e && by > 0) working.cards.push((e = board === 'main' ? { key, count: 0 } : { key, count: 0, board }));
        if (!e) return 0;
        e.count = Math.max(0, Math.min(99, e.count + by));
        if (!e.count) working.cards = working.cards.filter((c) => c !== e);
        return e.count;
      };
      let changed = false;
      const box = h('div', { class: 'sf-d-ask sf-d-picker sf-k-add' });
      const title = h('h2', { class: 'sf-d-dialog-title', text: `Add cards to ${deck.name}` });
      const tabs = h('div', { class: 'sf-k-seg sf-k-addtabs', role: 'group', 'aria-label': 'How to add' });
      const bodyEl = h('div', { style: 'display:flex;flex-direction:column;min-height:0;flex:1' });
      const boardSel = h('select', { class: 'sf-d-chip sf-d-on', 'aria-label': 'Add to' });
      for (const b of core.BOARDS) boardSel.append(h('option', { value: b, text: `To: ${core.BOARD_NAMES[b]}` }));
      boardSel.value = board;
      boardSel.onchange = () => ((board = boardSel.value), draw());
      const status = h('span', { text: '' });
      const done = h('button', { type: 'button', class: 'sf-d-btn sf-d-btn-primary', text: 'Done' });
      const tab = (id, label) => h('button', { type: 'button', 'aria-pressed': String(mode === id), text: label, onclick: () => ((mode = id), tabs.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.textContent === label))), draw()) });
      tabs.append(tab('pick', 'Tap to add'), tab('paste', 'Paste a list'));
      const q = h('input', { type: 'search', class: 'sf-d-input', placeholder: 'Search your cards', 'aria-label': 'Search your cards', autocomplete: 'off' });
      const typeSel = h('select', { class: 'sf-d-chip', 'aria-label': 'Card type' });
      typeSel.append(h('option', { value: '', text: 'Any type' }), ...core.TYPES.filter((t) => state.rows.some((r) => core.mainType(r.meta) === t)).map((t) => h('option', { value: t, text: t })));
      const colorSel = h('select', { class: 'sf-d-chip', 'aria-label': 'Color' });
      colorSel.append(h('option', { value: '', text: 'Any color' }), ...['W', 'U', 'B', 'R', 'G', 'M', 'C'].map((c) => h('option', { value: c, text: core.COLOR_NAMES[c] })));
      const ul = h('ul', { class: 'sf-d-pickgrid' });
      const rows = core.sortRows(state.rows, 'name');
      const total = () => working.cards.filter((c) => (c.board || 'main') === board).reduce((a, c) => a + c.count, 0);
      const say = () => (status.textContent = `${core.BOARD_NAMES[board]}: ${plural(total(), 'card')}`);
      function drawPick() {
        ul.textContent = '';
        const shown = core.filterRows(rows, { q: q.value, type: typeSel.value, color: colorSel.value });
        if (!shown.length) return void ul.append(h('li', { class: 'sf-d-muted sf-d-pad', text: 'No cards match.' }));
        lazyList(ul, shown, (r) => {
          const n = countIn(r.key);
          const b = h('button', { type: 'button', class: `sf-d-pick${n ? ' sf-d-sel' : ''}`, 'aria-label': `${r.key}${n ? `, ${n} in the deck` : ''}. Tap to add a copy.` });
          const badge = h('span', { class: 'sf-k-badge', text: String(n), hidden: !n });
          const minus = h('span', { class: 'sf-k-minus', role: 'button', tabindex: '0', 'aria-label': `One fewer ${r.key}`, text: '−', hidden: !n });
          b.append(thumbEl(r, { label: false }), h('span', { class: 'sf-d-pick-name', text: r.key }), badge, minus);
          const upd = (k) => {
            badge.textContent = String(k);
            badge.hidden = minus.hidden = !k;
            b.classList.toggle('sf-d-sel', !!k);
            changed = true;
            say();
          };
          b.onclick = (e) => {
            if (e.target === minus) return void upd(bump(r.key, -1));
            upd(bump(r.key, 1));
          };
          minus.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), e.stopPropagation(), upd(bump(r.key, -1))));
          return h('li', {}, b);
        });
      }
      const ta = h('textarea', { class: 'sf-d-input', spellcheck: 'false', 'aria-label': 'Deck list', placeholder: '4 Shadow Soldier\n1 Sung Jinwoo, Shadow Monarch\n20 Swamp\n\nSideboard\n2 Igris, Blood-Red Commander' });
      const pasteNote = h('p', { class: 'sf-k-note', text: 'One card per line, with the number of copies first. Names are matched to the cards in your library. Lines under "Sideboard", "Commander" or "Maybeboard" go there.' });
      const pasteBtn = h('button', { type: 'button', class: 'sf-d-btn', text: 'Add these cards' });
      pasteBtn.onclick = () => {
        const res = parseList(ta.value);
        if (!res.lines.length) return void ((pasteNote.textContent = 'Paste a list first, like "4 Shadow Soldier".'), pasteNote.classList.add('sf-k-bad'));
        const keep = board;
        let added = 0;
        const missing = [];
        for (const l of res.lines) {
          const r = findRow(l.name);
          if (!r) {
            missing.push(l.name);
            continue;
          }
          board = l.board || keep;
          bump(r.key, l.count);
          added += l.count;
        }
        board = keep;
        changed = changed || added > 0;
        say();
        pasteNote.classList.toggle('sf-k-bad', missing.length > 0);
        pasteNote.textContent = `Added ${plural(added, 'card')}.${missing.length ? ` Not in your library: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ` and ${missing.length - 10} more` : ''}. Make those cards first, or use Import a deck list for real cards from Scryfall.` : ''}`;
        if (!missing.length) ta.value = '';
      };
      function draw() {
        bodyEl.replaceChildren();
        if (mode === 'pick') {
          bodyEl.append(h('div', { class: 'sf-k-addbar' }, q, typeSel, colorSel, boardSel), ul);
          drawPick();
        } else {
          bodyEl.append(h('div', { class: 'sf-k-addbar' }, boardSel), pasteNote, ta, h('div', { class: 'sf-d-btnrow', style: 'margin:10px 0 0' }, pasteBtn));
        }
        say();
      }
      let t = 0;
      q.addEventListener('input', () => (clearTimeout(t), (t = setTimeout(drawPick, 80))));
      typeSel.onchange = colorSel.onchange = drawPick;
      done.onclick = () => o.close();
      box.append(title, tabs, bodyEl, h('div', { class: 'sf-d-ask-btns' }, status, h('span', { class: 'sf-d-grow' }), done));
      o = overlay(box, {
        label: `Add cards to ${deck.name}`,
        kind: 'dialog',
        onClose: () => {
          if (!changed) return;
          save(working);
          render();
        },
      });
      draw();
    }
    /** "4 Name" lines, with Commander / Sideboard / Maybeboard headers. */
    function parseList(text) {
      const lines = [];
      let board = null;
      for (const raw of String(text || '').split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || /^(\/\/|#)/.test(line)) continue;
        const hd = /^(commander|companion|deck|main ?deck|mainboard|sideboard|side|maybeboard|maybe|considering)\s*:?\s*(\(\d+\))?$/i.exec(line);
        if (hd) {
          const w = hd[1].toLowerCase();
          board = /^(commander|companion)$/.test(w) ? 'commander' : /^side/.test(w) ? 'side' : /^(maybe|considering)/.test(w) ? 'maybe' : null;
          continue;
        }
        const m = /^(?:SB:\s*)?(?:(\d+)\s*x?\s+)?(.+?)(?:\s+\([A-Za-z0-9]{2,6}\)(?:\s+\S+)?)?(?:\s+\*[A-Z]+\*)?$/.exec(line);
        if (!m) continue;
        lines.push({ name: m[2].trim(), count: Math.max(1, Math.min(99, Number(m[1] || 1))), board: /^SB:/i.test(line) ? 'side' : board });
      }
      return { lines };
    }
    const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();
    function findRow(name) {
      const n = norm(name);
      return state.rows.find((r) => norm(r.key) === n) || state.rows.find((r) => norm(r.meta?.title) === n) || state.rows.find((r) => norm(r.key).replace(/ \(\d+\)$/, '') === n) || null;
    }

    return {};
  });
})();

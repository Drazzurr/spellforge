/*
 * Spellforge studio screens other than Home: Library, Create, Templates, Frame library,
 * Favorites, Sets (collections) and a collection's page, Recent exports, Settings and
 * Offline assets. Registered into the dashboard (dash.js), which provides the shell,
 * navigation, shared components and card actions through ctx.
 */
(() => {
  window.SpellforgeDash.screens((ctx) => {
    const { h, svg, esc, plural, core, studio, A, state, screens } = ctx;
    const { header, iconBtn, sectionHead, linkBtn, empty, thumbEl, cardTile, cardRow, lazyList, collectionTile, coverFor, newCollTile } = ctx;
    const { go, goBack, render, refresh, toast, ask, promptText, actionSheet, start, importCards, pickCardToDuplicate, newCollection, collectionMenu, addCardsTo, presetsList, resetLibFilters, setOf } = ctx;

    screens.library = () => {
      const L = state.lib;
      const page = h('div', { class: 'sf-d-page' });
      const viewBtn = iconBtn(L.view === 'grid' ? 'list' : 'grid', L.view === 'grid' ? 'Show as list' : 'Show as grid', () => {
        L.view = L.view === 'grid' ? 'list' : 'grid';
        studio.setPref('libView', L.view);
        render();
      });
      page.append(header('Library', { sub: state.loaded ? plural(state.rows.length, 'card') : '', actions: [iconBtn('import', 'Import .sfcard', importCards), viewBtn] }));
      const q = h('input', { type: 'search', class: 'sf-d-search', placeholder: 'Search cards, types, collections', 'aria-label': 'Search your cards', value: L.q, autocomplete: 'off' });
      page.append(h('label', { class: 'sf-d-searchbox sf-d-searchbox-sm' }, h('span', { class: 'sf-d-search-ic', html: svg('search') }), q));
      // Filters: native selects styled as chips (accessible, light).
      const chips = h('div', { class: 'sf-d-chips', role: 'group', 'aria-label': 'Sort and filter' });
      const sel = (label, value, options, onchange) => {
        const s = h('select', { class: `sf-d-chip${value ? ' sf-d-on' : ''}`, 'aria-label': label });
        for (const [v, t] of options) s.append(h('option', { value: v, text: t }));
        s.value = value;
        s.onchange = () => onchange(s.value);
        return s;
      };
      chips.append(sel('Sort', L.sort, [['recent', 'Last edited'], ['name', 'Name'], ['created', 'Date created']], (v) => ((L.sort = v), studio.setPref('libSort', v), drawList())));
      chips.lastChild.classList.add('sf-d-on');
      const favChip = h('button', { type: 'button', class: `sf-d-chip${L.favOnly ? ' sf-d-on' : ''}`, 'aria-pressed': String(L.favOnly), html: `${svg('star')}<span>Favorites</span>`, onclick: () => ((L.favOnly = !L.favOnly), render()) });
      chips.append(favChip);
      if (state.sets.length) chips.append(sel('Collection', L.set === 'all' ? '' : L.set, [['', 'All collections'], ['none', 'Not in a collection'], ...state.sets.map((s) => [s.id, s.name])], (v) => ((L.set = v || 'all'), render())));
      // Colour, type and rarity filters only offer values the saved cards really have.
      const have = (fn) => [...new Set(state.rows.map(fn).filter(Boolean))];
      const colors = have((r) => core.colorGroup(r.meta)).sort((a, b) => 'WUBRGMC'.indexOf(a) - 'WUBRGMC'.indexOf(b));
      if (colors.length > 1) chips.append(sel('Color', L.color, [['', 'Any color'], ...colors.map((c) => [c, core.COLOR_NAMES[c]])], (v) => ((L.color = v), render())));
      const types = have((r) => core.mainType(r.meta));
      if (types.length > 1) chips.append(sel('Card type', L.type, [['', 'Any type'], ...core.TYPES.filter((t) => types.includes(t)).map((t) => [t, t])], (v) => ((L.type = v), render())));
      const rarities = have((r) => r.meta?.rarity);
      if (rarities.length > 1) chips.append(sel('Rarity', L.rarity, [['', 'Any rarity'], ...['C', 'U', 'R', 'M'].filter((x) => rarities.includes(x)).map((x) => [x, core.RARITY_NAMES[x]])], (v) => ((L.rarity = v), render())));
      page.append(chips);
      const listWrap = h('div', { class: 'sf-d-libwrap' });
      page.append(listWrap);
      const drawList = () => {
        listWrap.textContent = '';
        if (!state.loaded) return void listWrap.append(h('ul', { class: 'sf-d-cardgrid sf-d-skeleton', 'aria-hidden': 'true', html: '<li></li><li></li><li></li><li></li>' }));
        if (!state.rows.length) return void listWrap.append(empty('No saved cards yet', 'Press Save in the editor and your cards appear here.', h('button', { type: 'button', class: 'sf-d-btn sf-d-btn-primary', text: 'New card', onclick: () => start('blank') })));
        const shown = core.sortRows(core.filterRows(state.rows, { ...L, favorites: state.favs, knownSets: new Set(state.sets.map((s) => s.id)), setNames: new Map(state.sets.map((s) => [s.id, s.name])) }), L.sort);
        if (!shown.length) {
          return void listWrap.append(empty('No cards match', 'Try another search or clear the filters.', h('button', { type: 'button', class: 'sf-d-btn', text: 'Clear filters', onclick: () => (resetLibFilters(), render()) })));
        }
        const missing = state.rows.filter((r) => !r.thumb).length;
        if (missing && A.makePreviews) {
          const bar = h('div', { class: 'sf-d-note' }, h('span', { text: `${plural(missing, 'card')} ${missing === 1 ? 'has' : 'have'} no preview yet.` }));
          const b = h('button', { type: 'button', class: 'sf-d-btn sf-d-btn-sm', text: 'Make previews' });
          b.onclick = async () => {
            b.disabled = true;
            await A.makePreviews(state.rows.filter((r) => !r.thumb).map((r) => r.key), (i, n) => (bar.firstChild.textContent = `Making previews… ${i + 1} of ${n}`));
            await refresh();
          };
          bar.append(b);
          listWrap.append(bar);
        }
        listWrap.append(lazyList(h('ul', { class: L.view === 'grid' ? 'sf-d-cardgrid' : 'sf-d-cardlist' }), shown, (r) => (L.view === 'grid' ? cardTile(r) : cardRow(r))));
      };
      let t = 0;
      q.addEventListener('input', () => {
        L.q = q.value;
        clearTimeout(t);
        t = setTimeout(drawList, 80);
      });
      drawList();
      return page;
    };

    // ---- create
    screens.create = () => {
      const page = h('div', { class: 'sf-d-page' });
      page.append(header('Create', { sub: 'Start a new card or bring one in' }));
      const big = (ic, title, text, fn, primary = false) => h('button', { type: 'button', class: `sf-d-createrow${primary ? ' sf-d-createrow-main' : ''}`, onclick: fn, html: `<span class="sf-d-createrow-ic">${svg(ic)}</span><span class="sf-d-createrow-t"><b>${esc(title)}</b><small>${esc(text)}</small></span>${svg('chevron', 'sf-d-chev')}` });
      page.append(
        h('div', { class: 'sf-d-createlist' },
          big('cards', 'Blank card', 'A clean regular frame, ready for your name, text and art', () => start('blank'), true),
          big('template', 'Templates', 'Every card type and layout, plus your saved templates', () => go('templates')),
          big('frame', 'Frame library', 'Pick a frame style first, then fill it in', () => go('frames')),
          big('import', 'Import card file', 'Open a .sfcard file into your library', importCards),
          big('copy', 'Duplicate a card', 'Start from a copy of one of your cards', pickCardToDuplicate),
          big('deck', 'Deck list to proxies', 'Paste a deck list and build every card with your own art', () => A.editor('import-deck')),
        ),
      );
      return page;
    };

    // ---- templates
    screens.templates = () => {
      const page = h('div', { class: 'sf-d-page' });
      page.append(header('Templates', { back: true, sub: 'A template starts a new, separate card' }));
      const mine = h('div');
      page.append(mine);
      studio.listTemplates().then((list) => {
        mine.append(sectionHead('My templates'));
        if (!list.length) {
          mine.append(h('p', { class: 'sf-d-muted sf-d-pad', text: 'Save any card as a template from its ⋮ menu, or from Export in the editor.' }));
          return;
        }
        const g = h('div', { class: 'sf-d-tplgrid' });
        for (const t of list) {
          const tile = h('div', { class: 'sf-d-tpl' });
          const b = h('button', { type: 'button', class: 'sf-d-tpl-open', 'aria-label': `New card from ${t.name}`, onclick: () => start('template', t.id) });
          b.append(t.thumb ? h('img', { class: 'sf-d-thumb', src: t.thumb, alt: '', loading: 'lazy' }) : h('div', { class: 'sf-d-thumb sf-d-nothumb', html: svg('template') }), h('span', { class: 'sf-d-tpl-name', text: t.name }));
          tile.append(b, iconBtn('more', `More for ${t.name}`, () => actionSheet(t.name, [
            { label: 'New card from this template', icon: 'plus', run: () => start('template', t.id) },
            { label: 'Rename', icon: 'text', run: async () => { const n = await promptText('Rename template', t.name, { label: 'Template name', okLabel: 'Rename' }); if (n) (await studio.renameTemplate(t.id, n), render()); } },
            { label: 'Delete template', icon: 'trash', danger: true, hint: 'Cards made from it are not affected', run: async () => { if ((await ask(`Delete the template "${t.name}"?`, [{ id: 'y', label: 'Delete', danger: true, primary: true }, { id: 'n', label: 'Cancel' }])) === 'y') (await studio.removeTemplate(t.id), render()); } },
          ]), 'sf-d-more'));
          g.append(tile);
        }
        mine.append(g);
      });
      const built = h('div');
      page.append(built);
      presetsList().then((list) => {
        if (!list.length) return void built.append(h('p', { class: 'sf-d-muted sf-d-pad', text: 'Built-in card types could not be loaded.' }));
        for (const cat of [...new Set(list.map((p) => p.category))]) {
          built.append(sectionHead(cat));
          const g = h('div', { class: 'sf-d-tplgrid' });
          for (const p of list.filter((x) => x.category === cat)) g.append(presetTile(p, () => start('preset', p.id)));
          built.append(g);
        }
      });
      return page;
    };
    const presetThumb = (p) => {
      const src = (p.card?.frames || []).map((f) => f.src).filter(Boolean).pop();
      return src ? A.asset(src.replace(/\.png$/i, 'Thumb.png')) : null;
    };
    function presetTile(p, run, { star = false } = {}) {
      const tile = h('div', { class: 'sf-d-tpl' });
      const b = h('button', { type: 'button', class: 'sf-d-tpl-open', 'aria-label': `New ${p.name}`, onclick: run });
      const src = presetThumb(p);
      const img = src ? h('img', { class: 'sf-d-thumb sf-d-framethumb', src, alt: '', loading: 'lazy', decoding: 'async' }) : null;
      const fallback = h('div', { class: 'sf-d-thumb sf-d-nothumb', html: `${svg('frame')}<small>Preview downloads with the frame</small>` });
      if (img) img.onerror = () => img.replaceWith(fallback);
      b.append(img || fallback, h('span', { class: 'sf-d-tpl-name', text: p.name }), h('span', { class: 'sf-d-tpl-sub', text: p.card?.text?.type?.text || '' }));
      tile.append(b);
      if (star) {
        const on = studio.frameFavorites().has(`preset:${p.id}`);
        tile.append(h('button', { type: 'button', class: `sf-d-icon sf-d-star${on ? ' sf-d-on' : ''}`, 'aria-pressed': String(on), 'aria-label': on ? `Remove ${p.name} from favorite frames` : `Add ${p.name} to favorite frames`, html: svg('star'), onclick: () => (studio.setFrameFavorite(`preset:${p.id}`, !on), render()) }));
      }
      return tile;
    }

    // ---- frame library
    screens.frames = () => {
      const page = h('div', { class: 'sf-d-page' });
      page.append(header('Frame library', { back: true, sub: 'Tap a frame to start a card with it' }));
      const favs = studio.frameFavorites();
      const favBox = h('div');
      const mineBox = h('div');
      const builtBox = h('div');
      page.append(favBox, mineBox, builtBox);
      Promise.all([presetsList(), myFrames(), A.offline?.framesStatus?.().catch(() => null)]).then(([list, mine, status]) => {
        const favPresets = list.filter((p) => favs.has(`preset:${p.id}`));
        const favMine = mine.filter((s) => favs.has(`mine:${s.id}`));
        if (favPresets.length || favMine.length) {
          favBox.append(sectionHead('Favorite frames'));
          const g = h('div', { class: 'sf-d-tplgrid' });
          for (const s of favMine) g.append(myFrameTile(s));
          for (const p of favPresets) g.append(presetTile(p, () => start('preset', p.id), { star: true }));
          favBox.append(g);
        }
        mineBox.append(sectionHead('My frames'));
        if (!mine.length) mineBox.append(h('p', { class: 'sf-d-muted sf-d-pad', text: 'Custom frame styles you import (Frame tab in the editor > My frames) appear here.' }));
        else {
          const g = h('div', { class: 'sf-d-tplgrid' });
          for (const s of mine) g.append(myFrameTile(s));
          mineBox.append(g);
        }
        if (status?.note) builtBox.append(h('p', { class: 'sf-d-note', text: status.note }));
        for (const cat of [...new Set(list.map((p) => p.category))]) {
          builtBox.append(sectionHead(`Card Conjurer frames · ${cat}`));
          const g = h('div', { class: 'sf-d-tplgrid' });
          for (const p of list.filter((x) => x.category === cat)) {
            const tile = presetTile(p, () => start('preset', p.id), { star: true });
            const st = status?.presets?.[p.id];
            if (st) tile.append(h('span', { class: `sf-d-badge${st === 'ready' ? ' sf-d-badge-ok' : ''}`, text: st === 'ready' ? 'Downloaded' : 'Downloads when used' }));
            g.append(tile);
          }
          builtBox.append(g);
        }
      });
      return page;
    };
    async function myFrames() {
      try {
        const d = await new Promise((resolve, reject) => {
          const r = indexedDB.open('spellforge-frames', 1);
          r.onupgradeneeded = () => r.result.createObjectStore('styles', { keyPath: 'id' });
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(r.error);
        });
        const all = await new Promise((resolve, reject) => {
          const req = d.transaction('styles').objectStore('styles').getAll();
          req.onsuccess = () => resolve(req.result || []);
          req.onerror = () => reject(req.error);
        });
        d.close();
        return all.map(({ id, name, thumb, createdAt }) => ({ id, name, thumb, createdAt })).sort((a, b) => a.createdAt - b.createdAt);
      } catch {
        return [];
      }
    }
    function myFrameTile(s) {
      const tile = h('div', { class: 'sf-d-tpl' });
      const b = h('button', { type: 'button', class: 'sf-d-tpl-open', 'aria-label': `New card with ${s.name}`, onclick: () => start('frame', s.id) });
      b.append(s.thumb ? h('img', { class: 'sf-d-thumb sf-d-framethumb', src: s.thumb, alt: '', loading: 'lazy' }) : h('div', { class: 'sf-d-thumb sf-d-nothumb', html: svg('frame') }), h('span', { class: 'sf-d-tpl-name', text: s.name }), h('span', { class: 'sf-d-tpl-sub', text: 'My frame' }));
      const on = studio.frameFavorites().has(`mine:${s.id}`);
      tile.append(b, h('button', { type: 'button', class: `sf-d-icon sf-d-star${on ? ' sf-d-on' : ''}`, 'aria-pressed': String(on), 'aria-label': on ? `Remove ${s.name} from favorite frames` : `Add ${s.name} to favorite frames`, html: svg('star'), onclick: () => (studio.setFrameFavorite(`mine:${s.id}`, !on), render()) }));
      return tile;
    }

    // ---- favorites
    screens.favorites = () => {
      const page = h('div', { class: 'sf-d-page' });
      page.append(header('Favorites', { back: true }));
      const rows = core.sortRows(state.rows.filter((r) => state.favs.has(r.key)), 'recent');
      page.append(sectionHead('Favorite cards'));
      if (!rows.length) page.append(h('p', { class: 'sf-d-muted sf-d-pad', text: 'Mark a card as a favorite from its ⋮ menu and it shows up here.' }));
      else page.append(lazyList(h('ul', { class: 'sf-d-cardgrid' }), rows, (r) => cardTile(r)));
      const ff = studio.frameFavorites();
      page.append(sectionHead('Favorite frames', linkBtn('Frame library', () => go('frames'))));
      if (!ff.size) page.append(h('p', { class: 'sf-d-muted sf-d-pad', text: 'Star frames in the Frame library to keep them here.' }));
      else {
        const g = h('div', { class: 'sf-d-tplgrid' });
        page.append(g);
        Promise.all([presetsList(), myFrames()]).then(([list, mine]) => {
          for (const s of mine.filter((x) => ff.has(`mine:${x.id}`))) g.append(myFrameTile(s));
          for (const p of list.filter((x) => ff.has(`preset:${x.id}`))) g.append(presetTile(p, () => start('preset', p.id), { star: true }));
        });
      }
      return page;
    };

    // ---- sets (collections)
    screens.sets = () => {
      const page = h('div', { class: 'sf-d-page' });
      page.append(header('Sets', { sub: 'Your collections of custom cards', actions: [iconBtn('folderPlus', 'New collection', () => newCollection())] }));
      const g = h('div', { class: 'sf-d-collgrid sf-d-collgrid-all' });
      for (const s of state.sets) g.append(collectionTile(s));
      g.append(newCollTile());
      page.append(g);
      if (state.sets.length) {
        const loose = state.rows.filter((r) => !r.set || !setOf(r.set)).length;
        if (loose) page.append(h('button', { type: 'button', class: 'sf-d-toolrow sf-d-toolrow-wide', onclick: () => (resetLibFilters(), (state.lib.set = 'none'), go('library', null, { tab: true })), html: `${svg('cards')}<span>${esc(plural(loose, 'card'))} not in a collection</span>${svg('chevron', 'sf-d-chev')}` }));
      }
      const decks = A.decks?.() || [];
      if (decks.length) {
        page.append(sectionHead('Decks'));
        const ul = h('div', { class: 'sf-d-tools sf-d-tools-1' });
        for (const d of decks) {
          const copies = d.cards.reduce((a, c) => a + (c.count || 1), 0);
          ul.append(h('button', { type: 'button', class: 'sf-d-toolrow', onclick: () => A.openDeck(d.id), html: `${svg('deck')}<span>${esc(d.name)}<small>${esc(plural(d.cards.length, 'card'))}, ${esc(plural(copies, 'copy', 'copies'))} · Print or TTS in the editor</small></span>${svg('chevron', 'sf-d-chev')}` }));
        }
        page.append(ul);
      }
      return page;
    };
    screens.set = (id) => {
      const s = setOf(id);
      const page = h('div', { class: 'sf-d-page' });
      if (!s) {
        page.append(header('Collection', { back: true }), empty('This collection is gone', 'It may have been deleted.', null));
        return page;
      }
      const cards = core.sortRows(core.inSet(state.rows, s.id), 'name');
      page.append(header(s.name, { back: true, sub: [s.code ? `Set code ${s.code}` : '', plural(cards.length, 'card')].filter(Boolean).join(' · '), actions: [iconBtn('more', 'Collection actions', () => collectionMenu(s))] }));
      const cover = coverFor(s, cards);
      if (cover || s.description) {
        const hero = h('div', { class: 'sf-d-sethero' });
        if (cover) hero.append(h('img', { src: cover, alt: '' }));
        if (s.description) hero.append(h('p', { text: s.description }));
        page.append(hero);
      }
      page.append(
        h('div', { class: 'sf-d-btnrow' },
          h('button', { type: 'button', class: 'sf-d-btn sf-d-btn-primary', html: `${svg('plus')}<span>New card here</span>`, onclick: () => start('blank', null, s.id) }),
          h('button', { type: 'button', class: 'sf-d-btn', html: `${svg('cards')}<span>Add cards</span>`, onclick: () => addCardsTo(s) }),
          cards.length && A.numberSet ? h('button', { type: 'button', class: 'sf-d-btn', html: `${svg('hash')}<span>Number cards</span>`, title: 'Give every card the set code, symbol and collector number, in set order', onclick: () => A.numberSet(s.id) }) : null,
        ),
      );
      if (!cards.length) page.append(empty('No cards here yet', 'Add saved cards, or start a new card in this collection.', null));
      else page.append(lazyList(h('ul', { class: 'sf-d-cardgrid' }), cards, (r) => cardTile(r, { inSet: s })));
      return page;
    };

    // ---- recent exports
    screens.exports = () => {
      const page = h('div', { class: 'sf-d-page' });
      const list = studio.exports();
      page.append(header('Recent exports', { back: true, sub: 'Pictures, card files, decks and print sheets you saved', actions: list.length ? [iconBtn('trash', 'Clear export history', async () => { if ((await ask('Clear the export history?', [{ id: 'y', label: 'Clear', danger: true, primary: true }, { id: 'n', label: 'Cancel' }], 'The exported files themselves are not touched.')) === 'y') (studio.clearExports(), render()); })] : [] }));
      if (!list.length) {
        page.append(empty('No exports yet', 'Exports you make from now on are listed here: PNG and JPEG pictures, .sfcard files, Tabletop Simulator decks and print sheets.', null));
        return page;
      }
      const ul = h('ul', { class: 'sf-d-exports' });
      for (const e of list) {
        const where = e.where === 'phone' ? 'Saved or shared from this phone' : e.where === 'download' ? 'Downloads folder' : e.path || '';
        const li = h('li', { class: 'sf-d-export' }, h('span', { class: 'sf-d-export-ic', html: svg(/png|jpe?g|picture/i.test(e.format) ? 'image' : /tabletop|tts|zip/i.test(e.format) ? 'deck' : 'exports') }));
        li.append(h('div', { class: 'sf-d-export-t' }, h('b', { text: e.name || 'Export' }), h('small', { text: [e.format, e.count ? plural(e.count, 'card') : '', e.bytes ? core.fmtBytes(e.bytes) : '', core.ago(e.at)].filter(Boolean).join(' · ') }), where ? h('small', { class: 'sf-d-path', text: where }) : null));
        if (A.showInFolder && e.where === 'file' && e.path) li.append(iconBtn('folder', `Show ${e.name} in its folder`, async () => { const ok = await A.showInFolder(e.path); if (ok === false) toast('That file is no longer there.', true); }));
        ul.append(li);
      }
      page.append(ul);
      return page;
    };

    // ---- settings
    screens.settings = () => {
      const page = h('div', { class: 'sf-d-page' });
      page.append(header('Settings'));
      const p = studio.prefs();
      const group = (title, ...items) => h('section', { class: 'sf-d-group' }, h('h2', { class: 'sf-d-group-h', text: title }), h('div', { class: 'sf-d-group-b' }, ...items));
      const row = (ic, label, sub, right, onclick) => {
        const tag = onclick ? 'button' : 'div';
        const r = h(tag, { class: 'sf-d-setrow', type: onclick ? 'button' : null, onclick });
        r.innerHTML = `${svg(ic)}<span class="sf-d-setrow-t"><b></b>${sub ? '<small></small>' : ''}</span>`;
        r.querySelector('b').textContent = label;
        if (sub) r.querySelector('small').textContent = sub;
        if (right) r.append(right);
        return r;
      };
      const toggle = (key, label) => {
        const t = h('input', { type: 'checkbox', class: 'sf-d-switch', role: 'switch', 'aria-label': label });
        t.checked = !!p[key];
        t.onchange = () => studio.setPref(key, t.checked);
        return t;
      };
      const chev = () => h('span', { html: svg('chevron', 'sf-d-chev') });
      page.append(group('Offline and storage', row('offline', 'Offline assets', A.platform === 'web' ? 'Download frames ahead of time, see storage used' : 'Card Conjurer files on this PC', chev(), () => go('offline'))));
      const lab = (txt) => {
        const l = h('label', { class: 'sf-d-setrow' });
        return l;
      };
      void lab;
      const tRow = (ic, label, sub, key) => {
        const sw = toggle(key, label);
        const l = h('label', { class: 'sf-d-setrow' });
        l.innerHTML = `${svg(ic)}<span class="sf-d-setrow-t"><b></b><small></small></span>`;
        l.querySelector('b').textContent = label;
        l.querySelector('small').textContent = sub;
        l.append(sw);
        return l;
      };
      const viewSel = h('select', { class: 'sf-d-chip sf-d-on', 'aria-label': 'Library view' }, h('option', { value: 'grid', text: 'Grid' }), h('option', { value: 'list', text: 'List' }));
      viewSel.value = state.lib.view;
      viewSel.onchange = () => ((state.lib.view = viewSel.value), studio.setPref('libView', viewSel.value));
      page.append(group('Appearance and accessibility', tRow('text', 'Larger text', 'Bigger text across Spellforge', 'largeText'), tRow('motion', 'Reduce motion', 'Turn off animations (also follows your system setting)', 'reduceMotion'), row('library', 'Library view', 'How the Library shows your cards', viewSel)));
      const extra = A.settingsRows?.() || [];
      if (extra.length) page.append(group(A.platform === 'web' ? 'This phone' : 'This PC', ...extra.map((x) => row(x.icon || 'info', x.label, x.sub, x.action ? chev() : null, x.action))));
      const about = h('div', { class: 'sf-d-about' });
      page.append(group('About', about));
      A.about?.().then((info) => {
        about.append(
          h('p', {}, h('b', { text: 'Spellforge' }), info?.version ? ` ${info.version}` : ''),
          h('p', { class: 'sf-d-muted', html: 'Card rendering by <a href="https://github.com/joshbirnholz/cardconjurer" target="_blank" rel="noopener">Card Conjurer</a>, downloaded to this device from its public repository and never bundled with Spellforge. Frames, symbols and fonts belong to their owners (Wizards of the Coast, Monotype and the Card Conjurer community). Extra watermarks from mtg-vectors (MPL-2.0) and Keyrune. Interface font Manrope (SIL Open Font License).' }),
          h('p', { class: 'sf-d-muted', text: 'For personal, non-commercial use. Spellforge is not affiliated with Wizards of the Coast.' }),
        );
      });
      return page;
    };

    // ---- offline assets
    screens.offline = () => {
      const page = h('div', { class: 'sf-d-page' });
      page.append(header('Offline assets', { back: true, sub: A.platform === 'web' ? 'Anything you have opened already works offline' : 'Card Conjurer files on this PC' }));
      const body = h('div', { class: 'sf-d-offline' });
      page.append(body);
      if (!A.offline) {
        body.append(h('p', { class: 'sf-d-muted', text: 'Not available here.' }));
        return page;
      }
      A.offline.render(body, { toast, ask, h, svg, fmtBytes: core.fmtBytes });
      return page;
    };

    return screens;
  });
})();

/*
 * Spellforge studio screens other than Home: Library, Create, Templates, Frame library,
 * Favorites, Sets (collections) and a collection's page, Recent exports, Settings and
 * Offline assets. Registered into the dashboard (dash.js), which provides the shell,
 * navigation, shared components and card actions through ctx.
 */
(() => {
  const CSS = `
.sf-dash .sf-x-selecting li[data-key] { position: relative; cursor: pointer; }
.sf-dash .sf-x-selecting .sf-d-more, .sf-dash .sf-x-selecting .sf-d-resume { visibility: hidden; }
.sf-dash .sf-x-check { position: absolute; top: 8px; right: 8px; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%;
  border: 2px solid var(--sf-text-2); background: rgba(20,20,25,.7); color: transparent; pointer-events: none; }
.sf-dash .sf-d-cardlist .sf-x-check { top: 50%; right: 14px; transform: translateY(-50%); }
.sf-dash .sf-x-check .sf-i { width: 16px; height: 16px; stroke-width: 2.8; }
.sf-dash .sf-x-sel .sf-x-check { background: var(--sf-accent); border-color: var(--sf-accent); color: var(--sf-on-accent); }
.sf-dash .sf-x-sel .sf-d-thumbbox, .sf-dash .sf-x-sel .sf-d-rowthumb { outline: 3px solid var(--sf-accent); outline-offset: 2px; border-radius: var(--sf-r); }
.sf-dash .sf-x-selbar { position: sticky; z-index: 5; bottom: calc(var(--sf-nav-h) + env(safe-area-inset-bottom) + 10px); margin: 16px auto 0; max-width: 520px; display: grid; grid-template-columns: repeat(4, 1fr);
  gap: 4px; padding: 6px; border-radius: 16px; background: var(--sf-raised); border: 1px solid var(--sf-border); box-shadow: 0 8px 24px rgba(0,0,0,.45); }
.sf-dash .sf-x-selact { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; min-height: 52px; border: 0; border-radius: 12px;
  background: none; color: var(--sf-text); font: inherit; font-size: .75rem; font-weight: 600; }
.sf-dash .sf-x-selact:hover:not(:disabled), .sf-dash .sf-x-selact:active:not(:disabled) { background: var(--sf-surface); }
.sf-dash .sf-x-selact:disabled { opacity: .4; }
.sf-dash .sf-x-selact.sf-d-danger { color: var(--sf-danger); }
@media (min-width: 900px) { .sf-dash .sf-x-selbar { bottom: 16px; } }
`;
  window.SpellforgeDash.screens((ctx) => {
    const { h, svg, esc, plural, core, studio, A, state, screens } = ctx;
    const { header, iconBtn, sectionHead, linkBtn, empty, thumbEl, cardTile, cardRow, lazyList, collectionTile, coverFor, newCollTile } = ctx;
    const { go, goBack, render, refresh, load, toast, ask, promptText, actionSheet, start, importCards, pickCardToDuplicate, newCollection, collectionMenu, addCardsTo, presetsList, resetLibFilters, setOf } = ctx;

    screens.library = () => {
      const L = state.lib;
      const page = h('div', { class: 'sf-d-page' });
      const viewBtn = iconBtn(L.view === 'grid' ? 'list' : 'grid', L.view === 'grid' ? 'Show as list' : 'Show as grid', () => {
        L.view = L.view === 'grid' ? 'list' : 'grid';
        studio.setPref('libView', L.view);
        render();
      });
      if (L.selecting) {
        page.append(header(sel.size ? `${sel.size} selected` : 'Select cards', { sub: 'Tap cards to select them', actions: [iconBtn('check', 'Select all shown', () => (lastShown.forEach((r) => sel.add(r.key)), render())), iconBtn('close', 'Done selecting', () => exitSelect())] }));
      } else {
        const selBtn = state.rows.length ? iconBtn('check', 'Select cards', () => enterSelect(), 'sf-x-selbtn') : null;
        page.append(header('Library', { sub: state.loaded ? plural(state.rows.length, 'card') : '', actions: [selBtn, iconBtn('import', 'Import .sfcard', importCards), viewBtn].filter(Boolean) }));
      }
      const q = h('input', { type: 'search', class: 'sf-d-search', placeholder: 'Search cards, types, collections', 'aria-label': 'Search your cards', value: L.q, autocomplete: 'off' });
      page.append(h('label', { class: 'sf-d-searchbox sf-d-searchbox-sm' }, h('span', { class: 'sf-d-search-ic', html: svg('search') }), q));
      // Filters: native selects styled as chips (accessible, light).
      const chips = h('div', { class: 'sf-d-chips', role: 'group', 'aria-label': 'Sort and filter' });
      const pick = (label, value, options, onchange) => {
        const s = h('select', { class: `sf-d-chip${value ? ' sf-d-on' : ''}`, 'aria-label': label });
        for (const [v, t] of options) s.append(h('option', { value: v, text: t }));
        s.value = value;
        s.onchange = () => onchange(s.value);
        return s;
      };
      chips.append(pick('Sort', L.sort, [['recent', 'Last edited'], ['name', 'Name'], ['created', 'Date created']], (v) => ((L.sort = v), studio.setPref('libSort', v), drawList())));
      chips.lastChild.classList.add('sf-d-on');
      const favChip = h('button', { type: 'button', class: `sf-d-chip${L.favOnly ? ' sf-d-on' : ''}`, 'aria-pressed': String(L.favOnly), html: `${svg('star')}<span>Favorites</span>`, onclick: () => ((L.favOnly = !L.favOnly), render()) });
      chips.append(favChip);
      if (state.sets.length) chips.append(pick('Collection', L.set === 'all' ? '' : L.set, [['', 'All collections'], ['none', 'Not in a collection'], ...state.sets.map((s) => [s.id, s.name])], (v) => ((L.set = v || 'all'), render())));
      // Colour, type and rarity filters only offer values the saved cards really have.
      const have = (fn) => [...new Set(state.rows.map(fn).filter(Boolean))];
      const colors = have((r) => core.colorGroup(r.meta)).sort((a, b) => 'WUBRGMC'.indexOf(a) - 'WUBRGMC'.indexOf(b));
      if (colors.length > 1) chips.append(pick('Color', L.color, [['', 'Any color'], ...colors.map((c) => [c, core.COLOR_NAMES[c]])], (v) => ((L.color = v), render())));
      const types = have((r) => core.mainType(r.meta));
      if (types.length > 1) chips.append(pick('Card type', L.type, [['', 'Any type'], ...core.TYPES.filter((t) => types.includes(t)).map((t) => [t, t])], (v) => ((L.type = v), render())));
      const rarities = have((r) => r.meta?.rarity);
      if (rarities.length > 1) chips.append(pick('Rarity', L.rarity, [['', 'Any rarity'], ...['C', 'U', 'R', 'M'].filter((x) => rarities.includes(x)).map((x) => [x, core.RARITY_NAMES[x]])], (v) => ((L.rarity = v), render())));
      page.append(chips);
      const listWrap = h('div', { class: `sf-d-libwrap${L.selecting ? ' sf-x-selecting' : ''}` });
      page.append(listWrap);
      // Selecting: a tap toggles the card instead of opening it; long-press starts selecting.
      listWrap.addEventListener('click', (e) => {
        if (!L.selecting) return;
        const li = e.target.closest('li[data-key]');
        if (!li) return;
        e.preventDefault();
        e.stopPropagation();
        const k = li.dataset.key;
        if (sel.has(k)) sel.delete(k);
        else sel.add(k);
        li.classList.toggle('sf-x-sel', sel.has(k));
        li.setAttribute('aria-selected', String(sel.has(k)));
        updateBar();
      }, true);
      listWrap.addEventListener('contextmenu', (e) => {
        const li = e.target.closest('li[data-key]');
        if (!li || L.selecting) return;
        e.preventDefault();
        enterSelect(li.dataset.key);
      });
      const bar = L.selecting ? selectionBar() : null;
      const updateBar = () => {
        if (!L.selecting) return;
        const t = page.querySelector('.sf-d-pagehead h1');
        if (t) t.textContent = sel.size ? `${sel.size} selected` : 'Select cards';
        bar?.update();
      };
      const drawList = () => {
        listWrap.textContent = '';
        if (!state.loaded) return void listWrap.append(h('ul', { class: 'sf-d-cardgrid sf-d-skeleton', 'aria-hidden': 'true', html: '<li></li><li></li><li></li><li></li>' }));
        if (!state.rows.length) return void listWrap.append(empty('No saved cards yet', 'Press Save in the editor and your cards appear here.', h('button', { type: 'button', class: 'sf-d-btn sf-d-btn-primary', text: 'New card', onclick: () => start('blank') })));
        const shown = (lastShown = core.sortRows(core.filterRows(state.rows, { ...L, favorites: state.favs, knownSets: new Set(state.sets.map((s) => s.id)), setNames: new Map(state.sets.map((s) => [s.id, s.name])) }), L.sort));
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
        const make = (r) => {
          const li = L.view === 'grid' ? cardTile(r) : cardRow(r);
          li.dataset.key = r.key;
          if (L.selecting) {
            li.classList.toggle('sf-x-sel', sel.has(r.key));
            li.setAttribute('aria-selected', String(sel.has(r.key)));
            li.append(h('span', { class: 'sf-x-check', 'aria-hidden': 'true', html: svg('check') }));
          }
          return li;
        };
        listWrap.append(lazyList(h('ul', { class: L.view === 'grid' ? 'sf-d-cardgrid' : 'sf-d-cardlist', 'aria-multiselectable': L.selecting ? 'true' : null }), shown, make));
        updateBar();
      };
      let t = 0;
      q.addEventListener('input', () => {
        L.q = q.value;
        clearTimeout(t);
        t = setTimeout(drawList, 80);
      });
      drawList();
      if (bar) page.append(bar);
      return page;
    };

    // ---- library: selecting many cards
    const sel = new Set();
    let lastShown = [];
    // Phone Back leaves selecting first: entering it adds one history step (a copy of the
    // Library's own entry, marked sfSelect), and stepping back off it ends selecting.
    function enterSelect(key) {
      state.lib.selecting = true;
      if (key) sel.add(key);
      if (A.history && !history.state?.sfSelect) history.pushState({ ...(history.state || {}), sfSelect: true }, '');
      render();
    }
    function endSelect() {
      state.lib.selecting = false;
      sel.clear();
      if (A.history && history.state?.sfSelect) history.back(); // popstate below redraws
      else render();
    }
    const exitSelect = endSelect;
    if (A.history) {
      window.addEventListener('popstate', () => {
        if (history.state?.sfSelect) return; // a dialog closed; still selecting
        if (!state.lib.selecting && !sel.size) return;
        state.lib.selecting = false;
        sel.clear();
        if (state.route.name === 'library') render();
      });
    }
    const selectedRows = () => state.rows.filter((r) => sel.has(r.key));
    function selectionBar() {
      const bar = h('div', { class: 'sf-x-selbar', role: 'toolbar', 'aria-label': 'Selected cards' });
      const act = (ic, label, fn, cls = '') => h('button', { type: 'button', class: `sf-x-selact ${cls}`, html: `${svg(ic)}<span>${esc(label)}</span>`, onclick: fn });
      const fav = act('star', 'Favorite', async () => {
        const rows = selectedRows();
        const allFav = rows.every((r) => state.favs.has(r.key));
        for (const r of rows) studio.setFavorite(r.key, !allFav);
        toast(allFav ? `Removed ${plural(rows.length, 'card')} from favorites.` : `Added ${plural(rows.length, 'card')} to favorites.`);
      });
      const coll = act('sets', 'Collection', () => moveSelected());
      const exp = act('exports', 'Export', () => exportZip(selectedRows().map((r) => r.key), `Spellforge cards (${sel.size})`));
      const del = act('trash', 'Delete', () => deleteSelected(), 'sf-d-danger');
      bar.append(fav, coll, exp, del);
      bar.update = () => {
        const n = sel.size;
        for (const b of [fav, coll, exp, del]) b.disabled = !n;
        const allFav = n && selectedRows().every((r) => state.favs.has(r.key));
        fav.querySelector('span').textContent = allFav ? 'Unfavorite' : 'Favorite';
      };
      return bar;
    }
    async function moveSelected() {
      const rows = selectedRows();
      const acts = state.sets.map((s) => ({ label: s.name, icon: 'sets', hint: plural(core.inSet(state.rows, s.id).length, 'card'), run: () => setMany(rows, s) }));
      acts.push({ label: 'New collection…', icon: 'folderPlus', run: async () => { const s = await newCollection({ silent: true }); if (s) await setMany(rows, s); } });
      if (rows.some((r) => r.set && setOf(r.set))) acts.push({ label: 'Remove from their collections', icon: 'close', hint: 'The cards stay in your library', run: () => setMany(rows, null) });
      actionSheet(`Put ${plural(rows.length, 'card')} in which collection?`, acts);
    }
    async function setMany(rows, set) {
      let n = 0;
      for (const r of rows) {
        try {
          const json = await A.getJson(r.key);
          if (!json) continue;
          await A.putJson(r.key, JSON.stringify(core.withSet(JSON.parse(json), set)), { touch: false });
          n++;
        } catch {}
      }
      toast(set ? `Put ${plural(n, 'card')} in ${set.name}.` : `Removed ${plural(n, 'card')} from their collections. They're still in your library.`);
      await load();
      endSelect();
    }
    async function deleteSelected() {
      const rows = selectedRows();
      const pick = await ask(`Delete ${plural(rows.length, 'card')}?`, [
        { id: 'del', label: `Delete ${plural(rows.length, 'card')}`, danger: true, primary: true },
        { id: 'cancel', label: 'Cancel' },
      ], A.platform === 'web' ? 'They move to Recently deleted (Settings) for 30 days.' : "They move to the library's trash folder.");
      if (pick !== 'del') return;
      let n = 0;
      for (const r of rows) {
        try {
          await A.remove(r.key);
          studio.setFavorite(r.key, false);
          n++;
        } catch {}
      }
      toast(n === rows.length ? `Deleted ${plural(n, 'card')}.` : `Deleted ${n} of ${rows.length} cards.`, n !== rows.length);
      await load();
      endSelect();
    }

    // ---- export many cards as one zip of .sfcard files
    const safeName = (s) => String(s || 'card').replace(/[<>:"/\\|?*\x00-\x1f{}]+/g, '').trim().slice(0, 100) || 'card';
    let zipLib = null;
    function loadZip() {
      if (window.JSZip) return Promise.resolve(window.JSZip);
      zipLib ||= new Promise((resolve, reject) => {
        const sc = document.createElement('script');
        sc.src = `${A.platform === 'web' ? '' : '/'}__spellforge/vendor/jszip.min.js`;
        sc.onload = () => (window.JSZip ? resolve(window.JSZip) : reject(new Error('zip maker missing')));
        sc.onerror = () => ((zipLib = null), reject(new Error('could not load the zip maker')));
        document.head.append(sc);
      });
      return zipLib;
    }
    async function exportZip(keys, name) {
      if (!keys.length) return toast('No cards to export.');
      const filename = `${safeName(name)}.zip`;
      // Desktop: ask where to save first (needs the click that started this).
      const target = A.platform !== 'web' && window.spellforge?.pickSaveTarget ? await window.spellforge.pickSaveTarget(filename, 'Card files (.zip)', 'application/zip', '.zip') : null;
      if (A.platform !== 'web' && window.spellforge?.pickSaveTarget && !target) return;
      toast(`Packing ${plural(keys.length, 'card')}…`);
      try {
        const JSZip = await loadZip();
        const zip = new JSZip();
        const used = new Set();
        let n = 0;
        for (const key of keys) {
          const json = await A.getJson(key).catch(() => null);
          if (!json) continue;
          let file = safeName(key);
          for (let i = 2; used.has(file.toLowerCase()); i++) file = `${safeName(key)} (${i})`;
          used.add(file.toLowerCase());
          const doc = { format: 'spellforge-card', version: 1, savedAt: new Date().toISOString(), engine: { name: 'cardconjurer' }, card: JSON.parse(json) };
          zip.file(`${file}.sfcard`, JSON.stringify(doc));
          n++;
        }
        const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
        if (target) await target(blob); // logs the export itself
        else {
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = filename;
          document.body.append(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(a.href), 60000);
          studio.logExport({ name: filename, format: 'Card files (.zip)', count: n, bytes: blob.size, where: A.platform === 'web' ? 'phone' : 'download', path: filename });
        }
        toast(`Exported ${plural(n, 'card')} to ${filename}.`);
      } catch (err) {
        toast(`Couldn't export: ${err.message || err}`, true);
      }
    }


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
      if (p.card?.sfDFC?.other) b.dataset.twoSided = p.card.sfDFC.other.sfFace?.style || 'regular';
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
        mineBox.append(sectionHead('My frames', importFramesBtn()));
        if (!mine.length) mineBox.append(h('p', { class: 'sf-d-muted sf-d-pad', text: 'No frames of your own yet. Tap Import and pick a frames zip (or a frame PNG). You can also import from the Frame tab in the editor.' }));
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
    // ---- import your own frame styles (myframes.js does the work; load it if this page lacks it)
    let framesLib = null;
    function loadFrameImporter() {
      if (window.SpellforgeFrameImport) return Promise.resolve(window.SpellforgeFrameImport);
      framesLib ||= new Promise((resolve, reject) => {
        const sc = document.createElement('script');
        sc.src = `${A.platform === 'web' ? '' : '/'}__spellforge/myframes.js`;
        sc.onload = () => (window.SpellforgeFrameImport ? resolve(window.SpellforgeFrameImport) : reject(new Error('frame importer missing')));
        sc.onerror = () => ((framesLib = null), reject(new Error('could not load the frame importer')));
        document.head.append(sc);
      });
      return framesLib;
    }
    function importFramesBtn() {
      const input = h('input', { type: 'file', accept: '.zip,.png,image/png,application/zip', multiple: true, hidden: true });
      const btn = h('label', { class: 'sf-d-link sf-d-frames-import', role: 'button', tabindex: '0', title: 'Add your own frame styles from a frames zip or PNG' });
      btn.append(input, h('span', { text: 'Import' }));
      btn.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), input.click()));
      input.addEventListener('change', async () => {
        const files = [...input.files];
        input.value = '';
        if (!files.length) return;
        try {
          toast('Importing frames…');
          const [lib] = await Promise.all([loadFrameImporter(), files.some((f) => /\.zip$/i.test(f.name)) ? loadZip() : null]);
          const added = await lib.importFiles(files);
          if (!added.length) return;
          const warn = added.flatMap((a) => a.warnings.map((w) => `${a.style.name}: ${w}`));
          if (warn.length) toast(`Imported, but ${warn.join('; ')}.`, true);
          else toast(added.length === 1 ? `Added "${added[0].style.name}" to My frames.` : `Added ${added.length} frame styles to My frames.`);
          render();
        } catch (err) {
          toast(`Couldn't import: ${err.message || err}`, true);
        }
      });
      return btn;
    }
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
      // Only a chosen cover or a description earns a header; an automatic cover is just the
      // first card, which is already in the grid below.
      const cover = s.cover ? coverFor(s, cards) : null;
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
          cards.length ? h('button', { type: 'button', class: 'sf-d-btn', html: `${svg('exports')}<span>Export</span>`, title: 'Save every card in this collection as one zip of .sfcard files', onclick: () => exportZip(cards.map((r) => r.key), s.name) }) : null,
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
    const BACKUP_FILES = ['sfm-codec.js', 'sfm-guard.js', 'sfm-legacy-web.js', 'sfm-zip.js', 'sfm-backup.js', 'backup-zip.js'];
    let backupLoading = null;
    const loadBackup = () =>
      window.SpellforgeBackupZip
        ? Promise.resolve()
        : (backupLoading ||= (async () => {
            const base = A.platform === 'web' ? '__spellforge/' : '/__spellforge/';
            for (const f of BACKUP_FILES)
              await new Promise((resolve, reject) => {
                const sc = document.createElement('script');
                sc.src = base + f;
                sc.onload = resolve;
                sc.onerror = () => reject(new Error(`could not load ${f}`));
                document.head.append(sc);
              });
          })().catch((err) => {
            backupLoading = null;
            throw err;
          }));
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
      // Settings > Backup: everything in one zip file, and back (backup-zip.js, loaded when used).
      const backup = (what) => async () => {
        try {
          await loadBackup();
          if (what === 'export') await window.SpellforgeBackupZip.exportBackup(ctx);
          else await window.SpellforgeBackupZip.pickAndImport(ctx);
        } catch (err) {
          toast(`Backup: ${err.message || err}`, true);
        }
      };
      page.append(
        group(
          'Backup',
          row('exports', 'Export backup', `Save every card, version, template, frame style, font, deck and setting in one zip file`, chev(), backup('export')),
          row('import', 'Import backup', 'Load a backup zip from this or another device. Only adds; nothing here is changed', chev(), backup('import')),
        ),
      );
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
          // ownEngine: the new app (Spellforge's editor and engine draw the cards); otherwise the
          // older app, where Card Conjurer's own page does.
          h('p', {
            class: 'sf-d-muted',
            html: info?.ownEngine
              ? 'Cards are drawn by Spellforge\'s own editor and engine. The frame images, frame lists, mana and set symbols, watermarks and card fonts come from <a href="https://github.com/joshbirnholz/cardconjurer" target="_blank" rel="noopener">Card Conjurer</a>\'s public repository: they are downloaded to this device, never bundled with Spellforge, and none of Card Conjurer\'s editor code is used. Frames, symbols and fonts belong to their owners (Wizards of the Coast, Monotype and the Card Conjurer community). Extra watermarks from mtg-vectors (MPL-2.0) and Keyrune. Interface font Manrope (SIL Open Font License).'
              : 'Card rendering by <a href="https://github.com/joshbirnholz/cardconjurer" target="_blank" rel="noopener">Card Conjurer</a>, downloaded to this device from its public repository and never bundled with Spellforge. Frames, symbols and fonts belong to their owners (Wizards of the Coast, Monotype and the Card Conjurer community). Extra watermarks from mtg-vectors (MPL-2.0) and Keyrune. Interface font Manrope (SIL Open Font License).',
          }),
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

    // Leaving the Library ends selecting, so coming back shows the normal Library.
    for (const k of Object.keys(screens)) {
      if (k === 'library') continue;
      const make = screens[k];
      screens[k] = (...a) => {
        if (state.lib.selecting) (state.lib.selecting = false), sel.clear();
        return make(...a);
      };
    }

    // Styles for these screens' own pieces (kept here so no extra file is needed).
    if (!document.getElementById('sf-x-css')) {
      const st = document.createElement('style');
      st.id = 'sf-x-css';
      st.textContent = CSS;
      document.head.append(st);
    }
    return screens;
  });
})();

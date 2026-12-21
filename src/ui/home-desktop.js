/*
 * Windows app: the studio dashboard (Home, Library, Create, Sets, Settings) as a full-window
 * layer over the editor. It opens when the app starts and from the editor's Home button
 * (window.spellforgeHome.show()). Cards open in the editor underneath, which is already loaded,
 * so switching is instant. The phone has its own launcher page instead (web/src/app.js).
 */
(() => {
  const host = window.spellforgeHost || {};
  if (host.platform === 'web' || !document.querySelector('#previewCanvas')) return;
  if (new URLSearchParams(location.search).has('automation')) return;
  const sf = () => window.spellforge;
  const ls = () => window.localStorage;
  const BASE = '/__spellforge/';

  // The dashboard's files load only here (the phone editor never needs them).
  const loadCss = (f) => document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: BASE + f }));
  const loadJs = (f) =>
    new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = BASE + f;
      s.onload = resolve;
      s.onerror = () => reject(new Error(`could not load ${f}`));
      document.head.append(s);
    });
  loadCss('dash.css');

  const layer = document.createElement('div');
  layer.id = 'sf-home';
  layer.setAttribute('role', 'region');
  layer.setAttribute('aria-label', 'Spellforge home');
  const style = document.createElement('style');
  style.textContent = `#sf-home{position:fixed;inset:0;z-index:900;background:#141419}#sf-home[hidden]{display:none}
  #sf-home .sf-d-close-home{position:absolute;left:8px;bottom:16px;z-index:30;width:76px;min-height:64px;flex-direction:column;gap:4px;padding:6px;font-size:.75rem;border-radius:14px}`;
  document.head.append(style);

  let dash = null;
  let wanted = true; // shown at start-up
  const toast = (t, e) => (dash ? dash.toast(t, e) : sf()?.toast?.(t, e));
  const run = async (fn) => {
    try {
      await fn();
    } catch (err) {
      sf()?.toast?.(`Spellforge: ${err.message || err}`, true);
    }
  };
  const editorReady = () =>
    window.__spellforgeReady ? Promise.resolve() : new Promise((r) => document.addEventListener('spellforge:ready', r, { once: true }));
  function hide() {
    layer.hidden = true;
    document.body.classList.remove('sf-home-open');
  }
  function show(route) {
    wanted = true;
    if (!dash) return;
    // Leaving the editor saves the card in it to the library, so Home shows it as it is now.
    if (window.__spellforgeReady && layer.hidden) {
      const saving = sf()?.autoSaveToLibrary?.();
      if (saving?.then) saving.then((key) => key && !layer.hidden && dash.refresh()).catch(() => {});
    }
    layer.hidden = false;
    document.body.classList.add('sf-home-open');
    dash.refresh();
    if (route) dash.show(route);
    window.dispatchEvent(new CustomEvent('spellforge:home-shown'));
  }

  const adapter = {
    platform: 'desktop',
    history: false,
    list: async () => (await sf().libraryList()) || [],
    getJson: async (key) => ls().getItem(key),
    async putJson(key, json) {
      ls().setItem(key, json);
      // The open card follows collection changes made here.
      if (window.card?.sfKey === key) {
        try {
          const c = JSON.parse(json);
          if (c.sfSet) window.card.sfSet = c.sfSet;
          else delete window.card.sfSet;
        } catch {}
      }
      window.loadAvailableCards?.();
    },
    async remove(key, { rename = false } = {}) {
      ls().removeItem(key);
      if (!rename && window.card?.sfKey === key) delete window.card.sfKey;
      window.loadAvailableCards?.();
    },
    copyThumb: (from, to, dataUrl) => host.librarySetThumb?.(to, dataUrl),
    async afterRename(key, old) {
      if (window.card?.sfKey === old) {
        if (sf().hasUnsavedWork()) window.card.sfKey = key;
        else await sf().openFromLibrary(key, { makeThumb: true });
      } else await sf().makeMissingThumbs([key]);
    },
    makePreviews: (keys, onProgress) => sf().makeMissingThumbs(keys, onProgress),
    async unsaved() {
      await editorReady();
      if (!sf().hasUnsavedWork()) return null;
      const n = window.getCardName?.();
      return { name: n && n !== 'unnamed' ? n : 'Untitled card' };
    },
    saveCurrent: async () => !!(await sf().saveToLibrary()),
    async autoSave() {
      await editorReady();
      return sf().autoSaveToLibrary();
    },
    resume: hide,
    open(key, { cmd, needsThumb } = {}) {
      hide();
      run(async () => {
        await editorReady();
        await sf().openFromLibrary(key, { makeThumb: !!needsThumb });
        if (cmd) await sf().command(cmd);
      });
    },
    start({ kind, id, set }) {
      hide();
      run(async () => {
        await editorReady();
        if (kind === 'preset') await sf().applyPreset(id);
        else if (kind === 'template') await sf().useTemplate(id);
        else {
          await sf().newBlankCard();
          if (kind === 'frame') {
            const style = (await window.spellforgeFrames?.list())?.find((s) => s.id === id);
            if (style) await window.spellforgeFrames.apply(style);
          }
        }
        const s = set && window.spellforgeSets?.get(set);
        if (s) await window.spellforgeSets.applyToOpenCard(s);
      });
    },
    editor(cmd) {
      hide();
      run(async () => (await editorReady(), await sf().command(cmd)));
    },
    numberSet(id) {
      hide();
      run(async () => (await editorReady(), await sf().numberSetCards(id)));
    },
    decks: () => window.spellforgeDecks?.list() || [],
    // A deck page's Tabletop Simulator / Print buttons: the export runs in the editor underneath.
    deckExport(id, mode) {
      hide();
      run(async () => {
        await editorReady();
        await window.spellforgeDeckExport?.(id, mode);
      });
    },
    openDeck(id) {
      hide();
      window.spellforgeUI?.openLibrary?.(`deck:${id}`);
    },
    async importFiles() {
      const res = await host.openCardFile();
      if (!res?.card) return [];
      return [{ card: res.card, name: String(res.path || '').split(/[\\/]/).pop().replace(/\.[^.]+$/, '') }];
    },
    saveCardFile: (name, card) => host.saveCardFile({ name, card }),
    presets: () => sf().presets(),
    asset: (src) => src,
    showInFolder: (p) => host.showItemInFolder?.(p),
    offline: {
      framesStatus: async () => ({ presets: {}, note: '' }),
      async render(body, h) {
        const info = (await host.info?.().catch(() => null)) || {};
        const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls || '', textContent: text || '' });
        const pack = el('div', 'sf-d-pack');
        const t = el('div', 'sf-d-pack-t');
        t.append(el('b', '', 'Card Conjurer'), el('small', '', info.ccDir ? 'Every frame, symbol and font is on this PC, so the whole editor works offline.' : 'Not set up yet.'));
        pack.append(t);
        const done = el('span', 'sf-d-pack-done');
        done.innerHTML = `${h.svg('check')}Installed`;
        if (info.ccDir) pack.append(done);
        body.append(pack);
        const rows = el('div', 'sf-d-group-b sf-d-about');
        const src = info.source || {};
        const line = (label, value) => {
          const p = el('p');
          p.append(el('b', '', `${label}: `), document.createTextNode(value));
          return p;
        };
        if (info.ccDir) rows.append(line('Folder', info.ccDir));
        if (src.ref) rows.append(line('Version', `${String(src.ref).slice(0, 7)}${src.date ? ` (${new Date(src.date).toLocaleDateString()})` : ''}`));
        rows.append(el('p', 'sf-d-muted', 'Check for frame updates, or use a different folder, from the menu: Card Conjurer > Check for Frame Updates.'));
        const g = el('section', 'sf-d-group');
        g.append(el('h2', 'sf-d-group-h', 'Details'), rows);
        body.append(g);
        if (info.ccDir && host.showItemInFolder) {
          const b = el('button', 'sf-d-btn', 'Show Card Conjurer folder');
          b.type = 'button';
          b.onclick = () => host.showItemInFolder(info.ccDir);
          body.append(b);
        }
        body.append(el('p', 'sf-d-muted sf-d-pad', 'Your saved cards are in a separate folder (Settings > Library folder) and are never touched by Card Conjurer updates.'));
      },
    },
    async about() {
      const info = (await host.info?.().catch(() => null)) || {};
      // The new app's page carries its editor's settings (__SF_EDITOR__); the older app's doesn't.
      return { version: info.version ? `${info.version} for Windows` : '', ownEngine: !!window.__SF_EDITOR__ };
    },
    settingsRows() {
      return [
        { icon: 'folder', label: 'Library folder', sub: window.__SF_EDITOR__ ? 'One file per card, with history and trash (opens the folder)' : 'Documents\\Spellforge\\Library: one file per card, with history and trash', action: async () => { const i = await host.info?.(); if (i?.libraryDir) host.showItemInFolder?.(i.libraryDir); } },
        { icon: 'storage', label: 'Card Conjurer files', sub: 'Frames, symbols and fonts used to draw cards', action: () => dash.show('offline') },
      ];
    },
  };

  async function mount() {
    await loadJs('dash.js');
    await loadJs('dash-screens.js');
    await loadJs('deck-stats.js'); // deck overview on the deck page
    await loadJs('deck-screens.js');
    // Settings > Sync (optional; does nothing until a key is entered on this PC)
    await loadJs('sync-core.js').then(() => loadJs('sync.js')).catch((err) => console.warn('[spellforge] sync', err));
    window.SpellforgeHelp?.attachDash(); // Settings > Help and tutorials (help.js is already on the page)
    document.body.append(layer);
    dash = window.SpellforgeDash.mount(layer, adapter);
    // Back to the card that is open in the editor.
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'sf-d-btn sf-d-close-home';
    back.innerHTML = `${window.SpellforgeDash.icon('edit')}<span>Editor</span>`;
    back.title = 'Back to the editor (Esc)';
    back.onclick = hide;
    layer.append(back);
    layer.hidden = !wanted;
    if (wanted) document.body.classList.add('sf-home-open');
    window.dispatchEvent(new CustomEvent('spellforge:home-ready'));
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !layer.hidden && !layer.querySelector('.sf-d-overlay')) hide();
  });
  document.addEventListener('spellforge:library-changed', () => !layer.hidden && dash?.refresh());
  // Sync brought in a newer version of the card that is open in the editor, or deleted it on
  // another device: show the new version (or a fresh card) so going back can't undo it.
  let openCardDeleted = false;
  adapter.syncRemoving = (key) => {
    if (window.card?.sfKey === key) openCardDeleted = true;
  };
  document.addEventListener('spellforge:sync-applied', (e) => {
    if (!window.__spellforgeReady) return;
    const key = window.card?.sfKey;
    const { pulled = [] } = e.detail || {};
    const blank = openCardDeleted;
    openCardDeleted = false;
    run(async () => {
      if (blank) await sf().newBlankCard();
      else if (key && pulled.includes(key)) await sf().openFromLibrary(key, { makeThumb: false });
    });
  });
  window.spellforgeHome = { show, hide, isOpen: () => !layer.hidden };
  mount().catch((err) => console.error('[spellforge] home', err));
})();

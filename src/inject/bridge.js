/*
 * Spellforge bridge: runs inside Card Conjurer's creator page after its scripts.
 *
 * Exposes window.spellforge, a small stable API over Card Conjurer's globals
 * (card, loadCard, importCard, cardCanvas...). Everything Spellforge builds
 * (menus, auto-save, undo, automation) talks to this API, never to Card
 * Conjurer's internals directly, so the internals can change or be replaced
 * later without breaking the rest of the app.
 */
(() => {
  const host = window.spellforgeHost;
  if (!host || typeof window.card === 'undefined' || !document.querySelector('#load-card-options')) return;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const TEMP_KEY = '__spellforge_temp__';

  /** Same serialisation Card Conjurer's own saveCard() uses (decoded images removed). */
  function serializeCard() {
    const copy = JSON.parse(JSON.stringify(window.card));
    (copy.frames || []).forEach((frame) => {
      delete frame.image;
      (frame.masks || []).forEach((mask) => delete mask.image);
    });
    return copy;
  }

  /** Loads a Card Conjurer card object using Card Conjurer's own loader. */
  async function loadCardObject(obj) {
    restoring = true;
    try {
      // loadCard() reads from localStorage by key; give it a temporary in-memory entry.
      const json = typeof obj === 'string' ? obj : JSON.stringify(obj);
      tempEntry = json;
      await window.loadCard(TEMP_KEY);
      await whenIdle();
    } finally {
      tempEntry = null;
      restoring = false;
    }
  }
  // Serve the temporary entry through the localStorage shim without touching disk.
  let tempEntry = null;
  const shim = window.localStorage;
  const origGet = shim.getItem.bind(shim);
  shim.getItem = (k) => (String(k) === TEMP_KEY && tempEntry != null ? tempEntry : origGet(k));

  /** Resolves when images have loaded and the card canvas has stopped changing. */
  async function whenIdle({ timeoutMs = 20000 } = {}) {
    const start = Date.now();
    if (document.fonts?.ready) await document.fonts.ready;
    let last = null;
    let stable = 0;
    while (Date.now() - start < timeoutMs) {
      await sleep(150);
      if (window.__spellforgePendingImages && window.__spellforgePendingImages() > 0) {
        stable = 0;
        continue;
      }
      const sig = canvasSignature();
      if (sig === last) {
        if (++stable >= 3) return true;
      } else {
        stable = 0;
        last = sig;
      }
    }
    return false;
  }

  function canvasSignature() {
    const c = window.cardCanvas;
    if (!c) return '';
    // Sample a coarse grid instead of hashing millions of pixels.
    const ctx = c.getContext('2d');
    const w = c.width;
    const h = c.height;
    let acc = 0;
    for (let y = 1; y < 16; y++) {
      const row = ctx.getImageData(0, Math.floor((h * y) / 16), w, 1).data;
      for (let i = 0; i < row.length; i += 4 * 37) acc = (acc * 31 + row[i] + row[i + 1] * 3 + row[i + 2] * 7 + row[i + 3]) >>> 0;
    }
    return String(acc);
  }

  /**
   * Simple card spec (see docs/card-spec.md) -> Card Conjurer, via its own Scryfall
   * import path, so its auto-frame logic picks frames from colours and type.
   */
  async function importSpec(spec, { frame } = {}) {
    if (frame) {
      const sel = document.querySelector('#autoFrame');
      if (sel && [...sel.options].some((o) => o.value === frame)) {
        sel.value = frame;
        window.setAutoFrame();
        await whenIdle();
      }
    }
    const s = spec || {};
    const pt = s.power != null || s.toughness != null;
    const scry = {
      object: 'card',
      layout: 'normal',
      lang: (s.language || 'en').toLowerCase(),
      name: s.name || 'Untitled',
      mana_cost: s.manaCost || '',
      type_line: s.typeLine || '',
      oracle_text: s.rules || '',
      flavor_text: s.flavor || undefined,
      power: pt ? String(s.power ?? '') : undefined,
      toughness: pt ? String(s.toughness ?? '') : undefined,
      loyalty: s.loyalty != null ? String(s.loyalty) : undefined,
      colors: colorsOf(s.manaCost || ''),
      color_identity: colorsOf(`${s.manaCost || ''} ${s.rules || ''}`),
      artist: s.artist || '',
      set: (s.setCode || 'cus').toLowerCase(),
      rarity: s.rarity || 'common',
      collector_number: s.collectorNumber || '',
      image_uris: s.art ? { art_crop: s.art } : undefined,
    };
    restoring = true;
    try {
      window.importCard([scry]);
      await whenIdle();
      // Card Conjurer's auto-frame can finish after the import and reset the art; apply it last.
      if (s.art && window.card.artSource !== s.art) {
        await new Promise((resolve) => {
          window.uploadArt(s.art, 'autoFit');
          const img = window.art;
          if (img.complete && img.src === s.art) resolve();
          else img.addEventListener('load', resolve, { once: true });
          setTimeout(resolve, 10000);
        });
        await whenIdle();
      }
      if (s.artist) window.artistEdited(s.artist);
      // Collector line (bottom left): number, rarity letter, set code, language.
      const setVal = (sel, v) => {
        const el = document.querySelector(sel);
        if (el && v != null && v !== '') el.value = v;
      };
      setVal('#info-number', s.collectorNumber);
      setVal('#info-rarity', s.rarity ? String(s.rarity)[0].toUpperCase() : '');
      setVal('#info-set', s.setCode ? String(s.setCode).toUpperCase() : '');
      setVal('#info-language', s.language ? String(s.language).toUpperCase() : '');
      if (typeof window.bottomInfoEdited === 'function') await window.bottomInfoEdited();
      await whenIdle();
    } finally {
      restoring = false;
    }
    return serializeCard();
  }

  function colorsOf(text) {
    const out = [];
    for (const c of ['W', 'U', 'B', 'R', 'G']) if (new RegExp(`\\{[^}]*${c}[^}]*\\}`).test(text)) out.push(c);
    return out;
  }

  async function exportPNG({ type = 'image/png', quality } = {}) {
    await whenIdle();
    return window.cardCanvas.toDataURL(type, quality);
  }

  // ---------------------------------------------------------------- card-type presets
  // Ready-made starting points for every card type (src/presets/presets.json):
  // pick one, then edit it like any other card.
  let presetCache = null;
  async function presets() {
    if (!presetCache) {
      const res = await fetch(`${window.__SF_BASE__ || '/'}__spellforge/presets.json`);
      if (!res.ok) throw new Error(`Couldn't load card types (HTTP ${res.status})`);
      presetCache = (await res.json()).presets;
    }
    return presetCache;
  }
  async function applyPreset(id) {
    const preset = (await presets()).find((p) => p.id === id);
    if (!preset) throw new Error(`Unknown card type "${id}"`);
    // Regular frames keep auto-frame on (recolours as you edit); special layouts turn it off
    // so it can't replace their frame.
    const sel = document.querySelector('#autoFrame');
    if (sel && [...sel.options].some((o) => o.value === preset.autoFrame)) {
      sel.value = preset.autoFrame;
      try {
        window.localStorage.setItem('autoFrame', preset.autoFrame);
      } catch {}
    }
    await loadCardObject(preset.card);
    takeSnapshot();
    return preset;
  }
  async function openPresetPicker() {
    if (document.querySelector('.sf-picker')) return;
    const list = await presets();
    const el = document.createElement('div');
    el.className = 'sf-picker';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'New card');
    const panel = document.createElement('div');
    panel.className = 'sf-picker-panel';
    const head = document.createElement('div');
    head.className = 'sf-picker-head';
    head.innerHTML = '<h2>New card</h2><p>Pick a card type, then change anything you like.</p>';
    const close = document.createElement('button');
    close.className = 'sf-picker-close';
    close.setAttribute('aria-label', 'Close');
    close.textContent = '×';
    close.onclick = () => el.remove();
    head.appendChild(close);
    panel.appendChild(head);
    const cats = [...new Set(list.map((p) => p.category))];
    for (const cat of cats) {
      const h = document.createElement('h3');
      h.textContent = cat;
      const grid = document.createElement('div');
      grid.className = 'sf-picker-grid';
      for (const p of list.filter((x) => x.category === cat)) {
        const b = document.createElement('button');
        b.className = 'sf-picker-item';
        const name = document.createElement('span');
        name.className = 'sf-picker-name';
        name.textContent = p.name;
        const type = document.createElement('span');
        type.className = 'sf-picker-type';
        type.textContent = p.card?.text?.type?.text || '';
        b.append(name, type);
        b.onclick = async () => {
          el.remove();
          try {
            await applyPreset(p.id);
            toast(`${p.name} ready. Change the text, frame and art in the tabs below.`);
          } catch (err) {
            toast(`Spellforge: ${err.message || err}`, true);
          }
        };
        grid.appendChild(b);
      }
      panel.append(h, grid);
    }
    el.appendChild(panel);
    el.addEventListener('click', (e) => e.target === el && el.remove());
    document.body.appendChild(el);
  }

  // ---------------------------------------------------------------- undo / redo
  // Basic history: snapshots of the serialised card, restored with loadCard().
  const undoStack = [];
  const redoStack = [];
  let restoring = false;
  let lastSnapshot = null;
  let snapTimer = null;
  function scheduleSnapshot() {
    if (restoring) return;
    clearTimeout(snapTimer);
    snapTimer = setTimeout(takeSnapshot, 700);
  }
  function takeSnapshot() {
    if (restoring) return;
    let json;
    try {
      json = JSON.stringify(serializeCard());
    } catch {
      return;
    }
    if (json === lastSnapshot) return;
    if (lastSnapshot) {
      undoStack.push(lastSnapshot);
      if (undoStack.length > 60) undoStack.shift();
      redoStack.length = 0;
    }
    lastSnapshot = json;
  }
  async function undo() {
    takeSnapshot();
    if (!undoStack.length) return toast('Nothing to undo');
    redoStack.push(lastSnapshot);
    lastSnapshot = undoStack.pop();
    await loadCardObject(lastSnapshot);
    toast('Undone');
  }
  async function redo() {
    if (!redoStack.length) return toast('Nothing to redo');
    undoStack.push(lastSnapshot);
    lastSnapshot = redoStack.pop();
    await loadCardObject(lastSnapshot);
    toast('Redone');
  }
  ['input', 'change', 'mouseup', 'drop'].forEach((ev) => document.addEventListener(ev, scheduleSnapshot, true));

  document.addEventListener(
    'keydown',
    (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const inText = e.target && (e.target.tagName === 'TEXTAREA' || (e.target.tagName === 'INPUT' && /text|search|url|number/.test(e.target.type)));
      const k = e.key.toLowerCase();
      // In a text box, let the browser's own text undo work.
      if (inText && (k === 'z' || k === 'y')) return;
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
        e.preventDefault();
        redo();
      }
    },
    true,
  );

  // ---------------------------------------------------------------- auto-save
  const automation = new URLSearchParams(location.search).has('automation');
  let lastSaved = null;
  let autosaveEnabled = false; // starts after the recovery check, so it can't overwrite the file being offered
  setInterval(async () => {
    if (restoring || automation || !autosaveEnabled) return;
    let json;
    try {
      json = JSON.stringify(serializeCard());
    } catch {
      return;
    }
    if (json !== lastSaved) {
      lastSaved = json;
      host.autosave(json);
    }
  }, 10000);

  async function offerRecovery() {
    const rec = await host.getRecovery();
    autosaveEnabled = true;
    if (!rec) return;
    const when = new Date(rec.savedAt).toLocaleString();
    banner(`Spellforge found an unsaved card from ${when} (${rec.name || 'unnamed'}).`, [
      {
        label: 'Restore it',
        run: async () => {
          await loadCardObject(rec.json);
          toast('Card restored');
        },
      },
      { label: 'Discard', run: () => host.clearRecovery() },
    ]);
  }

  // ---------------------------------------------------------------- menu commands
  let currentFile = null;
  host.onCommand(async (name) => {
    try {
      if (name === 'save') {
        const key = window.getCardName();
        window.localStorage.setItem(key, JSON.stringify(serializeCard()));
        window.loadAvailableCards();
        toast(`Saved "${key}" to your library`);
      } else if (name === 'save-file' || name === 'save-file-as') {
        const res = await host.saveCardFile({ name: window.getCardName(), card: serializeCard(), path: name === 'save-file' ? currentFile : null });
        if (res?.path) {
          currentFile = res.path;
          toast(`Saved ${res.path}`);
        }
      } else if (name === 'open-file') {
        const res = await host.openCardFile();
        if (res?.card) {
          currentFile = res.path;
          await loadCardObject(res.card);
          toast(`Opened ${res.path}`);
        }
      } else if (name === 'export-png') {
        const dataUrl = await exportPNG();
        const res = await host.savePng({ name: window.getCardName(), dataUrl });
        if (res?.path) toast(`Exported ${res.path}`);
      } else if (name === 'new-from-preset') {
        await openPresetPicker();
      } else if (name === 'undo') undo();
      else if (name === 'redo') redo();
    } catch (err) {
      toast(`Spellforge: ${err.message || err}`, true);
    }
  });

  // ---------------------------------------------------------------- tiny UI helpers
  function toast(text, isError) {
    const el = document.createElement('div');
    el.className = 'sf-toast' + (isError ? ' sf-error' : '');
    el.textContent = text;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }
  function banner(text, actions) {
    const el = document.createElement('div');
    el.className = 'sf-banner';
    const p = document.createElement('span');
    p.textContent = text;
    el.appendChild(p);
    for (const a of actions) {
      const b = document.createElement('button');
      b.textContent = a.label;
      b.onclick = async () => {
        el.remove();
        await a.run();
      };
      el.appendChild(b);
    }
    document.body.appendChild(el);
  }

  window.spellforge = {
    version: 1,
    getCard: serializeCard,
    loadCard: loadCardObject,
    importSpec,
    whenIdle,
    exportPNG,
    undo,
    redo,
    presets,
    applyPreset,
    openPresetPicker,
    frameStyles: () => [...document.querySelectorAll('#autoFrame option')].map((o) => ({ value: o.value, label: o.textContent.trim() })),
  };

  // Let Card Conjurer finish its own start-up first (it loads the default frame version asynchronously).
  (async () => {
    const start = Date.now();
    while (!window.card.version && Date.now() - start < 15000) await sleep(200);
    await whenIdle();
  })().then(() => {
    takeSnapshot();
    const params = new URLSearchParams(location.search);
    const startPreset = params.get('preset');
    if (!automation && !startPreset && !params.has('new')) offerRecovery();
    else autosaveEnabled = !automation;
    if (startPreset) applyPreset(startPreset).catch((err) => toast(`Spellforge: ${err.message || err}`, true));
    else if (params.has('new')) openPresetPicker().catch((err) => toast(`Spellforge: ${err.message || err}`, true));
    if (startPreset || params.has('new')) {
      params.delete('preset');
      params.delete('new');
      history.replaceState(null, '', location.pathname + (params.toString() ? `?${params}` : ''));
    }
    document.dispatchEvent(new CustomEvent('spellforge:ready'));
    window.__spellforgeReady = true;
  });
})();

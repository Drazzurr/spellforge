/*
 * Spellforge studio storage: favorites, export history, saved templates, collection extras
 * and a small card-details index. Loaded both by the phone launcher and inside the editor
 * page (desktop and phone), which share one origin on each platform, so both see the same data.
 *
 * Everything here is an addition next to the card library: cards themselves are never
 * rewritten by this file. Favorites and export history are small lists in localStorage;
 * templates hold whole cards (art included), so they live in IndexedDB.
 */
(() => {
  if (window.SpellforgeStudio) return;
  const FAV = 'sf-favorites';
  const FAV_FRAMES = 'sf-favorite-frames';
  const EXPORTS = 'sf-exports';
  const PREFS = 'sf-dash-prefs';
  const META = 'sf-card-meta';
  const SETS = 'sf-sets';
  const ls = () => window.localStorage;
  const read = (k, fallback) => {
    try {
      const v = JSON.parse(ls().getItem(k));
      return v == null ? fallback : v;
    } catch {
      return fallback;
    }
  };
  const write = (k, v) => {
    try {
      ls().setItem(k, JSON.stringify(v));
      return true;
    } catch {
      return false;
    }
  };
  const emit = (what) => document.dispatchEvent(new CustomEvent('spellforge:studio-changed', { detail: { what } }));

  // ------------------------------------------------------------------ favorites
  const favorites = () => new Set(read(FAV, []));
  function setFavorite(key, on) {
    const s = favorites();
    if (on) s.add(key);
    else s.delete(key);
    write(FAV, [...s]);
    emit('favorites');
  }
  function renameFavorite(from, to) {
    renameInDecks(from, to); // every rename passes here (dashboard and editor), so decks follow it too
    const s = favorites();
    if (!s.delete(from)) return;
    s.add(to);
    write(FAV, [...s]);
  }
  const frameFavorites = () => new Set(read(FAV_FRAMES, []));
  function setFrameFavorite(id, on) {
    const s = frameFavorites();
    if (on) s.add(id);
    else s.delete(id);
    write(FAV_FRAMES, [...s]);
    emit('frame-favorites');
  }

  // ------------------------------------------------------------------ export history
  const exports = () => read(EXPORTS, []);
  /** entry: { name, format, path?, count?, where? } */
  function logExport(entry) {
    const core = window.SpellforgeCore;
    const list = core ? core.addExport(exports(), entry) : [{ at: Date.now(), ...entry }, ...exports()].slice(0, 200);
    write(EXPORTS, list);
    emit('exports');
  }
  function clearExports() {
    write(EXPORTS, []);
    emit('exports');
  }

  // ------------------------------------------------------------------ preferences
  const prefs = () => read(PREFS, {});
  function setPref(k, v) {
    const p = prefs();
    p[k] = v;
    write(PREFS, p);
    applyPrefs();
  }
  /** Larger text and reduced motion apply to every Spellforge page. */
  function applyPrefs() {
    const p = prefs();
    const d = document.documentElement;
    d.classList.toggle('sf-large-text', !!p.largeText);
    d.classList.toggle('sf-reduce-motion', !!p.reduceMotion);
  }
  applyPrefs();

  // ------------------------------------------------------------------ sets / collections
  const sets = () => {
    const v = read(SETS, []);
    return Array.isArray(v) ? v : [];
  };
  function putSet(set) {
    const all = sets();
    const i = all.findIndex((s) => s.id === set.id);
    if (i >= 0) all[i] = set;
    else all.push(set);
    write(SETS, all);
    document.dispatchEvent(new CustomEvent('spellforge:sets-changed'));
    emit('sets');
    return set;
  }
  function removeSet(id) {
    write(SETS, sets().filter((s) => s.id !== id));
    document.dispatchEvent(new CustomEvent('spellforge:sets-changed'));
    emit('sets');
  }
  const newSetId = () => `set-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  /** Cards can name a set this device has not seen (an imported .sfcard): add it. */
  function adoptSets(rows) {
    const known = new Set(sets().map((s) => s.id));
    let added = false;
    for (const r of rows) {
      const s = r.sfSet;
      if (s && s.id && !known.has(s.id)) {
        known.add(s.id);
        const all = sets();
        all.push({ id: s.id, name: s.name || 'Set', code: s.code || '', symbol: { kind: 'none' }, showTotal: true });
        write(SETS, all);
        added = true;
      }
    }
    if (added) emit('sets');
  }

  // ------------------------------------------------------------------ decks
  // localStorage 'sf-decks': [{ id, name, cards: [{ key, count, board? }], createdAt, updatedAt?,
  // description?, format?, cover? }]. board is 'commander', 'side' or 'maybe'; none = main deck.
  // decks.js (deck list import in the editor) and Sync read and write the same list.
  const DECKS = 'sf-decks';
  const decks = () => {
    const v = read(DECKS, []);
    return Array.isArray(v) ? v.filter((d) => d && d.id && Array.isArray(d.cards)) : [];
  };
  const getDeck = (id) => decks().find((d) => d.id === id) || null;
  function saveDecks(list) {
    const ok = write(DECKS, list);
    document.dispatchEvent(new CustomEvent('spellforge:decks-changed'));
    emit('decks');
    return ok;
  }
  function putDeck(deck) {
    const all = read(DECKS, []);
    const list = Array.isArray(all) ? all : [];
    const d = { ...deck, updatedAt: new Date().toISOString() };
    const i = list.findIndex((x) => x && x.id === d.id);
    if (i >= 0) list[i] = d;
    else list.push(d);
    if (!saveDecks(list)) throw new Error("this device's storage is full");
    return d;
  }
  function removeDeck(id) {
    const all = read(DECKS, []);
    saveDecks((Array.isArray(all) ? all : []).filter((d) => !d || d.id !== id));
  }
  const newDeckId = () => `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  function renameInDecks(from, to) {
    if (!from || !to || from === to) return;
    const list = read(DECKS, []);
    if (!Array.isArray(list)) return;
    let changed = false;
    for (const d of list) for (const c of (d && d.cards) || []) if (c && c.key === from) ((c.key = to), (changed = true));
    if (changed) saveDecks(list);
  }

  // ------------------------------------------------------------------ card details index
  // Title, type, rarity and colours of every saved card, kept so the library can search and
  // filter hundreds of cards without reading every card file (art can make them megabytes).
  // An entry is reused while the card's last-saved time is unchanged.
  const metaIndex = () => read(META, {});
  function saveMetaIndex(idx) {
    write(META, idx);
  }

  // ------------------------------------------------------------------ templates (IndexedDB)
  let dbp = null;
  function db() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const r = indexedDB.open('spellforge-studio', 1);
        r.onupgradeneeded = () => {
          if (!r.result.objectStoreNames.contains('templates')) r.result.createObjectStore('templates', { keyPath: 'id' });
        };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    }
    return dbp;
  }
  async function tstore(mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction('templates', mode);
      const req = fn(t.objectStore('templates'));
      t.oncomplete = () => resolve(req && req.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }
  /** [{ id, name, createdAt, thumb }] without the card bodies. */
  async function listTemplates() {
    const all = (await tstore('readonly', (s) => s.getAll()).catch(() => [])) || [];
    return all.map(({ id, name, createdAt, thumb }) => ({ id, name, createdAt, thumb })).sort((a, b) => b.createdAt - a.createdAt);
  }
  const getTemplate = (id) => tstore('readonly', (s) => s.get(id));
  /** Saves a copy of a card as a reusable template. The card itself is untouched. */
  async function saveTemplate({ name, card, thumb }) {
    const c = JSON.parse(JSON.stringify(typeof card === 'string' ? JSON.parse(card) : card));
    delete c.sfKey;
    const t = { id: `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: String(name || 'Template').slice(0, 80), createdAt: Date.now(), thumb: thumb || null, card: c };
    await tstore('readwrite', (s) => s.put(t));
    emit('templates');
    return t;
  }
  async function renameTemplate(id, name) {
    const t = await getTemplate(id);
    if (!t) return;
    t.name = String(name).slice(0, 80);
    await tstore('readwrite', (s) => s.put(t));
    emit('templates');
  }
  /** Stores a template exactly as given (Sync uses this to bring one from another device). */
  async function putTemplateRecord(t) {
    if (!t || !t.id) return;
    await tstore('readwrite', (s) => s.put(t));
    emit('templates');
  }
  async function removeTemplate(id) {
    await tstore('readwrite', (s) => s.delete(id));
    emit('templates');
  }

  window.SpellforgeStudio = {
    favorites, setFavorite, renameFavorite, frameFavorites, setFrameFavorite,
    decks, getDeck, putDeck, removeDeck, newDeckId, renameInDecks,
    exports, logExport, clearExports,
    prefs, setPref, applyPrefs,
    sets, putSet, removeSet, newSetId, adoptSets,
    metaIndex, saveMetaIndex,
    listTemplates, getTemplate, saveTemplate, renameTemplate, removeTemplate, putTemplateRecord,
  };
})();

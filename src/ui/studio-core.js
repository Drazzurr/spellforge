/*
 * Spellforge studio: pure helpers shared by the home dashboard (phone launcher and the
 * desktop Home screen) and the unit tests. No DOM, no storage: just data in, data out.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SpellforgeCore = api;
})(typeof self !== 'undefined' ? self : this, () => {
  const COLORS = ['W', 'U', 'B', 'R', 'G'];
  const COLOR_NAMES = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', M: 'Multicolor', C: 'Colorless' };
  const RARITY_NAMES = { C: 'Common', U: 'Uncommon', R: 'Rare', M: 'Mythic' };
  const TYPES = ['Creature', 'Planeswalker', 'Instant', 'Sorcery', 'Enchantment', 'Artifact', 'Land', 'Battle', 'Token'];

  const clean = (s) => String(s ?? '').replace(/\{[^}]*\}/g, '').replace(/\s+/g, ' ').trim();

  /**
   * What the library shows and filters on, read from a saved card's JSON. Fields are only
   * filled in when the card really says so; nothing is guessed.
   */
  function cardMeta(json) {
    let c = json;
    if (typeof json === 'string') {
      try {
        c = JSON.parse(json);
      } catch {
        return { title: '', type: '', rarity: '', colors: [], set: null, twoSided: false };
      }
    }
    const t = (c && c.text) || {};
    const title = clean(t.title && t.title.text);
    const type = clean(t.type && t.type.text);
    const mana = String((t.mana && t.mana.text) || '');
    const colors = [];
    for (const m of mana.matchAll(/\{([^}]*)\}/g)) for (const k of COLORS) if (m[1].toUpperCase().includes(k) && !colors.includes(k)) colors.push(k);
    colors.sort((a, b) => COLORS.indexOf(a) - COLORS.indexOf(b));
    const r = String((c && c.infoRarity) || '').trim().toUpperCase()[0] || '';
    const rarity = RARITY_NAMES[r] ? r : '';
    const set = c && c.sfSet && c.sfSet.id ? String(c.sfSet.id) : null;
    return { title, type, rarity, colors, set, twoSided: !!(c && c.sfDFC && c.sfDFC.other) };
  }

  /** One colour group for a card: W/U/B/R/G, M (multicolor) or C (colorless). Lands with no cost count as colorless. */
  const colorGroup = (meta) => (!meta || !meta.colors || !meta.colors.length ? 'C' : meta.colors.length > 1 ? 'M' : meta.colors[0]);
  /** The main card type named on the type line, if any. */
  function mainType(meta) {
    const type = String((meta && meta.type) || '');
    for (const k of TYPES) if (new RegExp(`\\b${k}\\b`, 'i').test(type)) return k;
    return '';
  }

  /** "Name (2)", "Name (3)"... the first name `has` says is free. */
  function freeName(base, has) {
    const b = String(base).replace(/ \(\d+\)$/, '');
    for (let i = 2; ; i++) if (!has(`${b} (${i})`)) return `${b} (${i})`;
  }

  /**
   * Where auto-save puts a card: { key, renameFrom }. A card already in the library keeps its
   * entry (and follows a name change when the new name is free, if rename is on); a new card
   * gets its name, or "Name (2)" when another card has it. Never asks, never overwrites
   * a different card.
   */
  function autoSaveTarget(own, name, has, { rename = true } = {}) {
    name = String(name || '').replace(/\{[^}]*\}/g, '').trim();
    if (!name || name === 'unnamed') name = 'Untitled card';
    if (own && has(own)) {
      if (own === name || !rename) return { key: own };
      if (own.startsWith(`${name} (`) && /\(\d+\)$/.test(own)) return { key: own };
      if (!has(name)) return { key: name, renameFrom: own };
      return { key: own };
    }
    return { key: has(name) ? freeName(name, has) : name };
  }

  const ms = (v) => (typeof v === 'number' ? v : Date.parse(v || '') || 0);
  const byName = (a, b) => a.key.localeCompare(b.key, undefined, { numeric: true, sensitivity: 'base' });

  /** Sorts library rows: 'recent' (last edited), 'name', or 'created'. Returns a new array. */
  function sortRows(rows, how) {
    const out = rows.slice();
    if (how === 'name') out.sort(byName);
    else if (how === 'created') out.sort((a, b) => (ms(b.createdAt) || ms(b.updatedAt)) - (ms(a.createdAt) || ms(a.updatedAt)) || byName(a, b));
    else out.sort((a, b) => (ms(b.updatedAt) || ms(b.createdAt)) - (ms(a.updatedAt) || ms(a.createdAt)) || byName(a, b));
    return out;
  }

  /**
   * Filters library rows. f = { q, favorites (Set or null), favOnly, set ('all'|'none'|id),
   * knownSets (Set of ids), color, type, rarity }. Rows carry { key, meta, set }.
   */
  function filterRows(rows, f = {}) {
    const q = String(f.q || '').trim().toLowerCase();
    return rows.filter((r) => {
      const m = r.meta || {};
      if (q && !matches(r, q, f.setNames)) return false;
      if (f.favOnly && !(f.favorites && f.favorites.has(r.key))) return false;
      if (f.set && f.set !== 'all') {
        const s = r.set || m.set || null;
        if (f.set === 'none') {
          if (s && (!f.knownSets || f.knownSets.has(s))) return false;
        } else if (s !== f.set) return false;
      }
      if (f.color && colorGroup(m) !== f.color) return false;
      if (f.type && mainType(m) !== f.type) return false;
      if (f.rarity && m.rarity !== f.rarity) return false;
      return true;
    });
  }
  function matches(r, q, setNames) {
    const m = r.meta || {};
    const set = r.set || m.set;
    const hay = [r.key, m.title, m.type, set && setNames ? setNames.get(set) : ''].join('\n').toLowerCase();
    return q.split(/\s+/).every((w) => hay.includes(w));
  }

  /**
   * Search across the studio. Returns { cards, collections, templates }, each capped.
   * templates: [{ id, name, category }] (built-in and saved).
   */
  function searchAll(q, { rows = [], sets = [], templates = [], limit = 8 } = {}) {
    const s = String(q || '').trim().toLowerCase();
    if (!s) return { cards: [], collections: [], templates: [] };
    const setNames = new Map(sets.map((x) => [x.id, x.name]));
    const words = s.split(/\s+/);
    const has = (text) => words.every((w) => String(text || '').toLowerCase().includes(w));
    const cards = sortRows(rows.filter((r) => matches(r, s, setNames)), 'recent').slice(0, limit);
    const collections = sets.filter((x) => has(`${x.name} ${x.code || ''} ${x.description || ''}`)).slice(0, limit);
    const tpl = templates.filter((x) => has(`${x.name} ${x.category || ''}`)).slice(0, limit);
    return { cards, collections, templates: tpl };
  }

  /** Counts for the stats strip, from real data only. */
  function stats(rows, sets, favorites) {
    const keys = new Set(rows.map((r) => r.key));
    let fav = 0;
    for (const k of favorites || []) if (keys.has(k)) fav++;
    return { cards: keys.size, collections: (sets || []).length, favorites: fav };
  }

  /** Library rows in one collection. */
  const inSet = (rows, id) => rows.filter((r) => (r.set || (r.meta && r.meta.set)) === id);

  /** Export history: newest first, at most `max` entries. */
  function addExport(list, entry, max = 200) {
    const e = { at: Date.now(), ...entry };
    return [e, ...(Array.isArray(list) ? list : [])].slice(0, max);
  }

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
    if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
    return `${Math.max(1, Math.round(n / 1e3))} KB`;
  }
  function ago(v, now = Date.now()) {
    const t = ms(v);
    if (!t) return '';
    const m = Math.round((now - t) / 60000);
    if (m < 1) return 'Just now';
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h} h ago`;
    const d = Math.round(h / 24);
    if (d < 30) return `${d} day${d === 1 ? '' : 's'} ago`;
    return new Date(t).toLocaleDateString(undefined, { dateStyle: 'medium' });
  }

  /** Renames a card object to `name` (title text on the face being shown). */
  function renameCard(card, name) {
    const c = JSON.parse(JSON.stringify(card));
    if (c.text && c.text.title) c.text.title.text = name;
    c.sfKey = name;
    return c;
  }
  /** Puts a card object into a set (or out of any set with set = null), both faces. */
  function withSet(card, set) {
    const c = JSON.parse(JSON.stringify(card));
    if (set) c.sfSet = { id: set.id, name: set.name, code: set.code || '' };
    else delete c.sfSet;
    if (c.sfDFC && c.sfDFC.other) {
      if (set) c.sfDFC.other.sfSet = c.sfSet;
      else delete c.sfDFC.other.sfSet;
    }
    return c;
  }
  /** A template's card becomes a new, separate card: no library entry, no set. */
  function fromTemplate(card) {
    const c = JSON.parse(JSON.stringify(card));
    delete c.sfKey;
    return c;
  }
  const isCardObject = (c) => !!c && typeof c === 'object' && Array.isArray(c.frames) && typeof c.text === 'object';

  return { cardMeta, colorGroup, mainType, freeName, autoSaveTarget, sortRows, filterRows, searchAll, stats, inSet, addExport, fmtBytes, ago, renameCard, withSet, fromTemplate, isCardObject, COLOR_NAMES, RARITY_NAMES, TYPES };
});

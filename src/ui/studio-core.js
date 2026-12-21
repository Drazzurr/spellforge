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
    let mana = String((t.mana && t.mana.text) || '');
    // Split, fuse, aftermath and room cards: both halves' costs count (mana value and colours).
    // Adventure, omen, prepare, prototype and flip keep their second cost out of it, as in the rules.
    if (/split|fuse|aftermath|room/i.test(String((c && c.version) || '')) && t.mana2 && t.mana2.text) mana += String(t.mana2.text);
    const cost = manaSymbols(mana);
    const colors = COLORS.filter((k) => cost.some((sym) => symbolColors(sym).includes(k)));
    const r = String((c && c.infoRarity) || '').trim().toUpperCase()[0] || '';
    const rarity = RARITY_NAMES[r] ? r : '';
    const set = c && c.sfSet && c.sfSet.id ? String(c.sfSet.id) : null;
    const meta = { title, type, rarity, colors, set, twoSided: !!(c && c.sfDFC && c.sfDFC.other), mana: cost.map((x) => `{${x}}`).join(''), mv: manaValue(cost) };
    // Lands: just their "Add {R} or {G}" clauses, so a deck's overview knows what mana they make.
    if (/\bLand\b/i.test(type)) {
      const rules = String((t.rules && t.rules.text) || '');
      const adds = [...rules.matchAll(/\badd\b[^.\n]*/gi)].map((m) => m[0]).join('. ').slice(0, 200);
      if (adds) meta.adds = adds;
    }
    return meta;
  }

  // ------------------------------------------------------------------ mana costs
  // Card text writes symbols as {w} {2} {wu} {2w} {wp} {x}... (Card Conjurer's codes; Scryfall's
  // {W/U} and {W/P} spellings are read too). Words like {untap} or {purplew} are not colours.
  const COST_WORDS = /^(?:untap|oldtap|originaltap|t|q|e|a|tk|chaos|planeswalker|inf|alchemy|purple.*|.*purple|brush|whitebrush|bar\.png|whitebar\.png|[+-]\d+)$/;
  /** The mana symbols in a cost text, lower case without braces or slashes: ['2', 'w', 'wu']. */
  function manaSymbols(text) {
    const out = [];
    for (const m of String(text || '').matchAll(/\{([^}]*)\}/g)) {
      const s = m[1].toLowerCase().replace(/[\/\s]/g, '');
      if (!s || COST_WORDS.test(s) || !/^(\d+|[wubrgcsxyzhp]+|2[wubrg]|c[wubrg])$/.test(s) || s.length > 4) continue;
      out.push(s);
    }
    return out;
  }
  /** Colours a symbol pays: 'wu' -> ['W', 'U']; '2w' -> ['W']; 'c' (colourless) -> []. */
  function symbolColors(s) {
    if (/^\d+$/.test(s)) return [];
    const body = s.replace(/^[2c](?=[wubrg])/, '').replace(/p$/, '');
    return COLORS.filter((k) => body.includes(k.toLowerCase()));
  }
  /** Mana value of a cost (symbols from manaSymbols, or cost text). X, Y, Z are 0; {2/W} is 2. */
  function manaValue(cost) {
    const syms = Array.isArray(cost) ? cost : manaSymbols(cost);
    let mv = 0;
    for (const s of syms) {
      if (/^\d+$/.test(s)) mv += Number(s);
      else if (/^[xyz]$/.test(s)) continue;
      else if (/^2[wubrg]$/.test(s)) mv += 2;
      else if (s.startsWith('h')) mv += 0.5;
      else mv += 1;
    }
    return mv;
  }

  // ------------------------------------------------------------------ decks
  /** Deck sections, in the order a list shows them. 'main' is also any entry with no board. */
  const BOARDS = ['commander', 'main', 'side', 'maybe'];
  const BOARD_NAMES = { commander: 'Commander', main: 'Main deck', side: 'Sideboard', maybe: 'Maybeboard' };
  const boardOf = (c) => (BOARDS.includes(c && c.board) ? c.board : 'main');
  /** Type groups for a deck list, in Moxfield's order. */
  const DECK_GROUPS = ['Creature', 'Planeswalker', 'Battle', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Land', 'Other'];
  function deckGroup(meta) {
    const t = mainType(meta);
    if (t === 'Token' || !t) return 'Other';
    return t;
  }
  const PERMANENT = /\b(Creature|Artifact|Enchantment|Planeswalker|Land|Battle)\b/i;

  /**
   * Overview numbers for a deck. entries: [{ key, count, board }]; metaOf(key) gives a card's
   * meta (or null when the card is no longer in the library). Main deck = commander + main.
   * Returns counts, the mana curve (nonland cards, 0..7+, split into permanents and spells),
   * mana symbols and cards per colour, type counts, rarity counts, averages and the deck's colours.
   */
  function deckStats(entries, metaOf) {
    const out = {
      main: 0, side: 0, maybe: 0, commander: 0, missing: 0, lands: 0, unique: 0,
      curve: Array.from({ length: 8 }, () => ({ permanents: 0, spells: 0 })),
      pips: { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 },
      cardsByColor: { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 },
      colorGroups: { W: 0, U: 0, B: 0, R: 0, G: 0, M: 0, C: 0 },
      types: {}, rarity: { C: 0, U: 0, R: 0, M: 0 },
      avgMv: 0, avgMvWithLands: 0, medianMv: 0, totalMv: 0, colors: [],
    };
    const mvs = [];
    const mvsAll = [];
    const seen = new Set();
    for (const e of entries || []) {
      const n = Math.max(0, Math.floor(Number(e.count) || 0));
      if (!n) continue;
      const board = boardOf(e);
      out[board === 'commander' ? 'commander' : board] += n;
      if (board === 'side' || board === 'maybe') continue;
      if (board === 'commander') out.main += n;
      seen.add(e.key);
      const m = metaOf(e.key);
      if (!m) {
        out.missing += n;
        continue;
      }
      const syms = m.mana != null ? manaSymbols(m.mana) : [];
      const mv = typeof m.mv === 'number' ? m.mv : manaValue(syms);
      const type = String(m.type || '');
      const isLand = /\bLand\b/i.test(type);
      const g = deckGroup(m);
      out.types[g] = (out.types[g] || 0) + n;
      if (m.rarity && out.rarity[m.rarity] != null) out.rarity[m.rarity] += n;
      for (let i = 0; i < n; i++) mvsAll.push(mv);
      if (isLand) out.lands += n;
      else {
        const b = out.curve[Math.min(7, Math.floor(mv))];
        if (PERMANENT.test(type)) b.permanents += n;
        else b.spells += n;
        for (let i = 0; i < n; i++) mvs.push(mv);
      }
      for (const s of syms) {
        const cs = symbolColors(s);
        if (!cs.length && (s === 'c')) out.pips.C += n;
        for (const k of cs) out.pips[k] += n;
      }
      const colors = (m.colors && m.colors.length ? m.colors : COLORS.filter((k) => syms.some((s) => symbolColors(s).includes(k))));
      if (!isLand) {
        if (!colors.length) out.cardsByColor.C += n;
        for (const k of colors) out.cardsByColor[k] += n;
        out.colorGroups[colors.length > 1 ? 'M' : colors[0] || 'C'] += n;
      }
    }
    out.unique = seen.size;
    const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
    const median = (a) => {
      if (!a.length) return 0;
      const s = a.slice().sort((x, y) => x - y);
      const i = s.length >> 1;
      return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
    };
    out.avgMv = avg(mvs);
    out.avgMvWithLands = avg(mvsAll);
    out.medianMv = median(mvs);
    out.totalMv = mvs.reduce((x, y) => x + y, 0);
    out.colors = COLORS.filter((k) => out.pips[k] > 0 || out.cardsByColor[k] > 0);
    return out;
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

  return { cardMeta, manaSymbols, symbolColors, manaValue, deckStats, deckGroup, boardOf, BOARDS, BOARD_NAMES, DECK_GROUPS, colorGroup, mainType, freeName, autoSaveTarget, sortRows, filterRows, searchAll, stats, inSet, addExport, fmtBytes, ago, renameCard, withSet, fromTemplate, isCardObject, COLOR_NAMES, RARITY_NAMES, TYPES };
});

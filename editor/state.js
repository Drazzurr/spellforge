/**
 * The editor's card store (see editor/CONTRACTS.md).
 *
 * One card object (plain JSON, the saved-card format), change events, redraw requests, undo
 * history and the editor's settings. Spellforge's UI modules still change `window.card` (which is
 * `store.card`) directly and then ask for a redraw through the legacy globals in compat.js; those
 * calls end in store.touch(), so every change, whoever makes it, reaches the same listeners.
 *
 *   store.update(fn, { frames, text, art, all, history = true, source = 'edit' })
 *   store.replace(card, { history = true, source = 'load' })
 *   store.on('change', ({ parts, source }) => {})   store.on('rendered', () => {})
 *   store.undo() / store.redo()                       store.settings.<name> (persisted)
 *
 * Undo keeps serialised snapshots (not diffs), because the UI modules mutate the card in place.
 * Big strings (uploaded art is a multi-MB data: URL) are shared through one table, so 60 steps
 * cost kilobytes, not hundreds of megabytes.
 */

export const MAX_UNDO = 60;
const BIG = 4096;
const CHECKPOINT_MS = 700;

/** Settings and their defaults. Persisted as one JSON value under `<prefix>settings`. */
export const SETTING_DEFAULTS = Object.freeze({
  autoFrame: 'false', // auto-frame style for cards that carry none of their own (card.sfAutoFrame wins)
  alwaysNyx: true, // "Use Nyx frame for all Enchantments"
  autoFit: true, // fit new art to the art window
  autoLoadFrameVersion: true,
  preserveArtPosition: false,
  enableCollectorInfo: true,
  enableImportCollectorInfo: false, // import the collector line from Scryfall
  enableNewCollectorStyle: false,
  hideReminderText: false,
  italicizeReminderText: false,
  showGuidelines: false,
  highlightTransparencies: false,
  lockSetSymbolCode: '', // the locked set code ('' = not locked)
  lockSetSymbolURL: '', // the locked set symbol picture ('' = not locked)
  setSymbolSource: 'cardconjurer',
  defaultCollector: null,
});

/**
 * Every localStorage key the new editor writes starts with this (the migration contract: the old
 * app's keys are only read, and the migration's old-settings read skips `sfn:` keys).
 */
export const STORAGE_PREFIX = 'sfn:';
/** Reserved for the migration; the editor never writes it. */
export const RESERVED_KEYS = Object.freeze(['sfn:migrate-hold']);
/** The test build's first settings key (before the contract fixed the prefix); read once, never written. */
const OLD_TEST_SETTINGS_KEY = 'sfn-settings';

/** A settings prefix that keeps every key under `sfn:` ('sfn:' itself, or 'sfn:<something>'). */
export function safePrefix(p) {
  const s = typeof p === 'string' ? p : '';
  return s.startsWith(STORAGE_PREFIX) ? s : STORAGE_PREFIX;
}

/** True when the editor may write this localStorage key. */
export function writableKey(key) {
  const k = String(key);
  return k.startsWith(STORAGE_PREFIX) && !RESERVED_KEYS.includes(k);
}

// Card Conjurer's own localStorage names, read once (never written) so people keep their choices
// the first time they open the new editor.
const LEGACY_SETTING_NAMES = {
  autoFrame: 'autoFrame',
  autoFit: 'autoFit',
  autoLoadFrameVersion: 'autoLoadFrameVersion',
  preserveArtPosition: 'preserveArtPosition',
  enableCollectorInfo: 'enableCollectorInfo',
  enableImportCollectorInfo: 'enableImportCollectorInfo',
  enableNewCollectorStyle: 'enableNewCollectorStyle',
  lockSetSymbolCode: 'lockSetSymbolCode',
  lockSetSymbolURL: 'lockSetSymbolURL',
  setSymbolSource: 'set-symbol-source',
  defaultCollector: 'defaultCollector',
};

/** A card with nothing on it (the editor's starting point before anything is opened). */
export function blankCard() {
  return {
    width: 2010,
    height: 2814,
    marginX: 0,
    marginY: 0,
    frames: [],
    artSource: '/img/blank.png',
    artX: 0,
    artY: 0,
    artZoom: 1,
    artRotate: '0',
    setSymbolSource: '/img/blank.png',
    setSymbolX: 0,
    setSymbolY: 0,
    setSymbolZoom: 1,
    watermarkSource: '/img/blank.png',
    watermarkX: 0,
    watermarkY: 0,
    watermarkZoom: 1,
    watermarkLeft: 'none',
    watermarkRight: 'none',
    watermarkOpacity: 0.4,
    version: '',
    manaSymbols: [],
    text: {},
  };
}

/**
 * Copies a card's objects and arrays but shares its strings (a multi-MB data: URL is not copied).
 * Used so a render in progress never sees the card change half-way.
 */
export function cloneCard(value) {
  if (Array.isArray(value)) return value.map(cloneCard);
  if (value && typeof value === 'object') {
    // decoded images (old Card Conjurer data) are never part of a card
    if (typeof value.getContext === 'function' || (typeof value.naturalWidth === 'number' && typeof value.src === 'string')) return undefined;
    const out = {};
    for (const k of Object.keys(value)) {
      const v = value[k];
      if (k === 'image' && v && typeof v === 'object') continue;
      out[k] = cloneCard(v);
    }
    return out;
  }
  return value;
}

/** Shared big-string table for packed snapshots. */
export function createPacker() {
  const bigToToken = new Map();
  const tokenToBig = new Map();
  let seq = 0;
  return {
    pack(card) {
      return JSON.stringify(card, (k, v) => {
        if (k === 'image' && v && typeof v === 'object') return undefined;
        if (typeof v === 'string' && v.length > BIG) {
          let t = bigToToken.get(v);
          if (!t) {
            t = `\u0000sf${++seq}`;
            bigToToken.set(v, t);
            tokenToBig.set(t, v);
          }
          return t;
        }
        return v;
      });
    },
    unpack(packed) {
      return JSON.parse(packed, (k, v) => (typeof v === 'string' && v.charCodeAt(0) === 0 && tokenToBig.has(v) ? tokenToBig.get(v) : v));
    },
    /** Forgets big strings none of `live` (packed snapshots) refers to. */
    prune(live) {
      const used = new Set();
      for (const s of live) if (s) for (const m of s.matchAll(/\\u0000sf\d+/g)) used.add('\u0000' + m[0].slice(6));
      for (const [t, v] of tokenToBig) {
        if (!used.has(t)) {
          tokenToBig.delete(t);
          bigToToken.delete(v);
        }
      }
    },
    get size() {
      return tokenToBig.size;
    },
  };
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function readJSON(storage, key) {
  try {
    const v = storage && storage.getItem(key);
    return v ? JSON.parse(v) : null;
  } catch {
    return null;
  }
}

function legacySettings(storage) {
  const out = {};
  if (!storage) return out;
  for (const [name, legacy] of Object.entries(LEGACY_SETTING_NAMES)) {
    let v = null;
    try {
      v = storage.getItem(legacy);
    } catch {}
    if (v == null) continue;
    const d = SETTING_DEFAULTS[name];
    if (typeof d === 'boolean') {
      if (v === 'true' || v === 'false') out[name] = v === 'true';
    } else if (name === 'defaultCollector') {
      try {
        out[name] = JSON.parse(v);
      } catch {}
    } else out[name] = v;
  }
  return out;
}

/** Only the known settings, with a value of the default's type. */
function pickSettings(src) {
  const out = {};
  for (const [k, d] of Object.entries(SETTING_DEFAULTS)) {
    if (!(k in src)) continue;
    const v = src[k];
    if (d === null || typeof v === typeof d) out[k] = v;
  }
  return out;
}

/**
 * @param {object} [o]
 * @param {object} [o.card]            starting card (default: blankCard())
 * @param {string} [o.settingsPrefix]  default 'sfn:'; anything not starting with 'sfn:' is replaced by 'sfn:'
 * @param {Storage} [o.storage]        where settings live (default: localStorage)
 * @param {(fn:Function, ms:number)=>any} [o.setTimeout]
 * @param {Document} [o.document]      for the 'spellforge:edited' event
 */
export function createStore(o = {}) {
  const storage = o.storage !== undefined ? o.storage : globalThis.localStorage;
  const prefix = safePrefix(o.settingsPrefix);
  const setT = o.setTimeout || ((fn, ms) => setTimeout(fn, ms));
  const clearT = o.clearTimeout || ((id) => clearTimeout(id));
  const doc = o.document !== undefined ? o.document : globalThis.document;
  const listeners = new Map();
  const packer = createPacker();

  let card = isObj(o.card) ? o.card : blankCard();
  let selectedKey = null;

  // ------------------------------------------------------------------ events
  function on(type, fn) {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
    return () => off(type, fn);
  }
  function off(type, fn) {
    listeners.get(type)?.delete(fn);
  }
  function emit(type, info) {
    const set = listeners.get(type);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(info);
      } catch (e) {
        console.error(`[spellforge editor] ${type} listener failed`, e);
      }
    }
  }

  // ------------------------------------------------------------------ settings
  const settingsKey = `${prefix}settings`;
  const write = (key, value) => {
    if (!storage || !writableKey(key)) return;
    try {
      storage.setItem(key, value);
    } catch {}
  };
  let stored = readJSON(storage, settingsKey);
  if (!isObj(stored)) {
    // First start: the test build's earlier key, else Card Conjurer's own names (both only read).
    const early = readJSON(storage, OLD_TEST_SETTINGS_KEY);
    stored = isObj(early) ? pickSettings(early) : legacySettings(storage);
    write(settingsKey, JSON.stringify(stored));
  }
  const values = { ...SETTING_DEFAULTS, ...stored };
  const saveSettings = () => {
    const changed = {};
    for (const k of Object.keys(values)) if (values[k] !== SETTING_DEFAULTS[k]) changed[k] = values[k];
    write(settingsKey, JSON.stringify(changed));
  };
  const settings = new Proxy(values, {
    set(target, key, value) {
      if (target[key] === value) return true;
      target[key] = value;
      saveSettings();
      emit('settings', { key, value });
      return true;
    },
    deleteProperty(target, key) {
      if (key in SETTING_DEFAULTS) target[key] = SETTING_DEFAULTS[key];
      else delete target[key];
      saveSettings();
      emit('settings', { key, value: target[key] });
      return true;
    },
  });

  // ------------------------------------------------------------------ selection
  const textKeys = () => (isObj(card.text) ? Object.keys(card.text) : []);
  function validKey(k) {
    const keys = textKeys();
    return k != null && keys.includes(k) ? k : keys[0] ?? null;
  }

  // ------------------------------------------------------------------ history
  let base = null; // packed card as of the last checkpoint
  const undoStack = [];
  const redoStack = [];
  let checkpointTimer = null;
  let checkpoints = 0;
  const ownHistory = () => !(typeof store.historyDelegate === 'function' && store.historyDelegate());

  function checkpoint() {
    if (checkpointTimer != null) {
      clearT(checkpointTimer);
      checkpointTimer = null;
    }
    if (!ownHistory()) return false;
    let packed;
    try {
      packed = packer.pack(card);
    } catch {
      return false;
    }
    if (packed === base) return false;
    if (base != null) {
      undoStack.push(base);
      if (undoStack.length > MAX_UNDO) undoStack.shift();
      redoStack.length = 0;
      if (++checkpoints % 20 === 0) packer.prune([...undoStack, ...redoStack, packed]);
    }
    base = packed;
    emit('history', { canUndo: undoStack.length > 0, canRedo: false });
    return true;
  }
  function scheduleCheckpoint() {
    if (!ownHistory()) return;
    if (checkpointTimer != null) clearT(checkpointTimer);
    checkpointTimer = setT(() => {
      checkpointTimer = null;
      checkpoint();
    }, CHECKPOINT_MS);
  }
  /** Makes the current card the history's starting point (nothing to undo into from here). */
  function resetHistory({ clear = false } = {}) {
    if (checkpointTimer != null) clearT(checkpointTimer);
    checkpointTimer = null;
    try {
      base = packer.pack(card);
    } catch {
      base = null;
    }
    if (clear) {
      undoStack.length = 0;
      redoStack.length = 0;
    }
  }
  function restore(packed, source) {
    replace(packer.unpack(packed), { history: false, source });
    base = packed;
    emit('history', { canUndo: undoStack.length > 0, canRedo: redoStack.length > 0 });
  }
  function undo() {
    if (!ownHistory()) return store.historyDelegate().undo();
    checkpoint();
    if (!undoStack.length) return false;
    redoStack.push(base);
    restore(undoStack.pop(), 'undo');
    return true;
  }
  function redo() {
    if (!ownHistory()) return store.historyDelegate().redo();
    checkpoint();
    if (!redoStack.length) return false;
    undoStack.push(base);
    restore(redoStack.pop(), 'redo');
    return true;
  }

  // An event other Spellforge code (bridge.js undo snapshots and auto-save) listens for.
  let editedQueued = false;
  function announceEdit() {
    if (editedQueued || !doc || typeof doc.dispatchEvent !== 'function' || typeof CustomEvent === 'undefined') return;
    editedQueued = true;
    queueMicrotask(() => {
      editedQueued = false;
      doc.dispatchEvent(new CustomEvent('spellforge:edited'));
    });
  }

  // ------------------------------------------------------------------ changes
  // Parts name what changed: frames / text / art / all, and any other names a tab uses for
  // its own fields (setSymbol, watermark, bottomInfo, corners, guidelines). The preview is
  // always drawn whole (the engine reuses what did not change), so every update redraws.
  const OPTION_KEYS = new Set(['history', 'source', 'detail']);
  function normParts(o2 = {}) {
    const all = !!o2.all;
    const out = {};
    for (const [k, v] of Object.entries(o2)) if (v === true && !OPTION_KEYS.has(k)) out[k] = true;
    return Object.assign(out, { frames: all || !!o2.frames, text: all || !!o2.text, art: all || !!o2.art, all });
  }
  function afterChange(parts, source, history, extra) {
    emit('change', { parts, source, ...extra });
    if (typeof store.requestRender === 'function') store.requestRender({ parts, source, restart: parts.all && (source === 'load' || source === 'undo' || source === 'redo') });
    if (history) {
      scheduleCheckpoint();
      announceEdit();
    }
  }

  function update(fn, o2 = {}) {
    if (typeof fn === 'function') {
      const out = fn(card);
      if (isObj(out) && out !== card && typeof out.then !== 'function') {
        card = out;
        selectedKey = validKey(selectedKey);
      }
    }
    afterChange(normParts(o2), o2.source || 'edit', o2.history !== false, o2.detail ? { detail: o2.detail } : undefined);
    return card;
  }

  function replace(next, o2 = {}) {
    card = isObj(next) ? next : blankCard();
    if (!isObj(card.text)) card.text = {};
    if (!Array.isArray(card.frames)) card.frames = [];
    selectedKey = validKey(selectedKey);
    const source = o2.source || 'load';
    afterChange({ frames: true, text: true, art: true, all: true }, source, false);
    if (o2.history !== false) {
      checkpoint();
      announceEdit();
    }
    return card;
  }

  /** A redraw with no change to the card (a display option such as guidelines changed). */
  function redraw(parts = { all: true }) {
    afterChange(normParts(parts), 'redraw', false);
  }

  /** A change somebody already made to store.card (legacy globals): tell listeners and redraw. */
  function touch(parts = { all: true }, source = 'legacy', history = true) {
    afterChange(normParts(parts), source, history);
  }

  // ------------------------------------------------------------------ busy / idle
  const pending = new Set();
  function track(p) {
    if (!p || typeof p.then !== 'function') return p;
    pending.add(p);
    const done = () => pending.delete(p);
    p.then(done, done);
    return p;
  }
  /** Resolves when nothing tracked is running and the preview has drawn the latest card. */
  async function idle({ timeoutMs = 20000 } = {}) {
    const start = Date.now();
    for (;;) {
      if (pending.size) await Promise.allSettled([...pending]);
      if (typeof store.renderIdle === 'function') await store.renderIdle();
      if (!pending.size && !(typeof store.renderBusy === 'function' && store.renderBusy())) return true;
      if (Date.now() - start > timeoutMs) return false;
    }
  }

  // ------------------------------------------------------------------ catalog promise
  let resolveCatalog;
  let rejectCatalog;
  const catalogPromise = new Promise((res, rej) => {
    resolveCatalog = res;
    rejectCatalog = rej;
  });
  catalogPromise.catch(() => {});

  const store = {
    get card() {
      return card;
    },
    set card(c) {
      replace(c, { history: false });
    },
    update,
    replace,
    touch,
    redraw,
    on,
    off,
    emit,
    engine: o.engine || null,
    catalog: catalogPromise,
    /** main.js: hand over the catalog (a promise or a value). */
    setCatalog(p) {
      Promise.resolve(p).then(resolveCatalog, rejectCatalog);
      return catalogPromise;
    },
    assets: {
      url: (p) => (store.engine && store.engine.assets ? store.engine.assets.url(p) : p),
    },
    get selectedText() {
      return (selectedKey = validKey(selectedKey));
    },
    set selectedText(k) {
      const next = validKey(k);
      if (next === selectedKey) return;
      selectedKey = next;
      emit('select-text', { key: next });
    },
    /** Opens the frame image editor for layer `index` (the frame tab and popups listen). */
    selectFrameLayer(index) {
      store.selectedFrameLayer = index;
      if (typeof store.hooks.selectFrameLayer === 'function') store.hooks.selectFrameLayer(index);
      emit('select-frame-layer', { index });
    },
    selectedFrameLayer: null,
    settings,
    /** Text last seen per box key this session (carried across frame versions, as the old editor did). */
    savedText: {},
    /** Optional functions the other editor modules register (selectFrameLayer, textboxEditor, ...). */
    hooks: {},
    // history
    undo,
    redo,
    checkpoint,
    resetHistory,
    get canUndo() {
      return ownHistory() ? undoStack.length > 0 || (base != null && safePack() !== base) : true;
    },
    get canRedo() {
      return ownHistory() ? redoStack.length > 0 : true;
    },
    /** () => ({ undo, redo }) | null: when set and non-null, history belongs to someone else (bridge.js). */
    historyDelegate: null,
    pack: (c) => packer.pack(c === undefined ? card : c),
    unpack: (s) => packer.unpack(s),
    // rendering (render-loop.js fills these in)
    requestRender: null,
    renderIdle: null,
    renderBusy: null,
    // work in progress (uploads, imports)
    track,
    idle,
    get busy() {
      return pending.size > 0;
    },
  };
  function safePack() {
    try {
      return packer.pack(card);
    } catch {
      return null;
    }
  }
  selectedKey = validKey(null);
  resetHistory();
  return store;
}

const g = globalThis;
const cfg = (g.__SF_EDITOR__ && typeof g.__SF_EDITOR__ === 'object' && g.__SF_EDITOR__) || {};
/** The editor's one store. */
export const store = createStore({ settingsPrefix: cfg.settingsPrefix });

/**
 * The legacy global API (window.card, drawCard, loadCard, importCard, uploadArt, ...) that
 * Spellforge's UI modules (src/ui/*.js) and bridge.js call, implemented on the editor's store and
 * the Spellforge engine. Same names and meanings as the page those modules were written for, so
 * they keep working with few or no edits; the implementation here is the editor's own.
 *
 * Pure helpers (card names, saved-card files, text tags, ...) are exported for tests.
 */
import {
  applyFrameVersionDetailed,
  autoFrameCard,
  frameStyleConfig,
  fitArt,
  fitSetSymbol,
  fitWatermark,
  scryfallFaces,
  firstImportIndex,
  scryfallCardFromText,
  cardFromScryfallDetailed,
  lowerDefaultPT,
  settleLayoutData,
  curlyQuotes,
} from '../engine/catalog/index.js';
import { isBlankPath, normalizePath } from '../engine/assets.js';
import { ENGINE_NAME, ENGINE_VERSION } from '../engine/index.js';
import { STORAGE_PREFIX } from './state.js';

/** Standalone library (no Spellforge host): cards under sfn:card:<name>, the list under sfn:cardKeys. */
export const LIBRARY_PREFIX = `${STORAGE_PREFIX}card:`;
export const LIBRARY_KEYS = `${STORAGE_PREFIX}cardKeys`;

// ============================================================================ pure helpers

/** File name / library key of a card: its title (and nickname), codes removed. */
export function cardName(card) {
  const t = card && card.text;
  if (!t || !t.title) return 'unnamed';
  let name = t.title.text || 'unnamed';
  if (t.nickname) name += ` (${t.nickname.text})`;
  return String(name).replace(/\{[^}]+\}/g, '');
}

/**
 * Wraps the selection in {tag}...{/tag}, or takes the tags off when the selection (or the text
 * right around it) already has them. Returns { value, start, end } (the new selection).
 */
export function toggleTag(value, start, end, tag) {
  const open = `{${tag}}`;
  const close = `{/${tag}}`;
  let before = value.slice(0, start);
  let sel = value.slice(start, end);
  let after = value.slice(end);
  if (before.endsWith(open) && after.startsWith(close)) {
    before = before.slice(0, -open.length);
    after = after.slice(close.length);
  } else if (sel.startsWith(open) && sel.endsWith(close) && sel.length >= open.length + close.length) {
    sel = sel.slice(open.length, sel.length - close.length);
  } else {
    sel = open + sel + close;
  }
  return { value: before + sel + after, start: before.length, end: before.length + sel.length };
}

/** Text boxes the Text tab's "Add a textbox" buttons add. */
export const ADDED_TEXTBOXES = {
  Nickname: { key: 'nickname', box: { name: 'Nickname', text: '', x: 0.14, y: 0.1129, width: 0.72, height: 0.0243, oneLine: true, font: 'mplantini', size: 0.0229, color: 'white', shadowX: 0.0014, shadowY: 0.001, align: 'center' } },
  'Power/Toughness': { key: 'pt', box: { name: 'Power/Toughness', text: '', x: 0.7928, y: 0.902, width: 0.1367, height: 0.0372, size: 0.0372, font: 'belerenbsc', oneLine: true, align: 'center' } },
  DateStamp: { key: 'dateStamp', box: { name: 'Date Stamp', text: '', x: 0.11, y: 0.5072, width: 0.78, height: 0.0286, size: 0.0286, font: 'belerenb', oneLine: true, align: 'right', color: '#ffd35b', shadowX: -0.0007, shadowY: -0.001 } },
};

/**
 * Adds one of ADDED_TEXTBOXES to a card (in place). A nickname takes the title's place: the
 * name moves to the small box above and the nickname is printed in the title bar.
 * Returns the key of the box to select, or null when the card already has it.
 */
export function addTextboxTo(card, type) {
  const spec = ADDED_TEXTBOXES[type === 'Date Stamp' ? 'DateStamp' : type];
  if (!spec || !card) return null;
  const T = card.text || (card.text = {});
  if (T[spec.key]) return null;
  if (spec.key === 'nickname') {
    if (!T.title) return null;
    const small = { ...spec.box, text: T.title.text };
    const big = T.title;
    small.name = 'Title';
    big.name = 'Nickname';
    T.title = small;
    T.nickname = big;
    return 'nickname';
  }
  T[spec.key] = { ...spec.box };
  if (spec.key === 'pt') lowerDefaultPT({ text: { pt: T.pt } });
  return spec.key;
}

/**
 * Entries of a saved-cards file: Card Conjurer's `[{ key, data }]`, a .sfcard envelope
 * ({ format: 'spellforge-card', card }), or a bare card. Returns [{ key, data }] (data = card object).
 */
export function cardFileEntries(input) {
  let v = input;
  if (typeof v === 'string') v = JSON.parse(v);
  const isCard = (c) => !!c && typeof c === 'object' && !Array.isArray(c) && (Array.isArray(c.frames) || typeof c.text === 'object');
  const parse = (d) => {
    if (typeof d === 'string') {
      try {
        return JSON.parse(d);
      } catch {
        return null;
      }
    }
    return d;
  };
  if (Array.isArray(v)) {
    const out = [];
    for (const e of v) {
      if (!e || typeof e !== 'object') continue;
      if ('data' in e) {
        const data = parse(e.data);
        if (isCard(data)) out.push({ key: String(e.key || cardName(data)).trim() || cardName(data), data });
      } else if (isCard(e)) out.push({ key: cardName(e), data: e });
    }
    return out;
  }
  if (v && typeof v === 'object' && v.format === 'spellforge-card' && isCard(v.card)) return [{ key: v.card.sfKey || cardName(v.card), data: v.card }];
  if (isCard(v)) return [{ key: v.sfKey || cardName(v), data: v }];
  return [];
}

/** "Name (1)", "Name (2)", ... the first that isn't taken. */
export function numberedKey(key, taken) {
  const has = typeof taken === 'function' ? taken : (k) => taken.includes(k);
  if (!has(key)) return key;
  for (let i = 1; ; i++) if (!has(`${key} (${i})`)) return `${key} (${i})`;
}

/** Label of an import-list entry in the "Select a specific card to import" menu. */
export function importOptionLabel(entry, allPrints) {
  let name = entry.printed_name || entry.name || '';
  if (entry.flavor_name) name += ` (${entry.flavor_name})`;
  else if (entry.printed_name) name += ` (${entry.name})`;
  return allPrints ? `${name} (${String(entry.set || '').toUpperCase()} #${entry.collector_number})` : `${name} (${entry.type_line})`;
}

/** Scryfall search address for a card name, as the editor's importer searches. */
export function scryfallSearchURL(name, lang = 'en', unique = '') {
  const u = unique ? `&unique=${unique}` : '';
  return `https://api.scryfall.com/cards/search?order=released&include_extras=true${u}&q=name%3D${encodeURIComponent(String(name).replace(/ /g, '_'))}%20lang%3D${encodeURIComponent(lang)}`;
}

/** Collector number as printed: new style pads to 4 digits; old style "007/250" when it fits the set's size. */
export function printedCollectorNumber(number, printedSize, newStyle) {
  let n = String(number || '');
  if (newStyle) return n.padStart(4, '0');
  if (!printedSize) return n;
  n = n.padStart(3, '0');
  const size = String(printedSize).padStart(3, '0');
  return parseInt(n, 10) <= parseInt(size, 10) ? `${n}/${size}` : n;
}

// The old editor kept built-in pictures as the full address it loaded them from
// (cc://app/img/..., https://<host>/img/...). Cards are saved with those written as /img/...
const ABS_URL = /^(?:https?|cc):\/\//i;
/** JSON.stringify replacer for saving: no decoded images, built-in pictures as /img/... paths. */
export function saveReplacer(k, v) {
  if (k === 'image' && v && typeof v === 'object') return undefined;
  if (typeof v === 'string' && v.length < 4096 && ABS_URL.test(v) && /\/(img|fonts|sfx)\//.test(v)) {
    const p = normalizePath(v);
    if (p.startsWith('/')) return p;
  }
  return v;
}
export const serializeCard = (card) => JSON.stringify(card, saveReplacer);

/**
 * What opening a saved card does to it, besides showing it:
 *  - a card last saved by the old editor with a watermark picture and no left colour is shown
 *    (and from now on kept) in White, as the old editor did each time it opened such a card;
 *  - planeswalker / saga / class layouts settle, as their layout script did on opening;
 *  - the card records the engine that now edits it (sfEngine).
 */
export function prepareOpenedCard(card) {
  if (!card || typeof card !== 'object') return card;
  if (!card.text || typeof card.text !== 'object') card.text = {};
  if (!Array.isArray(card.frames)) card.frames = [];
  if (!card.sfEngine && card.watermarkLeft === 'none' && typeof card.watermarkSource === 'string' && !isBlankPath(card.watermarkSource)) {
    card.watermarkLeft = '#b79d58';
  }
  // The old app lowered the default P/T box of every card it opened that lacked the mark.
  lowerDefaultPT(card);
  try {
    settleLayoutData(card);
  } catch (e) {
    console.warn('[spellforge editor] layout data', e);
  }
  card.sfEngine = { name: ENGINE_NAME, version: ENGINE_VERSION };
  return card;
}

/** Art over this many characters (as a data: URL), or any blob: address, is stored compactly. */
export const ART_KEEP_CHARS = 1_500_000;
export const ART_MAX_SIDE = 3000;
export const needsCompacting = (src) =>
  typeof src === 'string' && (src.startsWith('blob:') || (src.startsWith('data:image/') && !src.startsWith('data:image/svg') && src.length > ART_KEEP_CHARS));

// ============================================================================ browser part

/**
 * Installs the legacy globals on `win`.
 * @param {object} ctx
 * @param {object} ctx.store
 * @param {object} ctx.engine
 * @param {HTMLCanvasElement} ctx.cardCanvas
 * @param {HTMLCanvasElement} ctx.previewCanvas
 * @param {object} [ctx.renderer]  createPreviewRenderer() result (artGesture)
 * @param {object} [ctx.tabs]      { text, art, import } APIs of the tabs
 */
export function installCompat(ctx, win = window) {
  const { store, engine } = ctx;
  const doc = win.document;
  const $ = (sel) => doc.querySelector(sel);
  const settings = store.settings;
  const tabs = ctx.tabs || {};
  const M = ctx.modules || {};
  const params = new URLSearchParams(win.location.search);
  const ls = () => win.localStorage;

  // ------------------------------------------------------------------ small helpers
  function notify(message, seconds = 5) {
    const text = String(message ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
    const sf = win.spellforge;
    if (sf && typeof sf.toast === 'function') return sf.toast(text);
    let box = $('.notification-container');
    if (!box) {
      box = doc.createElement('div');
      box.className = 'notification-container';
      doc.body.appendChild(box);
    }
    const n = doc.createElement('div');
    n.className = 'notification sf-toast';
    n.textContent = text;
    box.appendChild(n);
    setTimeout(() => n.remove(), Math.max(1, Number(seconds) || 5) * 1000);
  }
  const setField = (sel, v) => {
    const el = $(sel);
    if (el && doc.activeElement !== el) el.value = v == null ? '' : String(v);
  };
  const fieldNum = (sel, d = 0) => {
    const v = parseFloat($(sel)?.value);
    return Number.isFinite(v) ? v : d;
  };
  const checked = (sel) => !!$(sel)?.checked;
  const imageSize = async (src) => {
    if (!src || isBlankPath(src)) return null;
    const img = await engine.assets.image(src);
    if (!img) return null;
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    return width > 0 && height > 0 ? { width, height } : null;
  };
  const track = (p) => store.track(Promise.resolve(p).catch((e) => console.error('[spellforge editor]', e)));

  // ------------------------------------------------------------------ the card and its canvases
  Object.defineProperty(win, 'card', {
    configurable: true,
    get: () => store.card,
    set: (c) => {
      store.card = c;
    },
  });
  Object.defineProperty(win, 'selectedTextIndex', {
    configurable: true,
    get: () => Math.max(0, Object.keys(store.card.text || {}).indexOf(store.selectedText)),
    set: (i) => {
      const k = Object.keys(store.card.text || {})[Number(i) || 0];
      store.selectedText = k;
    },
  });
  win.cardCanvas = ctx.cardCanvas;
  win.cardContext = ctx.cardCanvas.getContext('2d');
  win.previewCanvas = ctx.previewCanvas;
  win.previewContext = ctx.previewCanvas.getContext('2d');
  win.params = params;
  for (const [name, src] of [
    ['blank', '/img/blank.png'],
    ['black', '/img/black.png'],
    ['middle', '/img/frames/maskMiddleThird.png'],
    ['right', '/img/frames/maskRightHalf.png'],
    ['corner', '/img/frames/cornerCutout.png'],
  ]) {
    if (!(name in win)) win[name] = { src, width: 1, height: 1, complete: true };
  }

  // window.art: the current art picture as the old page offered it (an image whose width tells
  // whether art is loaded, with load/error events). Backed by the engine's decoded image.
  class ArtHandle extends EventTarget {
    constructor() {
      super();
      this.img = null;
      this.for = null;
      this.failed = false;
    }
    get src() {
      return store.card.artSource || '';
    }
    set src(v) {
      win.uploadArt(v);
    }
    sync() {
      const src = store.card.artSource || '';
      if (src === this.for) return;
      this.for = src;
      this.img = null;
      this.failed = false;
      if (!src || isBlankPath(src)) {
        queueMicrotask(() => this.dispatchEvent(new Event('load')));
        return;
      }
      engine.assets.image(src).then((img) => {
        if (this.for !== src) return;
        this.img = img;
        this.failed = !img;
        this.dispatchEvent(new Event(img ? 'load' : 'error'));
      });
    }
    get complete() {
      this.sync();
      return this.failed || !!this.img || isBlankPath(this.src);
    }
    get width() {
      this.sync();
      return this.img ? this.img.naturalWidth || this.img.width : 0;
    }
    get height() {
      this.sync();
      return this.img ? this.img.naturalHeight || this.img.height : 0;
    }
    get naturalWidth() {
      return this.width;
    }
    get naturalHeight() {
      return this.height;
    }
  }
  const art = new ArtHandle();
  win.art = art;
  store.on('change', () => art.sync());

  // ------------------------------------------------------------------ drawing
  win.drawCard = () => store.touch({ all: true });
  win.drawFrames = () => store.touch({ frames: true });
  win.drawText = async () => store.touch({ text: true });
  win.drawTextBuffer = () => store.touch({ text: true });
  win.drawNewGuidelines = () => store.touch({ all: true }, 'legacy', false);
  win.fixUri = (p) => (typeof p === 'string' ? normalizePath(p) || p : p);
  win.notify = notify;
  win.toggleCollapse = (e) => {
    const h = e && (e.currentTarget || e.target);
    if (!h) return;
    h.classList.toggle('collapsed');
  };

  // ------------------------------------------------------------------ names and the library
  win.getCardName = () => cardName(store.card);
  const host = () => win.spellforgeHost;
  // Where saved cards live:
  // - inside Spellforge's apps, the host's library. Its storage shim (bridge-early.js) sends card
  //   keys of window.localStorage there, and bridge.js serves its own entries through it, so with
  //   the shim cards are read and written through window.localStorage, as Card Conjurer did; a host
  //   without the shim gets the host's library calls directly.
  // - on its own, localStorage under `sfn:card:<name>`, with the list under `sfn:cardKeys`: the
  //   new editor never writes a localStorage key outside `sfn:` (the migration relies on it).
  const hostLibrary = () => {
    const h = host();
    return h && ['libraryKeys', 'libraryGet', 'librarySet', 'libraryRemove'].every((f) => typeof h[f] === 'function') ? h : null;
  };
  const realStorage = () => typeof win.Storage === 'function' && ls() instanceof win.Storage;
  const libraryMode = () => (host() ? (hostLibrary() && realStorage() ? 'host' : 'shim') : 'local');
  const libraryKeys = () => {
    try {
      const mode = libraryMode();
      if (mode === 'host') return hostLibrary().libraryKeys() || [];
      return JSON.parse(ls().getItem(mode === 'local' ? LIBRARY_KEYS : 'cardKeys')) || [];
    } catch {
      return [];
    }
  };
  const libraryHas = (k) => libraryKeys().includes(k);
  /** A saved card's JSON, or null. */
  function libraryGet(key) {
    const mode = libraryMode();
    if (mode === 'host') return hostLibrary().libraryGet(key);
    return ls().getItem(mode === 'local' ? LIBRARY_PREFIX + key : key);
  }
  /** Stores a card (JSON) under key. */
  function libraryPut(key, json) {
    const mode = libraryMode();
    if (mode === 'host') return void hostLibrary().librarySet(key, json);
    if (mode === 'shim') return void ls().setItem(key, json);
    ls().setItem(LIBRARY_PREFIX + key, json);
    const keys = libraryKeys();
    if (!keys.includes(key)) {
      keys.push(key);
      keys.sort();
      ls().setItem(LIBRARY_KEYS, JSON.stringify(keys));
    }
  }
  function libraryDelete(key) {
    const mode = libraryMode();
    if (mode === 'host') return void hostLibrary().libraryRemove(key);
    if (mode === 'shim') return void ls().removeItem(key);
    ls().removeItem(LIBRARY_PREFIX + key);
    ls().setItem(LIBRARY_KEYS, JSON.stringify(libraryKeys().filter((k) => k !== key)));
  }
  const libraryLoad = async (keys) => {
    const h = host();
    if (h && typeof h.libraryLoad === 'function') await h.libraryLoad(keys);
  };

  function loadAvailableCards(keys) {
    const sel = $('#load-card-options');
    if (!sel) return;
    const list = Array.isArray(keys) ? keys : libraryKeys();
    sel.textContent = '';
    const none = doc.createElement('option');
    none.textContent = 'None selected';
    none.disabled = true;
    none.selected = true;
    sel.appendChild(none);
    for (const k of list) {
      const o = doc.createElement('option');
      o.value = k;
      o.textContent = k;
      sel.appendChild(o);
    }
  }
  win.loadAvailableCards = loadAvailableCards;

  /**
   * Saves a card to the library. With no argument: the open card, under a name you are asked
   * for. With { key, data } (a saved-cards file entry): that card under that key. A name that is
   * taken is replaced only if you say so; otherwise "Name (1)", "Name (2)"...
   */
  function saveCard(fromFile) {
    // The open card: Spellforge's own Save (library entry, preview picture, name checks) when it is there.
    if (!fromFile && win.spellforge && typeof win.spellforge.command === 'function') return win.spellforge.command('save');
    let key = fromFile ? fromFile.key : cardName(store.card);
    if (!fromFile) {
      key = win.prompt('Enter the name you would like to save your card under:', key);
      if (!key) return null;
    }
    key = String(key).trim();
    if (!key) return null;
    if (libraryHas(key) && !win.confirm(`Would you like to overwrite your card previously saved as "${key}"?\n(Clicking "cancel" will add a number to the name)`)) {
      key = numberedKey(key, libraryHas);
    }
    const json = fromFile ? (typeof fromFile.data === 'string' ? fromFile.data : serializeCard(fromFile.data)) : serializeCard(store.card);
    try {
      libraryPut(key, json);
    } catch (e) {
      notify(`Your card could not be saved: ${e && e.message ? e.message : e}`, 8);
      return null;
    }
    loadAvailableCards();
    return key;
  }
  win.saveCard = saveCard;

  /** Shows a card object in the editor. */
  function openCardObject(obj, { history = true, source = 'load' } = {}) {
    const card = prepareOpenedCard(obj);
    store.replace(card, { history, source });
    return card;
  }
  function loadCard(key) {
    let obj = null;
    try {
      const json = libraryGet(key);
      obj = json ? JSON.parse(json) : null;
    } catch {}
    if (!obj || typeof obj !== 'object') {
      notify(`${key} failed to load.`, 5);
      return Promise.resolve(null);
    }
    openCardObject(obj);
    return Promise.resolve(store.card);
  }
  win.loadCard = loadCard;

  function deleteCard() {
    const key = $('#load-card-options')?.value;
    if (!key || !libraryHas(key)) return;
    libraryDelete(key);
    loadAvailableCards();
  }
  win.deleteCard = deleteCard;

  function deleteSavedCards() {
    const keys = libraryKeys();
    if (!keys.length) return notify('There are no saved cards to delete.', 3);
    const where = host() ? 'They go to Recently deleted, where you can bring them back.' : 'This cannot be undone.';
    if (!win.confirm(`Delete ALL ${keys.length} saved card${keys.length === 1 ? '' : 's'}? ${where}\n\nDownload them first if you want a copy.`)) return;
    for (const k of keys) libraryDelete(k);
    loadAvailableCards([]);
  }
  win.deleteSavedCards = deleteSavedCards;

  function downloadBlob(blob, name) {
    const a = doc.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    doc.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  async function downloadSavedCards() {
    const keys = libraryKeys();
    if (!keys.length) return notify('No saved cards found to download.', 3);
    await libraryLoad(keys);
    const all = [];
    for (const key of keys) {
      try {
        const data = JSON.parse(libraryGet(key));
        if (data) all.push({ key, data });
      } catch {}
    }
    downloadBlob(new Blob([JSON.stringify(all)], { type: 'text/plain' }), 'saved-cards.cardconjurer');
  }
  win.downloadSavedCards = downloadSavedCards;

  /** Imports every card of a saved-cards file (input event, File, or text). */
  async function uploadSavedCards(input) {
    const file = input && input.target && input.target.files ? input.target.files[0] : input;
    if (!file) return 0;
    let entries;
    try {
      const text = typeof file === 'string' ? file : await file.text();
      entries = cardFileEntries(text);
    } catch (e) {
      notify(`That file could not be read: ${e && e.message ? e.message : e}`, 6);
      return 0;
    } finally {
      if (input && input.target && 'value' in input.target) input.target.value = '';
    }
    if (!entries.length) {
      notify('No cards found in that file.', 4);
      return 0;
    }
    let n = 0;
    for (const e of entries) if (saveCard(e)) n++;
    notify(`Added ${n} card${n === 1 ? '' : 's'} to your library.`, 4);
    doc.dispatchEvent(new CustomEvent('spellforge:library-changed'));
    return n;
  }
  win.uploadSavedCards = uploadSavedCards;

  /** Every saved card as a PNG (both faces of a two-sided card), in one zip. */
  async function bulkDownloadZip() {
    const JSZip = win.JSZip;
    if (typeof JSZip === 'undefined') return notify('The zip maker is still loading. Wait a moment and try again.', 5);
    const keys = libraryKeys();
    if (!keys.length) return notify('No saved cards found to download.', 3);
    await libraryLoad(keys);
    const zip = new JSZip();
    const used = new Set();
    const fileName = (name) => {
      const base = String(name || 'unnamed').replace(/[\\/:*?"<>|]+/g, '').trim() || 'unnamed';
      let n = `${base}.png`;
      for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base} (${i}).png`;
      used.add(n.toLowerCase());
      return n;
    };
    const opts = ctx.renderOptions ? ctx.renderOptions() : {};
    let failed = 0;
    for (const [i, key] of keys.entries()) {
      notify(`Drawing card ${i + 1} of ${keys.length}: ${key}`, 2);
      try {
        const c = JSON.parse(libraryGet(key));
        const faces = c.sfDFC && c.sfDFC.other && c.sfFace ? [c, c.sfDFC.other] : [c];
        for (const face of faces) {
          const label = faces.length > 1 ? `${cardName(faces[0])} (${face === c ? c.sfFace.side || 'front' : face.sfFace?.side || 'back'})` : cardName(c) || key;
          const { png, warnings } = await engine.renderPNG(prepareOpenedCard(JSON.parse(serializeCard(face))), { options: opts.options, grayscaleArt: opts.grayscaleArt });
          if (warnings && warnings.length) console.warn(`[spellforge editor] "${label}":`, warnings.join('; '));
          zip.file(fileName(label), png);
        }
      } catch (e) {
        failed++;
        console.error(`[spellforge editor] could not draw "${key}"`, e);
      }
    }
    notify('Saving the zip…', 10);
    downloadBlob(await zip.generateAsync({ type: 'blob' }), 'Spellforge cards.zip');
    notify(`Saved ${keys.length - failed} card${keys.length - failed === 1 ? '' : 's'}${failed ? ` (${failed} could not be drawn)` : ''}.`, 5);
  }
  win.bulkDownloadZip = bulkDownloadZip;

  /** The card as a PNG (or JPEG) download, at full size. */
  async function downloadCard(alt = false, jpeg = false) {
    const sf = win.spellforge;
    if (sf && typeof sf.command === 'function') return sf.command(jpeg ? 'export-jpeg' : 'export-png');
    await store.idle();
    const blob = await new Promise((r) => ctx.cardCanvas.toBlob(r, jpeg ? 'image/jpeg' : 'image/png', jpeg ? 0.8 : undefined));
    if (blob) downloadBlob(blob, `${cardName(store.card)}.${jpeg ? 'jpeg' : 'png'}`);
  }
  win.downloadCard = downloadCard;

  // ------------------------------------------------------------------ text
  win.textEdited = () => tabs.text?.textEdited();
  win.fontSizedEdited = () => tabs.text?.fontSizeEdited();
  win.toggleTextTag = (tag) => tabs.text?.toggleTag(tag);
  win.textboxEditor = () => {
    if (typeof store.hooks.textboxEditor === 'function') return store.hooks.textboxEditor(store.selectedText);
    return tabs.text?.openBounds();
  };
  // The box you had selected stays selected (as Spellforge kept it before).
  win.addTextbox = (type) => {
    const key = addTextboxTo(store.card, type);
    if (key) store.update(null, { text: true });
    return key;
  };
  store.addTextbox = (type) => win.addTextbox(type);
  /** Puts text boxes on the card (replace) or adds them; text typed earlier in a box of the same key comes back. */
  win.loadTextOptions = (textObject, replace = true) => {
    const c = store.card;
    const old = c.text || {};
    for (const [k, b] of Object.entries(old)) if (b && typeof b === 'object') store.savedText[k] = b.text;
    const incoming = textObject || {};
    lowerDefaultPT({ text: incoming });
    for (const [k, b] of Object.entries(incoming)) {
      if (!b || typeof b !== 'object' || b === old[k]) continue;
      if (old[k]) {
        b.text = old[k].text;
        if (b.fontSize == null && old[k].fontSize != null) b.fontSize = old[k].fontSize;
      } else if (store.savedText[k] != null) b.text = store.savedText[k];
    }
    c.text = replace ? incoming : { ...old, ...incoming };
    store.update(null, { text: true, source: 'legacy' });
  };

  // ------------------------------------------------------------------ art
  /** Big photos and pasted pictures stored as a picture of at most 3000 px (JPEG, or PNG if see-through). */
  async function compactArt(src) {
    if (!needsCompacting(src)) return src;
    const isBlob = src.startsWith('blob:');
    const img = new Image();
    img.src = src;
    await img.decode();
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    const k = Math.min(1, ART_MAX_SIDE / Math.max(nw, nh));
    const w = Math.max(1, Math.round(nw * k));
    const h = Math.max(1, Math.round(nh * k));
    const probe = doc.createElement('canvas');
    probe.width = Math.min(w, 256);
    probe.height = Math.max(1, Math.round((h * probe.width) / w));
    const pg = probe.getContext('2d', { willReadFrequently: true });
    pg.drawImage(img, 0, 0, probe.width, probe.height);
    const px = pg.getImageData(0, 0, probe.width, probe.height).data;
    let seeThrough = false;
    for (let i = 3; i < px.length && !seeThrough; i += 4) seeThrough = px[i] < 250;
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, w, h);
    const out = seeThrough ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.92);
    if (isBlob) URL.revokeObjectURL(src);
    return isBlob || out.length < src.length ? out : src;
  }

  function uploadArt(src, other) {
    if (src && typeof src === 'object' && typeof src.src === 'string') src = src.src;
    if (typeof src !== 'string') return Promise.resolve();
    return track(
      (async () => {
        let s = src;
        try {
          s = await compactArt(src);
        } catch (e) {
          console.warn('[spellforge editor] art kept as uploaded:', e);
        }
        store.update((c) => {
          c.artSource = s;
        }, { art: true });
        if (isBlankPath(s)) return;
        const size = await imageSize(s);
        if (store.card.artSource !== s) return;
        if (!size) return notify('That picture could not be loaded.', 5);
        if (other === 'autoFit') await autoFitArt();
      })(),
    );
  }
  win.uploadArt = uploadArt;

  /** Reads the X / Y / scale / rotation fields into the card. */
  function artEdited() {
    const c = store.card;
    if (!$('#art-x')) return;
    c.artX = fieldNum('#art-x') / c.width;
    c.artY = fieldNum('#art-y') / c.height;
    c.artZoom = fieldNum('#art-zoom', 100) / 100;
    c.artRotate = $('#art-rotate')?.value ?? c.artRotate;
    store.update(null, { art: true });
  }
  win.artEdited = artEdited;

  /**
   * Fits the art into the frame's art window. Kept as it is when "Preserve art position" is on,
   * unless `force` (the Auto Fit Art button).
   */
  async function autoFitArt(force = false) {
    if (force !== true && (settings.preserveArtPosition || checked('#art-preserve-position'))) return;
    const c = store.card;
    if (!c.artBounds) return;
    const src = c.artSource;
    const size = await imageSize(src);
    if (!size || store.card !== c || c.artSource !== src) return;
    store.update((card) => {
      fitArt(card, size);
    }, { art: true });
  }
  win.autoFitArt = (force) => track(autoFitArt(force));

  win.artistEdited = (value) => {
    const v = value == null ? '' : String(value);
    if (typeof CO.artistEdited === 'function' && $('#info-artist')) {
      CO.artistEdited(store, v);
      return Promise.resolve();
    }
    setField('#art-artist', v);
    const info = $('#info-artist');
    if (info) info.value = v;
    store.card.infoArtist = v;
    return win.bottomInfoEdited();
  };

  /** A picture from the clipboard. */
  async function pasteArt() {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (!type) continue;
        const blob = await item.getType(type);
        return win.uploadArt(URL.createObjectURL(blob), settings.autoFit ? 'autoFit' : '');
      }
      notify('No picture found in the clipboard.', 4);
    } catch (e) {
      notify('Clipboard access was not allowed, or there was no picture in it.', 5);
    }
  }
  win.pasteArt = pasteArt;

  /**
   * A picture from a web address. It is loaded directly when its site allows that; otherwise
   * through the same image proxy the old editor used (not with ?noproxy).
   */
  async function imageURL(url, destination, other) {
    let u = String(url || '').trim();
    if (!u) return;
    if (!/^(https?:|data:|blob:)/i.test(u)) u = '/local_art/' + u.replace(/^\/+/, '');
    else if (/^https?:/i.test(u) && !params.has('noproxy')) {
      const direct = await engine.assets.image(u).catch(() => null);
      if (!direct) u = 'https://corsproxy.io/?url=' + encodeURIComponent(u);
    }
    return destination(u, other);
  }
  win.imageURL = (url, destination, other) => track(imageURL(url, destination, other));

  /** Files from a file input or a drop: each picture goes to `destination` (a data: URL, or blob: when big). */
  async function uploadFiles(files, destination, other) {
    for (const f of [...(files || [])]) {
      if (!f || (f.type && !f.type.startsWith('image/'))) continue;
      // Pictures that will be stored compactly anyway skip the giant data: URL step.
      const src = f.size > (ART_KEEP_CHARS * 3) / 4 ? URL.createObjectURL(f) : await readAsDataURL(f);
      await destination(src, other);
    }
  }
  const readAsDataURL = (f) =>
    new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => rej(r.error);
      r.readAsDataURL(f);
    });
  win.uploadFiles = (files, destination, other) => track(uploadFiles(files, destination, other));

  // ------------------------------------------------------------------ set symbol, watermark, collector line
  // The Set Symbol, Watermark and Collector tabs (EDITOR-B's modules) own these; the globals
  // call them. The fallbacks below only run when a tab is not there (tests, a stripped page).
  const SS = M.setSymbol || {};
  const WM = M.watermark || {};
  const CO = M.collector || {};
  const FR = M.frame || {};

  function setSymbolEditedFallback() {
    const c = store.card;
    if ($('#setSymbol-x')) {
      c.setSymbolX = fieldNum('#setSymbol-x') / c.width;
      c.setSymbolY = fieldNum('#setSymbol-y') / c.height;
      c.setSymbolZoom = fieldNum('#setSymbol-zoom', 100) / 100;
    }
    store.update(null, { setSymbol: true });
  }
  win.setSymbolEdited = () => (typeof SS.setSymbolEdited === 'function' ? SS.setSymbolEdited(store) : setSymbolEditedFallback());
  async function resetSetSymbolFallback() {
    const c = store.card;
    const size = await imageSize(c.setSymbolSource);
    if (!size || !c.setSymbolBounds || store.card !== c) return;
    store.update((card) => {
      fitSetSymbol(card, size);
    }, { setSymbol: true });
  }
  const resetSetSymbol = () => (typeof SS.resetSetSymbol === 'function' ? SS.resetSetSymbol(store) : resetSetSymbolFallback());
  win.resetSetSymbol = () => track(resetSetSymbol());
  win.uploadSetSymbol = (src, other) => {
    if (src && typeof src === 'object' && typeof src.src === 'string') src = src.src;
    if (typeof src !== 'string') return Promise.resolve();
    if (typeof SS.uploadSetSymbol === 'function') return track(SS.uploadSetSymbol(store, src, other));
    store.update((c) => {
      c.setSymbolSource = src;
    }, { setSymbol: true });
    return other === 'resetSetSymbol' ? win.resetSetSymbol() : Promise.resolve();
  };

  async function resetWatermarkFallback() {
    const c = store.card;
    const size = await imageSize(c.watermarkSource);
    if (!size || !c.watermarkBounds || store.card !== c) return;
    store.update((card) => {
      fitWatermark(card, size, card.watermarkLeft);
    }, { watermark: true });
  }
  const resetWatermark = () => (typeof WM.resetWatermark === 'function' ? WM.resetWatermark(store) : resetWatermarkFallback());
  win.resetWatermark = () => track(resetWatermark());
  if (typeof WM.uploadWatermark === 'function') win.uploadWatermark = (src, other) => track(WM.uploadWatermark(store, src, other));
  if (typeof WM.watermarkEdited === 'function') win.watermarkEdited = () => WM.watermarkEdited(store);

  const INFO_FIELDS = [
    ['#info-number', 'infoNumber'],
    ['#info-rarity', 'infoRarity'],
    ['#info-set', 'infoSet'],
    ['#info-language', 'infoLanguage'],
    ['#info-artist', 'infoArtist'],
    ['#info-year', 'infoYear'],
    ['#info-note', 'infoNote'],
  ];
  /** Reads the collector-line fields (Collector tab) into the card. */
  win.bottomInfoEdited = () => {
    if (typeof CO.bottomInfoEdited === 'function' && $('#info-number')) {
      CO.bottomInfoEdited(store);
      return Promise.resolve();
    }
    const c = store.card;
    for (const [sel, key] of INFO_FIELDS) {
      const el = $(sel);
      if (el) c[key] = el.value;
    }
    store.update(null, { bottomInfo: true });
    return Promise.resolve();
  };
  if (typeof CO.serialInfoEdited === 'function') win.serialInfoEdited = () => CO.serialInfoEdited(store);

  // ------------------------------------------------------------------ frames and auto-frame
  // The Frame tab (EDITOR-B) owns the layer list, auto-frame and frame versions; it registers
  // store.hooks.addFrame / removeFrame / loadScript / loadFrameVersion when it mounts.
  /** addFrame(masks, layer): with a second argument, the layer is already on the card (re-list it). */
  win.addFrame = (masks = [], loadingFrame = null) => {
    if (typeof store.hooks.addFrame === 'function') return store.hooks.addFrame(masks, loadingFrame);
    if (loadingFrame) store.touch({ frames: true }, 'legacy', false);
    return undefined;
  };
  win.removeFrame = (index) => {
    if (typeof store.hooks.removeFrame === 'function') return store.hooks.removeFrame(index);
    return undefined;
  };
  // Frame data comes from the catalog; the Frame tab turns '/js/frames/pack<ID>.js' into "load that pack".
  win.loadScript = (path) => Promise.resolve(typeof store.hooks.loadScript === 'function' ? store.hooks.loadScript(path) : undefined);

  const autoSel = () => $('#autoFrame');
  /** The card's auto-frame style: its own, or the menu's for cards saved before styles were per card. */
  function currentStyle() {
    const c = store.card;
    if (typeof c.sfAutoFrame === 'string') return c.sfAutoFrame;
    return autoSel()?.value ?? settings.autoFrame ?? 'false';
  }
  /** Frame layers changed by hand somewhere outside the Frame tab: auto-frame goes off for this card. */
  function frameEditedByHand() {
    if (typeof FR.frameEditedByHand === 'function') return FR.frameEditedByHand(store);
    doc.dispatchEvent(new CustomEvent('spellforge:frame-hand-edit'));
    if (currentStyle() !== 'false' && !store.card.sfFrameStyle) store.card.sfAutoFrame = 'false';
    return undefined;
  }

  /** Sizes of the card's pictures, for fitting them into a new frame version. */
  async function pictureSizes(c) {
    const [a, s, w] = await Promise.all([imageSize(c.artSource), imageSize(c.setSymbolSource), imageSize(c.watermarkSource)]);
    const out = {};
    if (a) out.art = a;
    if (s) out.setSymbol = s;
    if (w) out.watermark = w;
    return out;
  }
  function versionOptions(sizes) {
    return {
      sizes,
      preserveArtPosition: !!settings.preserveArtPosition || checked('#art-preserve-position'),
      savedText: store.savedText,
      newCollectorStyle: !!settings.enableNewCollectorStyle,
      collectorInfo: settings.enableCollectorInfo !== false,
      watermarkLeft: $('#watermark-left')?.value || undefined,
      spellforgeFixes: true,
    };
  }
  /**
   * Applies a frame pack's frame version ("Load Frame Version") to the open card.
   * @param {string|object} pack  pack id or catalog pack
   */
  async function loadFrameVersion(pack) {
    const catalog = await store.catalog;
    const p = typeof pack === 'string' ? catalog && catalog.packs && catalog.packs[pack] : pack;
    if (!p) throw new Error(`Frame pack "${pack}" is not available`);
    if (typeof store.hooks.loadFrameVersion === 'function') return store.hooks.loadFrameVersion(p);
    const sizes = await pictureSizes(store.card);
    let r = null;
    store.update((card) => {
      r = applyFrameVersionDetailed(card, p, { ...versionOptions(sizes), catalog });
      // A frame version never changes the layers; the card keeps its own object.
      const keepFrames = card.frames;
      for (const k of Object.keys(card)) if (!(k in r.card)) delete card[k];
      Object.assign(card, r.card, { frames: keepFrames });
    }, { all: true, source: 'load-version' });
    store.replacementMasks = (r && r.replacementMasks) || {};
    for (const type of (r && r.addTextbox) || []) win.addTextbox(type);
    return true;
  }

  /** Rebuilds the frame layers from the card's text in its auto-frame style. */
  function autoFrameFallback() {
    const cfg = frameStyleConfig(currentStyle());
    if (!cfg) return false;
    const c = store.card;
    const next = autoFrameCard(c, cfg.id, { alwaysNyx: settings.alwaysNyx !== false });
    if (next === c) return false;
    store.update((card) => {
      card.frames = next.frames;
    }, { frames: true, source: 'auto-frame', history: false });
    return true;
  }
  let autoTimer = null;
  win.autoFrame = () => {
    clearTimeout(autoTimer);
    return typeof FR.runAutoFrame === 'function' ? FR.runAutoFrame(store) : autoFrameFallback();
  };
  win.autoFrameBuffer = () => {
    clearTimeout(autoTimer);
    autoTimer = setTimeout(() => win.autoFrame(), 500);
  };
  /** The auto-frame menu changed: the card takes that style (and the style's frame version). */
  win.setAutoFrame = () => {
    const value = autoSel()?.value ?? 'false';
    if (typeof FR.setAutoFrameStyle === 'function') return FR.setAutoFrameStyle(store, value);
    store.card.sfAutoFrame = value;
    settings.autoFrame = value;
    return value !== 'false' ? win.autoFrame() : undefined;
  };

  // ------------------------------------------------------------------ Scryfall import
  win.processScryfallCard = (obj, list) => {
    for (const face of scryfallFaces(obj)) list.push(face);
    return list;
  };
  win.scryfallCardFromText = scryfallCardFromText;

  let importList = [];
  /** Searches Scryfall by card name; callback(list of import entries). */
  async function fetchScryfallData(name, callback, unique = '') {
    const lang = $('#import-language')?.value || 'en';
    if (!String(name || '').trim()) return;
    let res;
    try {
      res = await fetch(scryfallSearchURL(name, lang, unique));
    } catch {
      return notify('Scryfall could not be reached. Check your connection and try again.', 5);
    }
    if (res.status === 404) {
      if (!unique) {
        const label = $('#import-language')?.selectedOptions?.[0]?.textContent || lang;
        notify(`No cards found for "${name}" in ${label}.`, 5);
      }
      return;
    }
    if (!res.ok) return notify(`Scryfall answered with an error (${res.status}).`, 5);
    const data = (await res.json()).data || [];
    const list = [];
    for (const c of data) win.processScryfallCard(c, list);
    return callback(list);
  }
  win.fetchScryfallData = (name, callback, unique) => track(fetchScryfallData(name, callback, unique));

  /** Fills "Select a specific card to import" and imports the first card in it. */
  function importCard(list) {
    importList = Array.isArray(list) ? list : scryfallFaces(list);
    const sel = $('#import-index');
    const allPrints = checked('#importAllPrints');
    if (sel) {
      sel.textContent = '';
      importList.forEach((entry, i) => {
        if (!entry || !entry.type_line || entry.type_line === 'Card') return;
        const o = doc.createElement('option');
        o.value = String(i);
        o.textContent = importOptionLabel(entry, allPrints);
        sel.appendChild(o);
      });
    }
    return track(changeCardIndex());
  }
  win.importCard = importCard;

  /** Imports the card picked in "Select a specific card to import" into the open card. */
  async function changeCardIndex() {
    const sel = $('#import-index');
    const index = sel && sel.value !== '' ? Number(sel.value) : firstImportIndex(importList);
    const entry = importList[index];
    if (!entry) return null;
    let catalog = null;
    try {
      catalog = await store.catalog;
    } catch {}
    const style = currentStyle();
    const cfg = frameStyleConfig(style);
    const pack = cfg && catalog && catalog.packs ? catalog.packs[cfg.pack] : null;
    const packVersion = pack && pack.version && pack.version.summary ? pack.version.summary.version : null;
    const sizes = await pictureSizes(store.card);
    // The Set Symbol tab fetches the symbol itself (its source and lock options).
    const tabSetsSymbol = typeof SS.setSymbolFromImport === 'function';
    const lockedCode = typeof settings.lockSetSymbolCode === 'string' ? settings.lockSetSymbolCode : '';
    const r = await cardFromScryfallDetailed(importList, {
      index,
      card: store.card,
      style,
      catalog,
      loadVersion: !!(packVersion && packVersion !== store.card.version && settings.autoLoadFrameVersion !== false),
      measureImage: imageSize,
      alwaysNyx: settings.alwaysNyx !== false,
      importCollectorInfo: !!settings.enableImportCollectorInfo,
      lockSetSymbolCode: !!lockedCode,
      setSymbolCode: lockedCode,
      lockSetSymbolURL: tabSetsSymbol || !!settings.lockSetSymbolURL,
      selectedTextIndex: win.selectedTextIndex,
      preserveArtPosition: !!settings.preserveArtPosition || checked('#art-preserve-position'),
      spellforgeFixes: true,
      versionOptions: versionOptions(sizes),
    });
    for (const n of r.notes) console.warn('[spellforge editor] import:', n);
    if (r.replacementMasks) store.replacementMasks = r.replacementMasks;
    // Into the same card object (Spellforge's modules and the tabs keep using it).
    store.update((card) => {
      for (const k of Object.keys(card)) if (!(k in r.card)) delete card[k];
      Object.assign(card, r.card);
    }, { all: true, source: 'import', detail: { entry: r.entry } });
    if (!r.entry) return r;
    const code = lockedCode || r.entry.set || '';
    const rarity = String(r.entry.rarity || '').slice(0, 1);
    doc.dispatchEvent(new CustomEvent('spellforge:imported', { detail: { entry: r.entry, setSymbol: { code, rarity } } }));
    const waits = [];
    if (tabSetsSymbol) waits.push(SS.setSymbolFromImport(store, r.entry.set, rarity));
    else if (r.needsFit.includes('setSymbol')) waits.push(resetSetSymbol());
    if (r.needsFit.includes('watermark')) waits.push(resetWatermark());
    if (r.needsFit.includes('art')) waits.push(autoFitArt());
    if (settings.enableImportCollectorInfo) waits.push(collectorNumberFromSet(r.entry));
    if (tabs.art && typeof tabs.art.artFromName === 'function') waits.push(tabs.art.artFromName(r.entry, checked('#importAllPrints')));
    await Promise.allSettled(waits);
    return r;
  }
  win.changeCardIndex = () => track(changeCardIndex());

  /** "007/250" style collector numbers need the set's printed size from Scryfall. */
  async function collectorNumberFromSet(entry) {
    if (!entry.set || !entry.collector_number) return;
    const newStyle = !!settings.enableNewCollectorStyle;
    let printedSize = null;
    if (!newStyle) {
      try {
        const res = await fetch(`https://api.scryfall.com/sets/${encodeURIComponent(entry.set)}`);
        if (!res.ok) return;
        printedSize = (await res.json()).printed_size;
      } catch {
        return;
      }
      if (!printedSize) return;
    }
    const number = printedCollectorNumber(entry.collector_number, printedSize, newStyle);
    if (store.card.infoNumber !== String(entry.collector_number || '')) return; // changed meanwhile
    store.update((c) => {
      c.infoNumber = number;
    }, { bottomInfo: true, history: false });
    setField('#info-number', number);
  }

  win.importChanged = () => win.fetchScryfallData($('#import-name')?.value || '', importCard, checked('#importAllPrints') ? 'prints' : '');
  win.pasteCardText = async () => {
    let text;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      return notify('Clipboard access failed. Press the button again and allow pasting.', 5);
    }
    if (!String(text || '').trim()) return notify('The clipboard has no text in it.', 4);
    return track(importCard([scryfallCardFromText(text)]));
  };

  // ------------------------------------------------------------------ the editor's own API
  const api = {
    store,
    engine,
    openCard: (obj, o) => openCardObject(obj, o),
    serializeCard: () => serializeCard(store.card),
    loadFrameVersion: (pack) => track(loadFrameVersion(pack)),
    autoFitArt: (force) => track(autoFitArt(force)),
    libraryKeys,
    notify,
    frameEditedByHand,
    curlyQuotes,
  };
  return api;
}

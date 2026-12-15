/**
 * Spellforge core (Rust, compiled to WebAssembly) for engine code: card model and files,
 * validation, auto-frame, Scryfall import, text codes and export packaging.
 *
 *   import { loadCore } from './core-wasm.js';
 *   const core = await loadCore();          // instantiates once; later calls get the same object
 *   core.autoFrameCard(card, 'M15Regular-1');
 *
 * Every function has the same name, arguments and result as the JS engine function it stands
 * for (engine/card-model.js, engine/catalog/*.js, engine/text/preprocess.js). When WebAssembly
 * cannot load, the same object is built on the JS functions instead (`core.wasm === false`), so
 * a browser without WebAssembly keeps working; the few functions that exist only in the Rust
 * core (validateCard, checkText, manaCostTokens, imageRefs, buildSavedObject) then throw
 * CoreUnavailableError, and ZipWriter falls back to a stored (uncompressed) zip writer in JS.
 *
 * Arguments and results cross as JSON: pass plain data (no functions, Dates or canvases).
 * Functions the JS versions change in place (settleLayoutData, sizeSagaChapters) change the
 * caller's object in place here too.
 */
import * as cardModel from './card-model.js';
import * as autoFrame from './catalog/auto-frame.js';
import * as scryfall from './catalog/scryfall.js';
import * as layoutData from './catalog/layout-data.js';
import * as preprocess from './text/preprocess.js';

/** Thrown by functions that only the WebAssembly core has, when it did not load. */
export class CoreUnavailableError extends Error {
  constructor(name, cause) {
    super(`${name} needs the WebAssembly core, which did not load${cause ? `: ${cause.message || cause}` : ''}`);
    this.name = 'CoreUnavailableError';
  }
}

// An undefined argument in the middle of a list (JSON has no undefined); see rust api.rs.
const UNDEF = { '\u0000undefined': 1 };

/** Functions passed straight through: name -> JS fallback. */
const PLAIN = {
  normalizeCard: cardModel.normalizeCard,
  isCardLike: cardModel.isCardLike,
  toNumber: cardModel.toNumber,
  writeEnvelope: cardModel.writeEnvelope,
  envelopeToJSON: cardModel.envelopeToJSON,
  autoFrameStyles: autoFrame.autoFrameStyles,
  frameStyleConfig: autoFrame.frameStyleConfig,
  keptByStyle: autoFrame.keptByStyle,
  frameProperties: autoFrame.frameProperties,
  buildAutoFrame: autoFrame.buildAutoFrame,
  detectColors: autoFrame.detectColors,
  autoFrameInputs: autoFrame.autoFrameInputs,
  isHandLayer: autoFrame.isHandLayer,
  familyLayer: autoFrame.familyLayer,
  hPx: layoutData.hPx,
  classHeader: layoutData.classHeader,
  curlyQuotes: scryfall.curlyQuotes,
  colorsOf: scryfall.colorsOf,
  romanNumeral: scryfall.romanNumeral,
  specToScryfall: scryfall.specToScryfall,
  scryfallCardFromText: scryfall.scryfallCardFromText,
  scryfallFaces: scryfall.scryfallFaces,
  firstImportIndex: scryfall.firstImportIndex,
  setSymbolPath: scryfall.setSymbolPath,
  multiFacedParts: scryfall.multiFacedParts,
  parseLeveler: scryfall.parseLeveler,
  parsePrototype: scryfall.parsePrototype,
  parseMutate: scryfall.parseMutate,
  parseVanguard: scryfall.parseVanguard,
  rollText: scryfall.rollText,
  parseStation: scryfall.parseStation,
  parseSagaChapters: scryfall.parseSagaChapters,
  sagaReminder: scryfall.sagaReminder,
  parseClassLevels: scryfall.parseClassLevels,
  importRulesText: scryfall.importRulesText,
  importFlavorText: scryfall.importFlavorText,
  applyScryfallText: scryfall.applyScryfallText,
  newCard: scryfall.newCard,
  inlineCardName: preprocess.inlineCardName,
  prepareRawText: preprocess.prepareRawText,
  splitWords: preprocess.splitWords,
  tokenize: preprocess.tokenize,
  classifyCode: preprocess.classifyCode,
  codeOf: preprocess.codeOf,
  isCodeToken: preprocess.isCodeToken,
};

/** Rust-only functions (no JS fallback). */
const RUST_ONLY = ['validateCard', 'imageRefs', 'checkText', 'manaCostTokens', 'isSymbolCode', 'buildSavedObject', 'safeName', 'fileUrl', 'cardDefaults', 'normalizePath'];

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Library records of the phone and desktop app ({key, json} rows and [key, json] snapshot
 * pairs) read as cards, as the Rust reader does; the JS reader in card-model.js does not know
 * these shapes.
 */
function readEnvelopeJS(json) {
  let data = json;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data.replace(/^\uFEFF/, ''));
    } catch {
      return cardModel.readEnvelope(json); // throws the reader's own message
    }
  }
  const isEnvelope = (v) => isPlain(v) && v.format === cardModel.CARD_FORMAT && isPlain(v.card);
  // Phone rows {key, json, savedAt}, trash {key, json, deletedAt}, autosave {key?, json, name, savedAt}, sync {key, json, thumb}.
  const isRecord = (v) => isPlain(v) && typeof v.json === 'string' && !('data' in v) && ('key' in v || 'name' in v || 'savedAt' in v);
  const isPair = (v) => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'string';
  const fromRecord = (key, text, savedAt) => {
    let inner;
    try {
      inner = JSON.parse(text.replace(/^\uFEFF+/, ''));
    } catch {
      return [];
    }
    const k = key == null ? null : String(key);
    if (isEnvelope(inner)) return cardModel.readEnvelope(inner).map((e) => ({ ...e, key: k }));
    if (!isPlain(inner)) return [];
    const e = { key: k, card: inner, source: 'library' };
    if (savedAt !== undefined) e.savedAt = savedAt;
    return [e];
  };
  let out;
  if (Array.isArray(data)) {
    if (!data.some((item) => isRecord(item) || isPair(item))) return cardModel.readEnvelope(data);
    out = [];
    for (const item of data) {
      const cc = isPlain(item) && 'data' in item && ('key' in item || cardModel.isCardLike(item.data));
      if (!cc && !isEnvelope(item) && isRecord(item)) out.push(...fromRecord(item.key, item.json, item.savedAt));
      else if (!cc && !isEnvelope(item) && isPair(item)) out.push(...fromRecord(item[0], item[1]));
      else {
        try {
          out.push(...cardModel.readEnvelope([item]));
        } catch {
          // not a card: skipped, as the reader skips it inside a list
        }
      }
    }
  } else if (!isEnvelope(data) && isRecord(data)) out = fromRecord(data.key, data.json, data.savedAt);
  else return cardModel.readEnvelope(data);
  if (!out.length) throw new Error('No card found in this file');
  return out;
}

/** Puts `src`'s contents into `target` (same object), keeping nested objects where both have one. */
function patchInPlace(target, src) {
  if (Array.isArray(target) && Array.isArray(src)) {
    target.length = src.length;
    for (let i = 0; i < src.length; i++) {
      if (isPlain(target[i]) && isPlain(src[i])) patchInPlace(target[i], src[i]);
      else if (Array.isArray(target[i]) && Array.isArray(src[i])) patchInPlace(target[i], src[i]);
      else target[i] = src[i];
    }
    return target;
  }
  for (const k of Object.keys(target)) if (!(k in src)) delete target[k];
  for (const k of Object.keys(src)) {
    const a = target[k];
    const b = src[k];
    if ((isPlain(a) && isPlain(b)) || (Array.isArray(a) && Array.isArray(b))) patchInPlace(a, b);
    else target[k] = b;
  }
  return target;
}

// ---------------------------------------------------------------------------- JS zip fallback
let crcTable = null;
function crc32JS(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[i] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosTime(ms) {
  const d = new Date(Number.isFinite(ms) && ms >= 315532800000 ? ms : 315532800000);
  const y = Math.min(d.getUTCFullYear(), 2107);
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((y - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

/** Stored (uncompressed) zip writer with the same methods as the WebAssembly ZipWriter. */
class ZipWriterJS {
  constructor() {
    this.parts = [];
    this.central = [];
    this.offset = 0;
    this.names = new Set();
    this.done = false;
  }
  add(name, data, _level = 0, mtimeMs = 0) {
    if (this.done) throw new Error('zip is already finished');
    const clean = String(name).replace(/\\/g, '/');
    if (!clean || clean.startsWith('/') || clean.split('/').includes('..')) throw new Error(`bad file name in zip: ${name}`);
    if (this.names.has(clean)) throw new Error(`two files named ${clean} in one zip`);
    this.names.add(clean);
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const nameBytes = new TextEncoder().encode(clean);
    const utf8 = /[^\x00-\x7f]/.test(clean) ? 0x800 : 0;
    const { time, date } = dosTime(mtimeMs);
    const crc = crc32JS(bytes);
    const head = new DataView(new ArrayBuffer(30));
    [[0, 0x04034b50, 4], [4, 20, 2], [6, utf8, 2], [8, 0, 2], [10, time, 2], [12, date, 2], [14, crc, 4], [18, bytes.length, 4], [22, bytes.length, 4], [26, nameBytes.length, 2], [28, 0, 2]].forEach(([at, v, n]) =>
      n === 4 ? head.setUint32(at, v, true) : head.setUint16(at, v, true),
    );
    this.parts.push(new Uint8Array(head.buffer), nameBytes, bytes);
    this.central.push({ nameBytes, utf8, time, date, crc, size: bytes.length, offset: this.offset });
    this.offset += 30 + nameBytes.length + bytes.length;
  }
  count() {
    return this.central.length;
  }
  finish() {
    if (this.done) throw new Error('zip is already finished');
    this.done = true;
    const start = this.offset;
    let size = 0;
    for (const e of this.central) {
      const h = new DataView(new ArrayBuffer(46));
      [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, e.utf8, 2], [10, 0, 2], [12, e.time, 2], [14, e.date, 2], [16, e.crc, 4], [20, e.size, 4], [24, e.size, 4], [28, e.nameBytes.length, 2], [42, e.offset, 4]].forEach(([at, v, n]) =>
        n === 4 ? h.setUint32(at, v, true) : h.setUint16(at, v, true),
      );
      this.parts.push(new Uint8Array(h.buffer), e.nameBytes);
      size += 46 + e.nameBytes.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.central.length, true);
    end.setUint16(10, this.central.length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, start, true);
    this.parts.push(new Uint8Array(end.buffer));
    const out = new Uint8Array(this.parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of this.parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }
}

// ---------------------------------------------------------------------------- building the core
function jsCore(cause) {
  const core = { wasm: false, loadError: cause || null, version: null };
  for (const [name, fn] of Object.entries(PLAIN)) core[name] = fn;
  for (const name of RUST_ONLY)
    core[name] = () => {
      throw new CoreUnavailableError(name, cause);
    };
  core.readEnvelope = readEnvelopeJS;
  core.autoFrameCard = autoFrame.autoFrameCard;
  core.settleLayoutData = layoutData.settleLayoutData;
  core.sizeSagaChapters = layoutData.sizeSagaChapters;
  core.cardFromScryfallDetailed = scryfall.cardFromScryfallDetailed;
  core.cardFromScryfall = scryfall.cardFromScryfall;
  core.cardFromSpecDetailed = scryfall.cardFromSpecDetailed;
  core.cardFromSpec = scryfall.cardFromSpec;
  core.ZipWriter = ZipWriterJS;
  core.crc32 = crc32JS;
  return core;
}

// Picture fields that may hold a data: URL (megabytes). Calls that take a card and never read its
// pictures send a short stand-in instead and put the picture back in the result, so a call costs
// the same with or without an uploaded picture (a 1.4 MB data: URL made a call 30-60x slower).
const PICTURE_FIELDS = ['artSource', 'setSymbolSource', 'watermarkSource'];
const STAND_IN = '\u0000sf-picture:';
function slimCard(card) {
  if (!isPlain(card)) return { card, put: (v) => v };
  let slim = null;
  const kept = {};
  for (const k of PICTURE_FIELDS) {
    const v = card[k];
    if (typeof v === 'string' && v.length > 256) {
      if (!slim) slim = { ...card };
      kept[k] = v;
      slim[k] = STAND_IN + k;
    }
  }
  // the other face of a two-sided card carries its own pictures
  const dfc = card.sfDFC;
  const inner = isPlain(dfc) && isPlain(dfc.other) ? slimCard(dfc.other) : null;
  if (inner && inner.card !== dfc.other) {
    if (!slim) slim = { ...card };
    slim.sfDFC = { ...dfc, other: inner.card };
  }
  if (!slim) return { card, put: (v) => v };
  const put = (out) => {
    if (!isPlain(out)) return out;
    for (const [k, v] of Object.entries(kept)) if (out[k] === STAND_IN + k) out[k] = v;
    if (inner && isPlain(out.sfDFC)) inner.put(out.sfDFC.other);
    return out;
  };
  return { card: slim, put };
}

function wasmCore(mod) {
  const call = (name, args) => {
    let n = args.length;
    while (n > 0 && args[n - 1] === undefined) n--;
    const list = [];
    for (let i = 0; i < n; i++) list.push(args[i] === undefined ? UNDEF : args[i]);
    const text = mod.invoke(name, JSON.stringify(list));
    return text === 'undefined' ? undefined : JSON.parse(text);
  };
  const core = { wasm: true, loadError: null, version: mod.version() };
  for (const name of [...Object.keys(PLAIN), ...RUST_ONLY]) core[name] = (...args) => call(name, args);
  // Dates are written as their ISO text, as the JS writer does.
  const withDate = (o) => (o && o.savedAt instanceof Date ? { ...o, savedAt: o.savedAt.toISOString() } : o);
  core.writeEnvelope = (card, opts, ...rest) => call('writeEnvelope', [card, withDate(opts), ...rest]);
  core.envelopeToJSON = (card, opts, ...rest) => call('envelopeToJSON', [card, withDate(opts), ...rest]);
  core.readEnvelope = (json) => call('readEnvelope', [json]);
  // Unchanged cards come back as the caller's own object, as in JS.
  core.autoFrameCard = (card, ...rest) => {
    const s = slimCard(card);
    const out = call('autoFrameCardOrNull', [s.card, ...rest]);
    return out === null ? card : s.put(out);
  };
  core.normalizeCard = (card) => {
    const s = slimCard(card);
    return s.put(call('normalizeCard', [s.card]));
  };
  core.settleLayoutData = (card, scripts) => {
    if (!isPlain(card)) return card;
    const s = slimCard(card);
    return patchInPlace(card, s.put(call('settleLayoutData', [s.card, scripts])));
  };
  core.sizeSagaChapters = (card) => {
    if (!isPlain(card)) return;
    const s = slimCard(card);
    patchInPlace(card, s.put(call('sizeSagaChapters', [s.card])));
  };
  // The frame catalog and image measuring live in JS: those imports run in JS.
  const needsJS = (o) => o && (o.catalog || typeof o.measureImage === 'function');
  core.cardFromScryfallDetailed = async (input, o) => (needsJS(o) ? scryfall.cardFromScryfallDetailed(input, o) : call('cardFromScryfallDetailed', [input, o]));
  core.cardFromScryfall = async (input, o) => (await core.cardFromScryfallDetailed(input, o)).card;
  core.cardFromSpecDetailed = async (spec, o) => (needsJS(o) ? scryfall.cardFromSpecDetailed(spec, o) : call('cardFromSpecDetailed', [spec, o]));
  core.cardFromSpec = async (spec, o) => (await core.cardFromSpecDetailed(spec, o)).card;
  core.buildSavedObject = (input, seed) => call('buildSavedObject', [input, seed]);
  core.ZipWriter = mod.ZipWriter;
  core.crc32 = (bytes) => mod.crc32(bytes);
  core.invoke = (name, ...args) => call(name, args);
  return core;
}

let loading = null;
let loaded = null;

/**
 * Loads the core once. opts.wasm: the .wasm file as bytes, a Response, a URL or a path
 * (default: wasm/spellforge_wasm_bg.wasm next to this file). opts.disable: true builds the
 * JS core without trying WebAssembly. Never rejects: on failure the JS core is returned.
 */
export function loadCore(opts = {}) {
  if (loading && !opts.reload) return loading;
  loading = (async () => {
    if (opts.disable || typeof WebAssembly !== 'object') return jsCore(opts.disable ? null : new Error('WebAssembly is not available'));
    try {
      const mod = await import('./wasm/spellforge_wasm.js');
      // The .wasm file next to this module, wherever the host serves the engine from.
      await mod.default({ module_or_path: opts.wasm !== undefined ? opts.wasm : new URL('./wasm/spellforge_wasm_bg.wasm', import.meta.url) });
      return wasmCore(mod);
    } catch (e) {
      return jsCore(e);
    }
  })().then((core) => (loaded = core));
  return loading;
}

/** The core if it has finished loading, else null (for code that cannot wait). */
export function coreIfLoaded() {
  return loaded;
}

let started = null;
let jsOnly = null;

/**
 * Starts loading the core once (hosts call it at start-up) and resolves with the core in use:
 * the WebAssembly core, or the JS core when WebAssembly did not load within `timeout` ms (it may
 * still arrive later; getCore() then returns it). Never rejects.
 * @param {{ timeout?: number, wasm?: any, disable?: boolean }} [opts]
 */
export function startCore(opts = {}) {
  if (started && !opts.reload) return started;
  const timeout = Number.isFinite(opts.timeout) ? opts.timeout : 3000;
  const p = loadCore(opts);
  let timer = null;
  started = Promise.race([p, new Promise((res) => (timer = setTimeout(() => res(null), timeout)))]).then((core) => {
    clearTimeout(timer);
    return core || getCore();
  });
  return started;
}

/**
 * The core to call now, without waiting: the loaded core (WebAssembly or its JS fallback), or the
 * JS core while WebAssembly is still loading. Same functions and results either way.
 */
export function getCore() {
  if (loaded) return loaded;
  if (!jsOnly) jsOnly = jsCore(new Error('the WebAssembly core has not loaded (yet)'));
  return jsOnly;
}

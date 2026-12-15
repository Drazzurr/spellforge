/**
 * Mana symbol tables for the Spellforge text engine.
 *
 * The built-in table lists the symbol names Card Conjurer ships under /img/manaSymbols/
 * (the names are the file names; sizes are relative to the text size). Alternate sets
 * (Old, Neon, Pixel, ...) are named on a card by the path of their Card Conjurer data
 * script in `card.manaSymbols`. Those scripts are downloaded data files: they are never
 * executed here. Their text is read with a small literal parser that only understands
 * the symbol list each one declares.
 *
 * Table entry: { name, file, path, width, height, matchColor, back, backs }
 *   file  = path relative to /img/manaSymbols/ as the data names it
 *   path  = full asset path ('/img/manaSymbols/<file>[.svg]')
 */

export const SYMBOL_DIR = '/img/manaSymbols/';

// ----------------------------------------------------------------------------- built-in table
// Each group: [matchColor, [width, height], names]. Order matters (later names win).
const DIGITS = Array.from({ length: 21 }, (_, n) => String(n));
const LOYALTY = ['+1', '+2', '+3', '+4', '+5', '+6', '+7', '+8', '+9', '-1', '-2', '-3', '-4', '-5', '-6', '-7', '-8', '-9', '-10', '-11', '-12', '+0'];
const BUILT_IN_GROUPS = [
  [false, [1, 1], [...DIGITS, 'w', 'u', 'b', 'r', 'g', 'c', 'x', 'y', 'z', 't', 'untap', 's', 'oldtap', 'originaltap', 'purple', 'inf', 'alchemy']],
  [true, [1, 1], ['e', 'a', 'p']],
  [false, [1.2, 1.2], [
    'wu', 'wb', 'ub', 'ur', 'br', 'bg', 'rg', 'rw', 'gw', 'gu', '2w', '2u', '2b', '2r', '2g', 'wp', 'up', 'bp', 'rp', 'gp', 'h',
    'wup', 'wbp', 'ubp', 'urp', 'brp', 'bgp', 'rgp', 'rwp', 'gwp', 'gup', 'purplew', 'purpleu', 'purpleb', 'purpler', 'purpleg',
    '2purple', 'purplep', 'cw', 'cu', 'cb', 'cr', 'cg',
  ]],
  [false, [1, 1], ['bar.png', 'whitebar.png']],
  [false, [2.85, 2.85], ['brush', 'whitebrush']],
  [false, [1.2, 1.2], ['xxbgw', 'xxbrg', 'xxgub', 'xxgwu', 'xxrgw', 'xxrwu', 'xxubr', 'xxurg', 'xxwbr', 'xxwub']],
  [true, [1.2, 1], ['chaos']],
  [true, [0.8, 1], ['tk']],
  [true, [0.6, 1.2], ['planeswalker']],
  [true, [1.6, 1], LOYALTY],
];

/** Full asset path of a symbol file: PNGs keep their name, anything else is an SVG. */
export function symbolAssetPath(file) {
  const p = SYMBOL_DIR + file;
  return p.includes('.png') ? p : p + '.svg';
}

/** Symbol name from a data file entry: the file name without extension, last path segment. */
function nameOfFile(file) {
  let base = String(file).split('.')[0];
  if (base.includes('/')) {
    const parts = base.split('/');
    base = parts[parts.length - 1];
  }
  return base;
}

/**
 * Adds one declaration (the arguments of one symbol-list call in a data file) to a table.
 * args: [matchColor?, items, size?] — when the first argument is a list it is the items,
 * the second (if any) the size, and matchColor is false.
 */
function addDeclaration(table, args) {
  let matchColor = args[0];
  let items = args[1];
  let size = args[2];
  if (typeof matchColor === 'object' && matchColor !== null) {
    size = items || [1, 1];
    items = matchColor;
    matchColor = false;
  }
  if (!Array.isArray(items)) return;
  if (!Array.isArray(size)) size = [1, 1];
  for (const item of items) {
    const isList = Array.isArray(item);
    const file = isList ? item[0] : item;
    if (typeof file !== 'string') continue;
    const name = nameOfFile(file);
    const entry = { name, file, path: symbolAssetPath(file), width: size[0], height: size[1], matchColor: matchColor, back: undefined, backs: undefined };
    if (isList) {
      entry.back = item[1];
      entry.backs = item[2];
      const count = Number(item[2]) || 0;
      // Background variants are named back<i><back> and live next to the symbol file.
      for (let i = 0; i < count; i++) addDeclaration(table, [[file.replace(name, 'back' + i + item[1])]]);
    }
    table.set(name, entry);
  }
}

let builtIn = null;
/** The built-in table (a fresh Map each call is not needed: callers copy before changing). */
export function builtInSymbols() {
  if (!builtIn) {
    builtIn = new Map();
    for (const [match, size, names] of BUILT_IN_GROUPS) addDeclaration(builtIn, [match, names, size]);
  }
  return builtIn;
}

// ----------------------------------------------------------------------------- data file reader
/**
 * Reads a mana-symbol data script as data. Returns { guard, calls } where calls is a list of
 * argument lists (JSON-like values) of each symbol-list call, and guard is the symbol name
 * the script checks before declaring (the set is skipped when that name already exists).
 * Nothing in the file is executed.
 */
export function parseSymbolScript(text) {
  const src = String(text || '');
  const out = { guard: null, calls: [] };
  const g = /if\s*\(\s*!\s*mana\s*\.\s*get\s*\(\s*(['"])([^'"]*)\1\s*\)\s*\)/.exec(src);
  if (g) out.guard = g[2];
  const marker = /loadManaSymbols\s*\(/g;
  let m;
  while ((m = marker.exec(src))) {
    // Skip the function's own definition, if a file ever has one.
    const before = src.slice(Math.max(0, m.index - 9), m.index);
    if (/function\s*$/.test(before)) continue;
    try {
      const reader = new LiteralReader(src, m.index + m[0].length);
      const args = reader.readArguments();
      out.calls.push(args);
      marker.lastIndex = reader.pos;
    } catch {
      // not a plain literal call: ignore it
    }
  }
  return out;
}

/** A tiny reader for JavaScript literal values: strings, numbers, booleans, null, arrays. */
class LiteralReader {
  constructor(src, pos) {
    this.src = src;
    this.pos = pos;
  }
  skip() {
    const s = this.src;
    for (;;) {
      const c = s[this.pos];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v' || c === ' ' || c === '﻿') this.pos++;
      else if (c === '/' && s[this.pos + 1] === '/') {
        const e = s.indexOf('\n', this.pos);
        this.pos = e < 0 ? s.length : e + 1;
      } else if (c === '/' && s[this.pos + 1] === '*') {
        const e = s.indexOf('*/', this.pos + 2);
        if (e < 0) throw new Error('comment');
        this.pos = e + 2;
      } else return;
    }
  }
  readArguments() {
    const args = [];
    this.skip();
    if (this.src[this.pos] === ')') {
      this.pos++;
      return args;
    }
    for (;;) {
      args.push(this.readValue());
      this.skip();
      const c = this.src[this.pos++];
      if (c === ')') return args;
      if (c !== ',') throw new Error('expected , or )');
      this.skip();
      if (this.src[this.pos] === ')') {
        this.pos++;
        return args;
      }
    }
  }
  readValue() {
    this.skip();
    const s = this.src;
    const c = s[this.pos];
    if (c === '[') return this.readList();
    if (c === "'" || c === '"' || c === '`') return this.readString(c);
    const word = /^(true|false|null|undefined)\b/.exec(s.slice(this.pos, this.pos + 10));
    if (word) {
      this.pos += word[1].length;
      return { true: true, false: false, null: null, undefined: undefined }[word[1]];
    }
    const num = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(s.slice(this.pos, this.pos + 40));
    if (num) {
      this.pos += num[0].length;
      return Number(num[0]);
    }
    throw new Error('unsupported value');
  }
  readList() {
    this.pos++; // [
    const list = [];
    for (;;) {
      this.skip();
      if (this.src[this.pos] === ']') {
        this.pos++;
        return list;
      }
      list.push(this.readValue());
      this.skip();
      const c = this.src[this.pos++];
      if (c === ']') return list;
      if (c !== ',') throw new Error('expected , or ]');
    }
  }
  readString(q) {
    const s = this.src;
    let i = this.pos + 1;
    let out = '';
    while (i < s.length) {
      const c = s[i];
      if (c === q) {
        this.pos = i + 1;
        return out;
      }
      if (q === '`' && c === '$' && s[i + 1] === '{') throw new Error('template');
      if (c === '\\') {
        const n = s[i + 1];
        const map = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };
        if (n === 'u') {
          const hex = s[i + 2] === '{' ? s.slice(i + 3, s.indexOf('}', i)) : s.slice(i + 2, i + 6);
          out += String.fromCodePoint(parseInt(hex, 16));
          i += s[i + 2] === '{' ? hex.length + 4 : 6;
          continue;
        }
        if (n === 'x') {
          out += String.fromCharCode(parseInt(s.slice(i + 2, i + 4), 16));
          i += 4;
          continue;
        }
        if (n === '\n') {
          i += 2;
          continue;
        }
        out += n in map ? map[n] : n;
        i += 2;
        continue;
      }
      out += c;
      i++;
    }
    throw new Error('unterminated string');
  }
}

// ----------------------------------------------------------------------------- alternate sets
const KNOWN_SET_FILES = [
  'manaSymbolsBreakingNews.js', 'manaSymbolsCartoony.js', 'manaSymbolsFAB.js', 'manaSymbolsFuture.js',
  'manaSymbolsM21.js', 'manaSymbolsMysticalArchiveJP.js', 'manaSymbolsNeon.js', 'manaSymbolsOilSlick.js',
  'manaSymbolsOld.js', 'manaSymbolsOutline.js', 'manaSymbolsOutlineAlt.js', 'manaSymbolsPixel.js',
  'manaSymbolsPokemon.js', 'manaSymbolsWanted.js',
];
const KNOWN_BY_LOWER = new Map(KNOWN_SET_FILES.map((f) => [f.toLowerCase(), f]));

/**
 * '/js/frames/manaSymbolsOld.js' for any spelling a card may hold ('cc://app/js/frames/…',
 * 'https://host/js/frames/…', wrong letter case as written by one Card Conjurer set).
 * Returns null for something that is not a mana-symbol data script.
 */
export function canonicalSetPath(scriptPath) {
  if (typeof scriptPath !== 'string' || !scriptPath) return null;
  const clean = scriptPath.split(/[?#]/)[0];
  const base = clean.slice(clean.lastIndexOf('/') + 1);
  if (!/^manaSymbols.*\.js$/i.test(base)) return null;
  return '/js/frames/' + (KNOWN_BY_LOWER.get(base.toLowerCase()) || base);
}

const setCache = new Map(); // canonical path -> parsed set ({guard, calls}) or null (failed)
const setLoads = new Map(); // canonical path -> Promise
const setFailures = new Map(); // canonical path -> time of the last failed read
const RETRY_AFTER_MS = 30000;

/** Registers a set's data text directly (used by the catalog, and by tests). */
export function registerSymbolSet(scriptPath, text) {
  const p = canonicalSetPath(scriptPath) || scriptPath;
  setCache.set(p, parseSymbolScript(text));
  setLoads.set(p, Promise.resolve(setCache.get(p)));
  setFailures.delete(p);
  tableCache.clear();
}

async function fetchText(assets, path) {
  if (assets && typeof assets.text === 'function') return assets.text(path);
  if (typeof fetch !== 'function') return null;
  const url = assets && typeof assets.url === 'function' ? assets.url(path) : path;
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.text();
}

/** Loads (once) the data of one alternate set. Resolves to the parsed set or null. */
export function loadSymbolSet(scriptPath, assets, warn) {
  const p = canonicalSetPath(scriptPath);
  if (!p) return Promise.resolve(null);
  if (setLoads.has(p)) return setLoads.get(p);
  const failed = setFailures.get(p);
  if (failed && Date.now() - failed < RETRY_AFTER_MS) return Promise.resolve(null);
  const job = fetchText(assets, p)
    .then((text) => {
      const parsed = text == null ? null : parseSymbolScript(text);
      setCache.set(p, parsed);
      tableCache.clear();
      return parsed;
    })
    .catch((err) => {
      if (warn) warn('mana symbols: could not read ' + p + ' (' + (err && err.message) + ')');
      setCache.set(p, null);
      setLoads.delete(p);
      setFailures.set(p, Date.now()); // try again a little later, not on every box
      return null;
    });
  setLoads.set(p, job);
  return job;
}

const tableCache = new Map(); // signature -> Map

function setList(card) {
  const list = card && Array.isArray(card.manaSymbols) ? card.manaSymbols : [];
  return list.map(canonicalSetPath).filter(Boolean);
}

/**
 * The symbol table a card draws with: the built-in table, then each set the card names, in
 * order. A set whose guard name is already present is skipped, as Card Conjurer skips it.
 * Synchronous: sets that have not been loaded yet are left out (see prepareSymbols).
 */
export function symbolTable(card) {
  const list = setList(card);
  if (!list.length) return builtInSymbols();
  const sig = list.map((p) => p + (setCache.has(p) ? (setCache.get(p) ? '+' : '-') : '?')).join('|');
  let table = tableCache.get(sig);
  if (table) return table;
  table = new Map(builtInSymbols());
  for (const p of list) {
    const set = setCache.get(p);
    if (!set) continue;
    if (set.guard && table.has(set.guard)) continue;
    for (const args of set.calls) addDeclaration(table, args);
  }
  if (tableCache.size > 32) tableCache.clear();
  tableCache.set(sig, table);
  return table;
}

/** Loads every set the card names, then returns its table. */
export async function prepareSymbols(card, assets, warn) {
  const list = setList(card);
  if (list.length) await Promise.all(list.map((p) => loadSymbolSet(p, assets, warn)));
  return symbolTable(card);
}

// ----------------------------------------------------------------------------- lookups
const reversed = (s) => s.split('').reverse().join('');

/** True when a code (lower case, braces removed) names a symbol, as written or reversed, ignoring '/'. */
export function isSymbolCode(table, code) {
  const k = String(code).replaceAll('/', '');
  return table.has(k) || table.has(reversed(k));
}

/**
 * The symbol a text code draws. `prefix` is the box's manaPrefix (an alternate set's name
 * prefix, used when that set has the symbol); `textColor` turns 'brush' into 'whitebrush' on
 * white text. Returns the table entry, or undefined.
 */
export function pickSymbol(table, code, prefix, textColor) {
  let k = String(code).replaceAll('/', '');
  if (prefix && (table.has(prefix + k) || table.has(prefix + reversed(k)))) {
    return table.get(prefix + k) || table.get(prefix + reversed(k));
  }
  if (k === 'brush' && textColor === 'white') k = 'whitebrush';
  return table.get(k) || table.get(reversed(k));
}

/**
 * Contract lookup: `getSymbol(code, card)` -> { name, path, width, height, matchColor, back?, backs? } | null.
 * `code` may be given with or without braces ('{w}', 'w', '2/u').
 */
export function getSymbol(code, card) {
  const k = String(code == null ? '' : code).toLowerCase().replace(/^\{/, '').replace(/\}$/, '');
  const entry = pickSymbol(symbolTable(card), k, '', '');
  if (!entry) return null;
  const out = { name: entry.name, path: entry.path, width: entry.width, height: entry.height, matchColor: entry.matchColor };
  if (entry.backs) {
    out.back = entry.back;
    out.backs = entry.backs;
  }
  return out;
}

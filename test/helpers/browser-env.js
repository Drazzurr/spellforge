'use strict';
/**
 * A pretend browser for tests of the page code that keeps data: IndexedDB (mem-idb.js),
 * localStorage in memory, and just enough of window/document. fresh() starts a new one and
 * loads the given src/ui files into it, as the page would.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { IDBFactory, IDBKeyRange } = require('./mem-idb');

const UI = path.join(__dirname, '..', '..', 'src', 'ui');

class MemStorage {
  #m = new Map();
  get length() {
    return this.#m.size;
  }
  key(i) {
    return [...this.#m.keys()][i] ?? null;
  }
  getItem(k) {
    return this.#m.has(String(k)) ? this.#m.get(String(k)) : null;
  }
  setItem(k, v) {
    this.#m.set(String(k), String(v));
  }
  removeItem(k) {
    this.#m.delete(String(k));
  }
  clear() {
    this.#m.clear();
  }
  dump() {
    return Object.fromEntries(this.#m);
  }
}

const GLOBALS = ['SpellforgeStudio', 'SpellforgeCore', 'SpellforgeMigrate', 'SpellforgeBackupZip', 'spellforgeHost', 'showSaveFilePicker'];

function fresh(files = []) {
  for (const g of GLOBALS) delete globalThis[g];
  globalThis.window = globalThis;
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange;
  globalThis.localStorage = new MemStorage();
  const downloads = [];
  const urls = new Map();
  const events = [];
  const el = (tag) => {
    const e = {
      tagName: tag.toUpperCase(),
      style: {},
      hidden: false,
      href: '',
      download: '',
      remove() {},
      append() {},
      addEventListener() {},
      click() {
        if (tag === 'a' && urls.has(e.href)) downloads.push({ name: e.download, blob: urls.get(e.href) });
      },
    };
    if (tag === 'iframe') e.contentWindow = { localStorage: globalThis.localStorage };
    return e;
  };
  globalThis.document = {
    createElement: el,
    body: { append() {}, appendChild() {} },
    head: { append() {} },
    documentElement: { classList: { toggle() {}, add() {}, remove() {} } },
    dispatchEvent: (e) => events.push(e),
    addEventListener() {},
  };
  globalThis.CustomEvent = class {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  };
  globalThis.URL.createObjectURL = (blob) => {
    const u = `blob:test/${urls.size + 1}`;
    urls.set(u, blob);
    return u;
  };
  globalThis.URL.revokeObjectURL = () => {};
  for (const f of files) {
    const file = path.join(UI, f);
    vm.runInThisContext(fs.readFileSync(file, 'utf8'), { filename: file });
  }
  return { downloads, events };
}

/** Promise wrappers for seeding and reading IndexedDB in tests. */
function idb() {
  const req = (r) => new Promise((resolve, reject) => ((r.onsuccess = () => resolve(r.result)), (r.onerror = () => reject(r.error))));
  const open = (name, upgrade) =>
    new Promise((resolve, reject) => {
      const r = indexedDB.open(name, 1);
      r.onupgradeneeded = () => upgrade(r.result);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  const app = () => open('spellforge', (d) => {
    for (const s of ['cards', 'history', 'trash', 'state']) d.createObjectStore(s, s === 'history' || s === 'trash' ? { autoIncrement: true } : { keyPath: 'key' });
  });
  const byId = (name, store) => open(name, (d) => d.createObjectStore(store, { keyPath: 'id' }));
  async function put(db, store, ...values) {
    for (const v of values) await req(db.transaction(store, 'readwrite').objectStore(store).put(v));
  }
  async function add(db, store, ...values) {
    for (const v of values) await req(db.transaction(store, 'readwrite').objectStore(store).add(v));
  }
  const all = (db, store) => req(db.transaction(store, 'readonly').objectStore(store).getAll());
  const get = (db, store, key) => req(db.transaction(store, 'readonly').objectStore(store).get(key));
  return { app, byId, put, add, all, get };
}

module.exports = { fresh, idb, MemStorage };

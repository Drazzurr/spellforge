'use strict';
/*
 * Test environment: a fresh pretend browser per test (IndexedDB from fake-indexeddb,
 * localStorage in memory) in which the LIVE app's own storage code runs:
 *   web/src/inject/host.js   (the phone/web editor's library, history, trash, auto-save)
 *   src/ui/studio-store.js   (templates, favorites, collections)
 * These are byte-for-byte the files deployed at the live web address (checked Dec 15:
 * identical to Drazzurr/spellforge-phone __spellforge/). So the data the migration reads
 * in these tests is written by the real app, not by hand.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { IDBFactory, IDBKeyRange } = require('fake-indexeddb');

const REPO = path.join(__dirname, '..', '..', '..');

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
  /** Test helper: a plain copy of everything. */
  dump() {
    return Object.fromEntries(this.#m);
  }
}

const MIGRATE_FILES = ['codec.js', 'guard.js', 'legacy-web.js', 'migrate.js', 'zip.js', 'backup.js', 'autorun.js'];

/** Starts a fresh pretend browser and loads the migration code into it. */
function fresh() {
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange;
  globalThis.localStorage = new MemStorage();
  globalThis.window = globalThis;
  globalThis.document = globalThis.document || { dispatchEvent() {}, addEventListener() {}, documentElement: { classList: { toggle() {}, add() {}, remove() {} } }, createElement: () => ({ click() {}, remove() {}, style: {} }), body: { appendChild() {} } };
  delete globalThis.spellforgeHost;
  delete globalThis.SpellforgeStudio;
  delete globalThis.SpellforgeMigrate;
  delete globalThis.__sfLibrary;
  for (const f of MIGRATE_FILES) {
    const file = path.join(REPO, 'migrate', 'src', f);
    if (fs.existsSync(file)) vm.runInThisContext(fs.readFileSync(file, 'utf8'), { filename: file });
  }
  return globalThis.SpellforgeMigrate;
}

/** Runs one of the live app's own scripts in the pretend browser. */
function loadLive(rel) {
  const file = path.join(REPO, rel);
  vm.runInThisContext(fs.readFileSync(file, 'utf8'), { filename: file });
}

/** Reads every record of a database, for "was the old data touched?" checks. */
async function dumpDb(name) {
  const dbs = await indexedDB.databases();
  if (!dbs.some((d) => d.name === name)) return null;
  const db = await new Promise((res, rej) => {
    const r = indexedDB.open(name);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const out = { version: db.version, stores: {} };
  for (const s of db.objectStoreNames) {
    out.stores[s] = await new Promise((res, rej) => {
      const t = db.transaction(s).objectStore(s);
      const a = t.getAllKeys();
      const b = t.getAll();
      b.onsuccess = () => res(a.result.map((k, i) => [k, b.result[i]]));
      b.onerror = () => rej(b.error);
    });
  }
  db.close();
  return out;
}
async function dumpAll() {
  const out = {};
  for (const n of ['spellforge', 'spellforge-frames', 'spellforge-fonts', 'spellforge-studio']) out[n] = await dumpDb(n);
  out.localStorage = localStorage.dump();
  return JSON.stringify(out);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { REPO, MemStorage, fresh, loadLive, dumpDb, dumpAll, sleep };

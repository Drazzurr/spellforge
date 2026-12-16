'use strict';
/**
 * A small in-memory IndexedDB for tests: the parts Spellforge's storage code uses (open with
 * upgrades, stores with keyPath or autoIncrement, get/getAll/getAllKeys/add/put/delete/count,
 * cursors, key ranges, transactions that complete or abort, databases()). Requests answer
 * asynchronously, like a browser's. Not a full implementation of the standard.
 */

const typeRank = (k) => (typeof k === 'number' ? 1 : k instanceof Date ? 2 : typeof k === 'string' ? 3 : Array.isArray(k) ? 4 : 5);
function cmp(a, b) {
  const ra = typeRank(a);
  const rb = typeRank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 4) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const c = cmp(a[i], b[i]);
      if (c) return c;
    }
    return a.length - b.length;
  }
  const x = ra === 2 ? a.getTime() : a;
  const y = rb === 2 ? b.getTime() : b;
  return x < y ? -1 : x > y ? 1 : 0;
}

class IDBKeyRange {
  constructor(lower, upper, lowerOpen = false, upperOpen = false) {
    Object.assign(this, { lower, upper, lowerOpen, upperOpen });
  }
  static lowerBound(v, open = false) {
    return new IDBKeyRange(v, undefined, open, false);
  }
  static upperBound(v, open = false) {
    return new IDBKeyRange(undefined, v, false, open);
  }
  static bound(l, u, lo = false, uo = false) {
    return new IDBKeyRange(l, u, lo, uo);
  }
  static only(v) {
    return new IDBKeyRange(v, v, false, false);
  }
  includes(k) {
    if (this.lower !== undefined) {
      const c = cmp(k, this.lower);
      if (c < 0 || (c === 0 && this.lowerOpen)) return false;
    }
    if (this.upper !== undefined) {
      const c = cmp(k, this.upper);
      if (c > 0 || (c === 0 && this.upperOpen)) return false;
    }
    return true;
  }
}
const inQuery = (q, k) => q == null || (q instanceof IDBKeyRange ? q.includes(k) : cmp(q, k) === 0);
const later = (fn) => setTimeout(fn, 0);
const clone = (v) => {
  try {
    return structuredClone(v);
  } catch {
    return v;
  }
};
const domErr = (name, message) => Object.assign(new Error(message), { name });

class Names {
  constructor(map) {
    this.map = map;
  }
  contains(n) {
    return this.map.has(n);
  }
  get length() {
    return this.map.size;
  }
  item(i) {
    return [...this.map.keys()].sort()[i] ?? null;
  }
  [Symbol.iterator]() {
    return [...this.map.keys()].sort()[Symbol.iterator]();
  }
}

class Request {
  constructor(source, tx) {
    Object.assign(this, { source, transaction: tx, result: undefined, error: null, onsuccess: null, onerror: null, readyState: 'pending' });
  }
}

class Transaction {
  constructor(db, names, mode) {
    Object.assign(this, { db, mode, error: null, oncomplete: null, onerror: null, onabort: null });
    this.names = names;
    this.pending = 0;
    this.done = false;
    this.aborted = false;
    this.scheduleEnd();
  }
  objectStore(name) {
    if (!this.names.includes(name) || !this.db._data.stores.has(name)) throw domErr('NotFoundError', `No store ${name}`);
    return new ObjectStore(this, name);
  }
  run(source, fn) {
    if (this.done) throw domErr('TransactionInactiveError', 'The transaction has finished.');
    const req = new Request(source, this);
    this.pending++;
    later(() => {
      if (this.aborted) {
        this.pending--;
        return;
      }
      try {
        req.result = fn(req);
        req.readyState = 'done';
        req.onsuccess?.({ target: req });
      } catch (err) {
        req.readyState = 'done';
        req.error = err;
        let prevented = false;
        req.onerror?.({ target: req, preventDefault: () => (prevented = true) });
        if (!prevented) this.abort(err);
      }
      this.pending--;
      this.scheduleEnd();
    });
    return req;
  }
  scheduleEnd() {
    later(() => {
      if (this.done || this.pending) return;
      later(() => {
        if (this.done || this.pending) return;
        this.done = true;
        if (!this.aborted) this.oncomplete?.({ target: this });
      });
    });
  }
  abort(err = domErr('AbortError', 'The transaction was aborted.')) {
    if (this.done) return;
    this.aborted = true;
    this.done = true;
    this.error = err;
    if (this.mode === 'versionchange') this.db._abortUpgrade?.();
    later(() => {
      this.onerror?.({ target: this });
      this.onabort?.({ target: this });
    });
  }
}

class ObjectStore {
  constructor(tx, name) {
    this.transaction = tx;
    this.name = name;
    this.s = tx.db._data.stores.get(name);
    this.keyPath = this.s.keyPath;
    this.autoIncrement = this.s.autoIncrement;
  }
  sorted(q) {
    return [...this.s.rows.keys()].filter((k) => inQuery(q, k)).sort(cmp);
  }
  write() {
    if (this.transaction.mode === 'readonly') throw domErr('ReadOnlyError', 'readonly transaction');
  }
  keyOf(value, key) {
    if (this.keyPath != null) {
      const k = String(this.keyPath)
        .split('.')
        .reduce((o, p) => (o == null ? undefined : o[p]), value);
      if (k !== undefined) return k;
      if (this.autoIncrement) {
        const n = this.s.next++;
        value[this.keyPath] = n;
        return n;
      }
      throw domErr('DataError', 'No key');
    }
    if (key !== undefined) {
      if (typeof key === 'number' && this.autoIncrement && key >= this.s.next) this.s.next = Math.floor(key) + 1;
      return key;
    }
    if (this.autoIncrement) return this.s.next++;
    throw domErr('DataError', 'No key');
  }
  get(q) {
    return this.transaction.run(this, () => {
      const k = this.sorted(q)[0];
      return k === undefined ? undefined : clone(this.s.rows.get(k));
    });
  }
  getAll(q, count) {
    return this.transaction.run(this, () => this.sorted(q).slice(0, count || undefined).map((k) => clone(this.s.rows.get(k))));
  }
  getAllKeys(q, count) {
    return this.transaction.run(this, () => this.sorted(q).slice(0, count || undefined));
  }
  count(q) {
    return this.transaction.run(this, () => this.sorted(q).length);
  }
  add(value, key) {
    this.write();
    const v = clone(value);
    return this.transaction.run(this, () => {
      const k = this.keyOf(v, key);
      if (this.s.rows.has(k)) throw domErr('ConstraintError', 'Key already exists');
      this.s.rows.set(k, v);
      return k;
    });
  }
  put(value, key) {
    this.write();
    const v = clone(value);
    return this.transaction.run(this, () => {
      const k = this.keyOf(v, key);
      this.s.rows.set(k, v);
      return k;
    });
  }
  delete(q) {
    this.write();
    return this.transaction.run(this, () => {
      for (const k of this.sorted(q)) this.s.rows.delete(k);
    });
  }
  clear() {
    this.write();
    return this.transaction.run(this, () => this.s.rows.clear());
  }
  openCursor(q, direction = 'next') {
    const keys = this.sorted(q);
    if (direction === 'prev') keys.reverse();
    let i = 0;
    const store = this;
    const tx = this.transaction;
    const req = new Request(this, tx);
    const step = () => {
      tx.pending++;
      later(() => {
        tx.pending--;
        if (tx.aborted) return;
        while (i < keys.length && !store.s.rows.has(keys[i])) i++;
        if (i >= keys.length) req.result = null;
        else {
          const k = keys[i];
          req.result = {
            key: k,
            primaryKey: k,
            value: clone(store.s.rows.get(k)),
            continue() {
              i++;
              step();
            },
            delete() {
              store.write();
              store.s.rows.delete(k);
              return new Request(store, tx);
            },
            update(v) {
              store.write();
              store.s.rows.set(k, clone(v));
              return new Request(store, tx);
            },
          };
        }
        req.onsuccess?.({ target: req });
        tx.scheduleEnd();
      });
    };
    step();
    return req;
  }
}

class Database {
  constructor(factory, name, data) {
    Object.assign(this, { factory, name, _data: data, onversionchange: null, closed: false });
  }
  get version() {
    return this._data.version;
  }
  get objectStoreNames() {
    return new Names(this._data.stores);
  }
  createObjectStore(name, { keyPath = null, autoIncrement = false } = {}) {
    if (this._data.stores.has(name)) throw domErr('ConstraintError', `Store ${name} exists`);
    this._data.stores.set(name, { keyPath, autoIncrement, rows: new Map(), next: 1 });
    return { name, keyPath, autoIncrement };
  }
  deleteObjectStore(name) {
    this._data.stores.delete(name);
  }
  transaction(names, mode = 'readonly') {
    if (this.closed) throw domErr('InvalidStateError', 'The database is closed.');
    const list = Array.isArray(names) ? names : [names];
    for (const n of list) if (!this._data.stores.has(n)) throw domErr('NotFoundError', `No store ${n}`);
    return new Transaction(this, list, mode);
  }
  close() {
    this.closed = true;
  }
}

class IDBFactory {
  constructor() {
    this.dbs = new Map(); // name -> { version, stores }
  }
  databases() {
    return Promise.resolve([...this.dbs].map(([name, d]) => ({ name, version: d.version })));
  }
  deleteDatabase(name) {
    const req = new Request(null, null);
    later(() => {
      this.dbs.delete(name);
      req.onsuccess?.({ target: req });
    });
    return req;
  }
  open(name, version) {
    const req = new Request(null, null);
    later(() => {
      const existing = this.dbs.get(name);
      const oldVersion = existing ? existing.version : 0;
      const want = version === undefined ? oldVersion || 1 : version;
      if (want < oldVersion) {
        req.error = domErr('VersionError', 'Lower version');
        req.onerror?.({ target: req, preventDefault() {} });
        return;
      }
      if (want === oldVersion) {
        req.result = new Database(this, name, existing);
        req.onsuccess?.({ target: req });
        return;
      }
      // Upgrade: work on a copy of the store list, kept only if the upgrade isn't aborted.
      const data = existing ? { version: want, stores: new Map(existing.stores) } : { version: want, stores: new Map() };
      const db = new Database(this, name, data);
      let aborted = false;
      db._abortUpgrade = () => (aborted = true);
      const tx = new Transaction(db, [], 'versionchange');
      tx.names = { includes: () => true };
      req.result = db;
      req.transaction = tx;
      try {
        req.onupgradeneeded?.({ target: req, oldVersion, newVersion: want });
      } catch (err) {
        aborted = true;
      }
      const finish = () => {
        if (tx.pending) return void later(finish);
        later(() => {
          if (aborted) {
            req.result = undefined;
            req.error = domErr('AbortError', 'Version change aborted');
            req.onerror?.({ target: req, preventDefault() {} });
            return;
          }
          this.dbs.set(name, data);
          tx.done = true;
          req.transaction = null;
          req.onsuccess?.({ target: req });
        });
      };
      later(finish);
    });
    return req;
  }
}

module.exports = { IDBFactory, IDBKeyRange, cmp };

/*
 * Spellforge test version (web-next): its own corner of the shared site.
 *
 * The test version is served from the same site as the live app, so both see one localStorage,
 * one set of IndexedDB databases and one Cache Storage. This script runs first on every page
 * of the test version (launcher and editor) and, for everything loaded after it:
 *
 *  - localStorage and sessionStorage: key k is stored as 'sfn:' + k (a key that already starts
 *    with 'sfn:' is left as it is). Reads never fall back to the live app's keys; the live
 *    app's settings reach the test version through the migration's copy (see app.js).
 *    key()/length/clear() only see 'sfn:' keys.
 *  - IndexedDB: the live app's databases are never opened here.
 *      'spellforge-studio' (templates), 'spellforge-frames' (My frames) and 'spellforge-fonts'
 *      (My fonts) are served from the matching stores of 'spellforge-next', with the migration's
 *      record shape ({ id, rawRecord, source, editedAt, ... }); an edit keeps `source` and sets
 *      `editedAt`, so a later migration run never overwrites it.
 *      'spellforge' (the live card library) is refused: the test version's library code uses
 *      'spellforge-next' directly (next-store.js). deleteDatabase of a live name is refused.
 *    The engine's frame catalog cache 'spellforge-catalog' is kept as 'spellforge-next-catalog'.
 *    Other names ('spellforge-next') pass through.
 *
 * The migration itself runs in __spellforge/migrate/runner.html, a page without this script,
 * because it has to read the live app's storage as it really is.
 *
 * Exposes window.__sfn = { PREFIX, db(), realIndexedDB, nsKey(k) } for next-store.js.
 */
(function (root) {
  'use strict';
  if (root.__sfn) return;
  const PREFIX = 'sfn:';
  const TARGET = 'spellforge-next';
  const LIVE_DBS = ['spellforge', 'spellforge-studio', 'spellforge-frames', 'spellforge-fonts'];
  /** Live database -> { its store name -> the spellforge-next store that holds its records }. */
  const MAPPED = {
    'spellforge-studio': { templates: 'templates' },
    'spellforge-frames': { styles: 'frames' },
    'spellforge-fonts': { fonts: 'fonts' },
  };
  const nsKey = (k) => {
    k = String(k);
    return k.startsWith(PREFIX) ? k : PREFIX + k;
  };

  // ------------------------------------------------------------------ Web Storage
  function namespaced(real) {
    if (!real) return null;
    const own = () => {
      const out = [];
      for (let i = 0; i < real.length; i++) {
        const k = real.key(i);
        if (k != null && k.startsWith(PREFIX)) out.push(k);
      }
      return out;
    };
    const api = {
      getItem: (k) => real.getItem(nsKey(k)),
      setItem: (k, v) => real.setItem(nsKey(k), String(v)),
      removeItem: (k) => real.removeItem(nsKey(k)),
      clear: () => {
        for (const k of own()) real.removeItem(k);
      },
      key: (i) => {
        const k = own()[i];
        return k == null ? null : k.slice(PREFIX.length);
      },
      get length() {
        return own().length;
      },
    };
    // Property access (storage.foo, storage.foo = 1) behaves like getItem/setItem too.
    return new Proxy(api, {
      get(t, p) {
        if (p in t || typeof p !== 'string') return t[p];
        const v = real.getItem(nsKey(p));
        return v == null ? undefined : v;
      },
      set(t, p, v) {
        if (p in t || typeof p !== 'string') return false;
        real.setItem(nsKey(p), String(v));
        return true;
      },
      deleteProperty(t, p) {
        if (typeof p === 'string' && !(p in t)) real.removeItem(nsKey(p));
        return true;
      },
      has(t, p) {
        return p in t || (typeof p === 'string' && real.getItem(nsKey(p)) != null);
      },
    });
  }
  const realStorage = (name) => {
    try {
      return root[name] || null;
    } catch {
      return null; // storage disabled
    }
  };
  for (const name of ['localStorage', 'sessionStorage']) {
    const shim = namespaced(realStorage(name));
    if (shim) Object.defineProperty(root, name, { configurable: true, get: () => shim });
  }

  // ------------------------------------------------------------------ IndexedDB
  const realIDB = root.indexedDB;
  if (!realIDB) {
    root.__sfn = { PREFIX, TARGET, nsKey, db: () => Promise.reject(new Error('IndexedDB is not available')), realIndexedDB: null };
    return;
  }

  const rawOpen = (name, version) =>
    new Promise((resolve, reject) => {
      const r = version === undefined ? realIDB.open(name) : realIDB.open(name, version);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.onblocked = () => {}; // waits for the other connection to close (they close on versionchange)
    });

  // One shared connection to spellforge-next. The migration owns its layout: if it isn't
  // there yet, the migration's own opener creates it (SpellforgeMigrate.migrate.idbTarget).
  let current = null;
  let dbP = null;
  function db() {
    if (current) return Promise.resolve(current);
    if (!dbP) {
      dbP = (async () => {
        let d = await rawOpen(TARGET);
        if (!d.objectStoreNames.contains('cards')) {
          d.close();
          const M = root.SpellforgeMigrate && root.SpellforgeMigrate.migrate;
          if (!M) throw new Error('the migration scripts must be loaded before sfn-env.js is used');
          const T = await M.idbTarget({ indexedDB: realIDB }, TARGET);
          T.close();
          d = await rawOpen(TARGET);
        }
        // The migration may need a newer layout later: let it, and reopen next time.
        d.onversionchange = () => {
          d.close();
          if (current === d) current = null;
        };
        d.onclose = () => {
          if (current === d) current = null;
        };
        current = d;
        return d;
      })().finally(() => {
        dbP = null;
      });
    }
    return dbP;
  }

  // A tiny request object with the parts IDBRequest-style code uses.
  function fakeRequest() {
    const listeners = {};
    const req = {
      result: undefined,
      error: null,
      readyState: 'pending',
      source: null,
      transaction: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
      onblocked: null,
      addEventListener(type, fn) {
        (listeners[type] = listeners[type] || []).push(fn);
      },
      removeEventListener(type, fn) {
        listeners[type] = (listeners[type] || []).filter((f) => f !== fn);
      },
      _fire(type) {
        if (type === 'success' || type === 'error') req.readyState = 'done';
        const ev = { type, target: req, currentTarget: req, preventDefault() {}, stopPropagation() {} };
        if (typeof req[`on${type}`] === 'function') req[`on${type}`](ev);
        for (const fn of listeners[type] || []) fn(ev);
      },
    };
    return req;
  }
  const domError = (name, message) => {
    try {
      return new DOMException(message, name);
    } catch {
      const e = new Error(message);
      e.name = name;
      return e;
    }
  };
  function refused(name, what) {
    const req = fakeRequest();
    setTimeout(() => {
      req.error = domError('NotAllowedError', `The Spellforge test version never ${what} the live app's database "${name}".`);
      req._fire('error');
    }, 0);
    return req;
  }

  const unwrap = (rec) => (rec && typeof rec === 'object' && 'rawRecord' in rec ? rec.rawRecord : rec);
  /** The record as spellforge-next keeps it: the old shape whole in rawRecord, `source` kept, `editedAt` set. */
  function wrap(store, value, existing) {
    const now = Date.now();
    const base = existing && typeof existing === 'object' ? existing : {};
    const rec = {
      ...base,
      id: String(value && value.id),
      rawRecord: value,
      editedAt: Math.max(now, (base.migratedAt || 0) + 1),
      source: base.source || { app: 'spellforge-next' },
    };
    if (!('migratedAt' in rec)) rec.migratedAt = null;
    if (store === 'templates') {
      // The engine's converted copy no longer matches the edited template.
      Object.assign(rec, { name: value && value.name, createdAt: value && value.createdAt, thumb: value && value.thumb, card: null, format: null, status: 'raw' });
      delete rec.error;
    }
    return rec;
  }

  /** An IDBDatabase-like object for one of the mapped live names, backed by spellforge-next. */
  function adapterDb(name) {
    const map = MAPPED[name];
    const names = Object.keys(map);
    const storeList = {
      contains: (s) => names.includes(s),
      item: (i) => names[i] ?? null,
      get length() {
        return names.length;
      },
      [Symbol.iterator]: () => names[Symbol.iterator](),
    };
    const adb = {
      name,
      version: 1,
      objectStoreNames: storeList,
      onversionchange: null,
      onclose: null,
      close() {}, // the shared connection stays open for the other users
      createObjectStore(s) {
        if (!names.includes(s)) throw domError('NotAllowedError', `The test version keeps no "${s}" store for ${name}.`);
        return {};
      },
      transaction(stores, mode = 'readonly') {
        const list = (Array.isArray(stores) ? stores : [stores]).map(String);
        for (const s of list) if (!names.includes(s)) throw domError('NotFoundError', `No object store "${s}" in ${name}.`);
        const live = current;
        if (!live) throw domError('InvalidStateError', 'The storage was closed for an update. Reload the page.');
        const rt = live.transaction(list.map((s) => map[s]), mode === 'readwrite' ? 'readwrite' : 'readonly');
        const tx = {
          mode,
          db: adb,
          error: null,
          oncomplete: null,
          onerror: null,
          onabort: null,
          objectStoreNames: list,
          abort: () => rt.abort(),
          objectStore: (s) => {
            if (!list.includes(s)) throw domError('NotFoundError', `Store "${s}" is not part of this transaction.`);
            return wrapStore(map[s], rt.objectStore(map[s]), tx);
          },
          addEventListener(type, fn) {
            rt.addEventListener(type, () => fn({ type, target: tx }));
          },
        };
        const ev = (type) => () => {
          tx.error = rt.error || null;
          if (typeof tx[`on${type}`] === 'function') tx[`on${type}`]({ type, target: tx });
        };
        rt.oncomplete = ev('complete');
        rt.onerror = ev('error');
        rt.onabort = ev('abort');
        return tx;
      },
    };
    return adb;
  }

  function wrapStore(store, os, tx) {
    const relay = (realReq, map = (x) => x) => {
      const req = fakeRequest();
      req.source = os;
      req.transaction = tx;
      realReq.onsuccess = () => {
        try {
          req.result = map(realReq.result);
        } catch (err) {
          req.error = err;
          return req._fire('error');
        }
        req._fire('success');
      };
      realReq.onerror = () => {
        req.error = realReq.error;
        req._fire('error');
      };
      return req;
    };
    const keyOf = (k) => (typeof k === 'number' ? String(k) : k);
    return {
      name: store,
      keyPath: 'id',
      get: (k) => relay(os.get(keyOf(k)), unwrap),
      getAll: (q, n) => relay(n === undefined ? os.getAll(q === undefined ? undefined : q) : os.getAll(q, n), (rows) => (rows || []).map(unwrap)),
      getAllKeys: (q, n) => relay(n === undefined ? os.getAllKeys(q === undefined ? undefined : q) : os.getAllKeys(q, n)),
      count: (q) => relay(q === undefined ? os.count() : os.count(q)),
      delete: (k) => relay(os.delete(keyOf(k))),
      put(value) {
        if (!value || typeof value !== 'object' || value.id == null) throw domError('DataError', 'A record needs an id.');
        const req = fakeRequest();
        req.source = os;
        req.transaction = tx;
        const id = String(value.id);
        const g = os.get(id);
        g.onsuccess = () => {
          const p = os.put(wrap(store, value, g.result));
          p.onsuccess = () => {
            req.result = value.id;
            req._fire('success');
          };
          p.onerror = () => {
            req.error = p.error;
            req._fire('error');
          };
        };
        g.onerror = () => {
          req.error = g.error;
          req._fire('error');
        };
        return req;
      },
      add(value) {
        return this.put(value);
      },
    };
  }

  function adapterOpen(name) {
    const req = fakeRequest();
    db().then(
      () => {
        req.result = adapterDb(name);
        req._fire('success');
      },
      (err) => {
        req.error = err;
        req._fire('error');
      },
    );
    return req;
  }

  /**
   * Databases of the new engine that the test version keeps under its own name, so everything it
   * writes is named spellforge-next*: the frame catalog cache ('spellforge-catalog', rebuilt from
   * Card Conjurer's files when missing) is 'spellforge-next-catalog' here.
   */
  const RENAMED = { 'spellforge-catalog': 'spellforge-next-catalog' };
  const factory = {
    open(name, version) {
      name = String(name);
      if (MAPPED[name]) return adapterOpen(name);
      if (LIVE_DBS.includes(name)) return refused(name, 'opens');
      if (RENAMED[name]) name = RENAMED[name];
      return version === undefined ? realIDB.open(name) : realIDB.open(name, version);
    },
    deleteDatabase(name) {
      name = String(name);
      if (LIVE_DBS.includes(name) || MAPPED[name]) return refused(name, 'deletes');
      if (RENAMED[name]) name = RENAMED[name];
      return realIDB.deleteDatabase(name);
    },
    databases: () => (typeof realIDB.databases === 'function' ? realIDB.databases() : Promise.resolve([])),
    cmp: (a, b) => realIDB.cmp(a, b),
  };
  Object.defineProperty(root, 'indexedDB', { configurable: true, get: () => factory });

  root.__sfn = { PREFIX, TARGET, LIVE_DBS, MAPPED, nsKey, db, realIndexedDB: realIDB, wrap, unwrap };
})(typeof window !== 'undefined' ? window : globalThis);

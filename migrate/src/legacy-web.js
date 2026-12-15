/*
 * Spellforge migration: read-only reader for the current (Card Conjurer based) app's browser
 * storage. See ../STORAGE-MAP.md for what each item is.
 *
 * Rules this file keeps:
 *  - It never writes, deletes or upgrades anything. A database that doesn't exist is not
 *    created (opening one that doesn't exist is cancelled before it is made).
 *  - It reads in small batches, so a library with lots of art doesn't need all of it in memory.
 *  - localStorage is shared with other apps on the same site, so only Spellforge's and Card
 *    Conjurer's keys are read; other keys are listed by name only.
 */
(function (root) {
  const NS = (root.SpellforgeMigrate = root.SpellforgeMigrate || {});
  if (NS.legacyWeb) return;

  /** Every IndexedDB database and store the current app uses. */
  const LEGACY_DBS = {
    spellforge: ['cards', 'history', 'trash', 'state'],
    'spellforge-frames': ['styles'],
    'spellforge-fonts': ['fonts'],
    'spellforge-studio': ['templates'],
  };
  /** localStorage keys the current app or Card Conjurer write (values are read). */
  const LS_KEYS = [
    'sf-pending-writes', 'sf-decks', 'sf-sets', 'sf-favorites', 'sf-favorite-frames', 'sf-exports', 'sf-card-meta', 'sf-dash-prefs',
    'sf-deck-frame', 'sf-section', 'sf-lib-sort', 'sf-sync', 'sf-sync-state', 'sf-sync-api', 'sf-cc-missing', 'sf-tidy-at', 'sf-install-dismissed',
    'cardKeys', 'autoFrame', 'autoFit', 'autoLoadFrameVersion', 'autoframe-always-nyx', 'defaultCollector', 'enableCollectorInfo',
    'enableImportCollectorInfo', 'enableNewCollectorStyle', 'high-res', 'lockSetSymbolCode', 'lockSetSymbolURL', 'preserveArtPosition', 'set-symbol-source',
  ];
  /** Keys that hold user data (as opposed to settings or caches). */
  const LS_USER_DATA = ['sf-pending-writes', 'sf-decks', 'sf-sets', 'sf-favorites', 'sf-favorite-frames'];
  /**
   * localStorage keys that belong to the NEW app (the test version shares the site with the
   * old one). They start with 'sfn:' and are never read as the old app's settings.
   */
  const NEW_APP_LS_PREFIX = 'sfn:';

  const reqP = (r) => new Promise((resolve, reject) => ((r.onsuccess = () => resolve(r.result)), (r.onerror = () => reject(r.error))));

  /**
   * Opens a database only if it already exists, at whatever version it has. Resolves null if it
   * doesn't exist (and leaves it not existing).
   */
  async function openExisting(idb, name) {
    if (typeof idb.databases === 'function') {
      try {
        const list = await idb.databases();
        if (Array.isArray(list) && !list.some((d) => d.name === name)) return null;
      } catch {}
    }
    return new Promise((resolve, reject) => {
      let wasNew = false;
      let r;
      try {
        r = idb.open(name);
      } catch (err) {
        return reject(err);
      }
      r.onupgradeneeded = () => {
        // Only happens when the database doesn't exist yet: cancel, so it is never created.
        wasNew = true;
        try {
          r.transaction.abort();
        } catch {}
      };
      r.onsuccess = () => {
        if (wasNew) {
          r.result.close();
          return resolve(null);
        }
        const db = r.result;
        // Never hold up the old app if it wants to upgrade its own database.
        db.onversionchange = () => db.close();
        resolve(db);
      };
      r.onerror = (e) => {
        if (wasNew) {
          if (e && e.preventDefault) e.preventDefault();
          return resolve(null);
        }
        reject(r.error);
      };
      r.onblocked = () => {}; // we never ask for a new version, so nothing waits on this
    });
  }

  /**
   * Reads one store in batches: yields [{ key, value }] arrays. Each batch is its own short
   * read-only transaction, so other tabs keep working and nothing waits on us.
   */
  async function* readStore(db, storeName, batch = 25) {
    if (!db.objectStoreNames.contains(storeName)) return;
    let after;
    let started = false;
    for (;;) {
      const t = db.transaction(storeName, 'readonly');
      const s = t.objectStore(storeName);
      const range = started ? (typeof IDBKeyRange !== 'undefined' ? IDBKeyRange : root.IDBKeyRange).lowerBound(after, true) : undefined;
      const [keys, values] = await Promise.all([reqP(s.getAllKeys(range, batch)), reqP(s.getAll(range, batch))]);
      if (!keys.length) return;
      yield keys.map((key, i) => ({ key, value: values[i] }));
      if (keys.length < batch) return;
      after = keys[keys.length - 1];
      started = true;
    }
  }

  async function storeInfo(db, storeName) {
    if (!db.objectStoreNames.contains(storeName)) return null;
    const s = db.transaction(storeName, 'readonly').objectStore(storeName);
    return { keyPath: s.keyPath, autoIncrement: s.autoIncrement, count: await reqP(s.count()) };
  }

  /** Reads the Spellforge keys of localStorage. Never writes. */
  function readLocalStorage(ls) {
    const values = {};
    const others = [];
    const cards = {};
    if (!ls) return { values, cards, others };
    let n = 0;
    try {
      n = ls.length;
    } catch {}
    const keys = [];
    for (let i = 0; i < n; i++) {
      try {
        const k = ls.key(i);
        if (k != null) keys.push(k);
      } catch {}
    }
    for (const k of keys) {
      let v = null;
      try {
        v = ls.getItem(k);
      } catch {}
      if (v == null) continue;
      if (k.startsWith(NEW_APP_LS_PREFIX)) continue; // the new app's own keys, not the old app's
      if (LS_KEYS.includes(k) || k.startsWith('sf-')) values[k] = v;
      else if (NS.codec.looksLikeCard(v)) cards[k] = v; // a Card Conjurer save outside the library
      else others.push(k);
    }
    return { values, cards, others };
  }

  /**
   * Opens every legacy source. Returns { dbs: { name: IDBDatabase|null }, ls, close() }.
   * `env` = { indexedDB, localStorage } (defaults to the page's own).
   */
  async function open(env = {}) {
    const idb = env.indexedDB || root.indexedDB;
    const dbs = {};
    const errors = [];
    for (const name of Object.keys(LEGACY_DBS)) {
      try {
        dbs[name] = await openExisting(idb, name);
      } catch (err) {
        dbs[name] = null;
        errors.push({ where: name, message: String((err && err.message) || err) });
      }
    }
    let lsObj = null;
    try {
      lsObj = env.localStorage || root.localStorage;
    } catch {}
    const ls = readLocalStorage(lsObj);
    return {
      dbs,
      ls,
      errors,
      readStore: (dbName, store, batch) => (dbs[dbName] ? readStore(dbs[dbName], store, batch) : (async function* () {})()),
      /** One record by its key (read-only), or null. */
      get: async (dbName, store, key) => {
        const db = dbs[dbName];
        if (!db || !db.objectStoreNames.contains(store)) return null;
        return (await reqP(db.transaction(store, 'readonly').objectStore(store).get(key))) ?? null;
      },
      /** Every key of a store (no values). */
      keys: async (dbName, store) => {
        const db = dbs[dbName];
        if (!db || !db.objectStoreNames.contains(store)) return [];
        return reqP(db.transaction(store, 'readonly').objectStore(store).getAllKeys());
      },
      close() {
        for (const d of Object.values(dbs)) if (d) d.close();
      },
    };
  }

  /** What is there: counts per store and the localStorage keys found. Read-only. */
  async function inventory(env = {}) {
    const src = await open(env);
    try {
      const out = { takenAt: Date.now(), databases: {}, localStorage: Object.keys(src.ls.values).sort(), looseCards: Object.keys(src.ls.cards).sort(), otherKeys: src.ls.others.length, errors: src.errors };
      for (const [name, stores] of Object.entries(LEGACY_DBS)) {
        const db = src.dbs[name];
        out.databases[name] = db ? { exists: true, version: db.version, stores: {} } : { exists: false };
        if (db) for (const s of stores) out.databases[name].stores[s] = await storeInfo(db, s);
      }
      // After the speed update, older versions are 'hist:' rows in the state store.
      const main = src.dbs.spellforge;
      if (main && main.objectStoreNames.contains('state')) {
        const range = (root.IDBKeyRange || IDBKeyRange).bound('hist:', 'hist:\uffff');
        out.databases.spellforge.versionsInState = await reqP(main.transaction('state', 'readonly').objectStore('state').count(range));
      }
      return out;
    } finally {
      src.close();
    }
  }

  /**
   * A cheap fingerprint of the old storage, to skip a full read when nothing changed since
   * the last run. Reads card names (not cards), each store's count and first/last key, the
   * library's keys (card names and version keys), the auto-save's time and the Spellforge
   * localStorage values. Saving or editing a card always
   * changes it (a new version is filed under a new key); a few in-place changes (for example
   * moving a card to a collection from Home) don't, which is why start() still does a full
   * read at least once a day.
   */
  async function signature(env = {}) {
    const src = await open(env);
    try {
      const parts = [];
      const edge = (store, dir) =>
        new Promise((res) => {
          const r = store.openKeyCursor(null, dir);
          r.onsuccess = () => res(r.result ? JSON.stringify(r.result.key) : '-');
          r.onerror = () => res('?');
        });
      for (const [name, stores] of Object.entries(LEGACY_DBS)) {
        const db = src.dbs[name];
        if (!db) {
          parts.push(`${name}:none`);
          continue;
        }
        for (const s of stores) {
          if (!db.objectStoreNames.contains(s)) continue;
          const st = db.transaction(s, 'readonly').objectStore(s);
          const [count, first, last] = await Promise.all([reqP(st.count()), edge(st, 'next'), edge(st, 'prev')]);
          parts.push(`${name}/${s}:${count}:${first}:${last}`);
          // The library's own stores: every key (names and version keys only, no card text),
          // so a new version shows even when an old one was pruned to make room.
          if (name === 'spellforge') parts.push(NS.codec.fingerprint(JSON.stringify(await reqP(db.transaction(s, 'readonly').objectStore(s).getAllKeys()))));
          if (name === 'spellforge' && s === 'state') {
            const a = await reqP(db.transaction(s, 'readonly').objectStore(s).get('autosave')).catch(() => null);
            parts.push(`autosave:${(a && a.savedAt) || 0}`);
          }
        }
      }
      parts.push(NS.codec.fingerprint(JSON.stringify([src.ls.values, src.ls.cards])));
      return NS.codec.fingerprint(parts.join('|'));
    } finally {
      src.close();
    }
  }

  /** A full encoded copy of every legacy item (used by backups). Read-only. */
  async function snapshot(env = {}) {
    const src = await open(env);
    try {
      const snap = {
        format: 'spellforge-snapshot',
        version: 1,
        takenAt: new Date().toISOString(),
        origin: (root.location && root.location.origin) || null,
        idb: {},
        localStorage: src.ls.values,
        looseCards: src.ls.cards,
        otherLocalStorageKeys: src.ls.others.length,
        errors: src.errors,
      };
      for (const [name, stores] of Object.entries(LEGACY_DBS)) {
        const db = src.dbs[name];
        if (!db) continue;
        const entry = { version: db.version, stores: {} };
        for (const s of stores) {
          const info = await storeInfo(db, s);
          if (!info) continue;
          const rows = [];
          for await (const batch of readStore(db, s)) for (const r of batch) rows.push({ key: await NS.codec.encode(r.key), value: await NS.codec.encode(r.value) });
          entry.stores[s] = { keyPath: info.keyPath, autoIncrement: info.autoIncrement, rows };
        }
        snap.idb[name] = entry;
      }
      return snap;
    } finally {
      src.close();
    }
  }

  /**
   * The same interface as open(), but over a snapshot (a backup file, or a desktop app's
   * browser storage copied out). Lets one migration code path handle every source.
   */
  function fromSnapshot(snap) {
    const dbs = {};
    for (const [name, entry] of Object.entries(snap.idb || {})) dbs[name] = entry;
    return {
      dbs,
      ls: { values: { ...(snap.localStorage || {}) }, cards: { ...(snap.looseCards || {}) }, others: [] },
      errors: [],
      unreadable: Array.isArray(snap.unreadable) ? snap.unreadable : [],
      readStore: (dbName, store, batch = 25) =>
        (async function* () {
          const rows = dbs[dbName]?.stores?.[store]?.rows || [];
          for (let i = 0; i < rows.length; i += batch) yield rows.slice(i, i + batch).map((r) => ({ key: NS.codec.decode(r.key), value: NS.codec.decode(r.value) }));
        })(),
      close() {},
    };
  }

  NS.legacyWeb = { LEGACY_DBS, LS_KEYS, LS_USER_DATA, NEW_APP_LS_PREFIX, open, openExisting, readStore, inventory, signature, snapshot, fromSnapshot, readLocalStorage };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS.legacyWeb;
})(typeof globalThis !== 'undefined' ? globalThis : this);

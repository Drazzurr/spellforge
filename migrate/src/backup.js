/*
 * Spellforge migration: full backups.
 *
 *   createBackup()   one file with everything: the old app's storage (cards, versions,
 *                    deleted cards, auto-save, templates, My frames, My fonts, decks,
 *                    collections, favorites, settings) and the new app's storage.
 *   restoreBackup()  brings a backup into the new app's storage. It only adds: nothing
 *                    already there is overwritten or deleted. Where both have a different
 *                    copy, both are kept (the backup's goes into history / beside it).
 *   keepStorage()    asks the browser to keep this site's storage when space runs low.
 *
 * The GitHub key inside Sync settings is left out of backups (a backup is a file people
 * copy around). Sync just asks for it again after a restore.
 */
(function (root) {
  const NS = (root.SpellforgeMigrate = root.SpellforgeMigrate || {});
  if (NS.backup) return;
  const { encode, decode, fingerprint } = NS.codec;

  const FORMAT = 'spellforge-backup';
  const VERSION = 1;
  const SECRET_KEYS = ['token'];

  /** Removes secrets from a Sync settings value (a JSON string). */
  function scrubSync(value) {
    try {
      const o = JSON.parse(value);
      if (o && typeof o === 'object') {
        let changed = false;
        for (const k of SECRET_KEYS)
          if (k in o) {
            delete o[k];
            changed = true;
          }
        return changed ? JSON.stringify({ ...o, tokenRemovedForBackup: true }) : value;
      }
    } catch {}
    return value;
  }

  async function keepStorage() {
    const s = root.navigator && root.navigator.storage;
    if (!s || !s.persist) return { supported: false, persisted: false };
    let persisted = false;
    try {
      persisted = (await s.persisted?.()) || (await s.persist());
    } catch {}
    return { supported: true, persisted: !!persisted };
  }

  /** Reads every record of the new storage (encoded for JSON). */
  async function dumpTarget(env, name) {
    const idb = env.indexedDB || root.indexedDB;
    const db = await NS.legacyWeb.openExisting(idb, name);
    if (!db) return null;
    try {
      const out = { name, version: db.version, stores: {} };
      for (const s of db.objectStoreNames) {
        const rows = [];
        for await (const batch of NS.legacyWeb.readStore(db, s)) for (const r of batch) rows.push(await encode(r.value));
        out.stores[s] = rows;
      }
      return out;
    } finally {
      db.close();
    }
  }

  /**
   * Makes a backup. Returns { blob, filename, summary }. `targetName` is the new app's
   * database (left out if it doesn't exist yet).
   */
  async function createBackup({ env = {}, targetName = null, app = null } = {}) {
    const snap = await NS.legacyWeb.snapshot(env);
    if (snap.localStorage['sf-sync']) snap.localStorage['sf-sync'] = scrubSync(snap.localStorage['sf-sync']);
    const next = targetName ? await dumpTarget(env, targetName) : null;
    if (next && next.stores.settings) for (const r of next.stores.settings) if (r && r.key === 'sf-sync' && typeof r.value === 'string') r.value = scrubSync(r.value);
    const summary = summarize(snap, next);
    const doc = { format: FORMAT, version: VERSION, createdAt: new Date().toISOString(), app, summary, legacy: snap, next };
    // Built in parts so a big library doesn't need one giant string.
    const parts = ['{"format":', JSON.stringify(FORMAT), ',"version":', String(VERSION), ',"createdAt":', JSON.stringify(doc.createdAt), ',"app":', JSON.stringify(app), ',"summary":', JSON.stringify(summary), ',"legacy":', JSON.stringify(snap), ',"next":', JSON.stringify(next), '}'];
    const blob = new Blob(parts, { type: 'application/json' });
    const day = doc.createdAt.slice(0, 10);
    return { blob, filename: `Spellforge backup ${day}.sfbackup`, summary, doc };
  }

  function summarize(snap, next) {
    const rows = (db, s) => (snap.idb[db] && snap.idb[db].stores[s] ? snap.idb[db].stores[s].rows.length : 0);
    return {
      cards: rows('spellforge', 'cards') + Object.keys(snap.looseCards || {}).length,
      // Before the speed update versions sit in 'history'; after it, in 'hist:' state rows.
      versions: rows('spellforge', 'history') + (snap.idb.spellforge && snap.idb.spellforge.stores.state ? snap.idb.spellforge.stores.state.rows.filter((r) => typeof r.key === 'string' && r.key.startsWith('hist:')).length : 0),
      deleted: rows('spellforge', 'trash'),
      templates: rows('spellforge-studio', 'templates'),
      frames: rows('spellforge-frames', 'styles'),
      fonts: rows('spellforge-fonts', 'fonts'),
      settings: Object.keys(snap.localStorage || {}).length,
      newAppCards: next && next.stores.cards ? next.stores.cards.length : 0,
    };
  }

  /** Reads a backup file's contents (a string, Blob/File or parsed object) and checks it. */
  async function readBackup(input) {
    let doc = input;
    if (typeof Blob !== 'undefined' && input instanceof Blob) doc = await input.text();
    if (typeof doc === 'string') doc = JSON.parse(doc);
    if (!doc || doc.format !== FORMAT) throw new Error('This file is not a Spellforge backup.');
    if (doc.version > VERSION) throw new Error('This backup was made by a newer Spellforge. Update the app, then restore it.');
    return doc;
  }

  /**
   * Restores a backup into the new app's storage. Adds only; never overwrites or deletes.
   * Returns the migration report plus counts of new-app records restored.
   */
  async function restoreBackup(input, { env = {}, targetName, converter = null } = {}) {
    const doc = await readBackup(input);
    const target = await NS.migrate.idbTarget(env, targetName);
    try {
      // 1. The old app's part goes through the normal migration (same guarantees).
      const report = doc.legacy ? await NS.migrate.run({ source: NS.legacyWeb.fromSnapshot(doc.legacy), target, converter, label: 'backup file', metaKey: 'run:backup' }) : null;
      // 2. The new app's part is merged record by record.
      const merged = { added: 0, kept: 0, same: 0 };
      // Same item if the saved content matches (bookkeeping like migratedAt differs per device).
      const content = (r) => JSON.stringify(r.raw ?? r.rawRecord ?? r.value ?? r);
      const sameContent = (a, b) => content(a) === content(b);
      if (doc.next && doc.next.stores) {
        for (const [store, rows] of Object.entries(doc.next.stores)) {
          if (store === 'meta' || !NS.migrate.TARGET_STORES[store]) continue;
          const idField = NS.migrate.TARGET_STORES[store];
          for (const encoded of rows) {
            const rec = decode(encoded);
            if (!rec || rec[idField] == null) continue;
            const have = await target.get(store, rec[idField]);
            if (!have) {
              await target.put(store, rec);
              merged.added++;
            } else if (sameContent(have, rec)) {
              merged.same++;
            } else if (store === 'cards') {
              // Both have this card with different text: keep ours, file the backup's as a version.
              await target.put('history', { id: `backup:${rec.key}:${fingerprint(rec.raw || '')}`, key: rec.key, raw: rec.raw, savedAt: rec.savedAt || 0, source: { note: 'from a backup file', fingerprint: fingerprint(rec.raw || '') } });
              merged.kept++;
            } else {
              await target.put(store, { ...rec, [idField]: `${rec[idField]}~backup~${fingerprint(JSON.stringify(rec))}` });
              merged.kept++;
            }
          }
        }
      }
      return { report, merged, summary: doc.summary };
    } finally {
      target.close();
    }
  }

  /** Browser download of a backup (Settings button). */
  function download(blob, filename) {
    const a = root.document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    root.document.body.appendChild(a);
    a.click();
    setTimeout(() => (URL.revokeObjectURL(a.href), a.remove()), 4000);
  }

  NS.backup = { FORMAT, VERSION, createBackup, readBackup, restoreBackup, keepStorage, scrubSync, download, summarize };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS.backup;
})(typeof globalThis !== 'undefined' ? globalThis : this);

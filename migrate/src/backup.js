/*
 * Spellforge migration: full backups.
 *
 *   createBackup()   one file with everything: the new app's storage and the old app's
 *                    storage (cards, versions, deleted cards, auto-save, templates, My frames,
 *                    My fonts, decks, collections, favorites, settings).
 *   restoreBackup()  brings a backup into the new app's storage. It only adds: nothing
 *                    already there is replaced or deleted. Where both have a different copy,
 *                    ours stays and the backup's is kept beside it (as a version of the card,
 *                    or in the 'superseded' store).
 *   keepStorage()    asks the browser to keep this site's storage when space runs low.
 *
 * File format (version 2): one JSON object per line, so a backup of any size can be written
 * and read back a record at a time (one big JSON string stops working past about 512 MB).
 *   line 1        { format, version: 2, layout: 'lines', createdAt, app }
 *   line 2        { t: 'ls', values, looseCards, otherLocalStorageKeys, origin, takenAt, errors, unreadable }
 *   then          { t: 'next', name, version } and { t: 'n', s: <store>, v: <record> } (the new app's storage)
 *   then          { t: 'db', db, version }, { t: 'store', db, s, keyPath, autoIncrement } and
 *                 { t: 'r', db, s, k: <key>, v: <value>, ref? } (the old app's storage)
 *   last          { t: 'end', summary, lines }
 * Values are encoded with codec.js. A big card text that is already in the new app's part is
 * written once: the old app's row then has `ref` (the text's fingerprint) and json: null.
 * Version 1 files (one JSON document) are still read.
 *
 * The GitHub key inside Sync settings is left out of backups (a backup is a file people
 * copy around). Sync just asks for it again after a restore.
 */
(function (root) {
  const NS = (root.SpellforgeMigrate = root.SpellforgeMigrate || {});
  if (NS.backup) return;
  const { encode, decode, fingerprint } = NS.codec;

  const FORMAT = 'spellforge-backup';
  const VERSION = 2;
  const SECRET_KEYS = ['token'];
  /** The old app's databases and stores (STORAGE-MAP.md): the only ones read back from a file. */
  const LEGACY_STORES = { spellforge: ['cards', 'history', 'trash', 'state'], 'spellforge-studio': ['templates'], 'spellforge-frames': ['styles'], 'spellforge-fonts': ['fonts'] };
  /** Texts shorter than this are simply written twice (a reference would save nothing). */
  const REF_MIN = 2048;
  /** Lines are gathered into Blob parts of about this many characters. */
  const PART_CHARS = 8 * 1024 * 1024;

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
  const scrubValues = (values) => {
    const out = { ...(values || {}) };
    if (typeof out['sf-sync'] === 'string') out['sf-sync'] = scrubSync(out['sf-sync']);
    return out;
  };

  async function keepStorage() {
    const s = root.navigator && root.navigator.storage;
    if (!s || !s.persist) return { supported: false, persisted: false };
    let persisted = false;
    try {
      persisted = (await s.persisted?.()) || (await s.persist());
    } catch {}
    return { supported: true, persisted: !!persisted };
  }

  // ------------------------------------------------------------------ writing
  const emptySummary = () => ({ cards: 0, versions: 0, deleted: 0, templates: 0, frames: 0, fonts: 0, settings: 0, newAppCards: 0 });
  function countRow(sum, db, s, key) {
    if (db === 'spellforge' && s === 'cards') sum.cards++;
    else if (db === 'spellforge' && s === 'history') sum.versions++;
    else if (db === 'spellforge' && s === 'trash') sum.deleted++;
    else if (db === 'spellforge' && s === 'state' && typeof key === 'string' && key.startsWith('hist:')) sum.versions++;
    else if (db === 'spellforge-studio' && s === 'templates') sum.templates++;
    else if (db === 'spellforge-frames' && s === 'styles') sum.frames++;
    else if (db === 'spellforge-fonts' && s === 'fonts') sum.fonts++;
  }
  /** The card text inside an old-app row that may be shared with the new app's part. */
  const sharedText = (db, s, key, value) => {
    if (db !== 'spellforge' || !value || typeof value.json !== 'string' || value.json.length < REF_MIN) return null;
    if (s === 'cards' || s === 'history' || s === 'trash') return value.json;
    if (s === 'state' && typeof key === 'string' && key.startsWith('hist:')) return value.json;
    return null;
  };

  /**
   * The old app's storage as a stream for the writer: reads the browser's databases one batch
   * at a time (read-only). Rows come out encoded.
   */
  async function liveLegacy(env = {}) {
    const src = await NS.legacyWeb.open(env);
    const dbs = [];
    for (const [name, stores] of Object.entries(NS.legacyWeb.LEGACY_DBS)) {
      const db = src.dbs[name];
      if (!db) continue;
      const list = [];
      for (const s of stores) {
        if (!db.objectStoreNames.contains(s)) continue;
        const st = db.transaction(s, 'readonly').objectStore(s);
        list.push({
          name: s,
          keyPath: st.keyPath,
          autoIncrement: st.autoIncrement,
          rows: (async function* () {
            for await (const batch of NS.legacyWeb.readStore(db, s)) for (const r of batch) yield { key: r.key, value: r.value, k: await encode(r.key), v: await encode(r.value) };
          })(),
        });
      }
      dbs.push({ name, version: db.version, stores: list });
    }
    return {
      ls: { values: src.ls.values, looseCards: src.ls.cards, otherLocalStorageKeys: src.ls.others.length, errors: src.errors, unreadable: [], origin: (root.location && root.location.origin) || null, takenAt: new Date().toISOString() },
      dbs,
      close: () => src.close(),
    };
  }

  /** The same over a snapshot already in memory (desktop command, version 1 files). */
  function snapshotLegacy(snap) {
    const dbs = Object.entries(snap.idb || {}).map(([name, entry]) => ({
      name,
      version: entry.version,
      stores: Object.entries(entry.stores || {}).map(([s, st]) => ({
        name: s,
        keyPath: st.keyPath,
        autoIncrement: st.autoIncrement,
        rows: (function* () {
          for (const r of st.rows || []) yield { key: decode(r.key), value: decode(r.value), k: r.key, v: r.value };
        })(),
      })),
    }));
    const ls = { values: snap.localStorage || {}, looseCards: snap.looseCards || {}, otherLocalStorageKeys: snap.otherLocalStorageKeys || 0, errors: snap.errors || [], unreadable: snap.unreadable || [], origin: snap.origin || null, takenAt: snap.takenAt || null };
    if (snap.problems) ls.problems = snap.problems;
    if (snap.transientCards) ls.transientCards = snap.transientCards;
    return { ls, dbs, close() {} };
  }

  /**
   * Yields a backup file line by line ('\n' at the end of each). `legacy` is liveLegacy() or
   * snapshotLegacy(); `targetName` the new app's database (left out if null or missing).
   */
  async function* backupLines({ legacy, env = {}, targetName = null, app = null, createdAt = new Date().toISOString() }) {
    const sum = emptySummary();
    let lines = 0;
    const out = (o) => {
      lines++;
      return JSON.stringify(o) + '\n';
    };
    try {
      yield out({ format: FORMAT, version: VERSION, layout: 'lines', createdAt, app });
      const ls = { ...legacy.ls, values: scrubValues(legacy.ls.values) };
      sum.cards += Object.keys(ls.looseCards || {}).length;
      sum.settings = Object.keys(ls.values).length;
      yield out({ t: 'ls', ...ls });

      // The new app's storage first, so a restore can take it before the old app's part.
      const shared = new Set();
      if (targetName) {
        const db = await NS.legacyWeb.openExisting(env.indexedDB || root.indexedDB, NS.migrate.checkTargetName(targetName));
        if (db) {
          try {
            yield out({ t: 'next', name: targetName, version: db.version });
            for (const s of db.objectStoreNames) {
              for await (const batch of NS.legacyWeb.readStore(db, s)) {
                for (const { value } of batch) {
                  let rec = value;
                  if (s === 'settings' && rec && rec.key === 'sf-sync' && typeof rec.value === 'string') rec = { ...rec, value: scrubSync(rec.value) };
                  if ((s === 'cards' || s === 'history' || s === 'trash') && rec && typeof rec.raw === 'string' && rec.raw.length >= REF_MIN) shared.add(fingerprint(rec.raw));
                  if (s === 'cards') sum.newAppCards++;
                  yield out({ t: 'n', s, v: await encode(rec) });
                }
              }
            }
          } finally {
            db.close();
          }
        }
      }

      for (const db of legacy.dbs) {
        yield out({ t: 'db', db: db.name, version: db.version });
        for (const st of db.stores) {
          yield out({ t: 'store', db: db.name, s: st.name, keyPath: st.keyPath, autoIncrement: st.autoIncrement });
          for await (const row of st.rows) {
            countRow(sum, db.name, st.name, row.key);
            const text = sharedText(db.name, st.name, row.key, row.value);
            const fp = text != null ? fingerprint(text) : null;
            if (fp && shared.has(fp)) yield out({ t: 'r', db: db.name, s: st.name, k: row.k, v: { ...row.v, json: null }, ref: fp });
            else yield out({ t: 'r', db: db.name, s: st.name, k: row.k, v: row.v });
          }
        }
      }
      yield out({ t: 'end', summary: sum, lines: lines + 1 });
    } finally {
      legacy.close();
    }
  }

  /** Collects lines into a Blob a part at a time (never one giant string). */
  async function linesToBlob(lines) {
    const parts = [];
    let pending = [];
    let size = 0;
    let summary = null;
    for await (const line of lines) {
      if (line.startsWith('{"t":"end"')) summary = JSON.parse(line).summary;
      pending.push(line);
      size += line.length;
      if (size >= PART_CHARS) {
        parts.push(new Blob(pending));
        pending = [];
        size = 0;
      }
    }
    if (pending.length) parts.push(new Blob(pending));
    return { blob: new Blob(parts, { type: 'application/x-ndjson' }), summary };
  }

  /**
   * Makes a backup of this browser's storage. Returns { blob, filename, summary }.
   * `targetName` is the new app's database (left out if null or it doesn't exist yet).
   */
  async function createBackup({ env = {}, targetName = null, app = null } = {}) {
    const createdAt = new Date().toISOString();
    const { blob, summary } = await linesToBlob(backupLines({ legacy: await liveLegacy(env), env, targetName, app, createdAt }));
    return { blob, filename: `Spellforge backup ${createdAt.slice(0, 10)}.sfbackup`, summary };
  }

  /** Old-style summary of a snapshot held in memory (desktop command). */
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
      newAppCards: next && next.stores && next.stores.cards ? next.stores.cards.length : 0,
    };
  }

  // ------------------------------------------------------------------ reading
  /** Splits text into lines without copying the rest of the text for every line. */
  // A line longer than any real record (a card with its art is well under this), or more lines
  // than any real backup, means the file isn't one: reading stops instead of filling memory.
  const MAX_LINE = 256 * 1024 * 1024;
  const MAX_LINES = 20 * 1000 * 1000;
  const tooLong = () => new Error("This file has a line far longer than any Spellforge backup has, so it was not read. Nothing was added from it.");
  function* splitLines(text, state) {
    let start = 0;
    for (;;) {
      const j = text.indexOf('\n', start);
      if (j < 0) break;
      if (state.carry.length + (j - start) > MAX_LINE) throw tooLong();
      const line = state.carry + text.slice(start, j);
      state.carry = '';
      start = j + 1;
      if (++state.n > MAX_LINES) throw new Error('This file has far more lines than any Spellforge backup, so reading it was stopped.');
      if (line) yield line;
    }
    if (state.carry.length + (text.length - start) > MAX_LINE) throw tooLong();
    state.carry += text.slice(start);
  }

  /**
   * A re-readable line source over a backup: a string, a Blob/File, or { lines() } (any object
   * whose lines() returns a fresh async iterator of lines, e.g. a file read with Node).
   */
  /** The backup's bytes: the file itself, or, for a zip, the first .sfbackup file inside it (needs zip.js). */
  async function blobBytes(blob) {
    const Z = NS.zip;
    if (!Z || !(await Z.isZip(blob))) return blob.stream();
    const list = await Z.entries(blob);
    const entry = list.find((e) => /\.sfbackup$/i.test(e.name) && !/(^|\/)(__MACOSX|\.)/.test(e.name)) || null;
    if (!entry) throw new Error('This zip file has no Spellforge backup in it.');
    // Nothing from a zip is ever written as a file, but a zip that looks made to cause trouble
    // (unsafe names, a backup far too big, or one that would grow without end) isn't opened.
    const G = NS.guard;
    if (!G) throw new Error('load guard.js before reading a backup: nothing is read without the safety check');
    const problem = G.zipEntryProblem(entry, list.length);
    if (problem) throw new Error(problem);
    return G.capStream(await Z.openEntry(blob, entry), entry.size);
  }

  function lineSource(input) {
    if (input && typeof input.lines === 'function') return input;
    if (typeof input === 'string')
      return {
        async *lines() {
          const state = { carry: '', n: 0 };
          yield* splitLines(input, state);
          if (state.carry) yield state.carry;
        },
      };
    if (typeof Blob !== 'undefined' && input instanceof Blob)
      return {
        async *lines() {
          const reader = (await blobBytes(input)).pipeThrough(new TextDecoderStream()).getReader();
          const state = { carry: '', n: 0 };
          try {
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              yield* splitLines(value, state);
            }
            if (state.carry) yield state.carry;
          } finally {
            reader.cancel().catch(() => {});
          }
        },
      };
    throw new Error('This file is not a Spellforge backup.');
  }

  const isBlob = (x) => typeof Blob !== 'undefined' && x instanceof Blob;

  /**
   * Opens a backup (string, Blob/File, { lines() }, or a parsed version 1 object). Returns
   * { version, createdAt, app, ls, source } where source.lines() reads it again from the start.
   * Version 1 files come back as { version: 1, doc }.
   */
  async function openBackup(input) {
    if (input && typeof input === 'object' && !isBlob(input) && typeof input.lines !== 'function') return checkV1(input);
    const source = lineSource(input);
    let head = null;
    let ls = null;
    for await (const line of source.lines()) {
      if (!head) {
        if (!line.startsWith('{"format":')) throw new Error('This file is not a Spellforge backup.');
        if (/^\{"format":"spellforge-backup","version":1[,}]/.test(line)) return checkV1(JSON.parse(line)); // a whole old file is one line
        head = JSON.parse(line);
        if (head.format !== FORMAT) throw new Error('This file is not a Spellforge backup.');
        if (head.version > VERSION) throw new Error('This backup was made by a newer Spellforge. Update the app, then restore it.');
        continue;
      }
      if (line.startsWith('{"t":"ls"')) ls = JSON.parse(line);
      break;
    }
    if (!head) throw new Error('This file is empty.');
    if (!ls) throw new Error('This backup file is cut short (its settings part is missing).');
    return { version: head.version, createdAt: head.createdAt, app: head.app, ls, source };
  }
  function checkV1(doc) {
    if (!doc || doc.format !== FORMAT) throw new Error('This file is not a Spellforge backup.');
    if (doc.version > VERSION) throw new Error('This backup was made by a newer Spellforge. Update the app, then restore it.');
    return { version: 1, createdAt: doc.createdAt, app: doc.app, doc };
  }

  /** The old app's part as an in-memory snapshot (for small parts, e.g. the desktop app's browser storage). */
  async function readLegacySnapshot(input) {
    const b = input && input.source && input.ls ? input : await openBackup(input);
    if (b.version === 1) return b.doc.legacy;
    const snap = { format: 'spellforge-snapshot', version: 1, takenAt: b.ls.takenAt, origin: b.ls.origin, idb: {}, localStorage: b.ls.values || {}, looseCards: b.ls.looseCards || {}, otherLocalStorageKeys: b.ls.otherLocalStorageKeys || 0, errors: b.ls.errors || [], unreadable: b.ls.unreadable || [] };
    let ended = false;
    // Only the old app's own databases and stores are read; anything else in the file is skipped.
    snap.idb = Object.create(null);
    const known = (db, s) => typeof db === 'string' && Object.prototype.hasOwnProperty.call(LEGACY_STORES, db) && (s === undefined || LEGACY_STORES[db].includes(s));
    for await (const line of b.source.lines()) {
      if (line.startsWith('{"t":"db"')) {
        const o = JSON.parse(line);
        if (known(o.db) && !snap.idb[o.db]) snap.idb[o.db] = { version: o.version, stores: Object.create(null) };
      } else if (line.startsWith('{"t":"store"')) {
        const o = JSON.parse(line);
        if (known(o.db, o.s) && snap.idb[o.db]) snap.idb[o.db].stores[o.s] = { keyPath: o.keyPath, autoIncrement: o.autoIncrement, rows: [] };
      } else if (line.startsWith('{"t":"r"')) {
        const o = JSON.parse(line);
        if (o.ref) throw new Error('This backup shares card text with its new-app part; restore it instead of reading the old part alone.');
        if (known(o.db, o.s) && snap.idb[o.db] && snap.idb[o.db].stores[o.s]) snap.idb[o.db].stores[o.s].rows.push({ key: o.k, value: o.v });
      } else if (line.startsWith('{"t":"end"')) ended = true;
    }
    if (!ended) throw new Error('This backup file is cut short.');
    return snap;
  }

  /** Version 1 compatibility: a document with { legacy } (the old part read into memory). */
  async function readBackup(input) {
    const b = await openBackup(input);
    if (b.version === 1) return b.doc;
    return { format: FORMAT, version: b.version, createdAt: b.createdAt, app: b.app, legacy: await readLegacySnapshot(b), summary: null, next: null };
  }

  // ------------------------------------------------------------------ restoring
  /**
   * The old app's part of a version 2 file as a migration source. Each readStore() reads the
   * file again from the start, picking out only that store's lines, so nothing big is held.
   * A row whose text was written once (ref) gets it back from where the new app's part put it.
   */
  function fileLegacySource(b, resolveRef) {
    const plain = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? o : {});
    const rejected = []; // rows that couldn't be read: quarantined by the run, as their text
    const seenBad = new Set();
    return {
      dbs: {},
      ls: { values: { ...plain(b.ls.values) }, cards: { ...plain(b.ls.looseCards) }, others: [] },
      errors: [],
      rejected,
      unreadable: Array.isArray(b.ls.unreadable) ? b.ls.unreadable : [],
      readStore: (dbName, store, batchSize = 25) =>
        (async function* () {
          const prefix = JSON.stringify({ t: 'r', db: dbName, s: store }).slice(0, -1) + ',';
          let batch = [];
          for await (const line of b.source.lines()) {
            if (!line.startsWith(prefix)) continue;
            let o;
            let value;
            try {
              o = JSON.parse(line);
              value = decode(o.v);
              if (o.ref) {
                if (!value || typeof value !== 'object' || typeof o.ref !== 'string') throw new Error('a row refers to text in a way Spellforge never writes');
                value.json = await resolveRef(o.ref);
              }
            } catch (err) {
              // One bad row doesn't stop the rest: it is kept (as its text) and reported.
              const fp = fingerprint(line);
              if (!seenBad.has(fp) && rejected.length < 10000) {
                seenBad.add(fp);
                rejected.push({ db: dbName, store, line: line.length <= 64 * 1024 * 1024 ? line : line.slice(0, 1024), message: String((err && err.message) || err).slice(0, 200) });
              }
              continue;
            }
            batch.push({ key: decode(o.k), value });
            if (batch.length >= batchSize) {
              yield batch;
              batch = [];
            }
          }
          if (batch.length) yield batch;
        })(),
      close() {},
    };
  }

  /**
   * Restores a backup into the new app's storage. Adds only; never replaces or deletes.
   * The new app's part goes first, then the old app's part through the normal migration in
   * add-only mode. Returns the migration report plus counts of new-app records restored.
   */
  async function restoreBackup(input, { env = {}, targetName, converter = null } = {}) {
    const b = await openBackup(input);
    const target = await NS.migrate.idbTarget(env, targetName);
    try {
      const where = new Map(); // text fingerprint -> [store, id, field] where that text now is
      const merged = { added: 0, kept: 0, same: 0, held: 0, dropped: 0, why: [] };
      let summary = b.version === 1 ? b.doc.summary : null;
      let ended = b.version === 1;
      const nextRows =
        b.version === 1
          ? (async function* () {
              for (const [s, rows] of Object.entries((b.doc.next && b.doc.next.stores) || {})) for (const v of rows) yield { s, v };
            })()
          : (async function* () {
              for await (const line of b.source.lines()) {
                if (line.startsWith('{"t":"n"')) {
                  let row;
                  try {
                    row = JSON.parse(line);
                  } catch (err) {
                    row = { bad: line, message: String((err && err.message) || err) };
                  }
                  yield row;
                } else if (line.startsWith('{"t":"end"')) {
                  try {
                    const o = JSON.parse(line);
                    summary = o && typeof o.summary === 'object' ? o.summary : null;
                  } catch {}
                  ended = true;
                }
              }
            })();
      const now = Date.now();
      for await (const row of nextRows) {
        let rec;
        try {
          if (row.bad !== undefined) throw new Error(row.message);
          rec = decode(row.v);
        } catch (err) {
          // A row that can't be read is kept as its text (quarantine) and the rest goes on.
          await holdRow(target, 'file', 'new-app part', { line: typeof row.bad === 'string' ? row.bad : JSON.stringify(row.v ?? null) }, [{ code: 'unreadable', where: 'new-app part', detail: String((err && err.message) || err).slice(0, 120) }], merged, now);
          continue;
        }
        await mergeNextRecord(target, row.s, rec, merged, where, now);
      }
      if (!ended) throw new Error('This backup file is cut short (it may not have finished downloading). Nothing from its old-app part was restored.');

      const resolveRef = async (fp) => {
        const at = where.get(fp);
        const rec = at && (await target.get(at[0], at[1]));
        const text = rec && (at[2] ? rec[at[2]] && rec[at[2]].raw : rec.raw);
        if (typeof text !== 'string' || fingerprint(text) !== fp) throw new Error('The backup file is missing the text of a card it refers to.');
        return text;
      };
      const source = b.version === 1 ? (b.doc.legacy ? NS.legacyWeb.fromSnapshot(b.doc.legacy) : null) : fileLegacySource(b, resolveRef);
      const report = source ? await NS.migrate.run({ source, target, converter, label: 'backup file', metaKey: 'run:backup', addOnly: true }) : null;
      return { report, merged, summary };
    } finally {
      target.close();
    }
  }

  /** Keeps a record that failed the safety check in quarantine (never replacing anything). */
  async function holdRow(target, store, itemId, rec, reasons, merged, now) {
    const G = NS.guard;
    const row = G.quarantineRow(store, itemId, rec, reasons, now, fingerprint, { from: 'backup file' });
    if (!(await target.get('quarantine', row.id))) await target.put('quarantine', row);
    merged.held++;
    if (merged.why.length < 100) merged.why.push({ store, item: row.itemId && row.itemId.slice(0, 120), why: G.describe(reasons) });
    return row;
  }

  /**
   * One record of the new app's part: added if missing; never replaces what is there. It is
   * reduced to the fields its store has and must pass the safety check (guard.js) first; one
   * that doesn't is kept in quarantine instead.
   */
  async function mergeNextRecord(target, store, rec, merged, where, now = Date.now()) {
    const G = NS.guard;
    if (!G) throw new Error('load guard.js before restoring: nothing is restored without the safety check');
    if (typeof store !== 'string' || store === 'meta' || !Object.prototype.hasOwnProperty.call(NS.migrate.TARGET_STORES, store)) {
      merged.dropped++;
      return;
    }
    const clean = G.cleanNextRecord(store, rec);
    if (!clean) {
      await holdRow(target, store, null, rec, [{ code: 'bad-shape', where: store }], merged, now);
      return;
    }
    if (clean.dropped.length) merged.dropped++;
    rec = clean.rec;
    const idField = NS.migrate.TARGET_STORES[store];
    const id = rec[idField];
    if (typeof id !== 'string' && typeof id !== 'number') {
      await holdRow(target, store, null, rec, [{ code: 'bad-shape', where: `${store} id` }], merged, now);
      return;
    }
    if (store === 'quarantine') {
      // Already held back where it came from: it stays held back here.
      if (!(await target.get('quarantine', id))) {
        await target.put('quarantine', rec);
        merged.held++;
      }
      return;
    }
    const reasons = await G.checkRecord(store, rec);
    if (reasons.length) {
      const row = await holdRow(target, store, id, rec, reasons, merged, now);
      // The old-app part may point at this text: it is found in quarantine (and held back there too).
      if (typeof rec.raw === 'string') where.set(fingerprint(rec.raw), ['quarantine', row.id, 'record']);
      return;
    }
    const content = (r) => (r && typeof r.raw === 'string' ? r.raw : JSON.stringify(r ? r.rawRecord ?? r.raw ?? r.value ?? r.record ?? null : null));
    const hasText = typeof rec.raw === 'string';
    const have = await target.get(store, id);
    if (!have) {
      await target.put(store, rec);
      merged.added++;
      if (hasText) where.set(fingerprint(rec.raw), [store, id]);
    } else if (content(have) === content(rec)) {
      merged.same++;
      if (hasText) where.set(fingerprint(rec.raw), [store, id]);
    } else if (store === 'cards') {
      // Both have this card with different text: ours stays, the backup's is filed as a version.
      const vid = NS.migrate.versionId(rec.key, rec.savedAt, rec.raw || '');
      if (!(await target.get('history', vid))) await target.put('history', { id: vid, key: rec.key, raw: rec.raw, savedAt: rec.savedAt || 0, source: { ...(rec.source || {}), note: 'from a backup file' } });
      merged.kept++;
      if (hasText) where.set(fingerprint(rec.raw), ['history', vid]);
    } else {
      const sid = `${store}\u0000${id}\u0000${fingerprint(content(rec))}`;
      if (!(await target.get('superseded', sid))) await target.put('superseded', { id: sid, store, itemId: id, record: rec, note: 'from a backup file', at: Date.now() });
      merged.kept++;
      if (hasText) where.set(fingerprint(rec.raw), ['superseded', sid, 'record']);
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

  NS.backup = { FORMAT, VERSION, createBackup, backupLines, liveLegacy, snapshotLegacy, linesToBlob, openBackup, readBackup, readLegacySnapshot, restoreBackup, lineSource, keepStorage, scrubSync, download, summarize };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS.backup;
})(typeof globalThis !== 'undefined' ? globalThis : this);

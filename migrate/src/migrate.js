/*
 * Spellforge migration: copies every card, version, deleted card, template, frame style,
 * font, deck, collection and setting from the current app's storage into the new engine's
 * storage, without touching the old storage.
 *
 * Guarantees (each one has a test in ../test):
 *  1. Read-only on old data: old databases, keys and files are never written or deleted.
 *  2. Nothing is dropped: every old item ends up in the new storage with its original text
 *     (`raw`) attached, byte for byte, even when the new engine can't convert it yet.
 *  3. Safe to rerun and resumes after an interruption: each item is written in its own small
 *     transaction and keyed by where it came from, so a second run only adds what changed.
 *  4. Never overwrites newer work: if a card was edited in the new app after it was
 *     migrated, the old app's later copy goes into that card's history instead.
 *  5. Falls back: if anything fails, the run is marked failed, and openLibrary() keeps
 *     serving cards straight from the old storage.
 *  6. Checks itself: verify() walks the old storage again and confirms every item is in
 *     the new storage with identical text.
 *
 * The new card format is the engine's business. This file only needs a converter:
 *   { id: 'spellforge-card', version: 1, convertCard(cardObject, ctx) -> newCard }
 * Without one, cards are stored raw (status 'raw') and reconvert() converts them later.
 */
(function (root) {
  const NS = (root.SpellforgeMigrate = root.SpellforgeMigrate || {});
  if (NS.migrate) return;
  const { fingerprint, looksLikeCard } = NS.codec;

  const MIGRATION_VERSION = 2;
  const TARGET_VERSION = 3; // 3: the 'quarantine' store
  /**
   * The only databases the migration may create or write. The old app's own databases
   * (spellforge, spellforge-frames, spellforge-fonts, spellforge-studio) are never targets.
   * 'spellforge-next' is the test version's copy; 'spellforge-v2' is the copy the promoted app
   * makes at the live address.
   */
  const ALLOWED_TARGETS = ['spellforge-next', 'spellforge-v2'];
  function checkTargetName(name) {
    if (!ALLOWED_TARGETS.includes(name)) throw new Error(`"${name}" is not a storage the migration may write to (allowed: ${ALLOWED_TARGETS.join(', ')})`);
    return name;
  }
  /** Card Conjurer's scratch copies: card-shaped, but not cards anyone saved. */
  const TRANSIENT_KEYS = ['__temp_current_card_state__', '__spellforge_temp__'];
  const isQuota = (err) => !!err && (err.name === 'QuotaExceededError' || /quota/i.test(String(err.message || err)));
  /** The new storage's stores. Every record keeps where it came from in `source`. */
  const TARGET_STORES = {
    cards: 'key', // { key, raw, card, format, status, error, createdAt, savedAt, editedAt, source, migratedAt }
    history: 'id', // { id, key, raw, savedAt, source }
    trash: 'id', // { id, key, raw, deletedAt, source }
    templates: 'id', // { id, name, createdAt, thumb, rawRecord, card, format, status, source }
    frames: 'id', // { id, rawRecord, source }  (My frames: the record exactly as stored)
    fonts: 'id', // { id, rawRecord, source }   (My fonts)
    settings: 'key', // { key, value, source }  (localStorage strings exactly)
    state: 'key', // { key, rawRecord, source } (auto-save, previews)
    meta: 'key', // { key:'run', ... } progress, results; 'imp:<store>\0<id>' import ledger
    superseded: 'id', // { id, store, itemId, record, note, at } copies that lost to another copy
    quarantine: 'id', // { id, store, itemId, record, reasons, at, source } failed the safety check (guard.js): kept, never loaded
  };

  const reqP = (r) => new Promise((resolve, reject) => ((r.onsuccess = () => resolve(r.result)), (r.onerror = () => reject(r.error))));

  // ------------------------------------------------------------------ target: IndexedDB
  function openTargetDb(idb, name) {
    return new Promise((resolve, reject) => {
      const r = idb.open(name, TARGET_VERSION);
      r.onupgradeneeded = () => {
        const d = r.result;
        for (const [s, keyPath] of Object.entries(TARGET_STORES)) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath });
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  /** The new storage as a tiny interface, so the desktop app can use files instead. */
  async function idbTarget(env = {}, name) {
    checkTargetName(name);
    const idb = env.indexedDB || root.indexedDB;
    const db = await openTargetDb(idb, name);
    const run = (store, mode, fn) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(store, mode);
        const out = fn(t.objectStore(store));
        t.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error || new Error('transaction aborted'));
      });
    return {
      name,
      get: (store, id) => run(store, 'readonly', (s) => s.get(id)),
      put: (store, rec) => run(store, 'readwrite', (s) => void s.put(rec)),
      /** Writes several records in one transaction (all or nothing). */
      putMany: (writes) =>
        new Promise((resolve, reject) => {
          const stores = [...new Set(writes.map((w) => w[0]))];
          const t = db.transaction(stores, 'readwrite');
          for (const [s, rec] of writes) t.objectStore(s).put(rec);
          t.oncomplete = () => resolve();
          t.onerror = () => reject(t.error);
          t.onabort = () => reject(t.error || new Error('transaction aborted'));
        }),
      all: (store) => run(store, 'readonly', (s) => s.getAll()),
      keys: (store) => run(store, 'readonly', (s) => s.getAllKeys()),
      del: (store, id) => run(store, 'readwrite', (s) => void s.delete(id)),
      /** Calls fn(record) for every record, one at a time (never the whole store in memory). */
      each: (store, fn) =>
        new Promise((resolve, reject) => {
          const t = db.transaction(store, 'readonly');
          const c = t.objectStore(store).openCursor();
          c.onsuccess = () => {
            const cur = c.result;
            if (!cur) return;
            fn(cur.value);
            cur.continue();
          };
          t.oncomplete = () => resolve();
          t.onerror = () => reject(t.error);
        }),
      close: () => db.close(),
    };
  }

  // ------------------------------------------------------------------ helpers
  const parse = (json) => {
    try {
      return JSON.parse(json);
    } catch {
      return null;
    }
  };
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : Date.parse(v || '') || 0);

  function convertWith(converter, raw, ctx) {
    if (!converter || typeof converter.convertCard !== 'function') return { card: null, format: null, status: 'raw' };
    const obj = typeof raw === 'string' ? parse(raw) : raw;
    if (!obj) return { card: null, format: null, status: 'raw', error: 'not valid JSON' };
    try {
      const card = converter.convertCard(JSON.parse(JSON.stringify(obj)), ctx);
      if (card == null) return { card: null, format: null, status: 'raw', error: 'converter returned nothing' };
      return { card, format: { id: converter.id, version: converter.version }, status: 'converted' };
    } catch (err) {
      return { card: null, format: null, status: 'raw', error: String((err && err.message) || err).slice(0, 300) };
    }
  }

  // ------------------------------------------------------------------ import ledger
  // One small meta row per item copied: which text of the old app's item was copied. It is how
  // a rerun tells "deleted in the new app" (skip it) from "new in the old app" (copy it).
  const ledgerKey = (store, id) => `imp:${store}\u0000${id}`;
  const ledgerGet = (T, store, id) => T.get('meta', ledgerKey(store, id)).catch(() => null);
  const ledgerRec = (store, id, fp, now) => ['meta', { key: ledgerKey(store, id), fp, at: now }];

  /** A copy that lost to another one: kept in the 'superseded' store, out of the app's lists. */
  function supersededRec(store, itemId, record, note, now) {
    const fp = fingerprint(contentOf(record));
    return ['superseded', { id: `${store}\u0000${itemId}\u0000${fp}`, store, itemId, record, note, at: now }];
  }
  const contentOf = (r) => (r && typeof r.raw === 'string' ? r.raw : JSON.stringify(r ? r.rawRecord ?? r.raw ?? r.value ?? null : null));
  const editedInNewApp = (r) => !!(r && r.editedAt && r.editedAt > (r.migratedAt || 0));

  // ------------------------------------------------------------------ safety check
  // Every record is checked (guard.js) just before it would be written, never on runs where
  // nothing changed. One that fails goes to the 'quarantine' store instead: kept whole, with
  // its reasons, and never listed or loaded by the new app. Nothing that was already there is
  // replaced by it, and no ledger row is written, so it is checked again on the next run.
  function guard() {
    const G = NS.guard;
    if (!G) throw new Error('load guard.js before the migration runs: nothing is copied without the safety check');
    return G;
  }
  /** Returns true (and keeps the record in quarantine) when `rec` fails the safety check. */
  async function heldBack(T, store, itemId, rec, stats, now, checked) {
    const reasons = checked || (await guard().checkRecord(store, rec));
    if (!reasons.length) return false;
    const row = guard().quarantineRow(store, itemId, rec, reasons, now, fingerprint);
    if (!(await T.get('quarantine', row.id))) await T.put('quarantine', row);
    stats.quarantined = (stats.quarantined || 0) + 1;
    if (stats.held && stats.held.length < 100) stats.held.push({ store, item: row.itemId && row.itemId.slice(0, 120), why: guard().describe(reasons) });
    return true;
  }

  /**
   * Writes the current version of a card. Handles reruns:
   *  - same text already there, or the old app's text hasn't changed since it was copied: nothing
   *    to do (converts again only if the converter is newer)
   *  - deleted in the new app since it was copied, old app unchanged: stays deleted
   *  - edited in the new app since it was copied: new app wins, old app's copy -> history
   *  - otherwise: old app's newer copy becomes current, the previous one -> history
   * With addOnly (restoring a backup) nothing current is replaced: a different text goes to
   * history, and a card the new app deleted is put back (the person asked for the restore).
   */
  async function putCurrentCard(T, converter, cand, stats, now, addOnly = false) {
    const fp = fingerprint(cand.raw);
    const existing = await T.get('cards', cand.key);
    const conv = () => convertWith(converter, cand.raw, { key: cand.key, kind: 'card' });
    const record = () => {
      const c = conv();
      if (c.status !== 'converted') stats.rawOnly++;
      return { key: cand.key, raw: cand.raw, card: c.card, format: c.format, status: c.status, error: c.error, createdAt: cand.createdAt || cand.savedAt || now, savedAt: cand.savedAt || now, editedAt: null, source: { ...cand.source, fingerprint: fp }, migratedAt: now };
    };
    const asVersion = (note) => ['history', { id: versionId(cand.key, cand.savedAt, cand.raw), key: cand.key, raw: cand.raw, savedAt: cand.savedAt || now, source: { ...cand.source, fingerprint: fp, note } }];
    // Checked only when this text is about to be written somewhere.
    const blocked = () => heldBack(T, 'cards', cand.key, { key: cand.key, raw: cand.raw, savedAt: cand.savedAt, createdAt: cand.createdAt, source: cand.source }, stats, now);
    if (typeof cand.key !== 'string' || !cand.key) {
      await heldBack(T, 'cards', cand.key, { key: cand.key, raw: cand.raw, source: cand.source }, stats, now, [{ code: 'bad-shape', where: 'card name' }]);
      return;
    }
    if (!existing) {
      const led = addOnly ? null : await ledgerGet(T, 'cards', cand.key);
      if (led && led.fp === fp) {
        stats.keptDeleted++; // deleted or renamed in the new app; the old app hasn't changed it
        return;
      }
      if (await blocked()) return;
      if (led) {
        // Deleted in the new app, then changed in the old one: kept in the new trash, not brought back.
        await T.putMany([['trash', { id: `old-app:${cand.key}\u0000${fp}`, key: cand.key, raw: cand.raw, deletedAt: now, source: { ...cand.source, fingerprint: fp, note: 'changed in the old app after it was deleted in the new one' } }], ledgerRec('cards', cand.key, fp, now)]);
        stats.conflicts++;
        return;
      }
      await T.putMany([['cards', record()], ledgerRec('cards', cand.key, fp, now)]);
      stats.cards++;
      return;
    }
    if ((existing.source && existing.source.fingerprint === fp) || existing.raw === cand.raw) {
      // Already copied (and maybe edited in the new app since). Convert again only if a newer converter is available.
      const want = converter && converter.version;
      if (existing.raw === cand.raw && want && (existing.status !== 'converted' || !existing.format || existing.format.version < want)) {
        const c = conv();
        if (c.status === 'converted') await T.put('cards', { ...existing, card: c.card, format: c.format, status: c.status, error: undefined });
      }
      stats.unchanged++;
      return;
    }
    const ledNow = addOnly ? null : await ledgerGet(T, 'cards', cand.key);
    if (ledNow && ledNow.fp === fp) {
      stats.unchanged++; // this old-app text was already dealt with on an earlier run
      return;
    }
    if (await blocked()) return;
    if (addOnly || editedInNewApp(existing)) {
      // The new app's card stays; the other copy is filed as a version of it.
      const writes = [asVersion(addOnly ? 'from a backup file' : 'changed in the old app after the card was edited in the new one')];
      if (!addOnly) writes.push(ledgerRec('cards', cand.key, fp, now));
      await T.putMany(writes);
      stats.conflicts++;
      return;
    }
    // The old app has a newer copy: it becomes current; what we had goes to history first
    // (under the same id the old app's own version of that text gets, so it is stored once).
    await T.putMany([
      ['history', { id: versionId(cand.key, existing.savedAt, existing.raw || ''), key: cand.key, raw: existing.raw, savedAt: existing.savedAt, source: { ...(existing.source || {}), note: 'replaced by a newer copy from the old app' } }],
      ['cards', { ...record(), createdAt: existing.createdAt || cand.createdAt || now }],
      ledgerRec('cards', cand.key, fp, now),
    ]);
    stats.updated++;
  }

  /**
   * Writes a non-card record (version, deleted card, template, frame, font, setting, state).
   *  - same content there, or the old app's content hasn't changed since it was copied: nothing to do
   *  - deleted in the new app since it was copied, old app unchanged: stays deleted
   *  - edited in the new app since (or restoring a backup): the new app's copy stays and the
   *    other copy goes to the 'superseded' store
   *  - otherwise the old app's copy replaces it; the replaced copy goes to 'superseded'
   *    (except previews, auto-save and settings, which the old app itself overwrites)
   */
  async function putIfNew(T, store, rec, stats, counter, now = Date.now(), addOnly = false) {
    const idField = TARGET_STORES[store];
    const id = rec[idField];
    const fp = fingerprint(contentOf(rec));
    rec = { ...rec, migratedAt: now, editedAt: null, source: { ...(rec.source || {}), fingerprint: (rec.source && rec.source.fingerprint) || fp, contentFingerprint: fp } };
    const existing = await T.get(store, id);
    if (existing && (contentOf(existing) === contentOf(rec) || (existing.source && existing.source.contentFingerprint === fp))) {
      stats.unchanged++;
      return;
    }
    if (!existing) {
      const led = addOnly ? null : await ledgerGet(T, store, id);
      if (led && led.fp === fp) {
        stats.keptDeleted++;
        return;
      }
      if (await heldBack(T, store, id, rec, stats, now)) return;
      if (led) {
        await T.putMany([supersededRec(store, id, rec, 'changed in the old app after it was deleted in the new one', now), ledgerRec(store, id, fp, now)]);
        stats.conflicts++;
        return;
      }
      await T.putMany([[store, rec], ledgerRec(store, id, fp, now)]);
      stats[counter]++;
      return;
    }
    const ledNow = addOnly ? null : await ledgerGet(T, store, id);
    if (ledNow && ledNow.fp === fp) {
      stats.unchanged++;
      return;
    }
    if (await heldBack(T, store, id, rec, stats, now)) return;
    if (addOnly || editedInNewApp(existing)) {
      const writes = [supersededRec(store, id, rec, addOnly ? 'from a backup file' : 'changed in the old app after it was edited in the new one', now)];
      if (!addOnly) writes.push(ledgerRec(store, id, fp, now));
      await T.putMany(writes);
      stats.conflicts++;
      return;
    }
    const overwrites = store === 'settings' || store === 'state';
    const writes = [];
    if (!overwrites) writes.push(supersededRec(store, id, existing, 'earlier copy, replaced by a newer one from the old app', now));
    writes.push([store, rec], ledgerRec(store, id, fp, now));
    await T.putMany(writes);
    stats[counter]++;
  }

  // ------------------------------------------------------------------ the run
  /**
   * Runs the migration. Options:
   *   source     an open legacy source (legacyWeb.open(), legacyWeb.fromSnapshot(), desktop reader)
   *   target     a target (idbTarget(), or the desktop file target)
   *   converter  the engine's card converter (optional)
   *   onProgress ({ phase, done }) => void
   * Returns the report that is also stored as meta 'run'.
   */
  async function run({ source, target: T, converter = null, onProgress = () => {}, now = Date.now(), label = 'old app', metaKey = 'run', addOnly = false }) {
    guard();
    const stats = { cards: 0, updated: 0, unchanged: 0, conflicts: 0, keptDeleted: 0, rawOnly: 0, history: 0, derived: 0, followedDeletes: 0, renames: 0, trash: 0, templates: 0, frames: 0, fonts: 0, settings: 0, state: 0, looseCards: 0, recovered: 0, journalVersions: 0, pendingDeletes: 0, quarantined: 0, held: [], errors: [] };
    const putCard = (cand) => putCurrentCard(T, converter, cand, stats, now, addOnly);
    const put = (store, rec, counter) => putIfNew(T, store, rec, stats, counter, now, addOnly);
    const prev = (await T.get('meta', metaKey).catch(() => null)) || null;
    const report = { key: metaKey, migrationVersion: MIGRATION_VERSION, status: 'running', startedAt: now, finishedAt: null, runs: ((prev && prev.runs) || 0) + 1, firstRunAt: (prev && prev.firstRunAt) || now, label, stats, converter: converter ? { id: converter.id, version: converter.version } : null };
    await T.put('meta', report);
    // The first "storage full" stops the whole run: carrying on would only keep the disk full,
    // and on a shared site that is space the old app needs for its own saves.
    let quotaHit = null;
    const step = async (phase, fn) => {
      if (quotaHit) return;
      onProgress({ phase, done: false });
      try {
        await fn();
      } catch (err) {
        if (isQuota(err)) quotaHit = { phase, message: String((err && err.message) || err) };
        stats.errors.push({ phase, message: String((err && err.message) || err) });
      }
      onProgress({ phase, done: true });
    };
    const itemError = (phase, key, err) => {
      if (isQuota(err)) throw err;
      stats.errors.push({ phase, key, message: String((err && err.message) || err) });
    };
    const ls = source.ls || { values: {}, cards: {} };

    // Library writes the old editor hadn't finished when it closed (see STORAGE-MAP).
    let journal = [];
    const j = parse(ls.values['sf-pending-writes'] || 'null');
    if (Array.isArray(j)) journal = j;
    const journalSets = new Map(); // key -> newest { json, at }
    for (const o of journal) {
      if (o && o.t === 'set' && typeof o.json === 'string' && typeof o.key === 'string') {
        const cur = journalSets.get(o.key);
        if (!cur || (o.at || 0) >= (cur.at || 0)) journalSets.set(o.key, { json: o.json, at: o.at || 0 });
      }
    }
    const looseCards = new Map(Object.entries(ls.cards || {}));
    const seenKeys = new Set();
    const seenFps = new Map(); // fingerprint of each old current card -> its name (finds renames)

    await step('cards', async () => {
      for await (const batch of source.readStore('spellforge', 'cards')) {
        for (const { value } of batch) {
          try {
            if (!value || typeof value.key !== 'string' || typeof value.json !== 'string') {
              // Unknown shape: keep it whole rather than guess (checked like any other record).
              const rec = { key: `unknown-card:${fingerprint(JSON.stringify(value) ?? String(value))}`, rawRecord: value, source: { db: 'spellforge', store: 'cards' } };
              if (!(await T.get('state', rec.key)) && !(await heldBack(T, 'state', rec.key, rec, stats, now))) await T.put('state', rec);
              continue;
            }
            seenKeys.add(value.key);
            const base = { key: value.key, raw: value.json, savedAt: value.savedAt || 0, createdAt: value.createdAt || 0, source: { db: 'spellforge', store: 'cards', savedAt: value.savedAt || 0 } };
            const pend = journalSets.get(value.key);
            const loose = looseCards.get(value.key);
            let current = base;
            const extra = [];
            if (pend && pend.json !== value.json && (pend.at || 0) >= (value.savedAt || 0)) {
              // The unfinished write is newer than what landed: that's the card as last saved.
              current = { ...base, raw: pend.json, savedAt: pend.at, source: { db: 'localStorage', key: 'sf-pending-writes', at: pend.at } };
              extra.push({ id: versionId(value.key, value.savedAt, value.json), raw: value.json, savedAt: value.savedAt || 0, source: base.source });
              stats.journalVersions++;
            } else if (pend && pend.json !== value.json) {
              extra.push({ id: versionId(value.key, pend.at, pend.json), raw: pend.json, savedAt: pend.at, source: { db: 'localStorage', key: 'sf-pending-writes' } });
            }
            if (loose && loose !== current.raw) extra.push({ id: versionId(value.key, 0, loose), raw: loose, savedAt: 0, source: { db: 'localStorage', key: value.key, note: 'Card Conjurer save outside the library' } });
            seenFps.set(fingerprint(current.raw), value.key);
            await putCard(current);
            for (const h of extra) await put('history', { id: h.id, key: value.key, raw: h.raw, savedAt: h.savedAt, source: { ...h.source, fingerprint: fingerprint(h.raw) } }, 'history');
          } catch (err) {
            itemError('cards', value && value.key, err);
          }
        }
        onProgress({ phase: 'cards', count: stats.cards + stats.updated + stats.unchanged });
      }
      // Cards that exist only in the journal or only as Card Conjurer localStorage saves.
      for (const [key, pend] of journalSets) {
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        seenFps.set(fingerprint(pend.json), key);
        await putCard({ key, raw: pend.json, savedAt: pend.at, createdAt: pend.at, source: { db: 'localStorage', key: 'sf-pending-writes', at: pend.at } });
        stats.journalVersions++;
        const loose = looseCards.get(key);
        if (loose && loose !== pend.json) await put('history', { id: versionId(key, 0, loose), key, raw: loose, savedAt: 0, source: { db: 'localStorage', key, fingerprint: fingerprint(loose) } }, 'history');
      }
      for (const [key, raw] of looseCards) {
        if (seenKeys.has(key)) continue;
        if (TRANSIENT_KEYS.includes(key)) {
          // Card Conjurer's scratch copy, not a saved card: kept, but not shown as a card.
          await put('state', { key: `recovered:${key}`, rawRecord: raw, source: { db: 'localStorage', key, note: 'Card Conjurer scratch copy left behind' } }, 'recovered');
          continue;
        }
        seenKeys.add(key);
        seenFps.set(fingerprint(raw), key);
        await putCard({ key, raw, savedAt: 0, createdAt: 0, source: { db: 'localStorage', key, note: 'Card Conjurer save outside the library' } });
        stats.looseCards++;
      }
      // A delete the old editor hadn't finished: the card is kept (nothing is ever deleted
      // by the migration) and the deleted copy also goes to the trash, like the old app would.
      for (const o of journal) {
        if (o && o.t === 'rm' && typeof o.key === 'string' && typeof o.json === 'string') {
          await put('trash', { id: `journal-rm:${o.key}:${o.at || 0}`, key: o.key, raw: o.json, deletedAt: o.at || 0, source: { db: 'localStorage', key: 'sf-pending-writes', fingerprint: fingerprint(o.json) } }, 'trash');
          stats.pendingDeletes++;
        }
      }
    });

    // Old versions: the 'history' store (app before the speed update) and 'hist:<name>\0<time>'
    // rows in the state store (after it). The live app's daily tidy moves the first into the
    // second, so the same version can show up in either place between runs: it gets one id
    // from its content, and is stored once.
    const oldVersions = new Map(); // card name -> fingerprints of its old versions (for deletes)
    const noteVersion = (key, raw) => {
      if (!oldVersions.has(key)) oldVersions.set(key, new Set());
      oldVersions.get(key).add(fingerprint(raw));
    };
    await step('history', async () => {
      for await (const batch of source.readStore('spellforge', 'history')) {
        for (const { key: pk, value } of batch) {
          const raw = value && typeof value.json === 'string' ? value.json : null;
          if (raw != null) noteVersion(value.key, raw);
          const rec = raw != null ? { id: versionId(value.key, value.savedAt, raw), key: value.key, raw, savedAt: value.savedAt || 0, source: { db: 'spellforge', store: 'history', pk, fingerprint: fingerprint(raw) } } : { id: `spellforge/history/${pk}`, key: value && value.key, raw: null, rawRecord: value, source: { db: 'spellforge', store: 'history', pk } };
          await put('history', rec, 'history');
        }
      }
    });

    await step('state', async () => {
      for await (const batch of source.readStore('spellforge', 'state')) {
        for (const { key: pk, value } of batch) {
          const sk = String(pk);
          // A card summary ('meta:<name>', speed update): rebuilt from the card itself.
          if (sk.startsWith('meta:')) {
            stats.derived++;
            continue;
          }
          // An old version kept in the state store (speed update).
          if (sk.startsWith('hist:') && value && typeof value.json === 'string') {
            const key = histCard(sk, value);
            noteVersion(key, value.json);
            await put('history', { id: versionId(key, value.savedAt, value.json), key, raw: value.json, savedAt: value.savedAt || 0, source: { db: 'spellforge', store: 'state', pk: sk, fingerprint: fingerprint(value.json) } }, 'history');
            continue;
          }
          // The editor's unsaved card is the newest of the auto-save and an unfinished write.
          let rec = value;
          if (pk === 'autosave') {
            for (const o of journal) if (o && o.t === 'state' && o.value && o.value.key === 'autosave' && (o.value.savedAt || 0) > ((rec && rec.savedAt) || 0)) rec = o.value;
          }
          await put('state', { key: sk, rawRecord: rec, source: { db: 'spellforge', store: 'state' } }, 'state');
        }
      }
      // An auto-save that only exists in the journal.
      for (const o of journal) {
        if (o && o.t === 'state' && o.value && typeof o.value.key === 'string' && !(await T.get('state', o.value.key))) await put('state', { key: o.value.key, rawRecord: o.value, source: { db: 'localStorage', key: 'sf-pending-writes' } }, 'state');
      }
    });

    // A card deleted in the old app after it was copied: the deleted copy is in the old trash
    // and the old app has no card by that name any more. The new copy follows it into the trash
    // when the new storage's card (not edited in the new app since) is the deleted text itself
    // or one of that card's earlier versions (edited, then deleted, between two runs). Only on
    // that evidence, never just because a card is missing from the old storage, and only once
    // per deleted copy, so a card put back in the new app stays.
    const cardsReadFully = () => !stats.errors.some((e) => e.phase === 'cards' || e.phase === 'history' || e.phase === 'state');
    async function retire(key, cur, why) {
      // Its text stays as a version, so nothing is lost even if the evidence was wrong.
      await put('history', { id: versionId(key, cur.savedAt, cur.raw), key, raw: cur.raw, savedAt: cur.savedAt || 0, source: { ...(cur.source || {}), note: why } }, 'history');
      await T.del('cards', key);
    }
    async function followDelete(key, raw, deletedAt) {
      if (addOnly || seenKeys.has(key) || !cardsReadFully()) return;
      const mark = `fol:${key}\u0000${fingerprint(raw)}`;
      if (await T.get('meta', mark)) return;
      const cur = await T.get('cards', key);
      if (!cur || editedInNewApp(cur)) return;
      const same = cur.raw === raw;
      const earlier = !same && oldVersions.has(key) && oldVersions.get(key).has(fingerprint(cur.raw)) && (deletedAt || 0) >= (cur.savedAt || 0);
      if (!same && !earlier) return;
      await retire(key, cur, 'deleted in the old app');
      await T.put('meta', { key: mark, at: now });
      stats.followedDeletes++;
    }

    const oldTrashKeys = new Set();
    await step('trash', async () => {
      for await (const batch of source.readStore('spellforge', 'trash')) {
        for (const { key: pk, value } of batch) {
          const raw = value && typeof value.json === 'string' ? value.json : null;
          if (value && typeof value.key === 'string') oldTrashKeys.add(value.key);
          await put('trash', { id: `spellforge/trash/${pk}`, key: value && value.key, raw, rawRecord: raw == null ? value : undefined, deletedAt: (value && value.deletedAt) || 0, source: { db: 'spellforge', store: 'trash', pk, fingerprint: raw != null ? fingerprint(raw) : null } }, 'trash');
          if (raw != null && typeof value.key === 'string') await followDelete(value.key, raw, value.deletedAt);
        }
      }
      for (const o of journal) if (o && o.t === 'rm' && typeof o.key === 'string' && typeof o.json === 'string') await followDelete(o.key, o.json, o.at);
      // A rename in the old app leaves no deleted copy: the old name is gone and the same text
      // is now under another name. The copy under the old name goes (its text is the renamed card).
      if (addOnly || !cardsReadFully()) return;
      const gone = []; // names only, not the cards (they can hold big art)
      const look = (c) => {
        if (seenKeys.has(c.key) || oldTrashKeys.has(c.key) || !c.migratedAt || editedInNewApp(c)) return;
        const to = seenFps.get(fingerprint(c.raw || ''));
        if (to && to !== c.key) gone.push({ key: c.key, to, fp: fingerprint(c.raw) });
      };
      await (T.each ? T.each('cards', look) : T.all('cards').then((all) => all.forEach(look)));
      for (const g of gone) {
        const mark = `fol:${g.key}\u0000${g.fp}`;
        if (await T.get('meta', mark)) continue;
        const c = await T.get('cards', g.key);
        if (!c || editedInNewApp(c)) continue;
        await retire(g.key, c, `renamed to "${g.to}" in the old app`);
        await T.put('meta', { key: mark, at: now });
        stats.renames++;
      }
    });

    await step('templates', async () => {
      for await (const batch of source.readStore('spellforge-studio', 'templates')) {
        for (const { key: pk, value } of batch) {
          const id = String((value && value.id) ?? pk);
          const c = value && value.card ? convertWith(converter, value.card, { key: id, kind: 'template' }) : { card: null, format: null, status: 'raw' };
          await put('templates', { id, name: value && value.name, createdAt: value && value.createdAt, thumb: value && value.thumb, rawRecord: value, card: c.card, format: c.format, status: c.status, error: c.error, source: { db: 'spellforge-studio', store: 'templates' } }, 'templates');
        }
      }
    });

    await step('frames', async () => {
      for await (const batch of source.readStore('spellforge-frames', 'styles')) for (const { key: pk, value } of batch) await put('frames', { id: String((value && value.id) ?? pk), rawRecord: value, source: { db: 'spellforge-frames', store: 'styles' } }, 'frames');
    });

    await step('fonts', async () => {
      for await (const batch of source.readStore('spellforge-fonts', 'fonts')) for (const { key: pk, value } of batch) await put('fonts', { id: String((value && value.id) ?? pk), rawRecord: value, source: { db: 'spellforge-fonts', store: 'fonts' } }, 'fonts');
    });

    await step('settings', async () => {
      for (const [key, value] of Object.entries(ls.values || {})) await put('settings', { key, value, source: { db: 'localStorage' } }, 'settings');
    });

    // Rows of a backup file that couldn't be read at all: kept as their text, in quarantine.
    await step('unreadable-rows', async () => {
      for (const r of Array.isArray(source.rejected) ? source.rejected : []) await heldBack(T, 'file', `${r.db}/${r.store}`, { line: r.line }, stats, now, [{ code: 'unreadable', where: `${r.db}/${r.store}`, detail: r.message }]);
    });

    // Files the old app has but that couldn't be read (desktop: locked or offline files).
    const unreadable = Array.isArray(source.unreadable) ? source.unreadable : [];
    if (quotaHit) {
      report.status = 'failed';
      report.reason = 'storage-full';
      report.verify = null;
    } else {
      const result = await verify({ source, target: T });
      report.verify = result;
      report.status = stats.errors.length || !result.ok ? 'failed' : unreadable.length ? 'incomplete' : 'done';
    }
    if (unreadable.length) report.unreadable = unreadable.slice(0, 200);
    report.finishedAt = Date.now();
    report.lastOkAt = report.status === 'done' ? report.finishedAt : (prev && prev.lastOkAt) || null;
    await T.put('meta', report).catch((err) => {
      if (!isQuota(err)) throw err; // a full disk can refuse even this small write
    });
    return report;
  }

  /** The card a 'hist:<name>\0<time>' row belongs to. */
  function histCard(rowKey, value) {
    if (value && typeof value.card === 'string') return value.card;
    const end = rowKey.indexOf('\u0000');
    return rowKey.slice(5, end > 0 ? end : undefined);
  }

  /** One id per old version, whichever place the old app kept it in. */
  function versionId(key, savedAt, raw) {
    return `ver:${key}\u0000${String(savedAt || 0).padStart(15, '0')}\u0000${fingerprint(raw)}`;
  }

  // ------------------------------------------------------------------ verify
  /**
   * Confirms every old item is in the new storage with identical text (compared by length and
   * two independent hashes of the whole text), or was deliberately removed in the new app after
   * it was copied (the import ledger says that exact text was copied). Re-reads the old storage
   * (read-only). Returns { ok, checked, missing: [{ what, key }] }.
   */
  async function verify({ source, target: T }) {
    const missing = [];
    let checked = 0;
    const cardRaws = new Map(); // key -> Set of fingerprints present (current + history + trash)
    const add = (key, raw) => {
      if (raw == null) return;
      if (!cardRaws.has(key)) cardRaws.set(key, new Set());
      cardRaws.get(key).add(fingerprint(raw));
    };
    // One record at a time: a library with big uploaded art can be hundreds of MB.
    const each = T.each ? (s, fn) => T.each(s, fn) : async (s, fn) => (await T.all(s)).forEach(fn);
    for (const s of ['cards', 'history', 'trash']) await each(s, (r) => add(r.key, r.raw));
    // What the safety check held back counts as kept (it is, in quarantine), not as missing.
    const held = new Set(); // fingerprints of quarantined content
    const heldIds = new Set(); // '<store>\0<item id>'
    await each('quarantine', (q) => {
      const r = q && q.record;
      heldIds.add(`${q.store}\u0000${q.itemId}`);
      if (!r) return;
      if (typeof r.raw === 'string') {
        held.add(fingerprint(r.raw));
        if (q.store === 'cards' || q.store === 'history' || q.store === 'trash') add(r.key, r.raw);
      }
      if (r.rawRecord !== undefined) held.add(fingerprint(JSON.stringify(r.rawRecord ?? null)));
      if (q.store === 'state' && r.rawRecord && typeof r.rawRecord.json === 'string') held.add(fingerprint(r.rawRecord.json));
      if (q.store === 'settings') held.add(fingerprint(JSON.stringify(r.value)));
    });
    const copied = async (store, id, text) => {
      const led = await ledgerGet(T, store, id);
      return !!led && led.fp === fingerprint(text);
    };
    const has = async (key, raw) => (cardRaws.has(key) && cardRaws.get(key).has(fingerprint(raw))) || copied('cards', key, raw);

    for await (const batch of source.readStore('spellforge', 'cards'))
      for (const { value } of batch) {
        checked++;
        if (value && typeof value.json === 'string' && !(await has(value.key, value.json))) missing.push({ what: 'card', key: value.key });
      }
    for (const [store, label] of [['history', 'version'], ['trash', 'deleted card']])
      for await (const batch of source.readStore('spellforge', store))
        for (const { key: pk, value } of batch) {
          checked++;
          let same;
          if (value && typeof value.json === 'string') {
            const id = store === 'history' ? versionId(value.key, value.savedAt, value.json) : `spellforge/${store}/${pk}`;
            same = (await T.get(store, id))?.raw === value.json || (await copied(store, id, value.json)) || held.has(fingerprint(value.json));
          } else {
            const id = `spellforge/${store}/${pk}`;
            same = JSON.stringify((await T.get(store, id))?.rawRecord) === JSON.stringify(value) || (await copied(store, id, JSON.stringify(value))) || held.has(fingerprint(JSON.stringify(value)));
          }
          if (!same) missing.push({ what: label, key: value && value.key, pk });
        }
    for (const [key, raw] of Object.entries((source.ls && source.ls.cards) || {})) {
      checked++;
      if (TRANSIENT_KEYS.includes(key)) {
        if (!(await T.get('state', `recovered:${key}`)) && !(await copied('state', `recovered:${key}`, JSON.stringify(raw))) && !heldIds.has(`state\u0000recovered:${key}`)) missing.push({ what: 'Card Conjurer scratch copy', key });
      } else if (!(await has(key, raw))) missing.push({ what: 'card saved by Card Conjurer outside the library', key });
    }
    const journal = parse(((source.ls && source.ls.values) || {})['sf-pending-writes'] || 'null');
    if (Array.isArray(journal))
      for (const o of journal)
        if (o && (o.t === 'set' || o.t === 'rm') && typeof o.json === 'string') {
          checked++;
          if (!(await has(o.key, o.json))) missing.push({ what: 'unfinished save', key: o.key });
        }
    for (const [db, store, tstore] of [['spellforge-studio', 'templates', 'templates'], ['spellforge-frames', 'styles', 'frames'], ['spellforge-fonts', 'fonts', 'fonts']]) {
      // Fingerprints only, so frames and fonts with big pictures aren't all held at once.
      const present = new Set();
      await each(tstore, (r) => present.add(fingerprint(JSON.stringify(r.rawRecord ?? null))));
      await each('superseded', (r) => r.store === tstore && r.record && present.add(fingerprint(JSON.stringify(r.record.rawRecord ?? null))));
      for await (const batch of source.readStore(db, store))
        for (const { key: pk, value } of batch) {
          checked++;
          const text = JSON.stringify(value);
          if (!present.has(fingerprint(text)) && !held.has(fingerprint(text)) && !(await copied(tstore, String((value && value.id) ?? pk), text))) missing.push({ what: tstore.replace(/s$/, ''), key: value && (value.name || value.id) });
        }
    }
    for await (const batch of source.readStore('spellforge', 'state'))
      for (const { key: pk, value } of batch) {
        const sk = String(pk);
        if (sk.startsWith('meta:')) continue; // summaries are rebuilt from the cards
        checked++;
        if (sk.startsWith('hist:') && value && typeof value.json === 'string') {
          const key = histCard(sk, value);
          const id = versionId(key, value.savedAt, value.json);
          if ((await T.get('history', id))?.raw !== value.json && !(await copied('history', id, value.json)) && !held.has(fingerprint(value.json))) missing.push({ what: 'version', key });
        } else if (!(await T.get('state', sk)) && !(await T.get('meta', ledgerKey('state', sk))) && !heldIds.has(`state\u0000${sk}`)) missing.push({ what: 'saved state', key: pk });
      }
    for (const [key, value] of Object.entries((source.ls && source.ls.values) || {})) {
      checked++;
      const text = JSON.stringify(value);
      const rec = await T.get('settings', key);
      const kept = (rec && rec.value === value) || (await T.get('superseded', `settings\u0000${key}\u0000${fingerprint(text)}`)) || (await copied('settings', key, text)) || held.has(fingerprint(text));
      if (!kept) missing.push({ what: 'setting', key });
    }
    return { ok: missing.length === 0, checked, missing: missing.slice(0, 200), missingCount: missing.length };
  }

  // ------------------------------------------------------------------ later conversion
  /** Converts raw-only cards and templates again with a (newer) converter. Keeps `raw`. One record in memory at a time. */
  async function reconvert({ target: T, converter }) {
    let converted = 0;
    let failed = 0;
    for (const key of await T.keys('cards')) {
      const c = await T.get('cards', key);
      if (!c || (c.status === 'converted' && c.format && c.format.id === converter.id && c.format.version >= converter.version)) continue;
      const r = convertWith(converter, c.raw, { key: c.key, kind: 'card' });
      if (r.status === 'converted') {
        await T.put('cards', { ...c, card: r.card, format: r.format, status: r.status, error: undefined });
        converted++;
      } else failed++;
    }
    for (const id of await T.keys('templates')) {
      const t = await T.get('templates', id);
      if (!t || !t.rawRecord || !t.rawRecord.card) continue;
      if (t.status === 'converted' && t.format && t.format.version >= converter.version) continue;
      const r = convertWith(converter, t.rawRecord.card, { key: t.id, kind: 'template' });
      if (r.status === 'converted') {
        await T.put('templates', { ...t, card: r.card, format: r.format, status: r.status, error: undefined });
        converted++;
      } else failed++;
    }
    return { converted, failed };
  }

  // ------------------------------------------------------------------ reading with fallback
  /**
   * The library as the new app should read it while the migration may be incomplete or
   * failed: cards from the new storage, plus any old-storage card it doesn't have yet (and
   * that wasn't deleted in the new app). list() returns summaries only (no card text, no art);
   * get(key) returns one card. Nothing here writes.
   */
  function libraryView({ source, target: T }) {
    const fromOld = async (key) => {
      if (source.get) {
        const v = await source.get('spellforge', 'cards', key).catch(() => null);
        if (v && typeof v.json === 'string') return v;
      } else {
        for await (const batch of source.readStore('spellforge', 'cards')) for (const { value } of batch) if (value && value.key === key) return value;
      }
      return null;
    };
    return {
      async list() {
        const out = new Map();
        try {
          const each = T.each ? (fn) => T.each('cards', fn) : async (fn) => (await T.all('cards')).forEach(fn);
          await each((c) => out.set(c.key, { key: c.key, status: c.status, savedAt: c.savedAt, from: 'new' }));
        } catch {}
        const removed = async (key) => !!(await ledgerGet(T, 'cards', key));
        const oldKeys = source.keys ? await source.keys('spellforge', 'cards').catch(() => []) : [];
        if (source.keys) {
          for (const key of oldKeys) if (typeof key === 'string' && !out.has(key) && !(await removed(key))) out.set(key, { key, status: 'raw', savedAt: 0, from: 'old' });
        } else {
          for await (const batch of source.readStore('spellforge', 'cards'))
            for (const { value } of batch) if (value && typeof value.key === 'string' && !out.has(value.key) && !(await removed(value.key))) out.set(value.key, { key: value.key, status: 'raw', savedAt: value.savedAt || 0, from: 'old' });
        }
        for (const key of Object.keys((source.ls && source.ls.cards) || {})) if (!TRANSIENT_KEYS.includes(key) && !out.has(key) && !(await removed(key))) out.set(key, { key, status: 'raw', savedAt: 0, from: 'old' });
        return [...out.values()];
      },
      async get(key) {
        try {
          const c = await T.get('cards', key);
          if (c) return { key, raw: c.raw, card: c.card, status: c.status, from: 'new' };
        } catch {}
        const v = await fromOld(key);
        if (v) return { key, raw: v.json, card: null, status: 'raw', from: 'old' };
        const loose = source.ls && source.ls.cards && source.ls.cards[key];
        return loose ? { key, raw: loose, card: null, status: 'raw', from: 'old' } : null;
      },
    };
  }

  NS.migrate = { MIGRATION_VERSION, TARGET_STORES, ALLOWED_TARGETS, TRANSIENT_KEYS, checkTargetName, isQuota, versionId, idbTarget, run, verify, reconvert, libraryView, convertWith, looksLikeCard };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS.migrate;
})(typeof globalThis !== 'undefined' ? globalThis : this);

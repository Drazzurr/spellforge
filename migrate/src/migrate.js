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

  const MIGRATION_VERSION = 1;
  const TARGET_VERSION = 1;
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
    meta: 'key', // { key:'run', ... } progress, results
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

  /**
   * Writes the current version of a card. Handles reruns:
   *  - same text already there: nothing to do (converts again only if the converter is newer)
   *  - edited in the new app since it was migrated: new app wins, old app's copy -> history
   *  - otherwise: old app's newer copy becomes current, the previous one -> history
   */
  async function putCurrentCard(T, converter, cand, stats, now) {
    const fp = fingerprint(cand.raw);
    const existing = await T.get('cards', cand.key);
    const conv = () => convertWith(converter, cand.raw, { key: cand.key, kind: 'card' });
    const record = () => {
      const c = conv();
      if (c.status !== 'converted') stats.rawOnly++;
      return { key: cand.key, raw: cand.raw, card: c.card, format: c.format, status: c.status, error: c.error, createdAt: cand.createdAt || cand.savedAt || now, savedAt: cand.savedAt || now, editedAt: null, source: { ...cand.source, fingerprint: fp }, migratedAt: now };
    };
    if (!existing) {
      await T.put('cards', record());
      stats.cards++;
      return;
    }
    if (existing.source && existing.source.fingerprint === fp) {
      // Already migrated. Convert again only if a newer converter is available.
      const want = converter && converter.version;
      if (want && (existing.status !== 'converted' || !existing.format || existing.format.version < want)) {
        const c = conv();
        if (c.status === 'converted') await T.put('cards', { ...existing, card: c.card, format: c.format, status: c.status, error: undefined });
      }
      stats.unchanged++;
      return;
    }
    if (existing.raw === cand.raw) {
      stats.unchanged++;
      return;
    }
    const editedInNewApp = existing.editedAt && existing.editedAt > (existing.migratedAt || 0);
    if (editedInNewApp) {
      // The card was changed in the new app: keep that, file the old app's copy as a version.
      await T.put('history', { id: `old-app:${cand.key}:${fp}`, key: cand.key, raw: cand.raw, savedAt: cand.savedAt || now, source: { ...cand.source, fingerprint: fp, note: 'changed in the old app after the card was edited in the new one' } });
      stats.conflicts++;
      return;
    }
    // The old app has a newer copy: it becomes current; what we had goes to history first.
    await T.putMany([
      ['history', { id: `replaced:${cand.key}:${existing.source?.fingerprint || fingerprint(existing.raw || '')}`, key: cand.key, raw: existing.raw, savedAt: existing.savedAt, source: { ...(existing.source || {}), note: 'replaced by a newer copy from the old app' } }],
      ['cards', { ...record(), createdAt: existing.createdAt || cand.createdAt || now }],
    ]);
    stats.updated++;
  }

  /**
   * Writes a non-card record. Same content already there: nothing to do. Different content:
   *  - if the new app has edited it since it was migrated, the new app's copy stays and the
   *    old app's copy is stored beside it (id + '~old-app~' + fingerprint)
   *  - otherwise the old app's copy replaces it, and the replaced copy is kept beside it
   *    (except for previews, auto-save and settings, which the old app itself overwrites).
   */
  async function putIfNew(T, store, rec, stats, counter, now = Date.now()) {
    const idField = TARGET_STORES[store];
    const id = rec[idField];
    const content = (r) => JSON.stringify(r.rawRecord ?? r.raw ?? r.value ?? null);
    const existing = await T.get(store, id);
    rec = { ...rec, migratedAt: now, editedAt: null };
    if (existing && content(existing) === content(rec)) {
      stats.unchanged++;
      return;
    }
    if (existing && existing.editedAt && existing.editedAt > (existing.migratedAt || 0)) {
      await T.put(store, { ...rec, [idField]: `${id}~old-app~${fingerprint(content(rec))}`, source: { ...(rec.source || {}), note: 'changed in the old app after it was edited in the new one' } });
      stats.conflicts++;
      return;
    }
    const overwrites = store === 'settings' || store === 'state';
    if (existing && !overwrites) await T.put(store, { ...existing, [idField]: `${id}~${fingerprint(content(existing))}`, source: { ...(existing.source || {}), note: 'earlier copy, replaced by a newer one from the old app' } });
    await T.put(store, rec);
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
  async function run({ source, target: T, converter = null, onProgress = () => {}, now = Date.now(), label = 'old app', metaKey = 'run' }) {
    const stats = { cards: 0, updated: 0, unchanged: 0, conflicts: 0, rawOnly: 0, history: 0, derived: 0, followedDeletes: 0, trash: 0, templates: 0, frames: 0, fonts: 0, settings: 0, state: 0, looseCards: 0, journalVersions: 0, pendingDeletes: 0, errors: [] };
    const prev = (await T.get('meta', metaKey).catch(() => null)) || null;
    const report = { key: metaKey, migrationVersion: MIGRATION_VERSION, status: 'running', startedAt: now, finishedAt: null, runs: ((prev && prev.runs) || 0) + 1, firstRunAt: (prev && prev.firstRunAt) || now, label, stats, converter: converter ? { id: converter.id, version: converter.version } : null };
    await T.put('meta', report);
    const step = async (phase, fn) => {
      onProgress({ phase, done: false });
      try {
        await fn();
      } catch (err) {
        stats.errors.push({ phase, message: String((err && err.message) || err) });
      }
      onProgress({ phase, done: true });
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

    await step('cards', async () => {
      for await (const batch of source.readStore('spellforge', 'cards')) {
        for (const { value } of batch) {
          try {
            if (!value || typeof value.key !== 'string' || typeof value.json !== 'string') {
              // Unknown shape: keep it whole rather than guess.
              await T.put('state', { key: `unknown-card:${fingerprint(JSON.stringify(value))}`, rawRecord: value, source: { db: 'spellforge', store: 'cards' } });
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
              extra.push({ id: `old-db:${value.key}:${fingerprint(value.json)}`, raw: value.json, savedAt: value.savedAt || 0, source: base.source });
              stats.journalVersions++;
            } else if (pend && pend.json !== value.json) {
              extra.push({ id: `journal:${value.key}:${fingerprint(pend.json)}`, raw: pend.json, savedAt: pend.at, source: { db: 'localStorage', key: 'sf-pending-writes' } });
            }
            if (loose && loose !== current.raw) extra.push({ id: `loose:${value.key}:${fingerprint(loose)}`, raw: loose, savedAt: 0, source: { db: 'localStorage', key: value.key, note: 'Card Conjurer save outside the library' } });
            await putCurrentCard(T, converter, current, stats, now);
            for (const h of extra) {
              await T.put('history', { id: h.id, key: value.key, raw: h.raw, savedAt: h.savedAt, source: { ...h.source, fingerprint: fingerprint(h.raw) } });
              stats.history++;
            }
          } catch (err) {
            stats.errors.push({ phase: 'cards', key: value && value.key, message: String((err && err.message) || err) });
          }
        }
        onProgress({ phase: 'cards', count: stats.cards + stats.updated + stats.unchanged });
      }
      // Cards that exist only in the journal or only as Card Conjurer localStorage saves.
      for (const [key, pend] of journalSets) {
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        await putCurrentCard(T, converter, { key, raw: pend.json, savedAt: pend.at, createdAt: pend.at, source: { db: 'localStorage', key: 'sf-pending-writes', at: pend.at } }, stats, now);
        stats.journalVersions++;
        const loose = looseCards.get(key);
        if (loose && loose !== pend.json) await T.put('history', { id: `loose:${key}:${fingerprint(loose)}`, key, raw: loose, savedAt: 0, source: { db: 'localStorage', key, fingerprint: fingerprint(loose) } });
      }
      for (const [key, raw] of looseCards) {
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        await putCurrentCard(T, converter, { key, raw, savedAt: 0, createdAt: 0, source: { db: 'localStorage', key, note: 'Card Conjurer save outside the library' } }, stats, now);
        stats.looseCards++;
      }
      // A delete the old editor hadn't finished: the card is kept (nothing is ever deleted
      // by the migration) and the deleted copy also goes to the trash, like the old app would.
      for (const o of journal) {
        if (o && o.t === 'rm' && typeof o.key === 'string' && typeof o.json === 'string') {
          await T.put('trash', { id: `journal-rm:${o.key}:${o.at || 0}`, key: o.key, raw: o.json, deletedAt: o.at || 0, source: { db: 'localStorage', key: 'sf-pending-writes', fingerprint: fingerprint(o.json) } });
          stats.pendingDeletes++;
        }
      }
    });

    // Old versions: the 'history' store (app before the speed update) and 'hist:<name>\0<time>'
    // rows in the state store (after it). The live app's daily tidy moves the first into the
    // second, so the same version can show up in either place between runs: it gets one id
    // from its content, and is stored once.
    await step('history', async () => {
      for await (const batch of source.readStore('spellforge', 'history')) {
        for (const { key: pk, value } of batch) {
          const raw = value && typeof value.json === 'string' ? value.json : null;
          const rec = raw != null ? { id: versionId(value.key, value.savedAt, raw), key: value.key, raw, savedAt: value.savedAt || 0, source: { db: 'spellforge', store: 'history', pk, fingerprint: fingerprint(raw) } } : { id: `spellforge/history/${pk}`, key: value && value.key, raw: null, rawRecord: value, source: { db: 'spellforge', store: 'history', pk } };
          await putIfNew(T, 'history', rec, stats, 'history');
        }
      }
    });

    // A card deleted in the old app after it was copied: the deleted copy is in the old
    // trash and the old app has no card by that name any more. If the new storage still has
    // exactly that text as the current card (not edited in the new app since), it moves to the
    // new app's trash too, so it doesn't come back. Only on that exact evidence, never just
    // because a card is missing from the old storage.
    const cardsReadFully = () => !stats.errors.some((e) => e.phase === 'cards');
    async function followDelete(key, raw) {
      if (seenKeys.has(key) || !cardsReadFully()) return;
      const cur = await T.get('cards', key);
      if (!cur || cur.raw !== raw || (cur.editedAt && cur.editedAt > (cur.migratedAt || 0))) return;
      await T.del('cards', key);
      stats.followedDeletes++;
    }

    await step('trash', async () => {
      for await (const batch of source.readStore('spellforge', 'trash')) {
        for (const { key: pk, value } of batch) {
          const raw = value && typeof value.json === 'string' ? value.json : null;
          await putIfNew(T, 'trash', { id: `spellforge/trash/${pk}`, key: value && value.key, raw, rawRecord: raw == null ? value : undefined, deletedAt: (value && value.deletedAt) || 0, source: { db: 'spellforge', store: 'trash', pk, fingerprint: raw != null ? fingerprint(raw) : null } }, stats, 'trash');
          if (raw != null && typeof value.key === 'string') await followDelete(value.key, raw);
        }
      }
      for (const o of journal) if (o && o.t === 'rm' && typeof o.key === 'string' && typeof o.json === 'string') await followDelete(o.key, o.json);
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
            await putIfNew(T, 'history', { id: versionId(key, value.savedAt, value.json), key, raw: value.json, savedAt: value.savedAt || 0, source: { db: 'spellforge', store: 'state', pk: sk, fingerprint: fingerprint(value.json) } }, stats, 'history');
            continue;
          }
          // The editor's unsaved card is the newest of the auto-save and an unfinished write.
          let rec = value;
          if (pk === 'autosave') {
            for (const o of journal) if (o && o.t === 'state' && o.value && o.value.key === 'autosave' && (o.value.savedAt || 0) > ((rec && rec.savedAt) || 0)) rec = o.value;
          }
          await putIfNew(T, 'state', { key: String(pk), rawRecord: rec, source: { db: 'spellforge', store: 'state' } }, stats, 'state');
        }
      }
      // An auto-save that only exists in the journal.
      for (const o of journal) {
        if (o && o.t === 'state' && o.value && typeof o.value.key === 'string' && !(await T.get('state', o.value.key))) await putIfNew(T, 'state', { key: o.value.key, rawRecord: o.value, source: { db: 'localStorage', key: 'sf-pending-writes' } }, stats, 'state');
      }
    });

    await step('templates', async () => {
      for await (const batch of source.readStore('spellforge-studio', 'templates')) {
        for (const { key: pk, value } of batch) {
          const id = String((value && value.id) ?? pk);
          const c = value && value.card ? convertWith(converter, value.card, { key: id, kind: 'template' }) : { card: null, format: null, status: 'raw' };
          await putIfNew(T, 'templates', { id, name: value && value.name, createdAt: value && value.createdAt, thumb: value && value.thumb, rawRecord: value, card: c.card, format: c.format, status: c.status, error: c.error, source: { db: 'spellforge-studio', store: 'templates' } }, stats, 'templates');
        }
      }
    });

    await step('frames', async () => {
      for await (const batch of source.readStore('spellforge-frames', 'styles')) for (const { key: pk, value } of batch) await putIfNew(T, 'frames', { id: String((value && value.id) ?? pk), rawRecord: value, source: { db: 'spellforge-frames', store: 'styles' } }, stats, 'frames');
    });

    await step('fonts', async () => {
      for await (const batch of source.readStore('spellforge-fonts', 'fonts')) for (const { key: pk, value } of batch) await putIfNew(T, 'fonts', { id: String((value && value.id) ?? pk), rawRecord: value, source: { db: 'spellforge-fonts', store: 'fonts' } }, stats, 'fonts');
    });

    await step('settings', async () => {
      for (const [key, value] of Object.entries(ls.values || {})) await putIfNew(T, 'settings', { key, value, source: { db: 'localStorage' } }, stats, 'settings');
    });

    const result = await verify({ source, target: T });
    report.verify = result;
    report.status = stats.errors.length || !result.ok ? 'failed' : 'done';
    report.finishedAt = Date.now();
    report.lastOkAt = report.status === 'done' ? report.finishedAt : (prev && prev.lastOkAt) || null;
    await T.put('meta', report);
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
   * Confirms every old item is in the new storage with identical text. Re-reads the old
   * storage (read-only). Returns { ok, checked, missing: [{ what, key }] }.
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
    const has = (key, raw) => cardRaws.has(key) && cardRaws.get(key).has(fingerprint(raw));

    for await (const batch of source.readStore('spellforge', 'cards'))
      for (const { value } of batch) {
        checked++;
        if (value && typeof value.json === 'string' && !has(value.key, value.json)) missing.push({ what: 'card', key: value.key });
      }
    for (const [store, label] of [['history', 'version'], ['trash', 'deleted card']])
      for await (const batch of source.readStore('spellforge', store))
        for (const { key: pk, value } of batch) {
          checked++;
          let same;
          if (value && typeof value.json === 'string') same = store === 'history' ? (await T.get('history', versionId(value.key, value.savedAt, value.json)))?.raw === value.json : (await T.get(store, `spellforge/${store}/${pk}`))?.raw === value.json;
          else same = JSON.stringify((await T.get(store, `spellforge/${store}/${pk}`))?.rawRecord) === JSON.stringify(value);
          if (!same) missing.push({ what: label, key: value && value.key, pk });
        }
    for (const [key, raw] of Object.entries((source.ls && source.ls.cards) || {})) {
      checked++;
      if (!has(key, raw)) missing.push({ what: 'card saved by Card Conjurer outside the library', key });
    }
    const journal = parse(((source.ls && source.ls.values) || {})['sf-pending-writes'] || 'null');
    if (Array.isArray(journal))
      for (const o of journal)
        if (o && (o.t === 'set' || o.t === 'rm') && typeof o.json === 'string') {
          checked++;
          if (!has(o.key, o.json)) missing.push({ what: 'unfinished save', key: o.key });
        }
    for (const [db, store, tstore] of [['spellforge-studio', 'templates', 'templates'], ['spellforge-frames', 'styles', 'frames'], ['spellforge-fonts', 'fonts', 'fonts']]) {
      const all = await T.all(tstore);
      const byContent = new Set(all.map((r) => JSON.stringify(r.rawRecord)));
      for await (const batch of source.readStore(db, store))
        for (const { value } of batch) {
          checked++;
          if (!byContent.has(JSON.stringify(value))) missing.push({ what: tstore.replace(/s$/, ''), key: value && (value.name || value.id) });
        }
    }
    for await (const batch of source.readStore('spellforge', 'state'))
      for (const { key: pk, value } of batch) {
        const sk = String(pk);
        if (sk.startsWith('meta:')) continue; // summaries are rebuilt from the cards
        checked++;
        if (sk.startsWith('hist:') && value && typeof value.json === 'string') {
          const key = histCard(sk, value);
          if ((await T.get('history', versionId(key, value.savedAt, value.json)))?.raw !== value.json) missing.push({ what: 'version', key });
        } else if (!(await T.get('state', sk))) missing.push({ what: 'saved state', key: pk });
      }
    for (const [key, value] of Object.entries((source.ls && source.ls.values) || {})) {
      checked++;
      const rec = await T.get('settings', key);
      const kept = rec && rec.value === value ? rec : await T.get('settings', `${key}~old-app~${fingerprint(JSON.stringify(value))}`);
      if (!kept || kept.value !== value) missing.push({ what: 'setting', key });
    }
    return { ok: missing.length === 0, checked, missing: missing.slice(0, 200), missingCount: missing.length };
  }

  // ------------------------------------------------------------------ later conversion
  /** Converts raw-only cards and templates again with a (newer) converter. Keeps `raw`. */
  async function reconvert({ target: T, converter }) {
    let converted = 0;
    let failed = 0;
    for (const c of await T.all('cards')) {
      if (c.status === 'converted' && c.format && c.format.id === converter.id && c.format.version >= converter.version) continue;
      const r = convertWith(converter, c.raw, { key: c.key, kind: 'card' });
      if (r.status === 'converted') {
        await T.put('cards', { ...c, card: r.card, format: r.format, status: r.status, error: undefined });
        converted++;
      } else failed++;
    }
    for (const t of await T.all('templates')) {
      if (!t.rawRecord || !t.rawRecord.card) continue;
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
   * failed: cards from the new storage, plus any old-storage card it doesn't have yet.
   * Nothing here writes.
   */
  function libraryView({ source, target: T }) {
    return {
      async list() {
        const out = new Map();
        let newCards = [];
        try {
          newCards = await T.all('cards');
        } catch {}
        for (const c of newCards) out.set(c.key, { key: c.key, raw: c.raw, card: c.card, status: c.status, savedAt: c.savedAt, from: 'new' });
        for await (const batch of source.readStore('spellforge', 'cards'))
          for (const { value } of batch) if (value && typeof value.key === 'string' && !out.has(value.key)) out.set(value.key, { key: value.key, raw: value.json, card: null, status: 'raw', savedAt: value.savedAt || 0, from: 'old' });
        for (const [key, raw] of Object.entries((source.ls && source.ls.cards) || {})) if (!out.has(key)) out.set(key, { key, raw, card: null, status: 'raw', savedAt: 0, from: 'old' });
        return [...out.values()];
      },
      async get(key) {
        try {
          const c = await T.get('cards', key);
          if (c) return { key, raw: c.raw, card: c.card, status: c.status, from: 'new' };
        } catch {}
        for await (const batch of source.readStore('spellforge', 'cards')) for (const { value } of batch) if (value && value.key === key) return { key, raw: value.json, card: null, status: 'raw', from: 'old' };
        const loose = source.ls && source.ls.cards && source.ls.cards[key];
        return loose ? { key, raw: loose, card: null, status: 'raw', from: 'old' } : null;
      },
    };
  }

  NS.migrate = { MIGRATION_VERSION, TARGET_STORES, idbTarget, run, verify, reconvert, libraryView, convertWith, looksLikeCard };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS.migrate;
})(typeof globalThis !== 'undefined' ? globalThis : this);

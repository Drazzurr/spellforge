/*
 * Spellforge test version: the card library in 'spellforge-next', the database the migration
 * fills (migrate/README.md has the record shapes). Used by the launcher (app.js) and the
 * editor's host (host.js); needs sfn-env.js and the migration's codec.js/migrate.js first.
 *
 * The rules the migration relies on, kept here:
 *  - a card edited, renamed into, or put back from Recently deleted gets `editedAt` (later than
 *    `migratedAt`), so a later migration run never replaces it;
 *  - `source` is kept as it is;
 *  - the 'superseded' store is never read or listed;
 *  - nothing is pruned: older versions and deleted cards stay (the live app trims its own).
 *
 * Records written here:
 *  cards    { key, raw, card:null, format:null, status:'raw', createdAt, savedAt, editedAt, migratedAt, source }
 *  history  { id: versionId(key, savedAt, raw), key, raw, savedAt, source }
 *  trash    { id: 'next:<key>\0<deletedAt>', key, raw, deletedAt, source }
 *  state    { key, rawRecord, editedAt, source }: 'autosave', 'thumb:<key>', 'nmeta:<key>' (list summary)
 */
(function (root) {
  'use strict';
  if (root.SpellforgeNextStore) return;
  const env = root.__sfn;
  const M = root.SpellforgeMigrate && root.SpellforgeMigrate.migrate;
  if (!env || !M) throw new Error('load codec.js, migrate.js and sfn-env.js before next-store.js');
  const SOURCE = { app: 'spellforge-next' };
  const DIRTY = 'lib-dirty'; // (localStorage, namespaced) summaries need a full rebuild

  const reqP = (r) => new Promise((resolve, reject) => ((r.onsuccess = () => resolve(r.result)), (r.onerror = () => reject(r.error))));
  async function tx(stores, mode, fn) {
    const d = await env.db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(stores, mode);
      const out = fn(t);
      t.oncomplete = () => resolve(out && typeof out === 'object' && 'result' in out && 'readyState' in out ? out.result : out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('transaction aborted'));
    });
  }
  const now = () => Date.now();
  const setOf = (json) => /"sfSet":\{"id":"([^"\\]{1,80})"/.exec(String(json))?.[1] || null;
  const metaRec = (key, raw, savedAt, createdAt) => ({ key: `nmeta:${key}`, rawRecord: { savedAt, createdAt, set: setOf(raw), size: typeof raw === 'string' ? raw.length : 0 }, editedAt: now(), source: SOURCE });
  const stateRec = (key, value, existing) => ({ ...(existing || {}), key, rawRecord: value, editedAt: Math.max(now(), ((existing && existing.migratedAt) || 0) + 1), source: (existing && existing.source) || SOURCE });
  const isDirty = () => {
    try {
      return !!root.localStorage.getItem(DIRTY);
    } catch {
      return false;
    }
  };
  /** Marks the list summaries out of date (after a migration run or a restore changed cards). */
  function markDirty() {
    try {
      root.localStorage.setItem(DIRTY, '1');
    } catch {}
  }

  // ------------------------------------------------------------------ cards
  const keys = () => tx(['cards'], 'readonly', (t) => t.objectStore('cards').getAllKeys());
  const getCard = (key) => tx(['cards'], 'readonly', (t) => t.objectStore('cards').get(key));
  const getJson = (key) => getCard(key).then((c) => (c && typeof c.raw === 'string' ? c.raw : null));
  /** { key -> raw } for the keys given, in one transaction. */
  async function getMany(list) {
    const out = new Map();
    if (!list.length) return out;
    await tx(['cards'], 'readonly', (t) => {
      const s = t.objectStore('cards');
      for (const k of list) s.get(k).onsuccess = (e) => out.set(k, e.target.result && typeof e.target.result.raw === 'string' ? e.target.result.raw : null);
    });
    return out;
  }

  /**
   * Puts a card. The text it had goes to history first (as its own version). touch: false keeps
   * the save time (Home changes like collections), but it is still an edit in this version.
   */
  async function putJson(key, json, { touch = true, createdAt } = {}) {
    if (typeof key !== 'string' || !key || typeof json !== 'string') throw new Error('putJson needs a key and the card text');
    await tx(['cards', 'history', 'state'], 'readwrite', (t) => {
      const cards = t.objectStore('cards');
      const r = cards.get(key);
      r.onsuccess = () => {
        const old = r.result;
        if (old && old.raw === json) return; // nothing changed
        const at = now();
        if (old && typeof old.raw === 'string' && old.raw !== json) {
          t.objectStore('history').put({ id: M.versionId(key, old.savedAt, old.raw), key, raw: old.raw, savedAt: old.savedAt || 0, source: { ...SOURCE, note: 'earlier version' } });
        }
        const savedAt = touch || !old ? at : old.savedAt;
        const made = (old && old.createdAt) || createdAt || at;
        const rec = { ...(old || {}), key, raw: json, card: null, format: null, status: 'raw', createdAt: made, savedAt, editedAt: Math.max(at, ((old && old.migratedAt) || 0) + 1), migratedAt: old ? (old.migratedAt ?? null) : null, source: (old && old.source) || SOURCE };
        delete rec.error;
        cards.put(rec);
        t.objectStore('state').put(metaRec(key, json, savedAt, made));
      };
    });
  }

  /** Deletes a card into Recently deleted (rename: no trash copy, the text lives on under the new name). */
  async function remove(key, { rename = false, json: known = null } = {}) {
    await tx(['cards', 'trash', 'state'], 'readwrite', (t) => {
      const cards = t.objectStore('cards');
      const r = cards.get(key);
      r.onsuccess = () => {
        const old = r.result;
        const raw = known ?? (old && old.raw);
        const at = now();
        if (!rename && typeof raw === 'string') t.objectStore('trash').put({ id: `next:${key}\u0000${String(at).padStart(15, '0')}`, key, raw, deletedAt: at, source: { ...((old && old.source) || SOURCE), note: 'deleted in the test version' } });
        if (old) cards.delete(key);
        const st = t.objectStore('state');
        st.delete(`thumb:${key}`);
        st.delete(`nmeta:${key}`);
      };
    });
  }

  /**
   * [{ key, createdAt, updatedAt, thumb, set, size, json? }]: from the summaries, reading cards
   * only where a summary is missing (or all of them once after a migration run changed cards).
   */
  async function list() {
    const dirty = isDirty();
    const [cardKeys, metas, thumbs] = await Promise.all([
      keys(),
      tx(['state'], 'readonly', (t) => t.objectStore('state').getAll(IDBKeyRange.bound('nmeta:', 'nmeta:\uffff'))),
      tx(['state'], 'readonly', (t) => t.objectStore('state').getAll(IDBKeyRange.bound('thumb:', 'thumb:\uffff'))),
    ]);
    const pics = new Map((thumbs || []).map((r) => [r.key.slice(6), r.rawRecord && r.rawRecord.dataUrl]));
    const meta = new Map((metas || []).map((r) => [r.key.slice(6), r.rawRecord || {}]));
    const need = dirty ? cardKeys : cardKeys.filter((k) => !meta.has(k));
    const jsons = new Map();
    if (need.length) {
      // One card at a time, so a big library's art is never all in memory at once.
      for (let i = 0; i < need.length; i += 8) {
        const part = need.slice(i, i + 8);
        await tx(['cards', 'state'], 'readwrite', (t) => {
          const st = t.objectStore('state');
          for (const k of part)
            t.objectStore('cards').get(k).onsuccess = (e) => {
              const c = e.target.result;
              if (!c || typeof c.raw !== 'string') return;
              jsons.set(k, c.raw);
              const fresh = metaRec(k, c.raw, c.savedAt || 0, c.createdAt || c.savedAt || 0);
              meta.set(k, fresh.rawRecord);
              st.put(fresh);
            };
        });
      }
      if (dirty)
        try {
          root.localStorage.removeItem(DIRTY);
        } catch {}
    }
    return cardKeys
      .filter((k) => meta.has(k))
      .map((k) => {
        const m = meta.get(k);
        return { key: k, createdAt: m.createdAt || m.savedAt || 0, updatedAt: m.savedAt || 0, thumb: pics.get(k) || null, set: m.set || null, size: m.size || 0, json: jsons.get(k) };
      });
  }

  // ------------------------------------------------------------------ state (auto-save, previews)
  const stateGet = (key) => tx(['state'], 'readonly', (t) => t.objectStore('state').get(key)).then((r) => (r ? r.rawRecord : null));
  async function statePut(value) {
    await tx(['state'], 'readwrite', (t) => {
      const st = t.objectStore('state');
      const r = st.get(value.key);
      r.onsuccess = () => st.put(stateRec(value.key, value, r.result));
    });
  }
  const stateDelete = (key) => tx(['state'], 'readwrite', (t) => void t.objectStore('state').delete(key));
  const setThumb = (key, dataUrl) => statePut({ key: `thumb:${key}`, dataUrl });
  const getThumb = (key) => stateGet(`thumb:${key}`).then((r) => (r && r.dataUrl) || null);

  // ------------------------------------------------------------------ Recently deleted
  /** The newest deleted cards, one per name: [{ id, value: { key, json, deletedAt } }]. */
  async function trashRecent(limit = 8) {
    const rows = [];
    await tx(['trash'], 'readonly', (t) => {
      const all = t.objectStore('trash').getAll();
      all.onsuccess = () => {
        const list = (all.result || []).filter((r) => r && typeof r.raw === 'string').sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
        for (const r of list) {
          if (rows.length >= limit) break;
          if (!rows.some((x) => x.value.key === r.key)) rows.push({ id: r.id, value: { key: r.key, json: r.raw, deletedAt: r.deletedAt } });
        }
      };
    });
    return rows;
  }
  /** Puts a deleted card back (as an edit in this version), then removes it from Recently deleted. */
  async function trashRestore(id, key, json) {
    await putJson(key, json, { touch: true });
    await tx(['trash'], 'readwrite', (t) => void t.objectStore('trash').delete(id));
  }

  root.SpellforgeNextStore = { tx, reqP, keys, getCard, getJson, getMany, putJson, remove, list, stateGet, statePut, stateDelete, setThumb, getThumb, trashRecent, trashRestore, markDirty, setOf };
})(typeof window !== 'undefined' ? window : globalThis);

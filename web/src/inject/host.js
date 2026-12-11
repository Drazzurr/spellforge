/*
 * Spellforge host for the phone web app. Loaded into Card Conjurer's page before
 * bridge-early.js, it provides the same window.spellforgeHost API the desktop app
 * gets from Electron, backed by browser storage instead of files:
 *   - card library in IndexedDB (no 5 MB localStorage cap), with history and trash
 *   - auto-save and crash recovery
 *   - .sfcard open/save and PNG share/download
 */
(() => {
  const BASE = window.__SF_BASE__ || '/';
  const DB_NAME = 'spellforge';
  const HISTORY_KEEP = 20;

  // ------------------------------------------------------------------ IndexedDB
  let dbPromise = null;
  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const r = indexedDB.open(DB_NAME, 1);
        r.onupgradeneeded = () => {
          const d = r.result;
          for (const s of ['cards', 'history', 'trash', 'state'])
            if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, s === 'history' || s === 'trash' ? { autoIncrement: true } : { keyPath: 'key' });
        };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    }
    return dbPromise;
  }
  async function tx(stores, mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(stores, mode);
      const out = fn(t);
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }
  const reqP = (r) => new Promise((resolve, reject) => ((r.onsuccess = () => resolve(r.result)), (r.onerror = () => reject(r.error))));

  // Writes are queued so they land in order even if the page is busy.
  let queue = Promise.resolve();
  const enqueue = (fn) => (queue = queue.then(fn).catch((err) => console.error('[spellforge] storage error', err)));

  // Leaving the page (Home, Back, swiping the app away) can stop IndexedDB writes that have
  // not landed yet. Writes still waiting are kept in a small journal in localStorage (which
  // is written at once), and replayed the next time the launcher or editor opens.
  const JOURNAL = 'sf-pending-writes';
  let realLS = null;
  try {
    realLS = window.localStorage;
  } catch {}
  const pending = new Set();
  let journalWritten = false;
  function track(op, write) {
    pending.add(op);
    return enqueue(async () => {
      await write();
      pending.delete(op);
      if (!pending.size && journalWritten) {
        journalWritten = false;
        try {
          realLS.removeItem(JOURNAL);
        } catch {}
      }
    });
  }
  /** Writes every library change that hasn't landed yet into the journal, synchronously. */
  function persistPending() {
    if (!pending.size || !realLS) return;
    const ops = [...pending];
    for (const list of [ops, ops.filter((o) => o.t !== 'state')]) {
      try {
        realLS.setItem(JOURNAL, JSON.stringify(list));
        journalWritten = true;
        return;
      } catch {} // too big for localStorage: try again without the auto-save copy
    }
  }

  // ------------------------------------------------------------------ library (sync view over a snapshot)
  // The snapshot has every card's name, but only the text of the card being opened (and of
  // small cards): a library of cards with big uploaded art is hundreds of MB, and reading all
  // of it made every editor open seconds slower. The rest is read in the background once the
  // editor is idle, or right away by libraryLoad() when a feature needs particular cards.
  const lib = new Map(window.__sfLibrary || []);
  const unloaded = new Set([...lib].filter(([, v]) => v == null).map(([k]) => k));
  const created = new Map();
  let loading = Promise.resolve();
  function libraryLoad(keys) {
    const want = (keys ? [...keys] : [...unloaded]).filter((k) => unloaded.has(k));
    if (!want.length) return loading;
    loading = loading.then(() =>
      tx(['cards'], 'readonly', (t) => {
        const store = t.objectStore('cards');
        for (const k of want) {
          const r = store.get(k);
          r.onsuccess = () => {
            if (!unloaded.has(k)) return; // written meanwhile: that newer text wins
            unloaded.delete(k);
            if (r.result) lib.set(k, r.result.json);
            else lib.delete(k);
          };
        }
      }).catch((err) => console.warn('[spellforge] library read', err)),
    );
    return loading;
  }
  /** Reads the cards the snapshot left out, a few at a time while the editor is idle. */
  function fillLibrary() {
    if (!unloaded.size) return;
    const idle = window.requestIdleCallback || ((f) => setTimeout(f, 200));
    idle(() => libraryLoad([...unloaded].slice(0, 4)).then(() => setTimeout(fillLibrary, 50)), { timeout: 2000 });
  }
  document.addEventListener('spellforge:ready', () => setTimeout(fillLibrary, 2500), { once: true });
  // Small per-card summary next to the card, so Home and the library list never have to
  // read every card (with its art) just to show names, sets and dates.
  const metaOf = (key, json, savedAt, createdAt) => ({ key: `meta:${key}`, savedAt, createdAt, set: /"sfSet":\{"id":"([^"\\]{1,80})"/.exec(String(json))?.[1] || null, size: json.length });
  const histKey = (key, savedAt) => `hist:${key}\u0000${String(savedAt || 0).padStart(15, '0')}`;
  // Writes the last page couldn't finish (see JOURNAL): the launcher normally replays them
  // first; if the editor opened straight away, they are applied here.
  function replayJournal() {
    let ops = null;
    try {
      ops = JSON.parse(realLS.getItem(JOURNAL) || 'null');
    } catch {}
    if (!Array.isArray(ops)) return;
    for (const o of ops) {
      if (o.t === 'set' && typeof o.json === 'string') librarySet(o.key, o.json);
      else if (o.t === 'rm') libraryRemove(o.key);
      else if (o.t === 'state' && o.value?.key) statePut(o.value);
    }
    try {
      realLS.removeItem(JOURNAL);
    } catch {}
  }

  function librarySet(key, json) {
    const prev = lib.get(key);
    if (prev === json) return;
    lib.set(key, json);
    unloaded.delete(key);
    const now = Date.now();
    track({ t: 'set', key, json, at: now }, () =>
      tx(['cards', 'state'], 'readwrite', (t) => {
        const cards = t.objectStore('cards');
        const state = t.objectStore('state');
        const r = cards.get(key);
        r.onsuccess = () => {
          const old = r.result;
          if (old && old.json !== json) {
            state.put({ key: histKey(key, old.savedAt), card: key, json: old.json, savedAt: old.savedAt });
            pruneHistory(state, key);
          }
          const createdAt = old?.createdAt || created.get(key) || now;
          cards.put({ key, json, savedAt: now, createdAt });
          state.put(metaOf(key, json, now, createdAt));
        };
      }),
    );
  }
  /** Keeps the newest HISTORY_KEEP old versions of one card. Reads only that card's version names. */
  function pruneHistory(state, key) {
    const r = state.getAllKeys(IDBKeyRange.bound(`hist:${key}\u0000`, `hist:${key}\u0000\uffff`));
    r.onsuccess = () => r.result.slice(0, Math.max(0, r.result.length - HISTORY_KEEP)).forEach((k) => state.delete(k));
  }
  function libraryRemove(key) {
    if (!lib.has(key)) return;
    const json = lib.get(key); // null while not read yet: the trash copy is read from storage
    lib.delete(key);
    unloaded.delete(key);
    track({ t: 'rm', key, json, at: Date.now() }, () =>
      tx(['cards', 'trash', 'state'], 'readwrite', (t) => {
        const cards = t.objectStore('cards');
        const r = cards.get(key);
        r.onsuccess = () => {
          const text = json ?? r.result?.json;
          if (text != null) t.objectStore('trash').add({ key, json: text, deletedAt: Date.now() });
          cards.delete(key);
          t.objectStore('state').delete(`thumb:${key}`);
          t.objectStore('state').delete(`meta:${key}`);
        };
      }),
    );
  }

  // ------------------------------------------------------------------ auto-save / recovery
  async function stateGet(key) {
    return tx(['state'], 'readonly', (t) => reqP(t.objectStore('state').get(key))).then((p) => p);
  }
  function statePut(value) {
    for (const o of pending) if (o.t === 'state' && o.value.key === value.key) pending.delete(o); // only the newest counts
    return track({ t: 'state', value }, () => tx(['state'], 'readwrite', (t) => t.objectStore('state').put(value)));
  }
  function stateDelete(key) {
    return enqueue(() => tx(['state'], 'readwrite', (t) => t.objectStore('state').delete(key)));
  }
  const cardName = (json) => {
    try {
      return JSON.parse(json)?.text?.title?.text || '';
    } catch {
      return '';
    }
  };

  // ------------------------------------------------------------------ files
  function download(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => (URL.revokeObjectURL(a.href), a.remove()), 4000);
  }
  const safeName = (s) => String(s || 'card').replace(/[<>:"/\\|?*\x00-\x1f{}]+/g, '').trim().slice(0, 100) || 'card';

  function pickFile(accept) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept;
      input.onchange = () => resolve(input.files[0] || null);
      // No reliable "cancelled" event everywhere; treat focus return without a file as cancel.
      window.addEventListener('focus', () => setTimeout(() => !input.files.length && resolve(null), 1500), { once: true });
      input.click();
    });
  }

  async function dataUrlToBlob(dataUrl) {
    return (await fetch(dataUrl)).blob();
  }

  /** Shows the finished PNG with Share / Save buttons (each tap is a fresh user gesture, which sharing needs). */
  function exportSheet(name, blob) {
    return new Promise((resolve) => {
      const file = new File([blob], `${safeName(name)}.${blob.type === 'image/jpeg' ? 'jpg' : 'png'}`, { type: blob.type });
      const el = document.createElement('div');
      el.className = 'sf-sheet-backdrop';
      const url = URL.createObjectURL(blob);
      el.innerHTML = `<div class="sf-sheet" role="dialog" aria-label="Export card">
        <img alt="">
        <div class="sf-sheet-actions">
          <button data-a="share" class="sf-primary">Share…</button>
          <button data-a="save">${matchMedia('(pointer: coarse)').matches ? 'Save to phone' : 'Download'}</button>
          <button data-a="close">Close</button>
        </div></div>`;
      el.querySelector('img').src = url;
      const canShare = navigator.canShare && navigator.canShare({ files: [file] });
      if (!canShare) el.querySelector('[data-a="share"]').remove();
      const close = (result) => {
        URL.revokeObjectURL(url);
        el.remove();
        resolve(result);
      };
      el.addEventListener('click', async (e) => {
        const a = e.target?.dataset?.a;
        if (e.target === el || a === 'close') return close(null);
        if (a === 'save') {
          download(blob, file.name);
          close({ path: file.name });
        } else if (a === 'share') {
          try {
            await navigator.share({ files: [file], title: name });
            close({ path: file.name });
          } catch (err) {
            if (err && err.name !== 'AbortError') download(blob, file.name), close({ path: file.name });
          }
        }
      });
      document.body.appendChild(el);
    });
  }

  replayJournal();

  // ------------------------------------------------------------------ host API
  let commandHandler = null;
  window.spellforgeHost = {
    platform: 'web',
    libraryKeys: () => [...lib.keys()],
    libraryLoad,
    libraryLoaded: (k) => !unloaded.has(k),
    libraryHas: (k) => lib.has(k),
    libraryGet: (k) => (lib.has(k) ? lib.get(k) : null),
    librarySet,
    libraryRemove,
    /** [{ key, createdAt, updatedAt, thumb }] for the library gallery. */
    async libraryList() {
      await queue; // pending saves first
      const [metas, thumbs] = await Promise.all([
        tx(['state'], 'readonly', (t) => reqP(t.objectStore('state').getAll(IDBKeyRange.bound('meta:', 'meta:\uffff')))).then((p) => p),
        tx(['state'], 'readonly', (t) => reqP(t.objectStore('state').getAll(IDBKeyRange.bound('thumb:', 'thumb:\uffff')))).then((p) => p),
      ]);
      const pics = new Map(thumbs.map((t) => [t.key.slice(6), t.dataUrl]));
      const meta = new Map(metas.map((m) => [m.key.slice(5), m]));
      const setOf = (json) => /"sfSet":\{"id":"([^"\\]{1,80})"/.exec(String(json))?.[1] || null;
      const missing = [...lib.keys()].filter((k) => !meta.has(k));
      if (missing.length) {
        // Cards saved before summaries existed (or by an older copy of the app): read once.
        await tx(['cards'], 'readonly', (t) => {
          const store = t.objectStore('cards');
          for (const k of missing) store.get(k).onsuccess = (e) => e.target.result && meta.set(k, { savedAt: e.target.result.savedAt, createdAt: e.target.result.createdAt, set: setOf(e.target.result.json) });
        });
      }
      return [...lib.keys()].filter((k) => meta.has(k)).map((k) => {
        const m = meta.get(k);
        const loaded = lib.get(k);
        return { key: k, createdAt: m.createdAt || null, updatedAt: m.savedAt || null, thumb: pics.get(k) || null, set: loaded != null ? setOf(loaded) : m.set };
      });
    },
    librarySetThumb(key, dataUrl) {
      if (!lib.has(key) || !/^data:image\/jpeg;base64,/.test(String(dataUrl))) return Promise.resolve(false);
      return enqueue(() => tx(['state'], 'readwrite', (t) => t.objectStore('state').put({ key: `thumb:${key}`, dataUrl }))).then(() => true);
    },
    // No promptSync: the browser's own prompt() works on phones.
    autosave(json) {
      const title = window.card?.text?.title?.text;
      statePut({ key: 'autosave', json, name: typeof title === 'string' ? title : cardName(json), savedAt: Date.now() });
    },
    async getRecovery() {
      const rec = await stateGet('autosave').catch(() => null);
      if (!rec || !rec.json) return null;
      return { json: rec.json, name: rec.name, savedAt: rec.savedAt, afterCrash: false };
    },
    clearRecovery: () => stateDelete('autosave'),
    async saveCardFile({ name, card }) {
      const doc = { format: 'spellforge-card', version: 1, savedAt: new Date().toISOString(), engine: { name: 'cardconjurer' }, card };
      const filename = `${safeName(name)}.sfcard`;
      download(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }), filename);
      return { path: filename };
    },
    async openCardFile() {
      const f = await pickFile('.sfcard,.json,application/json');
      if (!f) return null;
      const doc = JSON.parse(await f.text());
      const card = doc && doc.format === 'spellforge-card' ? doc.card : doc;
      if (!card || !Array.isArray(card.frames)) throw new Error(`${f.name} is not a card file`);
      return { card, path: f.name };
    },
    async savePng({ name, dataUrl, blob }) {
      return exportSheet(name, blob || (await dataUrlToBlob(dataUrl)));
    },
    onCommand(cb) {
      commandHandler = cb;
    },
    /** Resolves once every queued library and auto-save write has landed. */
    flush: () => queue,
    /** Leaving the page: keeps writes that haven't landed yet (replayed next time). */
    persistPending,
    info: async () => ({ platform: 'web', base: BASE }),
  };
  // Keep the library across browser storage clean-ups where the phone allows it.
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
})();

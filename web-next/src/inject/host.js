/*
 * Spellforge host for the TEST version of the phone web app (web-next), derived from
 * web/src/inject/host.js. Loaded into the new editor's page before bridge-early.js, it provides
 * the same window.spellforgeHost API, backed by the test version's own storage:
 *   - card library in IndexedDB 'spellforge-next' (next-store.js), never the live app's
 *     'spellforge'; every write keeps the migration's rules (editedAt, source, nothing pruned)
 *   - auto-save and crash recovery
 *   - .sfcard open/save and PNG share/download
 */
(() => {
  const BASE = window.__SF_BASE__ || '/';

  // ------------------------------------------------------------------ storage (spellforge-next, next-store.js)
  const S = window.SpellforgeNextStore;
  if (!S) throw new Error('next-store.js must load before host.js');

  // Writes are queued so they land in order even if the page is busy.
  let queue = Promise.resolve();
  const enqueue = (fn) => (queue = queue.then(fn).catch((err) => console.error('[spellforge] storage error', err)));

  // Leaving the page (Home, Back, swiping the app away) can stop IndexedDB writes that have
  // not landed yet. Writes still waiting are kept in a small journal in localStorage (which
  // is written at once), and replayed the next time the launcher or editor opens.
  const JOURNAL = 'sf-pending-writes'; // stored as 'sfn:sf-pending-writes' (sfn-env.js)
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
      S.getMany(want)
        .then((got) => {
          for (const k of want) {
            if (!unloaded.has(k)) continue; // written meanwhile: that newer text wins
            unloaded.delete(k);
            const v = got.get(k);
            if (v != null) lib.set(k, v);
            else lib.delete(k);
          }
        })
        .catch((err) => console.warn('[spellforge] library read', err)),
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
    track({ t: 'set', key, json, at: now }, () => S.putJson(key, json, { touch: true, createdAt: created.get(key) || now }));
  }
  function libraryRemove(key) {
    if (!lib.has(key)) return;
    const json = lib.get(key); // null while not read yet: the trash copy is read from storage
    lib.delete(key);
    unloaded.delete(key);
    track({ t: 'rm', key, json, at: Date.now() }, () => S.remove(key, { json }));
  }

  // ------------------------------------------------------------------ auto-save / recovery
  const stateGet = (key) => S.stateGet(key);
  function statePut(value) {
    for (const o of pending) if (o.t === 'state' && o.value.key === value.key) pending.delete(o); // only the newest counts
    return track({ t: 'state', value }, () => S.statePut(value));
  }
  function stateDelete(key) {
    return enqueue(() => S.stateDelete(key));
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
      const rows = await S.list();
      return rows
        .filter((r) => lib.has(r.key))
        .map((r) => {
          const loaded = lib.get(r.key);
          return { key: r.key, createdAt: r.createdAt || null, updatedAt: r.updatedAt || null, thumb: r.thumb || null, set: loaded != null ? S.setOf(loaded) : r.set };
        });
    },
    librarySetThumb(key, dataUrl) {
      if (!lib.has(key) || !/^data:image\/jpeg;base64,/.test(String(dataUrl))) return Promise.resolve(false);
      return enqueue(() => S.setThumb(key, dataUrl)).then(() => true);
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
    info: async () => ({ platform: 'web', base: BASE, test: true }),
  };
  // Keep the library across browser storage clean-ups where the phone allows it.
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
})();

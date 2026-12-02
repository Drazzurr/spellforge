/*
 * Spellforge host for the phone web app. Loaded into Card Conjurer's page before
 * bridge-early.js, it provides the same window.spellforgeHost API the desktop app
 * gets from Electron, backed by browser storage instead of files:
 *   - card library in IndexedDB (no 5 MB localStorage cap), with history and trash
 *   - auto-save and crash recovery
 *   - .sfcard open/save and PNG share/download
 *   - a touch toolbar that sends the same commands the desktop menu does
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

  // ------------------------------------------------------------------ library (sync view over a snapshot)
  const lib = new Map(window.__sfLibrary || []);
  const created = new Map();

  function librarySet(key, json) {
    const prev = lib.get(key);
    if (prev === json) return;
    lib.set(key, json);
    const now = Date.now();
    enqueue(() =>
      tx(['cards', 'history'], 'readwrite', (t) => {
        const cards = t.objectStore('cards');
        const r = cards.get(key);
        r.onsuccess = () => {
          const old = r.result;
          if (old && old.json !== json) {
            const hist = t.objectStore('history');
            hist.add({ key, json: old.json, savedAt: old.savedAt });
            pruneHistory(hist, key);
          }
          cards.put({ key, json, savedAt: now, createdAt: old?.createdAt || created.get(key) || now });
        };
      }),
    );
  }
  function pruneHistory(store, key) {
    const keys = [];
    const c = store.openCursor();
    c.onsuccess = () => {
      const cur = c.result;
      if (cur) {
        if (cur.value.key === key) keys.push(cur.primaryKey);
        cur.continue();
      } else keys.slice(0, Math.max(0, keys.length - HISTORY_KEEP)).forEach((k) => store.delete(k));
    };
  }
  function libraryRemove(key) {
    const json = lib.get(key);
    if (json == null) return;
    lib.delete(key);
    enqueue(() =>
      tx(['cards', 'trash'], 'readwrite', (t) => {
        t.objectStore('trash').add({ key, json, deletedAt: Date.now() });
        t.objectStore('cards').delete(key);
      }),
    );
  }

  // ------------------------------------------------------------------ auto-save / recovery
  async function stateGet(key) {
    return tx(['state'], 'readonly', (t) => reqP(t.objectStore('state').get(key))).then((p) => p);
  }
  function statePut(value) {
    return enqueue(() => tx(['state'], 'readwrite', (t) => t.objectStore('state').put(value)));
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
          <button data-a="save">Save to phone</button>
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

  // ------------------------------------------------------------------ host API
  let commandHandler = null;
  window.spellforgeHost = {
    platform: 'web',
    libraryKeys: () => [...lib.keys()],
    libraryHas: (k) => lib.has(k),
    libraryGet: (k) => (lib.has(k) ? lib.get(k) : null),
    librarySet,
    libraryRemove,
    // No promptSync: the browser's own prompt() works on phones.
    autosave(json) {
      statePut({ key: 'autosave', json, name: cardName(json), savedAt: Date.now() });
    },
    async getRecovery() {
      const rec = await stateGet('autosave').catch(() => null);
      if (!rec || !rec.json) return null;
      if (new URLSearchParams(location.search).has('open')) return null; // opening a saved card instead
      // Nothing to recover if that exact card is already saved in the library.
      for (const v of lib.values()) if (v === rec.json) return null;
      if (rec.json === initialCardJson) return null;
      return { json: rec.json, name: rec.name, savedAt: rec.savedAt };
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
    info: async () => ({ platform: 'web', base: BASE }),
  };
  let initialCardJson = null;
  document.addEventListener('spellforge:ready', async () => {
    try {
      initialCardJson = JSON.stringify(window.spellforge.getCard());
    } catch {}
    // Opened from the launcher's card list: creator/?open=<library key>
    const key = new URLSearchParams(location.search).get('open');
    if (key && lib.has(key)) {
      await window.spellforge.loadCard(lib.get(key));
      history.replaceState(null, '', location.pathname);
    }
  });

  // ------------------------------------------------------------------ touch toolbar
  const icons = {
    home: '<path d="M3 11.5 12 4l9 7.5M5.5 10v10h13V10"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
    redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/>',
    save: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>',
    export: '<path d="M12 15V3m0 0L7.5 7.5M12 3l4.5 4.5"/><path d="M5 13v7h14v-7"/>',
    more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
  };
  const svg = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[k]}</svg>`;
  function run(cmd) {
    if (commandHandler) commandHandler(cmd);
  }
  function buildToolbar() {
    if (new URLSearchParams(location.search).has('automation')) return;
    const bar = document.createElement('nav');
    bar.className = 'sf-toolbar';
    bar.setAttribute('aria-label', 'Spellforge');
    const items = [
      ['home', 'Home', () => (location.href = BASE)],
      ['undo', 'Undo', () => run('undo')],
      ['redo', 'Redo', () => run('redo')],
      ['save', 'Save', () => run('save')],
      ['export', 'Export', () => run('export-png')],
      ['more', 'More', toggleMore],
    ];
    for (const [icon, label, fn] of items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.innerHTML = `${svg(icon)}<span>${label}</span>`;
      b.addEventListener('click', fn);
      bar.appendChild(b);
    }
    const more = document.createElement('div');
    more.className = 'sf-more';
    more.hidden = true;
    for (const [label, cmd] of [
      ['New card from a card type…', 'new-from-preset'],
      ['Open card file (.sfcard)…', 'open-file'],
      ['Save as card file (.sfcard)', 'save-file-as'],
    ]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('click', () => {
        more.hidden = true;
        run(cmd);
      });
      more.appendChild(b);
    }
    function toggleMore(e) {
      e.stopPropagation();
      more.hidden = !more.hidden;
    }
    document.addEventListener('click', (e) => {
      if (!more.contains(e.target)) more.hidden = true;
    });
    document.body.append(more, bar);
    document.body.classList.add('sf-has-toolbar');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildToolbar);
  else buildToolbar();

  // Keep the library across browser storage clean-ups where the phone allows it.
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
})();

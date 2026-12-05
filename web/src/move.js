/*
 * Spellforge moving house: copies this phone's Spellforge data from the old web address to the
 * new one, so Spellforge no longer shares a site (and its storage) with other apps.
 *
 * Rules:
 *  - Only Spellforge's own data is read: its named IndexedDB databases and its own localStorage keys.
 *  - Nothing is ever deleted or overwritten. The old copy stays where it is; on the new site a
 *    record that already exists wins, and a different older version of a card goes into its history.
 *  - Data only ever goes from the old address to the new address (checked on both ends).
 *
 * Two ways to move: a live hand-off between the two pages (window.open + postMessage), or a
 * backup file saved on the old site and restored on the new one.
 */
(() => {
  const CFG = window.SPELLFORGE_MOVE || {};
  const OLD = CFG.old ? new URL(CFG.old) : null;
  const NEW = CFG.new ? new URL(CFG.new) : null;
  const here = location.origin;
  const isOld = !!(OLD && NEW && here === OLD.origin && location.pathname.startsWith(OLD.pathname));
  const isNew = !!(OLD && NEW && here === NEW.origin && !isOld);

  // Spellforge's databases and stores (the same shapes app.js, host.js, studio-store.js and myframes.js create).
  const DBS = [
    { name: 'spellforge', stores: { cards: 'key', history: null, trash: null, state: 'key' } },
    { name: 'spellforge-studio', stores: { templates: 'id' } },
    { name: 'spellforge-frames', stores: { styles: 'id' } },
  ];
  // Card Conjurer's own settings (it stores them unprefixed) and the Spellforge keys that are caches.
  const CC_KEYS = ['autoFrame', 'autoFit', 'autoLoadFrameVersion', 'autoframe-always-nyx', 'preserveArtPosition', 'high-res', 'enableCollectorInfo', 'enableImportCollectorInfo', 'enableNewCollectorStyle', 'defaultCollector', 'lockSetSymbolURL', 'lockSetSymbolCode', 'set-symbol-source'];
  const SKIP_KEYS = new Set(['sf-cc-missing', 'sf-card-meta']);
  const ownKey = (k) => (k.startsWith('sf-') && !SKIP_KEYS.has(k)) || CC_KEYS.includes(k);

  // ---------------------------------------------------------------- IndexedDB helpers
  /** Opens an existing database; resolves null (without creating it) when it doesn't exist. */
  function openExisting(name) {
    return new Promise((resolve) => {
      let r;
      try {
        r = indexedDB.open(name);
      } catch {
        return resolve(null);
      }
      r.onupgradeneeded = (e) => {
        if (e.oldVersion === 0) r.transaction.abort(); // didn't exist: leave it that way
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(null);
      r.onblocked = () => resolve(null);
    });
  }
  function openForWrite(def) {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open(def.name, 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        for (const [s, keyPath] of Object.entries(def.stores)) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, keyPath ? { keyPath } : { autoIncrement: true });
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  const getAll = (d, s) =>
    new Promise((resolve, reject) => {
      const q = d.transaction(s).objectStore(s).getAll();
      q.onsuccess = () => resolve(q.result || []);
      q.onerror = () => reject(q.error);
    });

  // ---------------------------------------------------------------- collect (old site)
  async function collect() {
    const out = { format: 'spellforge-backup', version: 1, from: location.href, at: Date.now(), dbs: {}, local: {} };
    for (const def of DBS) {
      const d = await openExisting(def.name);
      if (!d) continue;
      out.dbs[def.name] = {};
      for (const s of Object.keys(def.stores)) if (d.objectStoreNames.contains(s)) out.dbs[def.name][s] = await getAll(d, s);
      d.close();
    }
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k != null && ownKey(k)) out.local[k] = localStorage.getItem(k);
    }
    return out;
  }
  const counts = (data) => ({
    cards: data.dbs?.spellforge?.cards?.length || 0,
    templates: data.dbs?.['spellforge-studio']?.templates?.length || 0,
    frames: data.dbs?.['spellforge-frames']?.styles?.length || 0,
  });

  // Blobs become data URLs in a backup file (postMessage carries them as they are).
  async function encode(v) {
    if (v instanceof Blob) return { __sfBlob: await new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(v); }) };
    if (Array.isArray(v)) return Promise.all(v.map(encode));
    if (v && typeof v === 'object' && v.constructor === Object) {
      const o = {};
      for (const [k, x] of Object.entries(v)) o[k] = await encode(x);
      return o;
    }
    return v;
  }
  async function decode(v) {
    if (v && typeof v === 'object' && typeof v.__sfBlob === 'string' && Object.keys(v).length === 1) return (await fetch(v.__sfBlob)).blob();
    if (Array.isArray(v)) return Promise.all(v.map(decode));
    if (v && typeof v === 'object' && v.constructor === Object) {
      const o = {};
      for (const [k, x] of Object.entries(v)) o[k] = await decode(x);
      return o;
    }
    return v;
  }

  // ---------------------------------------------------------------- apply (new site): add, never replace
  const sig = (v) => JSON.stringify([v.key, v.savedAt || v.deletedAt || 0, (v.json || '').length]);
  const parse = (s, d) => {
    try {
      return JSON.parse(s);
    } catch {
      return d;
    }
  };
  function mergeLocal(k, incoming) {
    const cur = localStorage.getItem(k);
    if (cur == null) return localStorage.setItem(k, incoming), true;
    if (cur === incoming) return false;
    const a = parse(cur, null);
    const b = parse(incoming, null);
    if (Array.isArray(a) && Array.isArray(b)) {
      // Lists of ids (favorites) or of records with ids (collections, decks): add what's missing.
      const id = (x) => (x && typeof x === 'object' ? x.id : JSON.stringify(x));
      const have = new Set(a.map(id));
      const add = b.filter((x) => !have.has(id(x)));
      if (add.length) localStorage.setItem(k, JSON.stringify(a.concat(add)));
      return add.length > 0;
    }
    return false; // a setting already chosen on the new site stays
  }
  async function apply(raw) {
    const data = await decode(raw);
    if (!data || data.format !== 'spellforge-backup') throw new Error('This is not a Spellforge backup.');
    const res = { cards: 0, updated: 0, templates: 0, frames: 0, settings: 0 };
    for (const def of DBS) {
      const src = data.dbs?.[def.name];
      if (!src) continue;
      const d = await openForWrite(def);
      for (const [s, keyPath] of Object.entries(def.stores)) {
        const rows = src[s];
        if (!Array.isArray(rows) || !rows.length) continue;
        const existing = await getAll(d, s);
        await new Promise((resolve, reject) => {
          const t = d.transaction(def.name === 'spellforge' && s === 'cards' ? ['cards', 'history'] : [s], 'readwrite');
          const st = t.objectStore(s);
          if (keyPath) {
            const byKey = new Map(existing.map((x) => [x[keyPath], x]));
            for (const row of rows) {
              const k = row?.[keyPath];
              if (k == null) continue;
              const cur = byKey.get(k);
              if (!cur) {
                st.add(row);
                if (s === 'cards') res.cards++;
                else if (s === 'templates') res.templates++;
                else if (s === 'styles') res.frames++;
              } else if (s === 'cards' && cur.json !== row.json) {
                // Same name, different card: the newer one is the card, the other goes into its history.
                const hist = t.objectStore('history');
                if ((row.savedAt || 0) > (cur.savedAt || 0)) {
                  hist.add({ key: k, json: cur.json, savedAt: cur.savedAt });
                  st.put({ ...row, createdAt: Math.min(cur.createdAt || row.createdAt || 0, row.createdAt || cur.createdAt || 0) || row.createdAt });
                  res.updated++;
                } else hist.add({ key: k, json: row.json, savedAt: row.savedAt });
              }
            }
          } else {
            const seen = new Set(existing.map(sig));
            for (const row of rows) if (row && !seen.has(sig(row))) (st.add(row), seen.add(sig(row)));
          }
          t.oncomplete = resolve;
          t.onerror = () => reject(t.error);
          t.onabort = () => reject(t.error);
        });
      }
      d.close();
    }
    for (const [k, v] of Object.entries(data.local || {})) if (ownKey(k) && typeof v === 'string' && mergeLocal(k, v)) res.settings++;
    return res;
  }

  // ---------------------------------------------------------------- backup file
  async function saveBackup() {
    const data = await encode(await collect());
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const name = `spellforge-backup-${new Date().toISOString().slice(0, 10)}.sfbackup`;
    const file = new File([blob], name, { type: 'application/json' });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'Spellforge backup' });
        return counts(data);
      } catch (e) {
        if (e?.name === 'AbortError') return null;
      }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => (URL.revokeObjectURL(a.href), a.remove()), 10000);
    return counts(data);
  }
  function pickBackup() {
    return new Promise((resolve) => {
      const i = document.createElement('input');
      i.type = 'file';
      i.accept = '.sfbackup,application/json';
      i.onchange = () => resolve(i.files[0] || null);
      i.click();
    });
  }
  async function restoreBackup(file) {
    file = file || (await pickBackup());
    if (!file) return null;
    return apply(JSON.parse(await file.text()));
  }

  // ---------------------------------------------------------------- live hand-off
  // Old page: answers a "ready" from the new address with the data.
  // New page: says "ready" to the old page (its opener, or the page that offered), then applies.
  const listeners = new Set();
  const on = (fn) => (listeners.add(fn), () => listeners.delete(fn));
  const emit = (e) => listeners.forEach((fn) => fn(e));
  if (isOld) {
    window.addEventListener('message', async (e) => {
      if (e.origin !== NEW.origin || e.data?.type === undefined) return;
      if (e.data.type === 'sf-move-ready' && e.source) {
        emit({ step: 'sending' });
        try {
          const data = await collect();
          e.source.postMessage({ type: 'sf-move-data', data }, NEW.origin);
        } catch (err) {
          emit({ step: 'error', error: String(err?.message || err) });
        }
      } else if (e.data.type === 'sf-move-done') emit({ step: 'done', result: e.data.result });
      else if (e.data.type === 'sf-move-failed') emit({ step: 'error', error: e.data.error });
    });
  }
  if (isNew) {
    window.addEventListener('message', async (e) => {
      if (e.origin !== OLD.origin || !e.source) return;
      if (e.data?.type === 'sf-move-offer') e.source.postMessage({ type: 'sf-move-ready' }, OLD.origin);
      else if (e.data?.type === 'sf-move-data') {
        emit({ step: 'receiving' });
        try {
          const result = await apply(e.data.data);
          e.source.postMessage({ type: 'sf-move-done', result }, OLD.origin);
          emit({ step: 'done', result });
        } catch (err) {
          e.source.postMessage({ type: 'sf-move-failed', error: String(err?.message || err) }, OLD.origin);
          emit({ step: 'error', error: String(err?.message || err) });
        }
      }
    });
  }
  /** Old site: opens the new address in a new tab and hands the data over when it is ready. */
  function moveToNew() {
    const w = window.open(`${NEW.href}#sf-receive`, '_blank');
    return !!w;
  }
  /** New site: opens the old address, which offers its data back to this page. */
  function bringFromOld() {
    const w = window.open(`${OLD.href}#sf-offer`, '_blank');
    return !!w;
  }
  // Pages opened for a hand-off start it themselves.
  function startFromHash() {
    if (isNew && location.hash === '#sf-receive' && window.opener) {
      window.opener.postMessage({ type: 'sf-move-ready' }, OLD.origin);
      return true;
    }
    if (isOld && location.hash === '#sf-offer' && window.opener) {
      window.opener.postMessage({ type: 'sf-move-offer' }, NEW.origin);
      return true;
    }
    return false;
  }

  window.SpellforgeMove = { isOld, isNew, oldUrl: OLD?.href, newUrl: NEW?.href, collect, apply, encode, decode, saveBackup, restoreBackup, moveToNew, bringFromOld, startFromHash, on, counts, ownKey };
})();

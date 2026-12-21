/*
 * Spellforge phone launcher: mounts the studio dashboard (src/ui/dash.js) with an adapter for
 * the phone. Saved cards are in IndexedDB ('spellforge' database, shared with the editor page),
 * Card Conjurer files are downloaded and cached by the service worker (sw.js).
 */
(() => {
  const $ = (s) => document.querySelector(s);
  const core = window.SpellforgeCore;
  const fmtBytes = core.fmtBytes;

  // ---------------------------------------------------------------- service worker
  let swReady = null;
  if ('serviceWorker' in navigator) {
    swReady = navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready);
    // Look for an app update whenever Spellforge comes back to the screen, not only when the
    // phone happens to reload it (a resumed app could otherwise keep showing an old version).
    let lastCheck = 0;
    const checkUpdate = () => {
      if (Date.now() - lastCheck < 60000) return;
      lastCheck = Date.now();
      navigator.serviceWorker.getRegistration().then((r) => r?.update()).catch(() => {});
    };
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && checkUpdate());
    swReady.then(checkUpdate, () => {});
  }
  /** The editor only works once the service worker controls this page. */
  async function controlled() {
    if (!swReady) return false;
    await swReady;
    if (navigator.serviceWorker.controller) return true;
    await new Promise((r) => {
      navigator.serviceWorker.addEventListener('controllerchange', r, { once: true });
      setTimeout(r, 3000);
    });
    return !!navigator.serviceWorker.controller;
  }
  async function goEditor(query = '') {
    const url = `creator/${query}`;
    if (navigator.serviceWorker?.controller) return void (location.href = url);
    dash?.toast('Getting things ready…');
    if (await controlled()) location.href = url;
    else location.reload();
  }

  let msgId = 0;
  const listeners = new Map();
  navigator.serviceWorker?.addEventListener('message', (e) => {
    const fn = listeners.get(e.data?.id);
    if (fn) fn(e.data);
  });
  navigator.serviceWorker?.startMessages?.();
  /**
   * Sends a message to the service worker and waits for its answer. Gives up after
   * `timeout` ms of silence (progress messages count as activity), because a worker that
   * was just replaced by an update, or stopped by the phone, never answers.
   */
  async function ask(msg, onMessage, timeout = 15000) {
    const reg = await swReady;
    const id = ++msgId;
    return new Promise((resolve, reject) => {
      let timer = null;
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          listeners.delete(id);
          reject(new Error('no answer'));
        }, timeout);
      };
      listeners.set(id, (data) => {
        arm();
        if (onMessage) onMessage(data);
        if (data.type !== 'progress') {
          clearTimeout(timer);
          listeners.delete(id);
          resolve(data);
        }
      });
      arm();
      // The newest active worker, not the page's controller, which may be an old version on its way out.
      const target = reg.active || navigator.serviceWorker.controller;
      if (!target) return reject(new Error('no worker'));
      target.postMessage({ ...msg, id });
    });
  }
  async function askRetry(msg, tries = 3) {
    for (let i = 1; ; i++) {
      try {
        return await ask(msg, null, 5000 * 2 ** (i - 1));
      } catch (err) {
        if (i >= tries) throw err;
        await new Promise((r) => setTimeout(r, 600 * i));
      }
    }
  }

  // ---------------------------------------------------------------- library (IndexedDB)
  let dbp = null;
  function openDb() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const r = indexedDB.open('spellforge', 1);
        r.onupgradeneeded = () => {
          const d = r.result;
          for (const s of ['cards', 'history', 'trash', 'state'])
            if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, s === 'history' || s === 'trash' ? { autoIncrement: true } : { keyPath: 'key' });
        };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    }
    return dbp;
  }
  async function tx(stores, mode, fn) {
    const d = await openDb();
    return new Promise((resolve, reject) => {
      const t = d.transaction(stores, mode);
      const out = fn(t);
      t.oncomplete = () => resolve(out && 'result' in out ? out.result : out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }
  const setOf = (json) => /"sfSet":\{"id":"([^"\\]{1,80})"/.exec(String(json))?.[1] || null;

  // Small per-card summary (state 'meta:<name>') written with every save, so Home reads a
  // few KB per card instead of every card with its uploaded art.
  const metaOf = (key, json, savedAt, createdAt) => ({ key: `meta:${key}`, savedAt, createdAt, set: setOf(json), size: json.length });
  // Old versions live in the state store as 'hist:<name>\0<time>', so one card's versions
  // can be found (and trimmed) without reading every other card's.
  const histKey = (key, savedAt) => `hist:${key}\u0000${String(savedAt || 0).padStart(15, '0')}`;
  const HISTORY_KEEP = 20;
  function addHistory(state, key, json, savedAt) {
    state.put({ key: histKey(key, savedAt), card: key, json, savedAt });
    const r = state.getAllKeys(IDBKeyRange.bound(`hist:${key}\u0000`, `hist:${key}\u0000\uffff`));
    r.onsuccess = () => r.result.slice(0, Math.max(0, r.result.length - HISTORY_KEEP)).forEach((k) => state.delete(k));
  }

  async function list() {
    await autoSave().catch((err) => console.warn('[spellforge] auto-save', err));
    const [keys, metas, thumbs] = await Promise.all([
      tx(['cards'], 'readonly', (t) => t.objectStore('cards').getAllKeys()),
      tx(['state'], 'readonly', (t) => t.objectStore('state').getAll(IDBKeyRange.bound('meta:', 'meta:\uffff'))),
      tx(['state'], 'readonly', (t) => t.objectStore('state').getAll(IDBKeyRange.bound('thumb:', 'thumb:\uffff'))),
    ]);
    const pics = new Map((thumbs || []).map((t) => [t.key.slice(6), t.dataUrl]));
    const meta = new Map((metas || []).map((m) => [m.key.slice(5), m]));
    // Card details are only read again (json kept) when the cached index is out of date,
    // or the card has no summary yet (saved by an older version of the app).
    const idx = window.SpellforgeStudio.metaIndex();
    const need = (keys || []).filter((k) => !meta.has(k) || !(idx[k] && idx[k].u === (meta.get(k).savedAt || 0)));
    const jsons = new Map();
    if (need.length) {
      await tx(['cards', 'state'], 'readwrite', (t) => {
        const state = t.objectStore('state');
        for (const k of need) {
          t.objectStore('cards').get(k).onsuccess = (e) => {
            const c = e.target.result;
            if (!c) return;
            jsons.set(k, c.json);
            const m = meta.get(k);
            if (!m || m.savedAt !== (c.savedAt || 0) || m.set !== setOf(c.json)) {
              const fresh = metaOf(k, c.json, c.savedAt || 0, c.createdAt || c.savedAt || 0);
              meta.set(k, fresh);
              state.put(fresh);
            }
          };
        }
      });
    }
    return (keys || [])
      .filter((k) => meta.has(k))
      .map((k) => {
        const m = meta.get(k);
        return { key: k, createdAt: m.createdAt || m.savedAt || 0, updatedAt: m.savedAt || 0, thumb: pics.get(k) || null, set: m.set, json: jsons.get(k) };
      });
  }
  const getJson = (key) => tx(['cards'], 'readonly', (t) => t.objectStore('cards').get(key)).then((c) => (c ? c.json : null));
  async function putJson(key, json, { touch = true, createdAt } = {}) {
    await tx(['cards', 'state'], 'readwrite', (t) => {
      const cards = t.objectStore('cards');
      const state = t.objectStore('state');
      const r = cards.get(key);
      r.onsuccess = () => {
        const old = r.result;
        const now = Date.now();
        if (old && old.json !== json && touch) addHistory(state, key, old.json, old.savedAt);
        const savedAt = touch || !old ? now : old.savedAt;
        const made = old?.createdAt || createdAt || now;
        cards.put({ key, json, savedAt, createdAt: made });
        state.put(metaOf(key, json, savedAt, made));
      };
    });
  }
  async function remove(key, { rename = false } = {}) {
    const json = await getJson(key);
    await tx(['cards', 'trash', 'state'], 'readwrite', (t) => {
      if (!rename && json != null) t.objectStore('trash').add({ key, json, deletedAt: Date.now() });
      t.objectStore('cards').delete(key);
      t.objectStore('state').delete(`thumb:${key}`);
      t.objectStore('state').delete(`meta:${key}`);
    });
  }
  const copyThumb = (from, to, dataUrl) => tx(['state'], 'readwrite', (t) => t.objectStore('state').put({ key: `thumb:${to}`, dataUrl }));
  /** The editor's auto-saved card, if it isn't the same as a saved card. */
  async function unsaved() {
    const rec = await tx(['state'], 'readonly', (t) => t.objectStore('state').get('autosave')).catch(() => null);
    if (!rec || !rec.json) return null;
    // Same as its library entry apart from collection membership (changed from Home) = saved.
    const strip = (json) => {
      try {
        const c = JSON.parse(json);
        delete c.sfSet;
        if (c.sfDFC?.other) delete c.sfDFC.other.sfSet;
        return JSON.stringify(c);
      } catch {
        return json;
      }
    };
    let own = null;
    try {
      own = JSON.parse(rec.json).sfKey || null;
    } catch {}
    if (own) {
      const c = await tx(['cards'], 'readonly', (t) => t.objectStore('cards').get(own)).catch(() => null);
      if (c && (c.json === rec.json || strip(c.json) === strip(rec.json))) return null;
    } else {
      // Only cards of exactly the same length can be the same card: read just those.
      const metas = (await tx(['state'], 'readonly', (t) => t.objectStore('state').getAll(IDBKeyRange.bound('meta:', 'meta:\uffff'))).catch(() => [])) || [];
      const keys = new Set((await tx(['cards'], 'readonly', (t) => t.objectStore('cards').getAllKeys()).catch(() => [])) || []);
      const size = new Map(metas.map((m) => [m.key.slice(5), m.size]));
      const maybe = [...keys].filter((k) => !size.has(k) || size.get(k) === rec.json.length);
      for (const k of maybe) if ((await getJson(k).catch(() => null)) === rec.json) return null;
    }
    return { name: rec.name || '' };
  }

  /**
   * Saves the editor's last auto-saved card to the library, as it is, if the library doesn't
   * have it yet (the editor normally does this itself on its way out; this catches the times
   * the phone closed it before its writes landed). Returns the library key, or null.
   */
  let autoSaving = null;
  /** Library writes the editor couldn't finish as it closed (kept in localStorage by its host). */
  async function replayJournal() {
    let ops = null;
    try {
      ops = JSON.parse(localStorage.getItem('sf-pending-writes') || 'null');
    } catch {}
    if (!Array.isArray(ops)) return;
    for (const o of ops) {
      try {
        if (o.t === 'set' && typeof o.json === 'string') {
          const old = await tx(['cards'], 'readonly', (t) => t.objectStore('cards').get(o.key));
          if (!old || (old.savedAt || 0) <= o.at) await putJson(o.key, o.json, { touch: true });
        } else if (o.t === 'rm') {
          const old = await tx(['cards'], 'readonly', (t) => t.objectStore('cards').get(o.key));
          if (old && (old.savedAt || 0) <= o.at) await remove(o.key);
        } else if (o.t === 'state' && o.value?.key) {
          const old = await tx(['state'], 'readonly', (t) => t.objectStore('state').get(o.value.key));
          if (!old || (old.savedAt || 0) <= (o.value.savedAt || 0)) await tx(['state'], 'readwrite', (t) => t.objectStore('state').put(o.value));
        }
      } catch (err) {
        console.warn('[spellforge] replay', err);
      }
    }
    localStorage.removeItem('sf-pending-writes');
  }
  function autoSave() {
    return (autoSaving ||= (async () => {
      try {
        await replayJournal();
        const rec = await tx(['state'], 'readonly', (t) => t.objectStore('state').get('autosave')).catch(() => null);
        if (!rec || !rec.json || !(await unsaved())) return null;
        const card = JSON.parse(rec.json);
        const keys = new Set(await tx(['cards'], 'readonly', (t) => t.objectStore('cards').getAllKeys()));
        const own = card.sfKey && keys.has(card.sfKey) ? card.sfKey : null;
        const t = card.text || {};
        // A card that was never saved and has nothing written on it isn't worth keeping.
        if (!own && !['title', 'rules', 'flavor'].some((k) => String(t[k]?.text || '').trim())) return null;
        const { key } = core.autoSaveTarget(own, t.title?.text, (k) => keys.has(k), { rename: false });
        card.sfKey = key;
        const json = JSON.stringify(card);
        await putJson(key, json, { touch: true });
        await tx(['state'], 'readwrite', (st) => st.objectStore('state').put({ ...rec, json }));
        return key;
      } finally {
        autoSaving = null;
      }
    })());
  }

  // Old versions (history) and deleted cards (trash) each hold a full copy of the card, art
  // included. The editor keeps 20 versions per card, but saves made from Home (rename,
  // collections, sync, auto-save) were never trimmed and the trash was never emptied, so
  // storage only grew. Once a day: 20 newest versions per card, deleted cards for 30 days.
  const TRASH_DAYS = 30;
  async function tidyStorage() {
    try {
      if (Date.now() - Number(localStorage.getItem('sf-tidy-at') || 0) < 864e5) return;
      localStorage.setItem('sf-tidy-at', String(Date.now()));
    } catch {
      return;
    }
    const cutoff = Date.now() - TRASH_DAYS * 864e5;
    // Versions saved by older copies of the app sit in the 'history' store: move the newest
    // 20 per card to the new place once, then empty it. Read in small steps, so it never
    // holds many cards' art in memory at once.
    let moved = 0;
    for (;;) {
      const batch = await tx(['history'], 'readonly', (t) => t.objectStore('history').getAll(null, 8));
      if (!batch?.length) break;
      const keys = await tx(['history'], 'readonly', (t) => t.objectStore('history').getAllKeys(null, 8));
      await tx(['history', 'state'], 'readwrite', (t) => {
        const state = t.objectStore('state');
        for (const h of batch) if (h?.key != null && h.json != null) addHistory(state, h.key, h.json, h.savedAt);
        for (const k of keys) t.objectStore('history').delete(k);
      });
      moved += batch.length;
      await new Promise((r) => setTimeout(r, 30));
    }
    if (moved) console.info(`[spellforge] moved ${moved} old versions`);
    await tx(['trash'], 'readwrite', (t) => {
      const tr = t.objectStore('trash').openCursor();
      tr.onsuccess = () => {
        const cur = tr.result;
        if (!cur) return;
        if ((cur.value?.deletedAt || 0) < cutoff) cur.delete();
        cur.continue();
      };
    });
  }

  /** Settings › Recently deleted: puts a deleted card back in the library. */
  async function restoreDeleted() {
    const rows = [];
    await tx(['trash'], 'readonly', (t) => {
      const c = t.objectStore('trash').openCursor(null, 'prev');
      c.onsuccess = () => {
        const cur = c.result;
        if (!cur || rows.length >= 8) return;
        if (!rows.some((r) => r.value.key === cur.value?.key)) rows.push({ id: cur.primaryKey, value: cur.value });
        cur.continue();
      };
    });
    if (!rows.length) return void dash.ask('Nothing deleted recently', [{ id: 'ok', label: 'OK', primary: true }], `Deleted cards are kept here for ${TRASH_DAYS} days.`);
    const pick = await dash.ask('Restore a deleted card', [...rows.map((r) => ({ id: String(r.id), label: `${r.value.key} · ${core.ago(r.value.deletedAt)}` })), { id: '', label: 'Cancel' }], `The most recently deleted cards. Deleted cards are kept for ${TRASH_DAYS} days.`);
    const row = rows.find((r) => String(r.id) === pick);
    if (!row) return;
    try {
      const keys = new Set(await tx(['cards'], 'readonly', (t) => t.objectStore('cards').getAllKeys()));
      const key = keys.has(row.value.key) ? core.freeName(row.value.key, (k) => keys.has(k)) : row.value.key;
      let json = row.value.json;
      if (key !== row.value.key) json = JSON.stringify({ ...JSON.parse(json), sfKey: key }); // same card, saved under a free name
      await putJson(key, json, { touch: true });
      await tx(['trash'], 'readwrite', (t) => t.objectStore('trash').delete(row.id));
      dash.toast(`Restored "${key}".`);
      dash.refresh();
    } catch (err) {
      dash.toast(`Couldn't restore: ${err.message || err}`, true);
    }
  }

  /** Sync wrote a newer version of a card: the editor's resume copy follows, so it can't put the old one back. */
  async function syncWrote(key, json) {
    const rec = await tx(['state'], 'readonly', (t) => t.objectStore('state').get('autosave')).catch(() => null);
    if (!rec || !rec.json) return;
    let own = null;
    try {
      own = JSON.parse(rec.json).sfKey || null;
    } catch {}
    if (own === key) await tx(['state'], 'readwrite', (t) => t.objectStore('state').put({ ...rec, json }));
  }
  /** Sync is deleting a card (deleted on another device): forget it as the editor's resume card too. */
  async function syncRemoving(key) {
    const rec = await tx(['state'], 'readonly', (t) => t.objectStore('state').get('autosave')).catch(() => null);
    if (!rec || !rec.json) return;
    let own = null;
    try {
      own = JSON.parse(rec.json).sfKey || null;
    } catch {}
    if (own === key) await tx(['state'], 'readwrite', (t) => t.objectStore('state').delete('autosave'));
  }

  // ---------------------------------------------------------------- files
  function pickFiles() {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.sfcard,.json,application/json';
      input.multiple = true;
      input.onchange = async () => {
        const out = [];
        for (const f of input.files) {
          try {
            const doc = JSON.parse(await f.text());
            const card = doc && doc.format === 'spellforge-card' ? doc.card : doc;
            if (!core.isCardObject(card)) throw new Error('not a Spellforge or Card Conjurer card file');
            out.push({ card, name: f.name.replace(/\.[^.]+$/, '') });
          } catch (err) {
            out.push({ error: `${f.name}: ${err.message}` });
          }
        }
        resolve(out);
      };
      input.click();
    });
  }
  const safeName = (s) => String(s || 'card').replace(/[<>:"/\\|?*\x00-\x1f{}]+/g, '').trim().slice(0, 100) || 'card';
  function saveCardFile(name, card) {
    const doc = { format: 'spellforge-card', version: 1, savedAt: new Date().toISOString(), engine: { name: 'cardconjurer' }, card };
    const filename = `${safeName(name)}.sfcard`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }));
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => (URL.revokeObjectURL(a.href), a.remove()), 4000);
    return Promise.resolve({ path: filename });
  }

  // ---------------------------------------------------------------- offline packs
  const CORE = ['creator/', 'css/', 'js/', 'fonts/', 'img/manaSymbols/', 'img/watermarks/', 'img/setSymbols/'];
  const isRootImg = (p) => /^img\/[^/]+$/.test(p);
  const PACKS = [
    { id: 'core', name: 'Essentials', note: 'App code, fonts, mana and set symbols', test: (p) => CORE.some((c) => p.startsWith(c)) || isRootImg(p) },
    { id: 'm15', name: 'Modern frames', note: 'The standard frames most cards use', test: (p) => p.startsWith('img/frames/m15/') },
    { id: 'all', name: 'Everything', note: 'Every frame style (includes the two above)', test: () => true },
  ];
  const off = { index: null, cached: new Set(), busy: false, cancelled: false, progress: null, error: null, subs: new Set() };
  const MISSING_KEY = 'sf-cc-missing'; // files Card Conjurer itself no longer has (404)
  let missing = new Set();
  try {
    missing = new Set(JSON.parse(localStorage.getItem(MISSING_KEY) || '[]'));
  } catch {}
  const saveMissing = () => {
    try {
      localStorage.setItem(MISSING_KEY, JSON.stringify([...missing]));
    } catch {}
  };
  const notify = () => off.subs.forEach((fn) => fn());
  async function loadIndex() {
    if (!off.index) {
      const res = await fetch('cc-index.json');
      if (!res.ok) throw new Error(`file list: HTTP ${res.status}`);
      off.index = (await res.json()).files;
    }
    return off.index;
  }
  async function refreshCached() {
    if (!swReady) throw new Error('Downloads need a browser with service worker support.');
    await loadIndex();
    off.cached = new Set((await askRetry({ type: 'cached' })).paths || []);
  }
  function packInfo(pack) {
    const list = off.index.filter(([p]) => pack.test(p));
    const total = list.reduce((n, [, s]) => n + s, 0);
    const ok = (p) => off.cached.has(p) || missing.has(p);
    const have = list.filter(([p]) => ok(p));
    const haveBytes = have.reduce((n, [, s]) => n + s, 0);
    const gone = list.filter(([p]) => missing.has(p) && !off.cached.has(p)).length;
    return { list, total, have: have.length, haveBytes, gone, complete: have.length === list.length };
  }
  const BATCH = 60;
  async function download(pack, h) {
    if (off.busy) return;
    const { list, total } = packInfo(pack);
    const todo = list.filter(([p]) => !off.cached.has(p) && !missing.has(p));
    const need = todo.reduce((n, [, s]) => n + s, 0);
    const est = await navigator.storage?.estimate?.().catch(() => null);
    if (est && est.quota && est.quota - est.usage < need * 1.1) {
      const go = await h.ask(`${pack.name} needs about ${fmtBytes(need)} more, but the phone reports only ${fmtBytes(est.quota - est.usage)} free for Spellforge.`, [{ id: 'y', label: 'Try anyway' }, { id: 'n', label: 'Cancel', primary: true }]);
      if (go !== 'y') return;
    } else if (need > 300e6) {
      const go = await h.ask(`Download ${pack.name}?`, [{ id: 'y', label: `Download ${fmtBytes(need)}`, primary: true }, { id: 'n', label: 'Not now' }], 'Best on Wi-Fi. You can keep using the app while it downloads, and resume later if it stops.');
      if (go !== 'y') return;
    }
    navigator.storage?.persist?.().catch(() => {});
    off.busy = true;
    off.cancelled = false;
    off.error = null;
    let got = total - need;
    const failed = [];
    const newlyMissing = [];
    off.progress = { name: pack.name, got, total, failed: 0 };
    notify();
    const show = (extra = 0) => {
      off.progress = { name: pack.name, got: got + extra, total, failed: failed.length };
      notify();
    };
    const run = async (files) => {
      for (let i = 0; i < files.length && !off.cancelled; i += BATCH) {
        const batch = files.slice(i, i + BATCH);
        let r;
        try {
          r = await ask({ type: 'prefetch', files: batch }, (m) => m.type === 'progress' && show(m.bytes), 60000);
        } catch {
          failed.push(...batch);
          show();
          continue;
        }
        got += r.bytes || 0;
        const byPath = new Map(batch.map((f) => [f[0], f]));
        for (const p of r.missing || []) newlyMissing.push(p);
        for (const p of r.failed || []) failed.push(byPath.get(p));
        show();
      }
    };
    await run(todo);
    if (failed.length && !off.cancelled) {
      const retry = failed.splice(0);
      await new Promise((r) => setTimeout(r, 1500));
      await run(retry);
    }
    for (const p of newlyMissing) missing.add(p);
    if (newlyMissing.length) saveMissing();
    off.busy = false;
    off.progress = null;
    await refreshCached().catch(() => {});
    if (failed.length && !off.cancelled) {
      const est2 = await navigator.storage?.estimate?.().catch(() => null);
      const full = est2 && est2.quota && est2.quota - est2.usage < 50e6;
      off.error = full ? `The phone ran out of space for Spellforge: ${failed.length} files were not saved. Free up some space, then tap Resume.` : `${failed.length} files could not be downloaded (connection trouble). Tap Resume to try them again.`;
    }
    notify();
  }

  /** Draws the Offline assets screen and keeps it up to date while it is shown. */
  function renderOffline(body, h) {
    const { svg } = h;
    const el = (tag, attrs, ...kids) => {
      const e = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs || {})) {
        if (k === 'class') e.className = v;
        else if (k === 'text') e.textContent = v;
        else if (k === 'html') e.innerHTML = v;
        else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
        else e.setAttribute(k, v);
      }
      e.append(...kids.filter(Boolean));
      return e;
    };
    const packsBox = el('div', { class: 'sf-d-offline' });
    const progBox = el('div');
    const storageBox = el('div', { class: 'sf-d-group' });
    const intro = el('p', { class: 'sf-d-muted sf-d-pad', text: 'Card Conjurer files download the first time something needs them and stay on this phone. Download a pack ahead of time so frames are ready without a connection. Packs overlap: Everything includes the other two.' });
    const clearBtn = el('button', { type: 'button', class: 'sf-d-btn sf-d-danger-btn', html: `${svg('trash')}<span>Remove downloaded Card Conjurer files</span>` });
    body.append(intro, progBox, packsBox, storageBox, clearBtn);
    clearBtn.onclick = async () => {
      const pick = await h.ask('Remove all downloaded Card Conjurer files?', [{ id: 'y', label: 'Remove files', danger: true, primary: true }, { id: 'n', label: 'Cancel' }], 'Your saved cards, templates, collections, imported art and My frames are kept (they are stored separately). Frames download again when you use them; until then, cards using them need a connection.');
      if (pick !== 'y') return;
      try {
        await ask({ type: 'clear-cc' });
        missing = new Set();
        saveMissing();
        await refreshCached();
        h.toast('Downloaded Card Conjurer files removed. Your cards are untouched.');
      } catch {
        h.toast('Could not remove the files. Try again.', true);
      }
      draw();
    };
    const draw = async () => {
      if (!body.isConnected) return void off.subs.delete(draw);
      progBox.textContent = '';
      if (off.progress) {
        const p = off.progress;
        const pct = Math.min(100, (p.got / p.total) * 100);
        const bar = el('div', { class: 'sf-d-bar' }, el('span'));
        bar.firstChild.style.width = `${pct}%`;
        const stop = el('button', { type: 'button', class: 'sf-d-btn sf-d-btn-sm', text: off.cancelled ? 'Stopping…' : 'Pause' });
        stop.disabled = off.cancelled;
        stop.onclick = () => ((off.cancelled = true), draw());
        progBox.append(el('div', { class: 'sf-d-progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(pct)), 'aria-label': `${p.name} download` }, bar, el('div', { class: 'sf-d-progress-row' }, el('span', { text: `${p.name}: ${fmtBytes(p.got)} of ${fmtBytes(p.total)} (${Math.floor(pct)}%)${p.failed ? ` · ${p.failed} failed, retrying` : ''}` }), stop)));
      }
      if (off.error) progBox.append(el('div', { class: 'sf-d-note', role: 'alert', html: `${svg('warn')}` }, el('span', { text: off.error })));
      packsBox.textContent = '';
      if (!off.index) packsBox.append(el('p', { class: 'sf-d-muted', text: 'Checking what is on this phone…' }));
      else {
        for (const pack of PACKS) {
          const i = packInfo(pack);
          let meta = `${pack.note} · ${fmtBytes(i.total)}`;
          if (i.have && !i.complete) meta += ` · ${Math.min(99, Math.floor((i.haveBytes / i.total) * 100))}% downloaded`;
          if (i.complete && i.gone) meta += ` · ${i.gone} file${i.gone === 1 ? '' : 's'} no longer offered by Card Conjurer`;
          const right = i.complete
            ? el('span', { class: 'sf-d-pack-done', html: `${svg('check')}Downloaded` })
            : el('button', { type: 'button', class: 'sf-d-btn sf-d-btn-sm sf-d-btn-primary', text: i.have ? 'Resume' : 'Download', onclick: () => download(pack, h) });
          if (!i.complete && off.busy) right.disabled = true;
          packsBox.append(el('div', { class: 'sf-d-pack' }, el('div', { class: 'sf-d-pack-t' }, el('b', { text: pack.name }), el('small', { text: meta })), right));
        }
      }
      const est = await navigator.storage?.estimate?.().catch(() => null);
      const persisted = await navigator.storage?.persisted?.().catch(() => null);
      storageBox.textContent = '';
      if (est) {
        const meter = el('div', { class: 'sf-d-meter' }, el('span'));
        meter.firstChild.style.width = `${Math.min(100, ((est.usage || 0) / (est.quota || 1)) * 100)}%`;
        storageBox.append(el('h2', { class: 'sf-d-group-h', text: 'Storage' }), el('div', { class: 'sf-d-group-b sf-d-about' }, el('p', { text: `Spellforge uses ${fmtBytes(est.usage || 0)} on this phone, with up to ${fmtBytes(Math.max(0, (est.quota || 0) - (est.usage || 0)))} more available to it.` }), meter, el('p', { class: 'sf-d-muted', text: persisted ? 'Storage is marked as persistent, so the browser keeps it when space runs low.' : 'Installing Spellforge to your home screen helps the phone keep these files.' })));
      }
    };
    off.subs.add(draw);
    draw();
    if (!off.busy)
      refreshCached().then(draw, (err) => {
        packsBox.textContent = '';
        const retry = el('button', { type: 'button', class: 'sf-d-btn sf-d-btn-sm', text: 'Try again', onclick: () => refreshCached().then(draw, () => {}) });
        packsBox.append(el('div', { class: 'sf-d-note' }, el('span', { text: `Could not check the downloads on this phone. ${err.message === 'no answer' ? '' : err.message}` }), retry));
      });
  }
  /** Which built-in frames are already on the phone (for the Frame library badges). */
  async function framesStatus() {
    await refreshCached();
    const presets = await getPresets();
    const out = {};
    for (const p of presets) {
      const srcs = [...(p.card?.frames || []), ...(p.card?.sfDFC?.other?.frames || [])].map((f) => String(f.src || '').replace(/^\//, '')).filter(Boolean);
      out[p.id] = srcs.length && srcs.every((s) => off.cached.has(s)) ? 'ready' : 'remote';
    }
    return { presets: out, note: navigator.onLine ? '' : "You're offline: frames marked \"Downloads when used\" need a connection the first time." };
  }

  let presetsP = null;
  const getPresets = () => (presetsP ||= fetch('__spellforge/presets.json').then((r) => r.json()).then((d) => d.presets));

  // ---------------------------------------------------------------- install
  const standalone = matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || navigator.standalone;
  let deferredInstall = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstall = e;
  });
  function installNotice() {
    if (standalone || localStorage.getItem('sf-install-dismissed')) return null;
    const n = document.createElement('div');
    n.className = 'sf-d-notice';
    n.innerHTML = `${window.SpellforgeDash.icon('phone')}<span><b>Install Spellforge</b> for full screen and offline use</span>`;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sf-d-btn sf-d-btn-sm';
    b.textContent = deferredInstall ? 'Install' : 'How';
    b.onclick = async () => {
      if (deferredInstall) {
        deferredInstall.prompt();
        await deferredInstall.userChoice;
        deferredInstall = null;
        n.remove();
      } else dash.ask('Add to home screen', [{ id: 'ok', label: 'OK', primary: true }], 'In Chrome, tap ⋮ then "Add to Home screen" (or "Install app").');
    };
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'sf-d-icon';
    x.setAttribute('aria-label', 'Dismiss');
    x.innerHTML = window.SpellforgeDash.icon('close');
    x.onclick = () => (localStorage.setItem('sf-install-dismissed', '1'), n.remove());
    n.append(b, x);
    return n;
  }

  // ---------------------------------------------------------------- adapter
  const qs = (o) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(o)) if (v === true) p.set(k, '');
    else if (v) p.set(k, v);
    const s = p.toString().replace(/=(&|$)/g, '$1');
    return s ? `?${s}` : '';
  };
  const adapter = {
    platform: 'web',
    history: true,
    list,
    getJson,
    putJson,
    remove,
    copyThumb,
    unsaved,
    autoSave,
    syncWrote,
    syncRemoving,
    resume: () => goEditor(''),
    open: async (key, { cmd, needsThumb } = {}) => {
      // The editor shows the card's library picture while it draws the real card.
      try {
        const row = await Promise.race([tx(['state'], 'readonly', (t) => t.objectStore('state').get(`thumb:${key}`)), new Promise((r) => setTimeout(r, 150))]);
        if (row?.dataUrl) sessionStorage.setItem('sf-open-thumb', JSON.stringify({ key, dataUrl: row.dataUrl }));
        else sessionStorage.removeItem('sf-open-thumb');
      } catch {}
      return goEditor(qs({ open: key, thumb: !!needsThumb, cmd }));
    },
    start: ({ kind, id, set }) => goEditor(qs({ blank: kind === 'blank', preset: kind === 'preset' && id, template: kind === 'template' && id, frame: kind === 'frame' && id, set })),
    editor: (cmd) => goEditor(qs({ cmd })),
    numberSet: (id) => goEditor(qs({ numberSet: id })),
    decks: () => {
      try {
        const d = JSON.parse(localStorage.getItem('sf-decks') || '[]');
        return Array.isArray(d) ? d : [];
      } catch {
        return [];
      }
    },
    openDeck: (id) => goEditor(qs({ cmd: 'library', deck: id })),
    deckExport: (id, mode) => goEditor(qs({ cmd: mode === 'print' ? 'print-sheets' : 'tts-deck', deck: id })),
    importFiles: pickFiles,
    saveCardFile,
    presets: getPresets,
    asset: (src) => String(src).replace(/^\//, ''),
    offline: { render: renderOffline, framesStatus },
    installNotice,
    async about() {
      const pong = await ask({ type: 'ping' }, null, 3000).catch(() => null);
      return { version: pong?.version ? `(phone app, build ${pong.version})` : '(phone app)' };
    },
    settingsRows() {
      const rows = [];
      if (!standalone) rows.push({ icon: 'phone', label: 'Install on this phone', sub: 'Opens full screen, without the address bar', action: () => (deferredInstall ? deferredInstall.prompt() : dash.ask('Add to home screen', [{ id: 'ok', label: 'OK', primary: true }], 'In Chrome, tap ⋮ then "Add to Home screen" (or "Install app").')) });
      rows.push({ icon: 'trash', label: 'Recently deleted', sub: `Restore a card deleted in the last ${TRASH_DAYS} days`, action: () => restoreDeleted() });
      rows.push({ icon: 'storage', label: 'Your cards stay on this phone', sub: 'Saved cards, templates and collections are kept in this browser\'s storage. Export .sfcard files to back them up.' });
      return rows;
    },
  };

  const dash = window.SpellforgeDash.mount($('#app'), adapter);
  document.body.classList.remove('loading');
  // Coming back from the editor (Back button, or the page restored from memory): fresh data.
  window.addEventListener('pageshow', (e) => e.persisted && dash.refresh());
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && dash.refresh());
  navigator.serviceWorker?.addEventListener('controllerchange', () => !off.busy && off.index && refreshCached().then(notify, () => {}));
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  setTimeout(() => tidyStorage().catch((err) => console.warn('[spellforge] tidy', err)), 4000);
})();

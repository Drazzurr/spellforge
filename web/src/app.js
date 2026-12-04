/* Spellforge phone launcher: library list, offline downloads, install prompt. */
(() => {
  const $ = (s) => document.querySelector(s);
  const fmtBytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

  // ---------------------------------------------------------------- service worker
  let swReady = null;
  if ('serviceWorker' in navigator) {
    swReady = navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready);
    $('#engine-status').textContent = 'Card Conjurer is fetched the first time you open the creator, then kept on this phone.';
  } else {
    $('#engine-status').textContent = 'This browser cannot run Spellforge offline (no service worker support).';
  }
  /** The creator only works once the service worker controls this page. */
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
  document.addEventListener('click', async (e) => {
    const a = e.target.closest('a[href^="creator/"]');
    if (!a || navigator.serviceWorker?.controller) return;
    e.preventDefault();
    $('#engine-status').textContent = 'Getting things ready…';
    if (await controlled()) location.href = a.href;
    else location.reload();
  });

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
  /** ask() with a few retries, for answers the page cannot do without. */
  async function askRetry(msg, tries = 3) {
    for (let i = 1; ; i++) {
      try {
        return await ask(msg, null, 5000 * 2 ** (i - 1)); // 5 s, then 10 s, then 20 s
      } catch (err) {
        if (i >= tries) throw err;
        await new Promise((r) => setTimeout(r, 600 * i));
      }
    }
  }

  // ---------------------------------------------------------------- library
  function openDb() {
    return new Promise((resolve, reject) => {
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
  async function store(name, mode, fn) {
    const d = await openDb();
    return new Promise((resolve, reject) => {
      const t = d.transaction(name, mode);
      const r = fn(t.objectStore(name));
      t.oncomplete = () => resolve(r && r.result);
      t.onerror = () => reject(t.error);
    });
  }

  async function renderCards() {
    const cards = (await store('cards', 'readonly', (s) => s.getAll()).catch(() => [])) || [];
    cards.sort((a, b) => b.savedAt - a.savedAt);
    // Preview pictures saved by the creator (state store, "thumb:<card name>").
    const thumbs = (await store('state', 'readonly', (s) => s.getAll(IDBKeyRange.bound('thumb:', 'thumb:\uffff'))).catch(() => [])) || [];
    const pics = new Map(thumbs.map((t) => [t.key.slice(6), t.dataUrl]));
    const ul = $('#cards');
    ul.textContent = '';
    $('#no-cards').hidden = cards.length > 0;
    for (const c of cards) {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = `creator/?open=${encodeURIComponent(c.key)}`;
      const pic = pics.get(c.key);
      if (pic) {
        const img = document.createElement('img');
        img.src = pic;
        img.alt = '';
        img.loading = 'lazy';
        a.appendChild(img);
      } else {
        const ph = document.createElement('span');
        ph.className = 'nopic';
        ph.textContent = (c.key.trim()[0] || '?').toUpperCase();
        a.appendChild(ph);
      }
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = c.key;
      const meta = document.createElement('span');
      meta.className = 'meta';
      meta.textContent = new Date(c.savedAt).toLocaleDateString([], { dateStyle: 'medium' });
      a.append(name, meta);
      const del = document.createElement('button');
      del.setAttribute('aria-label', `Delete ${c.key}`);
      del.textContent = '×';
      del.onclick = async () => {
        if (!confirm(`Delete "${c.key}"? It moves to the trash inside the app.`)) return;
        const d = await openDb();
        await new Promise((resolve) => {
          const t = d.transaction(['cards', 'trash', 'state'], 'readwrite');
          t.objectStore('trash').add({ key: c.key, json: c.json, deletedAt: Date.now() });
          t.objectStore('cards').delete(c.key);
          t.objectStore('state').delete(`thumb:${c.key}`);
          t.oncomplete = resolve;
        });
        renderCards();
      };
      li.append(a, del);
      ul.appendChild(li);
    }
  }
  async function showContinue() {
    const rec = await store('state', 'readonly', (s) => s.get('autosave')).catch(() => null);
    const btn = $('#continue-card');
    btn.hidden = true;
    if (!rec || !rec.json) return;
    const saved = (await store('cards', 'readonly', (s) => s.getAll()).catch(() => [])) || [];
    if (saved.some((c) => c.json === rec.json)) return;
    btn.textContent = `Continue unsaved card${rec.name ? `: ${rec.name}` : ''}`;
    btn.hidden = false;
  }
  // The list and the Continue button come from on-phone storage a moment after the page
  // opens; show the page once they are in place so nothing below them jumps down.
  const settled = Promise.all([renderCards(), showContinue()]).catch(() => {});
  Promise.race([settled, new Promise((r) => setTimeout(r, 400))]).then(() => document.body.classList.remove('loading'));
  window.addEventListener('pageshow', (e) => e.persisted && (renderCards(), showContinue()));

  $('#import-file').onclick = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.sfcard,.json,application/json';
    input.multiple = true;
    input.onchange = async () => {
      for (const f of input.files) {
        try {
          const doc = JSON.parse(await f.text());
          const card = doc && doc.format === 'spellforge-card' ? doc.card : doc;
          if (!card || !Array.isArray(card.frames)) throw new Error('not a card file');
          let key = card.text?.title?.text || f.name.replace(/\.[^.]+$/, '');
          const existing = await store('cards', 'readonly', (s) => s.get(key));
          if (existing) key = `${key} (imported ${new Date().toLocaleDateString()})`;
          const now = Date.now();
          await store('cards', 'readwrite', (s) => s.put({ key, json: JSON.stringify(card), savedAt: now, createdAt: now }));
        } catch (err) {
          alert(`${f.name}: ${err.message}`);
        }
      }
      renderCards();
    };
    input.click();
  };

  // ---------------------------------------------------------------- offline packs
  const CORE = ['creator/', 'css/', 'js/', 'fonts/', 'img/manaSymbols/', 'img/watermarks/', 'img/setSymbols/'];
  const isRootImg = (p) => /^img\/[^/]+$/.test(p);
  const PACKS = [
    { id: 'core', name: 'Essentials', note: 'App code, fonts, mana and set symbols', test: (p) => CORE.some((c) => p.startsWith(c)) || isRootImg(p) },
    { id: 'm15', name: 'Modern frames', note: 'The standard frames most cards use', test: (p) => p.startsWith('img/frames/m15/') },
    { id: 'all', name: 'Everything', note: 'Every frame style', test: () => true },
  ];
  let index = null;
  let cached = new Set();
  let busy = false;
  let cancelled = false;

  // Files Card Conjurer itself no longer has (404). Remembered so a pack can still finish.
  const MISSING_KEY = 'sf-cc-missing';
  let missing = new Set();
  try {
    missing = new Set(JSON.parse(localStorage.getItem(MISSING_KEY) || '[]'));
  } catch {}
  const saveMissing = () => {
    try {
      localStorage.setItem(MISSING_KEY, JSON.stringify([...missing]));
    } catch {}
  };

  async function loadIndex() {
    if (!index) {
      const res = await fetch('cc-index.json');
      if (!res.ok) throw new Error(`file list: HTTP ${res.status}`);
      index = (await res.json()).files;
    }
    return index;
  }

  function packsMessage(text, retry) {
    const ul = $('#packs');
    ul.textContent = '';
    const li = document.createElement('li');
    li.className = 'packs-msg';
    const span = document.createElement('div');
    span.className = 'meta';
    span.textContent = text;
    li.appendChild(span);
    if (retry) {
      const b = document.createElement('button');
      b.className = 'btn small';
      b.textContent = 'Try again';
      b.onclick = () => refreshPacks();
      li.appendChild(b);
    }
    ul.appendChild(li);
  }

  let refreshing = null;
  function refreshPacks() {
    // One refresh at a time; a second request waits for it and then runs again.
    refreshing = (refreshing || Promise.resolve()).then(doRefresh, doRefresh);
    return refreshing;
  }
  async function doRefresh() {
    if (!swReady) return packsMessage('Downloads need a browser with service worker support.');
    if (!$('#packs').children.length) packsMessage('Checking what is on this phone…');
    let files;
    try {
      files = await loadIndex();
      cached = new Set((await askRetry({ type: 'cached' })).paths || []);
    } catch (err) {
      packsMessage('Could not check the downloads on this phone.', true);
      showStorage();
      return;
    }
    const ul = $('#packs');
    ul.textContent = '';
    for (const pack of PACKS) {
      const list = files.filter(([p]) => pack.test(p));
      const total = list.reduce((n, [, s]) => n + s, 0);
      const ok = (p) => cached.has(p) || missing.has(p);
      const have = list.filter(([p]) => ok(p));
      const haveBytes = have.reduce((n, [, s]) => n + s, 0);
      const gone = list.filter(([p]) => missing.has(p) && !cached.has(p)).length;
      const complete = have.length === list.length;
      const li = document.createElement('li');
      const left = document.createElement('div');
      left.innerHTML = `<div class="name"></div><div class="meta"></div>`;
      left.querySelector('.name').textContent = pack.name;
      let meta = `${pack.note} · ${fmtBytes(total)}`;
      if (have.length && !complete) meta += ` · ${Math.min(99, Math.floor((haveBytes / total) * 100))}% downloaded`;
      if (complete && gone) meta += ` · ${gone} file${gone === 1 ? '' : 's'} not available from Card Conjurer`;
      left.querySelector('.meta').textContent = meta;
      li.appendChild(left);
      if (complete) {
        const s = document.createElement('span');
        s.className = 'done';
        s.textContent = 'Downloaded';
        li.appendChild(s);
      } else {
        const b = document.createElement('button');
        b.className = 'btn small';
        b.textContent = have.length ? 'Resume' : 'Download';
        b.disabled = busy;
        b.onclick = () => download(pack, list);
        li.appendChild(b);
      }
      ul.appendChild(li);
    }
    showStorage();
  }

  const BATCH = 60;
  async function download(pack, list) {
    if (busy) return;
    const total = list.reduce((n, [, s]) => n + s, 0);
    const todo = list.filter(([p]) => !cached.has(p) && !missing.has(p));
    const need = todo.reduce((n, [, s]) => n + s, 0);
    const est = await navigator.storage?.estimate?.().catch(() => null);
    if (est && est.quota && est.quota - est.usage < need * 1.1 && !confirm(`${pack.name} needs about ${fmtBytes(need)} more, but the phone reports only ${fmtBytes(est.quota - est.usage)} free for this app. Try anyway?`)) return;
    if (need > 300e6 && !confirm(`${pack.name} needs about ${fmtBytes(need)} more. Best on Wi-Fi. Download now?`)) return;
    navigator.storage?.persist?.().catch(() => {});
    busy = true;
    cancelled = false;
    refreshPacks();
    let got = total - need;
    const failed = [];
    const newlyMissing = [];
    $('#progress').hidden = false;
    const bar = $('#progress .bar span');
    const text = $('#progress-text');
    const show = (extra = 0) => {
      bar.style.width = `${Math.min(100, ((got + extra) / total) * 100)}%`;
      text.textContent = `${pack.name}: ${fmtBytes(got + extra)} of ${fmtBytes(total)}${failed.length ? ` · ${failed.length} failed` : ''}`;
    };
    show();
    const run = async (files) => {
      for (let i = 0; i < files.length && !cancelled; i += BATCH) {
        const batch = files.slice(i, i + BATCH);
        let r;
        try {
          r = await ask({ type: 'prefetch', files: batch }, (m) => m.type === 'progress' && show(m.bytes), 60000);
        } catch {
          // The worker went quiet (stopped by the phone, or replaced by an update): count
          // the batch as failed for now; the retry pass below picks it up.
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
    // One more pass over anything that failed, now that the network has had a moment.
    if (failed.length && !cancelled) {
      const retry = failed.splice(0);
      await new Promise((r) => setTimeout(r, 1500));
      await run(retry);
    }
    for (const p of newlyMissing) missing.add(p);
    if (newlyMissing.length) saveMissing();
    busy = false;
    $('#progress').hidden = true;
    await refreshPacks();
    if (failed.length && !cancelled) {
      const est2 = await navigator.storage?.estimate?.().catch(() => null);
      const full = est2 && est2.quota && est2.quota - est2.usage < 50e6;
      alert(
        full
          ? `The phone ran out of space for Spellforge: ${failed.length} files were not saved. Free up some space, then tap Resume.`
          : `${failed.length} files could not be downloaded (connection trouble). Tap Resume to try them again.`,
      );
    }
  }
  $('#cancel').onclick = () => {
    cancelled = true;
    $('#progress-text').textContent = 'Stopping…';
  };

  async function showStorage() {
    const est = await navigator.storage?.estimate?.().catch(() => null);
    if (est) $('#storage').textContent = `Using ${fmtBytes(est.usage || 0)} on this phone (${fmtBytes(est.quota || 0)} available to the app).`;
  }
  $('#clear-cache').onclick = async () => {
    if (!confirm('Remove all downloaded Card Conjurer files? Your saved cards are kept. Files download again when needed.')) return;
    await ask({ type: 'clear-cc' }).catch(() => {});
    missing = new Set();
    saveMissing();
    refreshPacks();
  };
  if (swReady) swReady.then(refreshPacks, () => packsMessage('Could not start offline support in this browser.', true));
  else refreshPacks();
  // An app update swaps the service worker; ask the new one.
  navigator.serviceWorker?.addEventListener('controllerchange', () => !busy && refreshPacks());
  window.addEventListener('pageshow', (e) => e.persisted && !busy && refreshPacks());

  // ---------------------------------------------------------------- install prompt
  const standalone = matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || navigator.standalone;
  if (!standalone) {
    $('#install').hidden = false;
    $('#install-manual').hidden = false;
    let deferred = null;
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferred = e;
      $('#install-btn').hidden = false;
      $('#install-manual').hidden = true;
    });
    $('#install-btn').onclick = async () => {
      if (!deferred) return;
      deferred.prompt();
      await deferred.userChoice;
      deferred = null;
    };
    window.addEventListener('appinstalled', () => ($('#install').hidden = true));
  }
})();

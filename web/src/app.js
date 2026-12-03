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
  async function ask(msg, onMessage) {
    const reg = await swReady;
    const id = ++msgId;
    return new Promise((resolve) => {
      listeners.set(id, (data) => {
        if (onMessage) onMessage(data);
        if (data.type !== 'progress') {
          listeners.delete(id);
          resolve(data);
        }
      });
      (navigator.serviceWorker.controller || reg.active).postMessage({ ...msg, id });
    });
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
    const ul = $('#cards');
    ul.textContent = '';
    $('#no-cards').hidden = cards.length > 0;
    for (const c of cards) {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = `creator/?open=${encodeURIComponent(c.key)}`;
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = c.key;
      const meta = document.createElement('span');
      meta.className = 'meta';
      meta.textContent = `Saved ${new Date(c.savedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`;
      a.append(name, meta);
      const del = document.createElement('button');
      del.setAttribute('aria-label', `Delete ${c.key}`);
      del.textContent = '×';
      del.onclick = async () => {
        if (!confirm(`Delete "${c.key}"? It moves to the trash inside the app.`)) return;
        const d = await openDb();
        await new Promise((resolve) => {
          const t = d.transaction(['cards', 'trash'], 'readwrite');
          t.objectStore('trash').add({ key: c.key, json: c.json, deletedAt: Date.now() });
          t.objectStore('cards').delete(c.key);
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

  async function loadIndex() {
    if (!index) index = (await (await fetch('cc-index.json')).json()).files;
    return index;
  }
  async function refreshPacks() {
    if (!swReady) return;
    const files = await loadIndex();
    const r = await ask({ type: 'cached' });
    cached = new Set(r.paths);
    const ul = $('#packs');
    ul.textContent = '';
    for (const pack of PACKS) {
      const list = files.filter(([p]) => pack.test(p));
      const total = list.reduce((n, [, s]) => n + s, 0);
      const have = list.filter(([p]) => cached.has(p));
      const haveBytes = have.reduce((n, [, s]) => n + s, 0);
      const li = document.createElement('li');
      const left = document.createElement('div');
      left.innerHTML = `<div class="name"></div><div class="meta"></div>`;
      left.querySelector('.name').textContent = pack.name;
      left.querySelector('.meta').textContent = `${pack.note} · ${fmtBytes(total)}${have.length && have.length < list.length ? ` · ${Math.floor((haveBytes / total) * 100)}% downloaded` : ''}`;
      li.appendChild(left);
      if (have.length === list.length) {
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

  async function download(pack, list) {
    if (busy) return;
    const total = list.reduce((n, [, s]) => n + s, 0);
    const est = await navigator.storage?.estimate?.().catch(() => null);
    if (est && est.quota && est.quota - est.usage < total * 1.1 && !confirm(`${pack.name} needs about ${fmtBytes(total)}, but the phone reports only ${fmtBytes(est.quota - est.usage)} free for this app. Try anyway?`)) return;
    if (total > 300e6 && !confirm(`${pack.name} is about ${fmtBytes(total)}. Best on Wi-Fi. Download now?`)) return;
    navigator.storage?.persist?.().catch(() => {});
    busy = true;
    refreshPacks();
    const startBytes = list.filter(([p]) => cached.has(p)).reduce((n, [, s]) => n + s, 0);
    $('#progress').hidden = false;
    const bar = $('#progress .bar span');
    const text = $('#progress-text');
    const res = await ask({ type: 'prefetch', files: list }, (m) => {
      if (m.type !== 'progress') return;
      const got = startBytes + m.bytes;
      bar.style.width = `${Math.min(100, (got / total) * 100)}%`;
      text.textContent = `${pack.name}: ${fmtBytes(got)} of ${fmtBytes(total)}${m.failed ? ` · ${m.failed} failed` : ''}`;
    });
    busy = false;
    $('#progress').hidden = true;
    if (res.failed) alert(`${res.failed} files could not be downloaded. Tap Resume to retry them.`);
    refreshPacks();
  }
  $('#cancel').onclick = async () => (await swReady).active.postMessage({ type: 'cancel-prefetch' });

  async function showStorage() {
    const est = await navigator.storage?.estimate?.().catch(() => null);
    if (est) $('#storage').textContent = `Using ${fmtBytes(est.usage || 0)} on this phone (${fmtBytes(est.quota || 0)} available to the app).`;
  }
  $('#clear-cache').onclick = async () => {
    if (!confirm('Remove all downloaded Card Conjurer files? Your saved cards are kept. Files download again when needed.')) return;
    await ask({ type: 'clear-cc' });
    refreshPacks();
  };
  if (swReady) swReady.then(refreshPacks);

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

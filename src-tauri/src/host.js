/*
 * Spellforge host for the Tauri (Rust) desktop app. Runs in every page the app opens, before
 * any of the page's own scripts, and gives Card Conjurer's page the same window.spellforgeHost
 * API the Electron app's preload script did (src/preload/preload.js).
 *
 * Every call goes to the Rust side over the app's own cc:// protocol (/__host/<name>):
 * storage calls that Card Conjurer makes synchronously use a synchronous request, the rest
 * use fetch(). Menu commands and progress come back through window.__sfHost* functions.
 */
(() => {
  if (window.spellforgeHost) return;
  const local = location.hostname === 'cc.localhost' || location.protocol === 'cc:';
  if (!local) return;

  const url = (name) => `/__host/${name}`;
  // JSON.stringify writes half of a split emoji (an unpaired surrogate) as \udXXXX, which the
  // app's JSON reader refuses; such halves become U+FFFD, as they do in any UTF-8 text.
  const wellFormed = (k, v) => (typeof v === 'string' && typeof v.isWellFormed === 'function' && !v.isWellFormed() ? v.toWellFormed() : v);
  const toText = (body) => JSON.stringify(body ?? {}, wellFormed);
  function syncCall(name, body) {
    const x = new XMLHttpRequest();
    x.open('POST', url(name), false);
    x.setRequestHeader('content-type', 'application/json');
    x.send(toText(body));
    if (x.status !== 200) throw new Error(x.responseText || `Spellforge host error ${x.status}`);
    return JSON.parse(x.responseText);
  }
  async function call(name, body, raw) {
    const res = await fetch(url(name), {
      method: 'POST',
      headers: raw ? { 'content-type': 'application/octet-stream' } : { 'content-type': 'application/json' },
      body: raw || toText(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(text || `Spellforge host error ${res.status}`);
    return text ? JSON.parse(text) : null;
  }
  /** Writes that must not be lost: synchronous, or (while the page is closing) a keepalive request.
   *  A write that fails is shown on screen, so it is never lost without a word. */
  function syncWrite(name, body) {
    try {
      return syncCall(name, body);
    } catch (err) {
      const text = toText(body);
      if (document.visibilityState === 'hidden' || window.__sfLeaving) {
        try {
          fetch(url(name), { method: 'POST', headers: { 'content-type': 'application/json' }, body: text, keepalive: true }).catch(() => {});
        } catch {}
      } else {
        saveFailed(name, err);
      }
      return false;
    }
  }
  let toastTimer = 0;
  function saveFailed(name, err) {
    console.error(`Spellforge couldn't save (${name}):`, err);
    const what = name === 'autosave' ? 'the auto-save copy of this card' : 'this card to the library';
    const show = () => {
      let t = document.getElementById('sf-save-failed');
      if (!t) {
        t = document.createElement('div');
        t.id = 'sf-save-failed';
        t.setAttribute('role', 'alert');
        t.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483647;max-width:560px;padding:10px 16px;border-radius:8px;background:#5c1d1d;color:#fff;font:14px/1.4 "Segoe UI",system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.4)';
        document.body.appendChild(t);
      }
      t.textContent = `Spellforge couldn't save ${what}. Your card is still open here; try saving again. (${String(err?.message || err).slice(0, 160)})`;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => t.remove(), 12000);
    };
    if (document.body) show();
    else document.addEventListener('DOMContentLoaded', show, { once: true });
  }

  const b64 = (data) =>
    new Promise((resolve, reject) => {
      if (data == null) return resolve(null);
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).slice(String(r.result).indexOf(',') + 1));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(data instanceof Blob ? data : new Blob([data]));
    });

  // SPELLFORGE_DEBUG=1: the page's console goes to the app's output, as in the old app.
  if (window.__sfDebugConsole) {
    for (const level of ['log', 'info', 'warn', 'error']) {
      const real = console[level].bind(console);
      console[level] = (...a) => {
        real(...a);
        try {
          let message = a.map((x) => (typeof x === 'string' ? x : (() => { try { return JSON.stringify(x); } catch { return String(x); } })())).join(' ');
          if (message.length > 2000) message = message.slice(0, 2000) + ` … (${message.length} characters)`;
          fetch(url('console'), { method: 'POST', body: toText({ level, message }) }).catch(() => {});
        } catch {}
      };
    }
  }

  // ------------------------------------------------------------------ menu commands, progress
  const commandHandlers = [];
  const progressHandlers = [];
  window.__sfHostCommand = (name, arg) => commandHandlers.forEach((fn) => fn(name, arg));
  window.__sfSetupProgress = (p) => progressHandlers.forEach((fn) => fn(p));
  /** The window is closing or reloading: let the page save (it listens for pagehide) while it still can. */
  window.__sfBeforeLeave = (then) => {
    try {
      window.dispatchEvent(new Event('pagehide'));
    } catch {}
    window.__sfLeaving = true;
    if (then) call(then).catch(() => {});
  };

  // The old app's menu shortcuts (its menu answered them even while hidden).
  const shortcuts = { n: 'new-from-preset', s: 'save', o: 'open-file', e: 'export-png', t: 'tts-deck', p: 'print-sheets', d: 'import-deck' };
  const shiftShortcuts = { s: 'save-file-as', e: 'export-jpeg' };
  window.addEventListener(
    'keydown',
    (e) => {
      const view = { F11: 'fullscreen', F12: 'devtools' }[e.key] || ((e.ctrlKey || e.metaKey) && !e.altKey && ({ '=': 'zoom-in', '+': 'zoom-in', '-': 'zoom-out', _: 'zoom-out', 0: 'zoom-reset', r: 'reload', R: 'reload', I: e.shiftKey ? 'devtools' : null }[e.key]));
      if (view) {
        e.preventDefault();
        call('menu-action', { id: view }).catch(() => {});
        return;
      }
      if (e.key === 'F1') {
        e.preventDefault();
        window.SpellforgeHelp?.openGuide?.();
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'l' && !e.shiftKey) {
        e.preventDefault();
        window.spellforgeUI?.openLibrary?.();
        return;
      }
      const cmd = e.shiftKey ? shiftShortcuts[k] : shortcuts[k];
      if (!cmd) return;
      e.preventDefault();
      e.stopPropagation();
      window.__sfHostCommand(cmd);
    },
    true,
  );

  // Like the old app: no browser menu or back/forward navigation that could leave the editor
  // (the old app had neither). Text boxes keep their cut/copy/paste menu.
  const editable = (t) => !!t?.closest?.('input, textarea, [contenteditable=""], [contenteditable="true"]');
  document.addEventListener('contextmenu', (e) => {
    if (!e.defaultPrevented && !editable(e.target)) e.preventDefault();
  });
  window.addEventListener(
    'keydown',
    (e) => {
      const nav = (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) || e.key === 'BrowserBack' || e.key === 'BrowserForward';
      if (nav) e.preventDefault();
      if (e.key === 'F5') {
        e.preventDefault();
        call('menu-action', { id: 'reload' }).catch(() => {});
      }
    },
    true,
  );
  for (const type of ['mouseup', 'mousedown', 'auxclick']) {
    window.addEventListener(type, (e) => {
      if (e.button === 3 || e.button === 4) e.preventDefault();
    }, true);
  }

  // Web links open in the real browser, as they did in the old app.
  const openOutside = (href) => {
    if (/^https?:/i.test(String(href))) {
      call('open-url', { url: String(href) }).catch(() => {});
      return true;
    }
    return false;
  };
  const realOpen = window.open;
  window.open = function (href, ...rest) {
    if (openOutside(href)) return null;
    return realOpen.call(window, href, ...rest);
  };
  document.addEventListener(
    'click',
    (e) => {
      const a = e.target?.closest?.('a[href]');
      if (!a || e.defaultPrevented) return;
      const external = /^https?:/i.test(a.href) && new URL(a.href).hostname !== location.hostname;
      if (external) {
        e.preventDefault();
        openOutside(a.href);
      }
    },
    true,
  );

  // Card Conjurer loads a few files from CDNs: use the bundled or cached copies (works offline).
  const KEYRUNE = /^https:\/\/cdn\.jsdelivr\.net\/npm\/keyrune(?:@[^/]+)?\/(svg\/[^?#]+\.svg)$/;
  const JSZIP = /^https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/jszip\/[^/]+\/jszip(\.min)?\.js$/;
  const offline = (u) => {
    const s = String(u);
    const kr = KEYRUNE.exec(s);
    if (kr) return `/sfx/keyrune/${kr[1]}`;
    if (JSZIP.test(s)) return '/__spellforge/vendor/jszip.min.js';
    return u;
  };
  for (const proto of [HTMLImageElement.prototype, HTMLScriptElement.prototype]) {
    const d = Object.getOwnPropertyDescriptor(proto, 'src');
    Object.defineProperty(proto, 'src', { configurable: true, enumerable: d.enumerable, get() { return d.get.call(this); }, set(v) { d.set.call(this, offline(v)); } });
  }
  const realSetAttr = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    if ((this instanceof HTMLImageElement || this instanceof HTMLScriptElement) && String(name).toLowerCase() === 'src') value = offline(value);
    return realSetAttr.call(this, name, value);
  };
  const realFetch = window.fetch;
  window.fetch = (input, init) => realFetch(typeof input === 'string' || input instanceof URL ? offline(String(input)) : input, init);
  const realXhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, u, ...rest) {
    return realXhrOpen.call(this, method, offline(u), ...rest);
  };


  // ------------------------------------------------------------------ title bar
  // Like the old app, the window has no system title bar: the page's own top bar is the title
  // bar (drag it to move the window, double-click to maximize) and the window buttons sit at
  // its right end in the app's colours (60 px tall over the editor, 40 px over other pages).
  function installTitleBar() {
    if (document.getElementById('sf-winctl') || !document.body) return;
    const editor = location.pathname.startsWith('/creator');
    const h = editor ? 60 : 40;
    const css = document.createElement('style');
    css.textContent = `
      #sf-winctl { position: fixed; top: 0; right: 0; height: ${h}px; display: flex; z-index: 2147483647; background: #141419; }
      #sf-winctl, #sf-winctl * { -webkit-app-region: no-drag; app-region: no-drag; }
      #sf-winctl button { width: 46px; height: 100%; border: 0; margin: 0; padding: 0; background: transparent; color: #f5f5f7; display: grid; place-items: center; cursor: default; border-radius: 0; box-shadow: none; outline: none; }
      #sf-winctl button:hover { background: rgba(255,255,255,0.1); }
      #sf-winctl button.sf-close:hover { background: #c42b1c; color: #fff; }
      #sf-winctl svg { width: 10px; height: 10px; stroke: currentColor; fill: none; stroke-width: 1; shape-rendering: crispEdges; }
      body.sf-titlebar .sf-top { padding-right: 148px !important; }`;
    document.head.appendChild(css);
    const bar = document.createElement('div');
    bar.id = 'sf-winctl';
    const icons = {
      min: '<path d="M0 5.5h10"/>',
      max: '<rect x="0.5" y="0.5" width="9" height="9"/>',
      restore: '<rect x="0.5" y="2.5" width="7" height="7"/><path d="M2.5 2.5v-2h7v7h-2"/>',
      close: '<path d="M0 0l10 10M10 0L0 10" shape-rendering="geometricPrecision"/>',
    };
    const btn = (action, label, cls) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.title = label;
      b.setAttribute('aria-label', label);
      if (cls) b.className = cls;
      b.innerHTML = `<svg viewBox="0 0 10 10">${icons[action === 'toggle-maximize' ? 'max' : action === 'minimize' ? 'min' : 'close']}</svg>`;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        call('window', { action }).then(syncMax).catch(() => {});
      });
      bar.appendChild(b);
      return b;
    };
    btn('minimize', 'Minimize');
    const maxBtn = btn('toggle-maximize', 'Maximize');
    btn('close', 'Close', 'sf-close');
    document.body.appendChild(bar);
    const syncMax = () =>
      call('window', { action: 'state' })
        .then((st) => {
          maxBtn.title = st.maximized ? 'Restore' : 'Maximize';
          maxBtn.querySelector('svg').innerHTML = st.maximized ? icons.restore : icons.max;
        })
        .catch(() => {});
    syncMax();
    let resizeTimer = 0;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(syncMax, 150);
    });

    const interactive = (t) => !!t?.closest?.('button, a, input, select, textarea, label, summary, [role=button], [contenteditable=""], [contenteditable="true"], .sf-menu, #sf-winctl');
    document.addEventListener(
      'mousedown',
      (e) => {
        if (e.button !== 0 || e.clientY >= h || interactive(e.target)) return;
        if (editor && !e.target?.closest?.('.sf-top')) return;
        if (e.detail === 2) {
          call('window', { action: 'toggle-maximize' }).then(syncMax).catch(() => {});
          return;
        }
        try {
          syncCall('window', { action: 'drag' });
        } catch {}
      },
      true,
    );
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installTitleBar);
  else installTitleBar();

  // A backup still open when the page goes away: let go of its reads and remove its unfinished file.
  const backupOpen = new Set();
  addEventListener('pagehide', () => {
    if (!backupOpen.size) return;
    backupOpen.clear();
    try {
      fetch(url('backup-drop-all'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', keepalive: true }).catch(() => {});
    } catch {}
  });

  // ------------------------------------------------------------------ the host API
  window.spellforgeHost = {
    // file-backed card library (sync, used by the localStorage shim in bridge-early.js)
    libraryKeys: () => syncCall('library-keys'),
    libraryHas: (key) => syncCall('library-has', { key }),
    libraryGet: (key) => syncCall('library-get', { key }),
    librarySet: (key, value) => syncWrite('library-set', { key, value }),
    libraryRemove: (key) => syncWrite('library-remove', { key }),
    libraryList: () => call('library-list'),
    librarySetThumb: (key, dataUrl) => call('library-set-thumb', { key, dataUrl }),
    // Settings > Backup (src/ui/backup-zip.js): export reads the library; import only adds.
    async backupLibraryOpen() {
      const r = await call('backup-library-open');
      backupOpen.add(`r${r.id}`);
      return r;
    },
    backupLibraryRows: (id, store, start, count) => call('backup-library-rows', { id, store, start, count }),
    backupLibraryClose: (id) => (backupOpen.delete(`r${id}`), call('backup-library-close', { id })),
    async backupSaveBegin(name) {
      const r = await call('backup-save-begin', { name });
      if (r) backupOpen.add(`s${r.id}`);
      return r;
    },
    backupSaveChunk: (id, bytes) => call(`backup-save-chunk?id=${encodeURIComponent(id)}`, null, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)),
    backupSaveEnd: (id) => call('backup-save-end', { id }).finally(() => backupOpen.delete(`s${id}`)),
    backupSaveAbort: (id) => (backupOpen.delete(`s${id}`), call('backup-save-abort', { id })),
    backupVersionCount: (key) => call('backup-version-count', { key }),
    backupAddVersion: (key, json, savedAt) => call('backup-add-version', { key, json, savedAt }),
    backupAddDeleted: (key, json, deletedAt) => call('backup-add-deleted', { key, json, deletedAt }),
    // No promptSync: WebView2 has a working window.prompt().

    autosave: (json) => call('autosave', { json }),
    autosaveSync: (json) => syncWrite('autosave', { json }),
    getRecovery: () => call('recovery'),
    clearRecovery: () => call('autosave-clear'),
    saveCardFile: (payload) => call('save-card', payload),
    openCardFile: () => call('open-card'),
    async savePng({ name, dataUrl, bytes, type }) {
      const body = bytes ? new Uint8Array(bytes) : await (await realFetch(dataUrl)).blob();
      return call(`save-png?name=${encodeURIComponent(name || 'card')}&type=${encodeURIComponent(type || 'image/png')}`, null, body);
    },
    async ttsSaveObject(p) {
      const sheets = [];
      for (const s of p.sheets || []) sheets.push({ b64: await b64(s.bytes), cols: s.cols, rows: s.rows });
      return call('tts-save-object', { name: p.name, sheets, back: await b64(p.back), thumb: await b64(p.thumb), cards: p.cards || [], object: p.object || null });
    },
    showItemInFolder: (p) => call('show-item', { path: String(p) }),
    info: () => call('info'),
    showAppMenu: (x, y) => call('menu', { x, y }).catch(() => {}),

    setupDownload: () => call('setup-download'),
    setupChooseFolder: () => call('setup-choose-folder'),
    onSetupProgress: (fn) => progressHandlers.push(fn),

    onCommand: (fn) => commandHandlers.push(fn),
  };
})();

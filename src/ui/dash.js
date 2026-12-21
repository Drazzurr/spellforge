/*
 * Spellforge studio dashboard: Home, Library, Create, Sets, Settings and their sub-pages.
 *
 * One UI for both apps. The phone launcher (web/src/app.js) and the desktop Home screen
 * (src/ui/home-desktop.js) each mount it with an adapter that knows where that platform keeps
 * cards and how it opens the editor. Everything shown comes from real saved data.
 *
 *   SpellforgeDash.mount(rootElement, adapter) -> { show(route), refresh() }
 */
(() => {
  if (window.SpellforgeDash) return;
  const core = window.SpellforgeCore;
  const studio = window.SpellforgeStudio;

  // ------------------------------------------------------------------ icons (outline, 24px grid)
  const P = {
    home: '<path d="M3.5 10.5 12 4l8.5 6.5"/><path d="M5.5 9v10.5h4.5v-6h4v6h4.5V9"/>',
    library: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    sets: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
    cards: '<rect x="7.5" y="3.5" width="11" height="15" rx="2"/><path d="M5.5 6.5v12a2 2 0 0 0 2 2h8"/>',
    import: '<path d="M12 4v10m0 0-4-4m4 4 4-4"/><path d="M4.5 15v3.5a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V15"/>',
    template: '<rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><path d="M3.5 9h17M9 9v11.5"/>',
    arrow: '<path d="M7 17 17 7M9 7h8v8"/>',
    more: '<circle cx="12" cy="5.5" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="12" cy="18.5" r="1.4"/>',
    folderPlus: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/><path d="M12 11v5M9.5 13.5h5"/>',
    frame: '<rect x="5" y="3" width="14" height="18" rx="2"/><rect x="7.5" y="6" width="9" height="6.5" rx="1"/><path d="M7.5 15.5h9M7.5 18h6"/>',
    star: '<path d="m12 3.8 2.5 5.1 5.6.8-4 3.9 1 5.6-5.1-2.7-5 2.7.9-5.6-4-3.9 5.6-.8z"/>',
    exports: '<path d="M12 14V4m0 0L8 8m4-4 4 4"/><path d="M4.5 13v5.5a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V13"/>',
    offline: '<path d="M7 18.5a4.5 4.5 0 0 1-.6-9A6 6 0 0 1 18 8.6a4 4 0 0 1-.5 9.9"/><path d="M12 11v8m0 0-3-3m3 3 3-3"/>',
    chevron: '<path d="m9.5 6 6 6-6 6"/>',
    back: '<path d="M15 5.5 8.5 12l6.5 6.5"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.4"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.4"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.4"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.4"/>',
    list: '<path d="M9 6.5h11M9 12h11M9 17.5h11"/><circle cx="4.8" cy="6.5" r=".9"/><circle cx="4.8" cy="12" r=".9"/><circle cx="4.8" cy="17.5" r=".9"/>',
    edit: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5v-2a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/>',
    deck: '<rect x="4" y="6" width="11" height="14" rx="2"/><path d="M8 3.5h9a2 2 0 0 1 2 2V17"/>',
    pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0C18.5 15.4 12 21 12 21z"/><circle cx="12" cy="10" r="2.3"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.8v.2"/>',
    storage: '<ellipse cx="12" cy="6" rx="7.5" ry="2.8"/><path d="M4.5 6v12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8V6M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8"/>',
    text: '<path d="M5 7V5h14v2M12 5v14M9 19h6"/>',
    motion: '<path d="M4 12h3l2-5 4 10 2-5h5"/>',
    phone: '<rect x="7" y="2.8" width="10" height="18.4" rx="2.2"/><path d="M11 17.8h2"/>',
    folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
    hash: '<path d="M9 4 7 20M17 4l-2 16M4.5 9h15M4 15h15"/>',
    image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="m20.5 16-5-5-8.5 8.5"/>',
    logo: '<path d="M12 2.8 20 7.4v9.2l-8 4.6-8-4.6V7.4z"/><path d="m12 7.2 4 2.3v5L12 16.8l-4-2.3v-5z"/>',
    warn: '<path d="M12 4 2.8 19.5h18.4z"/><path d="M12 10v4.5M12 17v.2"/>',
    sync: '<path d="M19 12a7 7 0 0 1-12.2 4.7M5 12a7 7 0 0 1 12.2-4.7"/><path d="M17.5 3.5v4h-4M6.5 20.5v-4h4"/>',
  };
  const svg = (k, cls = '') => `<svg class="sf-i ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${P[k] || ''}</svg>`;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  function h(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'html') e.innerHTML = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k)));
    return e;
  }
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  const TABS = [
    ['home', 'Home', 'home'],
    ['library', 'Library', 'library'],
    ['create', 'Create', 'plus'],
    ['sets', 'Sets', 'sets'],
    ['settings', 'Settings', 'settings'],
  ];
  const PARENT = { set: 'sets', templates: 'create', frames: 'home', favorites: 'home', exports: 'home', offline: 'settings', help: 'settings', sync: 'settings', decks: 'sets', deck: 'decks' };

  const registry = [];
  function mount(root, A) {
    root.classList.add('sf-dash');
    root.innerHTML = '';
    const state = {
      rows: [],
      sets: [],
      favs: new Set(),
      loaded: false,
      route: { name: 'home', arg: null },
      lib: Object.assign({ q: '', sort: 'recent', view: 'grid', favOnly: false, set: 'all', color: '', type: '', rarity: '' }, (() => {
        const p = studio.prefs();
        return { sort: p.libSort || 'recent', view: p.libView || 'grid' };
      })()),
      scroll: new Map(),
      presets: null,
    };

    // ---------------------------------------------------------------- shell
    const main = h('main', { class: 'sf-d-main', id: 'sf-d-main', tabindex: '-1' });
    const nav = h('nav', { class: 'sf-d-nav', 'aria-label': 'Main' });
    const navBtns = new Map();
    for (const [id, label, ic] of TABS) {
      const b = h('button', { type: 'button', class: `sf-d-tab${id === 'create' ? ' sf-d-tab-create' : ''}`, 'data-tab': id, 'aria-label': label, onclick: () => go(id, null, { tab: true }) });
      b.innerHTML = `<span class="sf-d-tab-ic">${svg(ic)}</span><span class="sf-d-tab-label">${label}</span>`;
      nav.append(b);
      navBtns.set(id, b);
    }
    const toastEl = h('div', { class: 'sf-d-toast', role: 'status', 'aria-live': 'polite', hidden: true });
    root.append(main, nav, toastEl);
    let toastTimer = 0;
    function toast(text, isError = false) {
      toastEl.textContent = text;
      toastEl.classList.toggle('sf-d-error', !!isError);
      toastEl.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => (toastEl.hidden = true), 3600);
    }

    // ---------------------------------------------------------------- overlays (sheets, dialogs)
    // While any overlay is open there is one extra history entry (the guard), so Android Back
    // closes the overlay instead of leaving the screen. Closing the last overlay removes it.
    const overlays = [];
    let guard = false;
    let afterPop = null; // what to do when our own history.back() lands
    function dropGuard() {
      if (overlays.length || !guard) return;
      guard = false;
      afterPop = () => {};
      history.back();
    }
    function overlay(content, { label = 'Dialog', kind = 'sheet', onClose } = {}) {
      const back = h('div', { class: `sf-d-overlay sf-d-${kind}-wrap` });
      const panel = h('div', { class: `sf-d-${kind}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': label });
      panel.append(content);
      back.append(panel);
      const prevFocus = document.activeElement;
      const o = {
        el: back,
        close(fromPop = false) {
          const i = overlays.indexOf(o);
          if (i < 0) return;
          overlays.splice(i, 1);
          back.remove();
          onClose?.();
          if (!fromPop) setTimeout(dropGuard, 0);
          prevFocus?.focus?.({ preventScroll: true });
        },
      };
      back.addEventListener('click', (e) => e.target === back && o.close());
      back.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          o.close();
        }
        if (e.key === 'Tab') trapFocus(e, panel);
      });
      root.append(back);
      overlays.push(o);
      if (A.history && !guard) {
        history.pushState({ ...(history.state || {}), sfGuard: true }, '');
        guard = true;
      }
      requestAnimationFrame(() => (panel.querySelector('[autofocus], input, button:not([disabled])') || panel).focus({ preventScroll: true }));
      return o;
    }
    function trapFocus(e, panel) {
      const f = [...panel.querySelectorAll('button:not([disabled]), input, select, textarea, a[href], [tabindex="0"]')].filter((x) => x.offsetParent);
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last.focus());
      else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
    }
    /** Action sheet: [{ label, icon, run, danger, hint }]. */
    function actionSheet(title, actions, subtitle = '') {
      const box = h('div', { class: 'sf-d-sheet-body' });
      if (title) box.append(h('div', { class: 'sf-d-sheet-title' }, h('strong', { text: title }), subtitle ? h('span', { text: subtitle }) : null));
      let o = null;
      for (const a of actions) {
        if (!a) continue;
        const b = h('button', { type: 'button', class: `sf-d-action${a.danger ? ' sf-d-danger' : ''}`, onclick: async () => (o.close(), await a.run()) });
        b.innerHTML = `${svg(a.icon || 'chevron')}<span><b></b>${a.hint ? '<small></small>' : ''}</span>`;
        b.querySelector('b').textContent = a.label;
        if (a.hint) b.querySelector('small').textContent = a.hint;
        box.append(b);
      }
      o = overlay(box, { label: title || 'Actions' });
      return o;
    }
    /** Question with buttons. Resolves with the chosen id, or null. */
    function ask(text, options, detail = '') {
      return new Promise((resolve) => {
        let picked = null;
        const box = h('div', { class: 'sf-d-ask' }, h('p', { class: 'sf-d-ask-text', text }), detail ? h('p', { class: 'sf-d-ask-detail', text: detail }) : null);
        const row = h('div', { class: 'sf-d-ask-btns' });
        let o = null;
        for (const opt of options) {
          row.append(h('button', { type: 'button', class: `sf-d-btn ${opt.primary ? 'sf-d-btn-primary' : ''} ${opt.danger ? 'sf-d-btn-danger' : ''}`, text: opt.label, onclick: () => ((picked = opt.id), o.close()) }));
        }
        box.append(row);
        o = overlay(box, { label: text, kind: 'dialog', onClose: () => resolve(picked) });
      });
    }
    /** Text input dialog. Resolves with the trimmed text, or null. */
    function promptText(title, value = '', { label = 'Name', okLabel = 'Save', validate } = {}) {
      return new Promise((resolve) => {
        let result = null;
        const input = h('input', { type: 'text', class: 'sf-d-input', value, 'aria-label': label, maxlength: '100', autocomplete: 'off', autofocus: true });
        const err = h('p', { class: 'sf-d-field-error', role: 'alert' });
        let o = null;
        const ok = () => {
          const v = input.value.trim();
          if (!v) return void input.focus();
          const msg = validate?.(v);
          if (msg) {
            err.textContent = msg;
            return void input.focus();
          }
          result = v;
          o.close();
        };
        input.addEventListener('keydown', (e) => e.key === 'Enter' && ok());
        const box = h(
          'form',
          { class: 'sf-d-ask', onsubmit: (e) => (e.preventDefault(), ok()) },
          h('h2', { class: 'sf-d-dialog-title', text: title }),
          h('label', { class: 'sf-d-field' }, h('span', { text: label }), input),
          err,
          h('div', { class: 'sf-d-ask-btns' }, h('button', { type: 'button', class: 'sf-d-btn', text: 'Cancel', onclick: () => o.close() }), h('button', { type: 'submit', class: 'sf-d-btn sf-d-btn-primary', text: okLabel })),
        );
        o = overlay(box, { label: title, kind: 'dialog', onClose: () => resolve(result) });
        requestAnimationFrame(() => input.select());
      });
    }

    // ---------------------------------------------------------------- data
    let loading = null;
    async function load() {
      if (loading) return loading;
      loading = (async () => {
        let rows = [];
        try {
          rows = (await A.list()) || [];
        } catch (err) {
          console.warn('[spellforge] library', err);
          toast('Could not read your saved cards.', true);
        }
        // Card details (title, type, colours, rarity) from the cached index; stale ones are read again.
        const idx = studio.metaIndex();
        const fresh = {};
        const adopt = [];
        for (const r of rows) {
          r.updatedAt = typeof r.updatedAt === 'number' ? r.updatedAt : Date.parse(r.updatedAt || '') || 0;
          r.createdAt = typeof r.createdAt === 'number' ? r.createdAt : Date.parse(r.createdAt || '') || 0;
          const cached = idx[r.key];
          if (cached && cached.u === r.updatedAt && cached.v === 3) r.meta = cached.m;
          else {
            let json = r.json;
            if (json == null) {
              try {
                json = await A.getJson(r.key);
              } catch {}
            }
            r.meta = core.cardMeta(json || '{}');
            if (json && r.meta.set) {
              try {
                const sf = JSON.parse(json).sfSet;
                if (sf) adopt.push({ sfSet: sf });
              } catch {}
            }
          }
          delete r.json;
          r.set = r.set || r.meta.set || null;
          fresh[r.key] = { u: r.updatedAt, v: 3, m: r.meta }; // v3: + mana cost and mana value (decks), split halves
        }
        studio.saveMetaIndex(fresh);
        if (adopt.length) studio.adoptSets(adopt);
        state.rows = rows;
        state.sets = studio.sets();
        state.favs = studio.favorites();
        state.loaded = true;
      })().finally(() => (loading = null));
      return loading;
    }
    const rowOf = (key) => state.rows.find((r) => r.key === key);
    const setOf = (id) => state.sets.find((s) => s.id === id) || null;
    const hasKey = (key) => state.rows.some((r) => r.key === key);
    async function refresh() {
      await load();
      render();
    }

    // ---------------------------------------------------------------- navigation
    function routeFromHash() {
      const m = /^#\/?([a-z]+)(?:\/(.*))?$/.exec(location.hash || '');
      if (!m) return { name: 'home', arg: null };
      return { name: m[1], arg: m[2] ? decodeURIComponent(m[2]) : null };
    }
    const hashOf = (r) => (r.name === 'home' ? '#' : `#/${r.name}${r.arg ? `/${encodeURIComponent(r.arg)}` : ''}`);
    function go(name, arg = null, { tab = false, replace = false } = {}) {
      const cur = state.route;
      if (A.history && guard && !overlays.length) {
        // An overlay just closed and its history entry is still there: step back first.
        guard = false;
        afterPop = () => go(name, arg, { tab, replace });
        history.back();
        return;
      }
      if (cur.name === name && cur.arg === arg) {
        if (tab) main.scrollTo({ top: 0, behavior: 'smooth' }); // tapping the open tab goes to its top
        return;
      }
      state.scroll.set(hashOf(cur), main.scrollTop);
      const next = { name, arg };
      if (A.history) {
        // Tabs: Home is the base; other tabs replace each other, so Back always lands on Home.
        const fromHome = cur.name === 'home';
        const asReplace = replace || (tab && !fromHome && name !== 'home');
        if (tab && name === 'home' && history.state?.sfDash && history.state.depth > 0) {
          state.route = next;
          afterPop = () => {};
          history.go(-history.state.depth);
          render();
          return;
        }
        const depth = (history.state?.depth || 0) + (asReplace ? 0 : 1);
        const st = { sfDash: true, route: next, depth: name === 'home' ? 0 : Math.max(1, depth) };
        if (asReplace) history.replaceState(st, '', hashOf(next));
        else history.pushState(st, '', hashOf(next));
      }
      state.route = next;
      render();
    }
    function goBack() {
      const parent = PARENT[state.route.name] || 'home';
      if (A.history && history.state?.sfDash && history.state.depth > 0) history.back();
      else go(parent, null, { replace: true });
    }
    if (A.history) {
      window.addEventListener('popstate', (e) => {
        if (afterPop) {
          const f = afterPop;
          afterPop = null;
          f();
          return;
        }
        if (guard) {
          guard = false;
          overlays[overlays.length - 1]?.close(true);
          if (overlays.length) {
            history.pushState({ ...(history.state || {}), sfGuard: true }, '');
            guard = true;
          }
          return;
        }
        state.scroll.set(hashOf(state.route), main.scrollTop);
        state.route = e.state?.route || routeFromHash();
        render();
      });
      const r = routeFromHash();
      history.replaceState({ sfDash: true, route: { name: 'home', arg: null }, depth: 0 }, '', '#');
      if (r.name !== 'home') queueMicrotask(() => go(r.name, r.arg));
    }

    // ---------------------------------------------------------------- shared pieces
    function header(title, { back = false, actions = [], sub = '' } = {}) {
      const hd = h('header', { class: `sf-d-pagehead${back ? ' sf-d-has-back' : ''}` });
      if (back) hd.append(h('button', { type: 'button', class: 'sf-d-icon', 'aria-label': 'Back', html: svg('back'), onclick: goBack }));
      const t = h('div', { class: 'sf-d-pagehead-t' }, h('h1', { text: title }));
      if (sub) t.append(h('p', { text: sub }));
      hd.append(t);
      const act = h('div', { class: 'sf-d-pagehead-a' });
      for (const a of actions) act.append(a);
      hd.append(act);
      return hd;
    }
    const iconBtn = (ic, label, onclick, extra = '') => h('button', { type: 'button', class: `sf-d-icon ${extra}`, 'aria-label': label, title: label, html: svg(ic), onclick });
    function sectionHead(title, action) {
      const s = h('div', { class: 'sf-d-sechead' }, h('h2', { text: title }));
      if (action) s.append(action);
      return s;
    }
    const linkBtn = (text, onclick, label) => h('button', { type: 'button', class: 'sf-d-link', text, onclick, 'aria-label': label || text });
    function empty(title, text, action) {
      return h('div', { class: 'sf-d-empty' }, h('div', { class: 'sf-d-empty-ic', html: svg('cards') }), h('h3', { text: title }), text ? h('p', { text }) : null, action || null);
    }
    function thumbEl(r, { label = true } = {}) {
      if (r.thumb) return h('img', { class: 'sf-d-thumb', src: r.thumb, alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' });
      return h('div', { class: 'sf-d-thumb sf-d-nothumb' }, h('span', { html: svg('cards') }), label ? h('small', { text: 'Preview appears after you next open this card' }) : null);
    }
    const subtitleOf = (r) => {
      const m = r.meta || {};
      if (m.type && m.type.toLowerCase() !== r.key.toLowerCase()) return m.type;
      return '';
    };
    function cardTile(r, { resume = false, inSet = null } = {}) {
      const fav = state.favs.has(r.key);
      const li = h('li', { class: 'sf-d-cardtile' });
      const open = h('button', { type: 'button', class: 'sf-d-cardtile-open', 'aria-label': `Open ${r.key}` });
      open.append(h('div', { class: 'sf-d-thumbbox' }, thumbEl(r, { label: !resume }), fav ? h('span', { class: 'sf-d-favbadge', 'aria-label': 'Favorite', html: svg('star') }) : null));
      open.addEventListener('click', () => openCard(r));
      const info = h('div', { class: 'sf-d-cardtile-info' });
      const txt = h('div', { class: 'sf-d-cardtile-txt' }, h('span', { class: 'sf-d-cardtile-name', text: r.key, title: r.key }));
      const sub = subtitleOf(r);
      txt.append(h('span', { class: 'sf-d-cardtile-sub', text: sub || core.ago(r.updatedAt) }));
      info.append(txt, iconBtn('more', `More actions for ${r.key}`, (e) => (e.stopPropagation(), cardMenu(r, { inSet })), 'sf-d-more'));
      li.append(open, info);
      if (resume) li.append(h('button', { type: 'button', class: 'sf-d-resume', html: `${svg('edit')}<span>Resume editing</span>`, 'aria-label': `Resume editing ${r.key}`, onclick: () => openCard(r) }));
      return li;
    }
    function cardRow(r, { inSet = null } = {}) {
      const li = h('li', { class: 'sf-d-cardrow' });
      const open = h('button', { type: 'button', class: 'sf-d-cardrow-open', 'aria-label': `Open ${r.key}`, onclick: () => openCard(r) });
      open.append(h('div', { class: 'sf-d-rowthumb' }, thumbEl(r, { label: false })));
      const m = r.meta || {};
      const set = r.set && setOf(r.set);
      const meta = [m.type, set?.name, core.ago(r.updatedAt)].filter(Boolean).join(' · ');
      open.append(h('div', { class: 'sf-d-cardrow-txt' }, h('span', { class: 'sf-d-cardtile-name', text: r.key }), h('span', { class: 'sf-d-cardtile-sub', text: meta })));
      if (state.favs.has(r.key)) open.append(h('span', { class: 'sf-d-rowfav', 'aria-label': 'Favorite', html: svg('star') }));
      li.append(open, iconBtn('more', `More actions for ${r.key}`, () => cardMenu(r, { inSet }), 'sf-d-more'));
      return li;
    }
    /** Renders a long list of cards a screenful at a time as you scroll. */
    function lazyList(ul, rows, make, chunk = 36) {
      let i = 0;
      const sentinel = h('li', { class: 'sf-d-sentinel', 'aria-hidden': 'true' });
      const more = () => {
        const frag = document.createDocumentFragment();
        for (const end = Math.min(rows.length, i + chunk); i < end; i++) frag.append(make(rows[i]));
        sentinel.before(frag);
        if (i >= rows.length) {
          io?.disconnect();
          sentinel.remove();
        }
      };
      ul.append(sentinel);
      const io = 'IntersectionObserver' in window ? new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && more(), { root: main, rootMargin: '900px 0px' }) : null;
      more();
      if (io && i < rows.length) io.observe(sentinel);
      else while (i < rows.length) more();
      return ul;
    }
    function collectionTile(s) {
      const cards = core.inSet(state.rows, s.id);
      const cover = coverFor(s, cards);
      const b = h('button', { type: 'button', class: 'sf-d-coll', 'aria-label': `${s.name}, ${plural(cards.length, 'card')}`, onclick: () => go('set', s.id) });
      const pic = h('div', { class: 'sf-d-coll-cover' });
      if (cover) pic.append(h('img', { src: cover, alt: '', loading: 'lazy', decoding: 'async' }));
      else pic.innerHTML = svg('sets');
      b.append(pic, h('div', { class: 'sf-d-coll-txt' }, h('span', { class: 'sf-d-coll-name', text: s.name }), h('span', { class: 'sf-d-coll-count', text: plural(cards.length, 'card') })));
      b.addEventListener('contextmenu', (e) => (e.preventDefault(), collectionMenu(s)));
      return b;
    }
    function coverFor(s, cards) {
      if (s.cover?.kind === 'image' && s.cover.image) return s.cover.image;
      if (s.cover?.kind === 'card') {
        const r = cards.find((c) => c.key === s.cover.key);
        if (r?.thumb) return r.thumb;
      }
      const first = core.sortRows(cards, 'recent').find((c) => c.thumb);
      return first ? first.thumb : null;
    }
    const newCollTile = () => h('button', { type: 'button', class: 'sf-d-coll sf-d-coll-new', onclick: () => newCollection(), html: `<div class="sf-d-coll-cover">${svg('plus')}</div><div class="sf-d-coll-txt"><span class="sf-d-coll-name">New collection</span><span class="sf-d-coll-count">Group cards into a set</span></div>` });

    // ---------------------------------------------------------------- actions
    async function confirmReplace() {
      // Starting or opening a card replaces the one in the editor. Whatever is in it is saved
      // to the library first, as it is, without asking.
      if (A.autoSave) {
        try {
          await A.autoSave();
          return true;
        } catch (err) {
          toast(`Couldn't save the open card: ${err.message || err}`, true);
        }
      }
      let rec = null;
      try {
        rec = await A.unsaved?.();
      } catch {}
      if (!rec) return true;
      const opts = [{ id: 'keep', label: 'Keep editing it', primary: true }];
      if (A.saveCurrent) opts.push({ id: 'save', label: 'Save it, then continue' });
      opts.push({ id: 'go', label: 'Discard it', danger: true }, { id: 'cancel', label: 'Cancel' });
      const pick = await ask(`You have unsaved changes${rec.name ? ` to "${rec.name}"` : ''}.`, opts, 'Continuing replaces the card in the editor.');
      if (pick === 'keep') {
        A.resume();
        return false;
      }
      if (pick === 'save') return !!(await A.saveCurrent());
      return pick === 'go';
    }
    async function openCard(r, cmd = null) {
      if (!(await confirmReplace())) return;
      A.open(r.key, { cmd, needsThumb: !r.thumb });
    }
    async function start(kind, id = null, set = null) {
      if (!(await confirmReplace())) return;
      A.start({ kind, id, set });
    }
    function cardMenu(r, { inSet = null } = {}) {
      const fav = state.favs.has(r.key);
      const set = r.set && setOf(r.set);
      actionSheet(r.key, [
        { label: 'Edit', icon: 'edit', run: () => openCard(r) },
        { label: 'Rename', icon: 'text', run: () => renameCard(r) },
        { label: 'Duplicate', icon: 'copy', run: () => duplicateCard(r) },
        { label: fav ? 'Remove from favorites' : 'Add to favorites', icon: 'star', run: () => toggleFav(r) },
        { label: set ? 'Move to another collection' : 'Add to a collection', icon: 'sets', hint: set ? `Now in ${set.name}` : '', run: () => moveToCollection(r) },
        set ? { label: `Remove from ${set.name}`, icon: 'close', hint: 'The card stays in your library', run: () => setCollection(r, null) } : null,
        { label: 'Save as template', icon: 'template', hint: 'Start new cards from a copy of this one', run: () => saveTemplateFrom(r) },
        { label: 'Export picture (PNG)', icon: 'image', run: () => openCard(r, 'export-png') },
        { label: 'Export card file (.sfcard)', icon: 'exports', run: () => exportCardFile(r) },
        { label: 'Delete', icon: 'trash', danger: true, run: () => deleteCard(r) },
      ], subtitleOf(r));
    }
    async function renameCard(r) {
      const name = await promptText('Rename card', r.key, { label: 'Card name', okLabel: 'Rename', validate: (v) => (v !== r.key && hasKey(v) ? 'Another card already has that name.' : /^__spellforge/.test(v) ? 'Choose another name.' : '') });
      if (!name || name === r.key) return;
      try {
        const json = await A.getJson(r.key);
        if (!json) throw new Error('not found');
        const card = core.renameCard(JSON.parse(json), name);
        await A.putJson(name, JSON.stringify(card), { touch: true, createdAt: r.createdAt });
        await A.remove(r.key, { rename: true });
        studio.renameFavorite(r.key, name);
        await A.afterRename?.(name, r.key);
        toast(`Renamed to "${name}".`);
      } catch (err) {
        toast(`Couldn't rename: ${err.message || err}`, true);
      }
      await refresh();
    }
    async function duplicateCard(r) {
      try {
        const json = await A.getJson(r.key);
        if (!json) throw new Error('not found');
        const copy = core.freeName(r.key, hasKey);
        const card = JSON.parse(json);
        card.sfKey = copy;
        await A.putJson(copy, JSON.stringify(card), { touch: true });
        if (r.thumb) await A.copyThumb(r.key, copy, r.thumb);
        toast(`Made a copy: "${copy}".`);
      } catch (err) {
        toast(`Couldn't copy: ${err.message || err}`, true);
      }
      await refresh();
    }
    function toggleFav(r) {
      const on = !state.favs.has(r.key);
      studio.setFavorite(r.key, on);
      state.favs = studio.favorites();
      toast(on ? `Added "${r.key}" to favorites.` : `Removed "${r.key}" from favorites.`);
      render();
    }
    async function setCollection(r, set) {
      try {
        const json = await A.getJson(r.key);
        if (!json) throw new Error('not found');
        await A.putJson(r.key, JSON.stringify(core.withSet(JSON.parse(json), set)), { touch: false });
        toast(set ? `"${r.key}" is now in ${set.name}.` : `Removed "${r.key}" from the collection. It's still in your library.`);
      } catch (err) {
        toast(`Couldn't change the collection: ${err.message || err}`, true);
      }
      await refresh();
    }
    async function moveToCollection(r) {
      const set = await pickCollection(`Put "${r.key}" in which collection?`, r.set);
      if (set) await setCollection(r, set);
    }
    function pickCollection(title, current = null) {
      return new Promise((resolve) => {
        let out = null;
        const acts = state.sets.map((s) => ({ label: s.name, icon: s.id === current ? 'check' : 'sets', hint: plural(core.inSet(state.rows, s.id).length, 'card'), run: () => ((out = s), resolve(s)) }));
        acts.push({ label: 'New collection…', icon: 'folderPlus', run: async () => resolve(await newCollection({ silent: true })) });
        const o = actionSheet(title, acts);
        const close = o.close;
        o.close = (p) => (close(p), setTimeout(() => out || resolve(null), 0));
      });
    }
    async function saveTemplateFrom(r) {
      const name = await promptText('Save as template', r.key, { label: 'Template name', okLabel: 'Save template' });
      if (!name) return;
      try {
        const json = await A.getJson(r.key);
        await studio.saveTemplate({ name, card: json, thumb: r.thumb });
        toast(`Saved "${name}" to My templates.`);
      } catch (err) {
        toast(`Couldn't save the template: ${err.message || err}`, true);
      }
    }
    async function exportCardFile(r) {
      try {
        const json = await A.getJson(r.key);
        const res = await A.saveCardFile(r.key, JSON.parse(json));
        if (res?.path) {
          studio.logExport({ name: r.key, format: 'Card file (.sfcard)', path: res.path, where: A.platform === 'web' ? 'phone' : 'file' });
          toast(`Exported ${res.path}`);
        }
      } catch (err) {
        toast(`Couldn't export: ${err.message || err}`, true);
      }
    }
    async function deleteCard(r) {
      const pick = await ask(`Delete "${r.key}"?`, [
        { id: 'del', label: 'Delete card', danger: true, primary: true },
        { id: 'cancel', label: 'Cancel' },
      ], A.platform === 'web' ? 'It moves to Recently deleted (Settings) for 30 days.' : "It moves to the library's trash folder.");
      if (pick !== 'del') return;
      try {
        await A.remove(r.key);
        studio.setFavorite(r.key, false);
        toast(`Deleted "${r.key}".`);
      } catch (err) {
        toast(`Couldn't delete: ${err.message || err}`, true);
      }
      await refresh();
    }
    // The same safety check as the move from the old app and the Backup import (sfm-guard.js),
    // loaded the first time a card file is imported.
    let guardLoading = null;
    const loadGuard = () =>
      window.SpellforgeMigrate && window.SpellforgeMigrate.guard
        ? Promise.resolve(window.SpellforgeMigrate.guard)
        : (guardLoading ||= new Promise((resolve, reject) => {
            const sc = document.createElement('script');
            sc.src = `${A.platform === 'web' ? '__spellforge/' : '/__spellforge/'}sfm-guard.js`;
            sc.onload = () => (window.SpellforgeMigrate && window.SpellforgeMigrate.guard ? resolve(window.SpellforgeMigrate.guard) : reject(new Error('the safety check did not load')));
            sc.onerror = () => reject(new Error('the safety check did not load'));
            document.head.append(sc);
          }).catch((err) => {
            guardLoading = null;
            throw err;
          }));
    async function importCards() {
      let files = [];
      let G;
      try {
        files = (await A.importFiles()) || [];
        if (files.some((f) => !f.error)) G = await loadGuard();
      } catch (err) {
        return toast(`Couldn't import: ${err.message || err}`, true);
      }
      let added = 0;
      let last = null;
      const errors = [];
      for (const f of files) {
        if (f.error) {
          errors.push(f.error);
          continue;
        }
        let key = (f.card.text?.title?.text || f.name || 'Imported card').replace(/\{[^}]*\}/g, '').trim() || 'Imported card';
        if (hasKey(key)) key = core.freeName(key, hasKey);
        const card = { ...f.card, sfKey: key };
        const text = JSON.stringify(card);
        const why = G.checkCardText(text, 'card');
        if (why.length) {
          errors.push(`${f.name || key}: left out because it didn't pass the safety check (${G.describe(why)})`);
          continue;
        }
        await A.putJson(key, text, { touch: true });
        state.rows.push({ key, thumb: null, updatedAt: Date.now(), createdAt: Date.now(), meta: core.cardMeta(card) });
        added++;
        last = key;
      }
      if (errors.length) toast(errors.join(' · '), true);
      else if (added) toast(added === 1 ? `Imported "${last}". Open it to make its preview.` : `Imported ${added} cards.`);
      await refresh();
    }
    async function newCollection({ silent = false } = {}) {
      const res = await collectionDialog(null);
      if (!res) return null;
      if (!silent) go('set', res.id);
      return res;
    }
    function collectionDialog(existing) {
      return new Promise((resolve) => {
        let out = null;
        const s = existing ? JSON.parse(JSON.stringify(existing)) : { id: studio.newSetId(), name: '', code: '', symbol: { kind: 'none' }, showTotal: true, description: '', cover: null };
        const name = h('input', { type: 'text', class: 'sf-d-input', value: s.name, maxlength: '60', 'aria-label': 'Collection name', placeholder: 'Solo Leveling', autofocus: true });
        const desc = h('textarea', { class: 'sf-d-input', rows: '2', maxlength: '240', 'aria-label': 'Description (optional)', placeholder: 'Optional' });
        desc.value = s.description || '';
        const code = h('input', { type: 'text', class: 'sf-d-input sf-d-code', value: s.code || '', maxlength: '5', 'aria-label': 'Set code', placeholder: 'SOL' });
        const cards = existing ? core.inSet(state.rows, s.id).filter((r) => r.thumb) : [];
        const coverRow = h('div', { class: 'sf-d-cover-pick', role: 'radiogroup', 'aria-label': 'Cover' });
        let cover = s.cover || null;
        const coverOpt = (val, content, label) => {
          const sel = JSON.stringify(cover || null) === JSON.stringify(val);
          const b = h('button', { type: 'button', role: 'radio', 'aria-checked': String(sel), 'aria-label': label, class: `sf-d-cover-opt${sel ? ' sf-d-sel' : ''}` });
          b.append(content);
          b.onclick = () => {
            cover = val;
            coverRow.querySelectorAll('.sf-d-cover-opt').forEach((x) => (x.classList.remove('sf-d-sel'), x.setAttribute('aria-checked', 'false')));
            b.classList.add('sf-d-sel');
            b.setAttribute('aria-checked', 'true');
          };
          return b;
        };
        coverRow.append(coverOpt(null, h('span', { class: 'sf-d-cover-auto', text: 'Auto' }), 'Newest card'));
        for (const r of cards.slice(0, 12)) coverRow.append(coverOpt({ kind: 'card', key: r.key }, h('img', { src: r.thumb, alt: '' }), r.key));
        const upload = h('button', { type: 'button', class: 'sf-d-cover-opt', 'aria-label': 'Choose a picture', html: svg('image') });
        upload.onclick = () => {
          const input = h('input', { type: 'file', accept: 'image/*' });
          input.onchange = async () => {
            const f = input.files[0];
            if (!f) return;
            try {
              const img = await createImageBitmap(f);
              const c = document.createElement('canvas');
              const w = 360;
              c.width = w;
              c.height = Math.round((w * img.height) / img.width);
              c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
              const val = { kind: 'image', image: c.toDataURL('image/jpeg', 0.82) };
              const opt = coverOpt(val, h('img', { src: val.image, alt: '' }), 'Your picture');
              upload.before(opt);
              opt.click();
            } catch {
              toast('That picture could not be read.', true);
            }
          };
          input.click();
        };
        coverRow.append(upload);
        const err = h('p', { class: 'sf-d-field-error', role: 'alert' });
        let o = null;
        const save = () => {
          s.name = name.value.trim();
          if (!s.name) {
            err.textContent = 'Give the collection a name.';
            return void name.focus();
          }
          s.description = desc.value.trim();
          s.code = code.value.trim().toUpperCase();
          s.cover = cover;
          out = studio.putSet(s);
          state.sets = studio.sets();
          o.close();
        };
        const box = h(
          'form',
          { class: 'sf-d-ask sf-d-form', onsubmit: (e) => (e.preventDefault(), save()) },
          h('h2', { class: 'sf-d-dialog-title', text: existing ? 'Edit collection' : 'New collection' }),
          h('label', { class: 'sf-d-field' }, h('span', { text: 'Name' }), name),
          h('label', { class: 'sf-d-field' }, h('span', { text: 'Description' }), desc),
          h('label', { class: 'sf-d-field' }, h('span', { text: 'Set code for the collector line (optional)' }), code),
          h('div', { class: 'sf-d-field' }, h('span', { text: 'Cover' }), coverRow),
          err,
          h('div', { class: 'sf-d-ask-btns' }, h('button', { type: 'button', class: 'sf-d-btn', text: 'Cancel', onclick: () => o.close() }), h('button', { type: 'submit', class: 'sf-d-btn sf-d-btn-primary', text: existing ? 'Save' : 'Create collection' })),
        );
        o = overlay(box, { label: existing ? 'Edit collection' : 'New collection', kind: 'dialog', onClose: () => resolve(out) });
      });
    }
    function collectionMenu(s) {
      actionSheet(s.name, [
        { label: 'Open', icon: 'sets', run: () => go('set', s.id) },
        { label: 'Edit name, description and cover', icon: 'edit', run: async () => (await collectionDialog(s), render()) },
        { label: 'Export all as card files', icon: 'exports', hint: 'One .sfcard per card', run: () => exportCollection(s) },
        { label: 'Delete collection', icon: 'trash', danger: true, hint: 'Its cards stay in your library', run: () => deleteCollection(s) },
      ]);
    }
    async function exportCollection(s) {
      const cards = core.inSet(state.rows, s.id);
      if (!cards.length) return toast('This collection has no cards yet.');
      let n = 0;
      for (const r of cards) {
        try {
          const json = await A.getJson(r.key);
          const res = await A.saveCardFile(r.key, JSON.parse(json), { batch: true });
          if (res?.path) n++;
          else if (res === null) break; // cancelled
        } catch {}
      }
      if (n) studio.logExport({ name: s.name, format: 'Card files (.sfcard)', count: n, where: A.platform === 'web' ? 'phone' : 'file' });
      toast(n ? `Exported ${plural(n, 'card file')}.` : 'Nothing was exported.');
    }
    async function deleteCollection(s) {
      const cards = core.inSet(state.rows, s.id);
      const pick = await ask(`Delete the collection "${s.name}"?`, [
        { id: 'del', label: 'Delete collection', danger: true, primary: true },
        { id: 'cancel', label: 'Cancel' },
      ], cards.length ? `Its ${plural(cards.length, 'card')} stay in your library; they just leave the collection.` : '');
      if (pick !== 'del') return;
      for (const r of cards) {
        try {
          const json = await A.getJson(r.key);
          if (json) await A.putJson(r.key, JSON.stringify(core.withSet(JSON.parse(json), null)), { touch: false });
        } catch {}
      }
      studio.removeSet(s.id);
      toast(`Deleted "${s.name}". Its cards are still in your library.`);
      await load();
      if (state.route.name === 'set') goBack();
      else render();
    }
    async function addCardsTo(s) {
      const candidates = core.sortRows(state.rows.filter((r) => r.set !== s.id), 'recent');
      if (!candidates.length) return toast('Every saved card is already in this collection.');
      const picked = new Set();
      let o = null;
      const count = h('span', { text: '0 selected' });
      const addBtn = h('button', { type: 'button', class: 'sf-d-btn sf-d-btn-primary', text: 'Add', disabled: true });
      const q = h('input', { type: 'search', class: 'sf-d-input', placeholder: 'Search your cards', 'aria-label': 'Search your cards' });
      const ul = h('ul', { class: 'sf-d-pickgrid' });
      const draw = () => {
        ul.textContent = '';
        const shown = core.filterRows(candidates, { q: q.value });
        lazyList(ul, shown, (r) => {
          const b = h('button', { type: 'button', class: `sf-d-pick${picked.has(r.key) ? ' sf-d-sel' : ''}`, 'aria-pressed': String(picked.has(r.key)), 'aria-label': r.key });
          b.append(thumbEl(r, { label: false }), h('span', { class: 'sf-d-pick-name', text: r.key }), h('span', { class: 'sf-d-pick-check', html: svg('check') }));
          b.onclick = () => {
            if (picked.has(r.key)) picked.delete(r.key);
            else picked.add(r.key);
            b.classList.toggle('sf-d-sel', picked.has(r.key));
            b.setAttribute('aria-pressed', String(picked.has(r.key)));
            count.textContent = `${picked.size} selected`;
            addBtn.disabled = !picked.size;
          };
          return h('li', {}, b);
        });
      };
      q.addEventListener('input', draw);
      addBtn.onclick = async () => {
        o.close();
        for (const key of picked) {
          try {
            const json = await A.getJson(key);
            if (json) await A.putJson(key, JSON.stringify(core.withSet(JSON.parse(json), s)), { touch: false });
          } catch {}
        }
        toast(`Added ${plural(picked.size, 'card')} to ${s.name}.`);
        await refresh();
      };
      const box = h('div', { class: 'sf-d-ask sf-d-picker' }, h('h2', { class: 'sf-d-dialog-title', text: `Add cards to ${s.name}` }), q, ul, h('div', { class: 'sf-d-ask-btns' }, count, h('span', { class: 'sf-d-grow' }), h('button', { type: 'button', class: 'sf-d-btn', text: 'Cancel', onclick: () => o.close() }), addBtn));
      o = overlay(box, { label: `Add cards to ${s.name}`, kind: 'dialog' });
      const scroller = ul;
      scroller.style.overflowY = 'auto';
      draw();
    }
    function pickCardToDuplicate() {
      const rows = core.sortRows(state.rows, 'recent');
      if (!rows.length) return toast('Save a card first, then you can duplicate it.');
      let o = null;
      const ul = h('ul', { class: 'sf-d-pickgrid' });
      lazyList(ul, rows, (r) => {
        const b = h('button', { type: 'button', class: 'sf-d-pick', 'aria-label': `Duplicate ${r.key}` });
        b.append(thumbEl(r, { label: false }), h('span', { class: 'sf-d-pick-name', text: r.key }));
        b.onclick = async () => (o.close(), await duplicateCard(r), go('library'));
        return h('li', {}, b);
      });
      o = overlay(h('div', { class: 'sf-d-ask sf-d-picker' }, h('h2', { class: 'sf-d-dialog-title', text: 'Duplicate which card?' }), ul, h('div', { class: 'sf-d-ask-btns' }, h('button', { type: 'button', class: 'sf-d-btn', text: 'Cancel', onclick: () => o.close() }))), { label: 'Duplicate a card', kind: 'dialog' });
    }

    // ---------------------------------------------------------------- screens
    const screens = {};

    screens.home = () => {
      const page = h('div', { class: 'sf-d-page sf-d-home' });
      const head = h('header', { class: 'sf-d-hero' });
      head.append(
        h('div', { class: 'sf-d-brand' }, h('div', { class: 'sf-d-logo', html: svg('logo') }), h('div', {}, h('h1', { class: 'sf-d-apptitle', text: 'Spellforge' }), h('p', { class: 'sf-d-tagline', text: 'Design. Create. Collect.' }))),
        iconBtn('settings', 'Settings', () => go('settings', null, { tab: true })),
      );
      page.append(head);
      if (A.installNotice) {
        const n = A.installNotice();
        if (n) page.append(n);
      }
      page.append(searchBox());

      // Bento creation tiles
      const bento = h('div', { class: 'sf-d-bento' });
      bento.append(
        h('button', { type: 'button', class: 'sf-d-tile sf-d-tile-main', 'aria-label': 'New card. Start creating.', onclick: () => start('blank'), html: `<span class="sf-d-tile-ic">${svg('cards')}</span><span class="sf-d-tile-txt"><b>New card</b><small>Start creating</small></span><span class="sf-d-tile-arrow">${svg('arrow')}</span>` }),
        h('button', { type: 'button', class: 'sf-d-tile', 'aria-label': 'Import card. Open .sfcard.', onclick: importCards, html: `<span class="sf-d-tile-ic">${svg('import')}</span><span class="sf-d-tile-txt"><b>Import card</b><small>Open .sfcard</small></span>` }),
        h('button', { type: 'button', class: 'sf-d-tile', 'aria-label': 'Templates. Start with a preset.', onclick: () => go('templates'), html: `<span class="sf-d-tile-ic">${svg('template')}</span><span class="sf-d-tile-txt"><b>Templates</b><small>Start with a preset</small></span>` }),
      );
      page.append(bento);

      // Unsaved work in the editor
      const cont = h('div', { class: 'sf-d-continue-slot' });
      page.append(cont);
      A.unsaved?.().then((rec) => {
        if (!rec) return;
        cont.append(h('button', { type: 'button', class: 'sf-d-continue', onclick: () => A.resume(), html: `${svg('edit')}<span><b>Continue unsaved card</b><small></small></span>${svg('chevron', 'sf-d-chev')}` }));
        cont.querySelector('small').textContent = rec.name || 'Pick up where you left off';
      }, () => {});

      // Stats
      const st = core.stats(state.rows, state.sets, state.favs);
      const stat = (n, label, fn) => h('button', { type: 'button', class: 'sf-d-stat', onclick: fn, 'aria-label': `${n} ${label}` }, h('b', { text: String(n) }), h('span', { text: label }));
      page.append(
        h('div', { class: 'sf-d-stats' },
          stat(st.cards, st.cards === 1 ? 'Card' : 'Cards', () => (resetLibFilters(), go('library', null, { tab: true }))),
          stat(st.collections, st.collections === 1 ? 'Collection' : 'Collections', () => go('sets', null, { tab: true })),
          stat(st.favorites, st.favorites === 1 ? 'Favorite' : 'Favorites', () => go('favorites')),
        ),
      );

      // Recent projects
      page.append(sectionHead('Recent projects', state.rows.length ? linkBtn('See all', () => (resetLibFilters(), (state.lib.sort = 'recent'), go('library', null, { tab: true })), 'See all cards') : null));
      if (!state.loaded) page.append(h('ul', { class: 'sf-d-cardgrid sf-d-skeleton', 'aria-hidden': 'true', html: '<li></li><li></li>' }));
      else if (!state.rows.length) page.append(empty('Your first creation starts here', 'Cards you save show up here with a preview.', h('button', { type: 'button', class: 'sf-d-btn sf-d-btn-primary', text: 'New card', onclick: () => start('blank') })));
      else {
        const ul = h('ul', { class: 'sf-d-cardgrid sf-d-recent' });
        for (const r of core.sortRows(state.rows, 'recent').slice(0, 2)) ul.append(cardTile(r, { resume: true }));
        page.append(ul);
      }

      // Collections
      page.append(sectionHead('Your collections', h('div', { class: 'sf-d-sechead-a' }, state.sets.length > 3 ? linkBtn('See all', () => go('sets', null, { tab: true }), 'See all collections') : null, iconBtn('folderPlus', 'New collection', () => newCollection()))));
      const cg = h('div', { class: 'sf-d-collgrid' });
      for (const s of state.sets.slice(0, 3)) cg.append(collectionTile(s));
      cg.append(newCollTile());
      page.append(cg);

      // Studio tools
      page.append(sectionHead('Studio tools'));
      const tool = (ic, label, fn) => h('button', { type: 'button', class: 'sf-d-toolrow', onclick: fn, html: `${svg(ic)}<span>${label}</span>${svg('chevron', 'sf-d-chev')}` });
      page.append(h('div', { class: 'sf-d-tools' }, tool('frame', 'Frame library', () => go('frames')), tool('star', 'Favorites', () => go('favorites')), tool('exports', 'Recent exports', () => go('exports')), tool('offline', 'Offline assets', () => go('offline'))));
      return page;
    };

    // ---- global search
    function searchBox() {
      const wrap = h('div', { class: 'sf-d-searchwrap', role: 'search' });
      const input = h('input', { type: 'search', class: 'sf-d-search', placeholder: 'Find anything in your studio...', 'aria-label': 'Find anything in your studio', autocomplete: 'off', enterkeyhint: 'search' });
      const clear = h('button', { type: 'button', class: 'sf-d-search-clear', 'aria-label': 'Clear search', html: svg('close'), hidden: true });
      const results = h('div', { class: 'sf-d-results', hidden: true, 'aria-live': 'polite' });
      wrap.append(h('label', { class: 'sf-d-searchbox' }, h('span', { class: 'sf-d-search-ic', html: svg('search') }), input, clear), results);
      let timer = 0;
      const run = async () => {
        const q = input.value;
        clear.hidden = !q;
        results.hidden = !q.trim();
        wrap.closest('.sf-d-home')?.classList.toggle('sf-d-searching', !!q.trim());
        if (!q.trim()) return;
        const templates = (await presetsList()).map((p) => ({ id: `preset:${p.id}`, name: p.name, category: p.category }));
        for (const t of await studio.listTemplates().catch(() => [])) templates.push({ id: `tpl:${t.id}`, name: t.name, category: 'My templates' });
        const res = core.searchAll(q, { rows: state.rows, sets: state.sets, templates });
        results.textContent = '';
        const group = (title, items, make) => {
          if (!items.length) return;
          const ul = h('ul', { class: 'sf-d-reslist' });
          for (const it of items) ul.append(h('li', {}, make(it)));
          results.append(h('h3', { class: 'sf-d-resh', text: title }), ul);
        };
        group('Cards', res.cards, (r) => {
          const b = h('button', { type: 'button', class: 'sf-d-res', onclick: () => openCard(r) });
          b.append(h('span', { class: 'sf-d-res-thumb' }, thumbEl(r, { label: false })), h('span', { class: 'sf-d-res-t' }, h('b', { text: r.key }), h('small', { text: [r.meta?.type, setOf(r.set)?.name].filter(Boolean).join(' · ') })));
          return b;
        });
        group('Collections', res.collections, (s) => h('button', { type: 'button', class: 'sf-d-res', onclick: () => go('set', s.id), html: `<span class="sf-d-res-ic">${svg('sets')}</span><span class="sf-d-res-t"><b>${esc(s.name)}</b><small>${esc(plural(core.inSet(state.rows, s.id).length, 'card'))}</small></span>` }));
        group('Templates', res.templates, (t) => h('button', { type: 'button', class: 'sf-d-res', onclick: () => (t.id.startsWith('tpl:') ? start('template', t.id.slice(4)) : start('preset', t.id.slice(7))), html: `<span class="sf-d-res-ic">${svg('template')}</span><span class="sf-d-res-t"><b>${esc(t.name)}</b><small>${esc(t.category)}</small></span>` }));
        if (!results.children.length) results.append(h('p', { class: 'sf-d-noresults', text: `Nothing matches "${q.trim()}". Try a card name, type line or collection.` }));
      };
      input.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(run, 90);
      });
      input.addEventListener('keydown', (e) => e.key === 'Escape' && input.value && (e.stopPropagation(), (input.value = ''), run()));
      clear.onclick = () => ((input.value = ''), run(), input.focus());
      return wrap;
    }
    async function presetsList() {
      if (!state.presets) {
        try {
          state.presets = (await A.presets()) || [];
        } catch {
          state.presets = [];
        }
      }
      return state.presets;
    }

    // ---- library
    function resetLibFilters() {
      Object.assign(state.lib, { q: '', favOnly: false, set: 'all', color: '', type: '', rarity: '' });
    }
    // The other screens (Library, Create, Templates, Frames, Favorites, Sets, Exports,
    // Settings, Offline) live in dash-screens.js and register through SpellforgeDash.screens().
    const ctx = {
      h, svg, esc, plural, core, studio, A, state, screens,
      header, iconBtn, sectionHead, linkBtn, empty, thumbEl, subtitleOf, cardTile, cardRow, lazyList, collectionTile, coverFor, newCollTile,
      go, goBack, render, refresh, load, toast, ask, promptText, actionSheet, overlay,
      start, openCard, cardMenu, importCards, pickCardToDuplicate, newCollection, collectionDialog, collectionMenu, addCardsTo, duplicateCard, presetsList, resetLibFilters, setOf, rowOf, hasKey,
    };
    for (const reg of registry) Object.assign(screens, reg(ctx));

    // ---------------------------------------------------------------- render
    let lastKey = '';
    function render() {
      const r = state.route;
      const make = screens[r.name] || screens.home;
      const key = hashOf(r);
      const node = make(r.arg);
      node.classList.add('sf-d-in');
      main.replaceChildren(node);
      let tab = r.name;
      for (let i = 0; i < 4 && !TABS.some(([id]) => id === tab); i++) tab = PARENT[tab] || 'home'; // deck > decks > sets
      for (const [id, b] of navBtns) {
        const on = id === tab;
        b.classList.toggle('sf-d-active', on);
        if (on) b.setAttribute('aria-current', 'page');
        else b.removeAttribute('aria-current');
      }
      root.dataset.route = r.name;
      // Per-screen scroll memory: coming back to a screen restores where you were.
      main.scrollTop = key === lastKey ? main.scrollTop : state.scroll.get(key) || 0;
      if (key !== lastKey) requestAnimationFrame(() => (main.scrollTop = state.scroll.get(key) || 0));
      lastKey = key;
    }
    let renderQueued = false;
    document.addEventListener('spellforge:studio-changed', () => {
      if (renderQueued) return;
      renderQueued = true;
      requestAnimationFrame(() => {
        renderQueued = false;
        state.sets = studio.sets();
        state.favs = studio.favorites();
        // Don't redraw under an open dialog or while typing in a search box.
        if (!overlays.length && !(document.activeElement?.matches?.('input[type=search]'))) render();
      });
    });

    render();
    refresh();
    return { show: (name, arg) => go(name, arg || null), refresh, toast, ask, state };
  }

  window.SpellforgeDash = { mount, icon: svg, screens: (fn) => registry.push(fn) };
})();

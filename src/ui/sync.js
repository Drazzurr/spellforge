/*
 * Spellforge Sync (optional, off until you connect it): keeps your cards, collections, decks,
 * templates, My frames styles, imported fonts and favourites the same on your phone and PC, through a private
 * GitHub repository in your own account. Each device connects with its own key.
 *
 * Nothing here runs until a key is entered on this device, so other people's copies of
 * Spellforge never change. It only reads and writes Spellforge's own storage (the card library,
 * sf-sets, sf-decks, sf-favorites, sf-favorite-frames, and the spellforge-studio,
 * spellforge-frames and spellforge-fonts databases) plus its own settings (sf-sync, sf-sync-state).
 *
 * Loaded on the Home screen of both apps (phone: index.html; PC: home-desktop.js) and plugs
 * into the dashboard as Settings > Sync. The merge itself is in sync-core.js.
 */
(() => {
  if (window.SpellforgeSync || !window.SpellforgeDash?.screens) return;
  const SC = window.SpellforgeSyncCore;
  const studio = window.SpellforgeStudio;
  const CFG = 'sf-sync';
  const STATE = 'sf-sync-state';
  const AUTO_EVERY = 5 * 60 * 1000;
  const REPO_DEFAULT = 'spellforge-sync';

  const readLs = (k) => {
    try {
      return JSON.parse(localStorage.getItem(k) || 'null');
    } catch {
      return null;
    }
  };
  const writeLs = (k, v) => {
    try {
      if (v == null) localStorage.removeItem(k);
      else localStorage.setItem(k, JSON.stringify(v));
    } catch {}
  };
  /** { token, owner, name, device, auto } or null when Sync is off on this device. */
  const config = () => {
    const c = readLs(CFG);
    return c && c.token && c.name ? c : null;
  };
  const syncState = () => readLs(STATE) || {};
  const emit = () => document.dispatchEvent(new CustomEvent('spellforge:sync-status'));
  let manifestCache = null; // { head, manifest }, this page only (it can be big)

  // ------------------------------------------------------------------ what gets synced
  const ms = (v) => (typeof v === 'number' ? v : Date.parse(v || '') || 0);
  /** Small lists without their own timestamps: remember when this device last saw each change. */
  function trackedAt(seen, id, h) {
    const s = seen[id];
    const at = s ? (s.h === h ? s.at : Date.now()) : 0;
    seen[id] = { h, at };
    return at;
  }

  /**
   * The import safety check (SpellforgeMigrate.guard, migrate/src/guard.js) for what comes in
   * from the repository: the same check a backup or the copy from the older app passes, so Sync
   * is no way around it. Loaded here when the page doesn't have it yet.
   */
  let guardLoading = null;
  function loadGuard(A) {
    const has = () => window.SpellforgeMigrate && window.SpellforgeMigrate.guard;
    if (has()) return Promise.resolve(has());
    return (guardLoading ||= new Promise((resolve, reject) => {
      const sc = document.createElement('script');
      sc.src = `${A.platform === 'web' ? '__spellforge/' : '/__spellforge/'}sfm-guard.js`;
      sc.onload = () => (has() ? resolve(has()) : reject(new Error('the safety check did not load')));
      sc.onerror = () => reject(new Error('the safety check did not load'));
      document.head.append(sc);
    }).catch((err) => {
      guardLoading = null;
      throw err;
    }));
  }
  /** True when a payload from the repository passes the safety check (as the store it lands in). */
  async function passes(G, kind, id, payload) {
    try {
      if (kind === 'card') {
        const { json, thumb } = JSON.parse(payload);
        return (await G.checkRecord('cards', { key: id, raw: json, rawRecord: thumb == null ? undefined : { thumb } })).length === 0;
      }
      if (kind === 'fav' || kind === 'ffav') return typeof id === 'string' && (await G.checkRecord('state', { key: kind, rawRecord: id })).length === 0;
      const x = JSON.parse(payload);
      const store = { template: 'templates', frame: 'frames', font: 'fonts' }[kind];
      if (store) return (await G.checkRecord(store, { id: x && x.id, rawRecord: x })).length === 0;
      return (await G.checkRecord('state', { key: `${kind}:${id}`, rawRecord: x })).length === 0; // collections, decks
    } catch {
      return false;
    }
  }

  function providers(A, seen, applied, G) {
    let thumbs = new Map();
    let keys = new Set();
    const card = {
      async list() {
        const rows = (await A.list()) || [];
        thumbs = new Map(rows.map((r) => [r.key, r.thumb || null]));
        keys = new Set(rows.map((r) => r.key));
        const out = [];
        for (const r of rows) {
          const u = ms(r.updatedAt);
          const s = seen[`card:${r.key}`];
          let h = s && s.u === u && s.h ? s.h : null;
          if (!h) {
            const json = r.json != null ? r.json : await A.getJson(r.key);
            if (json == null) continue;
            h = SC.hash(json);
            seen[`card:${r.key}`] = { u, h };
          }
          out.push({ id: r.key, h, at: u });
        }
        return out;
      },
      async read(key) {
        const json = await A.getJson(key);
        if (json == null) return null;
        return JSON.stringify({ key, json, thumb: thumbs.get(key) || null });
      },
      async write(key, payload) {
        const { json, thumb } = JSON.parse(payload);
        await A.putJson(key, json);
        keys.add(key);
        if (thumb && A.copyThumb) await Promise.resolve(A.copyThumb(key, key, thumb)).catch(() => {});
        await A.syncWrote?.(key, json);
        applied.pulled.add(key);
      },
      async remove(key) {
        await A.syncRemoving?.(key);
        await A.remove(key);
        keys.delete(key);
        applied.removed.add(key);
      },
      async copy(key, payload, label) {
        const { json, thumb } = JSON.parse(payload);
        let nk = `${key} (${label})`;
        for (let i = 2; keys.has(nk) || (await A.getJson(nk)) != null; i++) nk = `${key} (${label} ${i})`;
        let out = json;
        try {
          const c = JSON.parse(json);
          c.sfKey = nk;
          out = JSON.stringify(c);
        } catch {}
        await A.putJson(nk, out);
        keys.add(nk);
        if (thumb && A.copyThumb) await Promise.resolve(A.copyThumb(nk, nk, thumb)).catch(() => {});
        applied.pulled.add(nk);
        return nk;
      },
    };

    /** A list of { id, name? } objects kept as one value somewhere. */
    const listKind = (kind, { all, put, del, rename = true }) => ({
      async list() {
        return (await all()).map((x) => {
          const h = SC.hash(JSON.stringify(x));
          return { id: x.id, h, at: trackedAt(seen, `${kind}:${x.id}`, h) };
        });
      },
      read: async (id) => {
        const x = (await all()).find((y) => y.id === id);
        return x ? JSON.stringify(x) : null;
      },
      async write(id, payload, e) {
        const x = JSON.parse(payload);
        await put(x);
        seen[`${kind}:${id}`] = { h: SC.hash(JSON.stringify(x)), at: e?.at || 0 };
      },
      remove: (id) => del(id),
      async copy(id, payload, label) {
        if (!rename) return null;
        const x = JSON.parse(payload);
        x.id = `${id}-${Math.random().toString(36).slice(2, 7)}`;
        x.name = `${x.name || 'Untitled'} (${label})`;
        await put(x);
        return x.id;
      },
    });

    const decksAll = () => {
      const d = readLs('sf-decks');
      return Array.isArray(d) ? d.filter((x) => x && x.id) : [];
    };
    const decksSave = (list) => {
      localStorage.setItem('sf-decks', JSON.stringify(list));
      document.dispatchEvent(new CustomEvent('spellforge:studio-changed', { detail: { what: 'decks' } }));
    };

    // My frames styles (IndexedDB 'spellforge-frames', the same database myframes.js uses).
    let fdb = null;
    const framesDb = () =>
      (fdb ||= new Promise((resolve, reject) => {
        const r = indexedDB.open('spellforge-frames', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('styles', { keyPath: 'id' });
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      }));
    const fstore = async (mode, fn) => {
      const d = await framesDb();
      return new Promise((resolve, reject) => {
        const t = d.transaction('styles', mode);
        const req = fn(t.objectStore('styles'));
        t.oncomplete = () => resolve(req?.result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      });
    };
    // My fonts (IndexedDB 'spellforge-fonts', the same database fonts.js uses).
    let fontDbP = null;
    const fontsDb = () =>
      (fontDbP ||= new Promise((resolve, reject) => {
        const r = indexedDB.open('spellforge-fonts', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('fonts', { keyPath: 'id' });
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      }));
    const fontStore = async (mode, fn) => {
      const d = await fontsDb();
      return new Promise((resolve, reject) => {
        const t = d.transaction('fonts', mode);
        const req = fn(t.objectStore('fonts'));
        t.oncomplete = () => resolve(req?.result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      });
    };
    const fontsChanged = () => document.dispatchEvent(new CustomEvent('spellforge:studio-changed', { detail: { what: 'fonts' } }));
    const framesChanged = () => document.dispatchEvent(new CustomEvent('spellforge:studio-changed', { detail: { what: 'frames' } }));

    const favKind = (kind, get, set) => ({
      list: async () => [...get()].map((id) => ({ id: String(id), h: SC.hash('1'), at: trackedAt(seen, `${kind}:${id}`, SC.hash('1')) })),
      read: async (id) => (get().has(id) ? '1' : null),
      write: async (id) => set(id, true),
      remove: async (id) => set(id, false),
      copy: async () => null,
    });

    const all = {
      card,
      set: listKind('set', { all: async () => studio.sets(), put: async (x) => studio.putSet(x), del: async (id) => studio.removeSet(id) }),
      deck: listKind('deck', {
        all: async () => decksAll(),
        put: async (x) => {
          const list = decksAll();
          const i = list.findIndex((y) => y.id === x.id);
          if (i >= 0) list[i] = x;
          else list.push(x);
          decksSave(list);
        },
        del: async (id) => decksSave(decksAll().filter((y) => y.id !== id)),
      }),
      template: listKind('template', {
        all: async () => Promise.all((await studio.listTemplates()).map((t) => studio.getTemplate(t.id))).then((l) => l.filter(Boolean)),
        put: (x) => studio.putTemplateRecord(x),
        del: (id) => studio.removeTemplate(id),
      }),
      frame: listKind('frame', {
        all: async () => (await fstore('readonly', (s) => s.getAll()).catch(() => [])) || [],
        put: async (x) => (await fstore('readwrite', (s) => s.put(x)), framesChanged()),
        del: async (id) => (await fstore('readwrite', (s) => s.delete(id)), framesChanged()),
      }),
      font: listKind('font', {
        all: async () => (await fontStore('readonly', (s) => s.getAll()).catch(() => [])) || [],
        put: async (x) => (await fontStore('readwrite', (s) => s.put(x)), fontsChanged()),
        del: async (id) => (await fontStore('readwrite', (s) => s.delete(id)), fontsChanged()),
        rename: false,
      }),
      fav: favKind('fav', () => studio.favorites(), (id, on) => studio.setFavorite(id, on)),
      ffav: favKind('ffav', () => studio.frameFavorites(), (id, on) => studio.setFrameFavorite(id, on)),
    };
    for (const [kind, p] of Object.entries(all)) p.accept = (id, payload) => passes(G, kind, id, payload);
    return all;
  }

  // ------------------------------------------------------------------ running a sync
  let ctxRef = null; // the dashboard (set when it mounts)
  let running = null;
  let progress = '';
  const agoText = (t) => { const a = window.SpellforgeCore.ago(t); return a.charAt(0).toLowerCase() + a.slice(1); };
  const api = () => readLs('sf-sync-api') || undefined; // tests point this at a pretend GitHub
  const gh = (c) => SC.github({ token: c.token, owner: c.owner, name: c.name, api: api() });

  function describe(s) {
    if (!s) return '';
    const parts = [];
    if (s.cards.pulled) parts.push(`${s.cards.pulled} card${s.cards.pulled === 1 ? '' : 's'} in`);
    if (s.cards.pushed) parts.push(`${s.cards.pushed} card${s.cards.pushed === 1 ? '' : 's'} out`);
    const other = s.pulled - s.cards.pulled + (s.pushed - s.cards.pushed);
    if (other) parts.push(`${other} other change${other === 1 ? '' : 's'}`);
    if (s.removed) parts.push(`${s.removed} deleted here`);
    if (s.held && s.held.length) parts.push(`${s.held.length} kept out (didn't pass the safety check)`);
    if (s.deleted) parts.push(`${s.deleted} deleted there`);
    return parts.length ? parts.join(', ') : 'already up to date';
  }

  /** Runs a sync now. quiet: an automatic one (only speaks up when something changed). */
  function syncNow({ quiet = false } = {}) {
    const c = config();
    if (!c || !ctxRef) return Promise.resolve(null);
    if (running) return running;
    running = (async () => {
      const A = ctxRef.A;
      const st = syncState();
      const seen = st.seen || {};
      const applied = { pulled: new Set(), removed: new Set() };
      progress = 'Starting';
      emit();
      try {
        await A.autoSave?.().catch(() => {});
        // Nothing comes in unchecked: without the safety check there is no sync.
        const G = await loadGuard(A).catch(() => {
          throw new SC.SyncError('guard', "Spellforge couldn't load its safety check, so it didn't sync. Try again.");
        });
        const g = gh(c);
        const state = { base: st.base || {}, head: st.head, manifest: manifestCache && manifestCache.head === st.head ? manifestCache.manifest : null };
        const res = await SC.sync({
          gh: g,
          providers: providers(A, seen, applied, G),
          state,
          device: c.device || (A.platform === 'web' ? 'Phone' : 'PC'),
          onProgress: (t) => ((progress = t), emit()),
        });
        manifestCache = { head: res.state.head, manifest: res.state.manifest };
        const last = { at: Date.now(), ok: true, text: describe(res.summary), conflicts: res.summary.conflicts.map((x) => ({ kind: x.kind, id: x.id, copy: x.copy })), held: res.summary.held.map((x) => ({ kind: x.kind, id: x.id })) };
        writeLs(STATE, { base: res.state.base, head: res.state.head, seen, last, lastOk: last.at });
        const changed = res.summary.pulled + res.summary.removed;
        if (applied.pulled.size || applied.removed.size) document.dispatchEvent(new CustomEvent('spellforge:sync-applied', { detail: { pulled: [...applied.pulled], removed: [...applied.removed] } }));
        if (changed || res.summary.conflicts.length) ctxRef.refresh?.();
        if (!quiet || changed || res.summary.conflicts.length || res.summary.held.length) {
          const extra = res.summary.conflicts.length ? ` ${res.summary.conflicts.length} changed on both devices: both versions kept.` : '';
          ctxRef.toast?.(`Synced: ${last.text}.${extra}`);
        }
        return res.summary;
      } catch (err) {
        const prev = syncState();
        writeLs(STATE, { ...prev, seen, last: { at: Date.now(), ok: false, text: err.message || String(err), code: err.code || '' } });
        if (!quiet || (err.code && err.code !== 'offline' && err.code !== 'rate')) ctxRef.toast?.(`Sync: ${err.message || err}`, true);
        if (applied.pulled.size || applied.removed.size) {
          document.dispatchEvent(new CustomEvent('spellforge:sync-applied', { detail: { pulled: [...applied.pulled], removed: [...applied.removed] } }));
          ctxRef.refresh?.();
        }
        return null;
      } finally {
        running = null;
        progress = '';
        emit();
      }
    })();
    return running;
  }

  /** Automatic syncs: only while Home is on screen (never under a card being edited). */
  function homeVisible() {
    if (document.visibilityState !== 'visible') return false;
    if (ctxRef?.A.platform === 'web') return true;
    return !!window.spellforgeHome?.isOpen?.();
  }
  let lastAuto = 0;
  function autoSync(force = false) {
    const c = config();
    if (!c || c.auto === false || !homeVisible()) return;
    if (!force && Date.now() - lastAuto < 60000) return;
    lastAuto = Date.now();
    syncNow({ quiet: true });
  }
  document.addEventListener('visibilitychange', () => setTimeout(() => autoSync(), 1200));
  window.addEventListener('spellforge:home-shown', () => setTimeout(() => autoSync(true), 1500));
  setInterval(() => Date.now() - lastAuto >= AUTO_EVERY && autoSync(true), 30000);

  // ------------------------------------------------------------------ connecting
  const tokenUrl = (device) => {
    const d = new Date().toISOString().slice(0, 10);
    const p = new URLSearchParams({
      name: `Spellforge sync ${device} ${d}`.slice(0, 40),
      description: `Lets Spellforge on my ${device} keep cards in sync through my private ${REPO_DEFAULT} repository. Give it access to that repository only.`,
      expires_in: '366',
      contents: 'write',
    });
    return `https://github.com/settings/personal-access-tokens/new?${p}`;
  };
  const NEW_REPO_URL = `https://github.com/new?name=${REPO_DEFAULT}&visibility=private&description=${encodeURIComponent('Spellforge card sync (private)')}`;
  const openLink = (url) => window.open(url, '_blank', 'noopener');

  async function connect({ token, repo, device }) {
    const r = SC.parseRepo(repo || REPO_DEFAULT);
    if (!r) throw new Error('That repository name does not look right. Use something like spellforge-sync.');
    const c = { token: token.trim(), owner: r.owner, name: r.name, device: device.trim().slice(0, 24) || 'device', auto: true };
    const g = gh(c);
    c.owner = await g.setOwnerFromToken();
    const info = await g.repo();
    if (!info.private) throw new SC.SyncError('public', `"${info.full_name}" is public, so anyone could see your cards. Make it private on GitHub (Settings > Danger zone > Change visibility), or make a new private one.`);
    if (info.permissions && !info.permissions.push) throw new SC.SyncError('forbidden', 'This key can only read the repository. Make the key again with Contents set to "Read and write".');
    const prev = config();
    // A different repository starts from scratch; the same one keeps what was agreed before.
    if (!prev || prev.owner !== c.owner || prev.name !== c.name) {
      writeLs(STATE, null);
      manifestCache = null;
    }
    writeLs(CFG, c);
    emit();
    return syncNow();
  }
  function disconnect() {
    writeLs(CFG, null);
    writeLs(STATE, null);
    manifestCache = null;
    emit();
  }

  // ------------------------------------------------------------------ screens
  const CSS = `
.sf-sync-page .sf-sync-card{padding:14px 16px;border-radius:16px;background:var(--sf-surface);border:1px solid var(--sf-border-soft);margin-bottom:14px}
.sf-sync-page .sf-sync-card p{margin:0 0 8px;line-height:1.45}
.sf-sync-page .sf-sync-card p:last-child{margin-bottom:0}
.sf-sync-page ol.sf-sync-steps{margin:0;padding:0;list-style:none;counter-reset:st}
.sf-sync-page ol.sf-sync-steps>li{counter-increment:st;position:relative;padding:0 0 16px 40px}
.sf-sync-page ol.sf-sync-steps>li::before{content:counter(st);position:absolute;left:0;top:-2px;width:28px;height:28px;border-radius:50%;display:grid;place-items:center;background:var(--sf-accent);color:#1a1407;font-weight:800;font-size:.875rem}
.sf-sync-page ol.sf-sync-steps p{margin:0 0 8px;line-height:1.45}
.sf-sync-page .sf-sync-field{display:block;margin:0 0 12px}
.sf-sync-page .sf-sync-field>span{display:block;font-weight:700;font-size:.8125rem;margin-bottom:6px}
.sf-sync-page .sf-sync-field>small{display:block;color:var(--sf-text-2);font-size:.75rem;margin-top:4px}
.sf-sync-page .sf-sync-field input{width:100%;box-sizing:border-box}
.sf-sync-page .sf-sync-err{color:var(--sf-danger);font-size:.875rem;margin:0 0 10px}
.sf-sync-page .sf-sync-err:empty{display:none}
.sf-sync-page .sf-sync-status{display:flex;gap:12px;align-items:flex-start}
.sf-sync-page .sf-sync-status .sf-i{flex:none;width:26px;height:26px;color:var(--sf-accent)}
.sf-sync-page .sf-sync-status.sf-sync-bad .sf-i{color:var(--sf-danger)}
.sf-sync-page .sf-sync-status b{display:block}
.sf-sync-page .sf-sync-status small{display:block;color:var(--sf-text-2);margin-top:2px}
.sf-sync-page .sf-sync-btns{display:flex;flex-wrap:wrap;gap:8px;margin:4px 0 14px}
.sf-sync-page .sf-sync-spin .sf-i{animation:sf-sync-spin 1s linear infinite}
@keyframes sf-sync-spin{to{transform:rotate(360deg)}}
.sf-reduce-motion .sf-sync-page .sf-sync-spin .sf-i{animation:none}
.sf-sync-page ul.sf-sync-how{margin:0;padding-left:18px;color:var(--sf-text-2);font-size:.875rem;line-height:1.5}
.sf-sync-page ul.sf-sync-how li{margin-bottom:4px}
.sf-sync-page .sf-sync-conf{margin:8px 0 0;padding-left:18px;font-size:.8125rem;color:var(--sf-text-2)}`;

  window.SpellforgeDash.screens((ctx) => {
    ctxRef = ctx;
    const { h, svg, header, go, screens, A, core, ask, toast } = ctx;
    if (!document.getElementById('sf-sync-css')) document.head.append(Object.assign(document.createElement('style'), { id: 'sf-sync-css', textContent: CSS }));

    const statusLine = () => {
      const c = config();
      if (!c) return 'Off. Keep your cards the same on your phone and PC';
      if (running) return `Syncing: ${progress || 'working'}…`;
      const l = syncState().last;
      if (!l) return `On, with ${c.owner}/${c.name}`;
      return l.ok ? `On · synced ${agoText(l.at)}` : `On · last try failed: ${l.text}`;
    };

    // Settings: a Sync group near the top.
    const settings = screens.settings;
    screens.settings = (...a) => {
      const page = settings(...a);
      const row = h('button', { type: 'button', class: 'sf-d-setrow sf-sync-row', onclick: () => go('sync') });
      row.innerHTML = `${svg('sync')}<span class="sf-d-setrow-t"><b>Sync between devices</b><small></small></span>${svg('chevron', 'sf-d-chev')}`;
      row.querySelector('small').textContent = statusLine();
      const group = h('section', { class: 'sf-d-group' }, h('h2', { class: 'sf-d-group-h', text: 'Sync' }), h('div', { class: 'sf-d-group-b' }, row));
      const head = page.querySelector('.sf-d-pagehead');
      if (head) head.after(group);
      else page.prepend(group);
      return page;
    };

    screens.sync = () => {
      const page = h('div', { class: 'sf-d-page sf-sync-page' });
      page.append(header('Sync', { back: true, sub: 'Your cards, the same on your phone and PC' }));
      const body = h('div');
      page.append(body);
      const draw = () => {
        if (!page.isConnected && body.childElementCount) return void document.removeEventListener('spellforge:sync-status', draw);
        body.replaceChildren(config() ? connectedView() : setupView());
      };
      document.addEventListener('spellforge:sync-status', draw);
      draw();
      return page;
    };

    function setupView() {
      const box = h('div');
      const devName = A.platform === 'web' ? 'Phone' : 'PC';
      box.append(
        h(
          'div',
          { class: 'sf-sync-card' },
          h('p', { text: 'Sync keeps your cards, collections, decks, templates, My frames styles, imported fonts and favourites the same on every device you connect.' }),
          h('p', { class: 'sf-d-muted', text: 'It uses a private repository in your own GitHub account, so only you can see it. It only changes this device and that repository: anyone else using Spellforge is not affected unless they set up Sync with their own account.' }),
        ),
      );
      const steps = h('ol', { class: 'sf-sync-steps' });
      steps.append(
        h(
          'li',
          {},
          h('p', {}, h('b', { text: 'Make the private repository' }), ' (once, on your first device). The page opens with the name ', h('b', { text: REPO_DEFAULT }), ' and Private already picked: just press Create repository.'),
          h('button', { type: 'button', class: 'sf-d-btn sf-d-btn-sm sf-sync-gh-new', title: 'Open GitHub to make the private sync repository', onclick: () => openLink(NEW_REPO_URL), text: 'Open GitHub' }),
        ),
        h(
          'li',
          {},
          h('p', {}, h('b', { text: 'Make a key for this device.' }), ' On the page that opens, under Repository access pick ', h('b', { text: 'Only select repositories' }), ' and choose ', h('b', { text: REPO_DEFAULT }), '. Everything else is filled in. Press Generate token, then copy it.'),
          h('button', { type: 'button', class: 'sf-d-btn sf-d-btn-sm sf-sync-gh-key', title: 'Open GitHub to make a key that can only reach the sync repository', onclick: () => openLink(tokenUrl(devName)), text: 'Make a key' }),
        ),
      );
      const key = h('input', { type: 'password', class: 'sf-d-input sf-sync-key', placeholder: 'github_pat_…', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Key' });
      const repo = h('input', { type: 'text', class: 'sf-d-input sf-sync-repo', value: REPO_DEFAULT, autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Repository' });
      const dev = h('input', { type: 'text', class: 'sf-d-input sf-sync-device', value: devName, maxlength: '24', autocomplete: 'off', 'aria-label': 'This device' });
      const err = h('p', { class: 'sf-sync-err', role: 'alert' });
      const go_ = h('button', { type: 'submit', class: 'sf-d-btn sf-d-btn-primary sf-sync-connect', html: `${svg('sync')}<span>Connect and sync</span>` });
      const form = h(
        'form',
        { class: 'sf-sync-form' },
        h('label', { class: 'sf-sync-field' }, h('span', { text: 'Key' }), key, h('small', { text: 'Stays on this device. Each device gets its own key, so you can remove one without the others.' })),
        h('label', { class: 'sf-sync-field' }, h('span', { text: 'Repository' }), repo),
        h('label', { class: 'sf-sync-field' }, h('span', { text: 'This device' }), dev, h('small', { text: 'Used when both devices changed the same card: the older version is kept as a copy named like "Bolt (Phone copy)".' })),
        err,
        go_,
      );
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        err.textContent = '';
        if (!key.value.trim()) return void (err.textContent = 'Paste the key from GitHub first.'), key.focus();
        go_.disabled = true;
        go_.classList.add('sf-sync-spin');
        try {
          await connect({ token: key.value, repo: repo.value, device: dev.value });
        } catch (ex) {
          err.textContent = ex.message || String(ex);
          go_.disabled = false;
          go_.classList.remove('sf-sync-spin');
        }
      });
      steps.append(h('li', {}, h('p', {}, h('b', { text: 'Paste the key here and connect.' }), ' Do the same on your other device, with its own key.'), form));
      box.append(h('div', { class: 'sf-sync-card' }, steps));
      box.append(howItWorks());
      return box;
    }

    function connectedView() {
      const c = config();
      const st = syncState();
      const l = st.last;
      const box = h('div');
      const bad = l && !l.ok;
      const stat = h('div', { class: `sf-sync-card sf-sync-status${bad ? ' sf-sync-bad' : ''}${running ? ' sf-sync-spin' : ''}`, html: svg(bad ? 'warn' : 'sync') });
      const t = h('div');
      t.append(
        h('b', { text: running ? `Syncing: ${progress || 'working'}…` : bad ? 'Last sync did not finish' : l ? `Synced ${agoText(l.at)}` : 'Connected' }),
        h('small', { text: bad ? l.text : l ? `Last time: ${l.text}.` : '' }),
        h('small', { text: `${c.owner}/${c.name} · this device is "${c.device}"` }),
      );
      if (bad && st.lastOk) t.append(h('small', { text: `Last good sync ${agoText(st.lastOk)}.` }));
      stat.append(t);
      box.append(stat);
      if (l && l.ok && l.conflicts && l.conflicts.length) {
        const ul = h('ul', { class: 'sf-sync-conf' });
        for (const x of l.conflicts.slice(0, 12)) ul.append(h('li', { text: x.kind === 'card' ? `"${x.id}" changed on both devices: the newer one kept its name, the other is "${x.copy}".` : `A ${x.kind} changed on both devices: both versions kept.` }));
        box.append(h('div', { class: 'sf-sync-card' }, h('p', { text: 'Changed on both devices' }), ul));
      }
      if (l && l.ok && l.held && l.held.length) {
        const ul = h('ul', { class: 'sf-sync-conf' });
        for (const x of l.held.slice(0, 12)) ul.append(h('li', { text: x.kind === 'card' ? `"${x.id}"` : `A ${x.kind}` }));
        box.append(h('div', { class: 'sf-sync-card' }, h('p', { text: "Kept out of this device: these didn't pass the safety check (for example a script or something that isn't really a picture or font). They stay in your sync repository and aren't deleted anywhere." }), ul));
      }
      const now = h('button', { type: 'button', class: `sf-d-btn sf-d-btn-primary sf-sync-now${running ? ' sf-sync-spin' : ''}`, html: `${svg('sync')}<span>${running ? 'Syncing…' : 'Sync now'}</span>`, onclick: () => syncNow() });
      if (running) now.disabled = true;
      const off = h('button', {
        type: 'button',
        class: 'sf-d-btn sf-d-btn-danger sf-sync-off',
        text: 'Disconnect this device',
        onclick: async () => {
          const pick = await ask('Disconnect this device?', [{ id: 'no', label: 'Cancel' }, { id: 'yes', label: 'Disconnect', danger: true, primary: true }], 'Sync stops here and the key is removed from this device. Your cards stay on this device and in the repository, and your other devices keep syncing.');
          if (pick === 'yes') (disconnect(), toast('Sync is off on this device.'));
        },
      });
      box.append(h('div', { class: 'sf-sync-btns' }, now, off));

      const sw = h('input', { type: 'checkbox', class: 'sf-d-switch sf-sync-auto', role: 'switch', 'aria-label': 'Sync automatically' });
      sw.checked = c.auto !== false;
      sw.onchange = () => (writeLs(CFG, { ...config(), auto: sw.checked }), emit());
      const autoRow = h('label', { class: 'sf-d-setrow' });
      autoRow.innerHTML = `${svg('sync')}<span class="sf-d-setrow-t"><b>Sync automatically</b><small>When Spellforge opens, when you come back to Home, and every few minutes while Home is open</small></span>`;
      autoRow.append(sw);
      const nameBtn = h('button', {
        type: 'button',
        class: 'sf-d-setrow sf-sync-rename',
        onclick: async () => {
          const v = await ctx.promptText('Name of this device', c.device, { label: 'Device name', okLabel: 'Save' });
          if (v) (writeLs(CFG, { ...config(), device: v.slice(0, 24) }), emit());
        },
      });
      nameBtn.innerHTML = `${svg(A.platform === 'web' ? 'phone' : 'edit')}<span class="sf-d-setrow-t"><b>This device's name</b><small></small></span>${svg('chevron', 'sf-d-chev')}`;
      nameBtn.querySelector('small').textContent = c.device;
      box.append(h('section', { class: 'sf-d-group' }, h('h2', { class: 'sf-d-group-h', text: 'Options' }), h('div', { class: 'sf-d-group-b' }, autoRow, nameBtn)));
      box.append(howItWorks());
      return box;
    }

    function howItWorks() {
      return h(
        'section',
        { class: 'sf-d-group' },
        h('h2', { class: 'sf-d-group-h', text: 'How it works' }),
        h(
          'div',
          { class: 'sf-d-group-b sf-d-about' },
          h(
            'ul',
            { class: 'sf-sync-how' },
            h('li', { text: 'A card changed on one device is updated on the other the next time it syncs.' }),
            h('li', { text: 'Changed on both: the newer one keeps the name and the other is kept as a copy, like "Bolt (Phone copy)". Nothing is thrown away.' }),
            h('li', { text: "Deleted on one device: it moves to the other device's trash. If it was edited there in the meantime, the edit wins and the card comes back." }),
            h('li', { text: 'Every sync is saved in the repository\'s history on GitHub, so an older version can always be found there.' }),
            h('li', { text: A.platform === 'web' ? 'Edits made in the editor sync when you come back to Home.' : 'Syncs happen on Home, never under a card you are editing. Cards you finish in the editor sync when you go back to Home or open Spellforge next time.' }),
          ),
        ),
      );
    }

    // First sync once the dashboard is up.
    setTimeout(() => autoSync(true), 2500);
    return { sync: screens.sync, settings: screens.settings };
  });

  window.SpellforgeSync = { syncNow, config, state: syncState, connect, disconnect, isRunning: () => !!running };
})();

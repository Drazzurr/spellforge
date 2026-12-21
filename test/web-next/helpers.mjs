/*
 * In-page helpers shared by the browser checks (s11.mjs, s12-main.mjs). Each runs inside the page
 * with page.evaluate, so it may use only browser APIs and its argument.
 */
// ------------------------------------------------------------------ in-page helpers
/** Everything of the live app's that must not change, as one canonical JSON string. */
export async function dumpLiveState({ liveDbs }) {
  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const sha = async (buf) => hex(await crypto.subtle.digest('SHA-256', buf));
  async function canon(v) {
    if (v instanceof Blob) return { $blob: v.type, size: v.size, sha: await sha(await v.arrayBuffer()) };
    if (v instanceof ArrayBuffer) return { $ab: await sha(v) };
    if (ArrayBuffer.isView(v)) return { $view: v.constructor.name, sha: await sha(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)) };
    if (v instanceof Date) return { $date: v.getTime() };
    if (Array.isArray(v)) return Promise.all(v.map(canon));
    if (v && typeof v === 'object') {
      const o = {};
      for (const k of Object.keys(v).sort()) o[k] = await canon(v[k]);
      return o;
    }
    return v;
  }
  const reqP = (r) => new Promise((res, rej) => ((r.onsuccess = () => res(r.result)), (r.onerror = () => rej(r.error))));
  const out = { idb: {}, ls: {}, caches: {}, dbNames: [], cacheNames: [] };
  const names = (await indexedDB.databases()).map((d) => d.name).sort();
  out.dbNames = names;
  for (const name of liveDbs) {
    if (!names.includes(name)) {
      out.idb[name] = null;
      continue;
    }
    const db = await reqP(indexedDB.open(name)); // no version: opens as it is, never upgrades
    const entry = { version: db.version, stores: {} };
    for (const s of [...db.objectStoreNames].sort()) {
      const st = db.transaction(s, 'readonly').objectStore(s);
      const [keys, vals] = await Promise.all([reqP(st.getAllKeys()), reqP(st.getAll())]);
      entry.stores[s] = { keyPath: st.keyPath, autoIncrement: st.autoIncrement, rows: await canon(keys.map((k, i) => [k, vals[i]])) };
    }
    db.close();
    out.idb[name] = entry;
  }
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k.startsWith('sfn:')) out.ls[k] = localStorage.getItem(k);
  }
  out.ls = Object.fromEntries(Object.entries(out.ls).sort(([a], [b]) => (a < b ? -1 : 1)));
  out.cacheNames = (await caches.keys()).sort();
  for (const name of out.cacheNames) {
    if (name.startsWith('sfn-')) continue;
    const c = await caches.open(name); // exists (listed above), so this doesn't create anything
    const rows = [];
    for (const req of await c.keys()) {
      const res = await c.match(req);
      rows.push([req.url, res.status, [...res.headers].sort(), await sha(await res.arrayBuffer())]);
    }
    out.caches[name] = rows.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  }
  out.registrations = (await navigator.serviceWorker.getRegistrations()).map((r) => ({ scope: r.scope, script: (r.active || r.waiting || r.installing)?.scriptURL || null })).sort((a, b) => (a.scope < b.scope ? -1 : 1));
  return out;
}

export async function seedLive({ live, cards, markerUrl, markerBody }) {
  const load = (src) =>
    new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = res;
      s.onerror = () => rej(new Error(`could not load ${src}`));
      document.head.appendChild(s);
    });
  const reqP = (r) => new Promise((res, rej) => ((r.onsuccess = () => res(r.result)), (r.onerror = () => rej(r.error))));
  const presets = (await (await fetch(`${live}__spellforge/presets.json`)).json()).presets;
  const card = (i, title) => {
    const p = JSON.parse(JSON.stringify(presets[i % presets.length].card));
    p.text = { ...p.text, title: { ...(p.text?.title || {}), text: title } };
    p.sfKey = title;
    return p;
  };
  // The live editor's own storage host, as the live editor page loads it.
  window.__SF_BASE__ = live;
  window.__sfLibrary = [];
  await load(`${live}__spellforge/host.js`);
  const host = window.spellforgeHost;
  cards.forEach((n, i) => host.librarySet(n, JSON.stringify(card(i, n))));
  await host.flush();
  await new Promise((r) => setTimeout(r, 30));
  host.librarySet(cards[0], JSON.stringify({ ...card(0, cards[0]), sfNote: 'edited once' })); // an older version
  host.libraryRemove(cards[3]); // a deleted card
  host.autosave(JSON.stringify({ ...card(1, cards[1]), sfNote: 'unsaved edit' }));
  await host.flush();

  // The other three live databases, with the live app's own layouts.
  const put = async (name, store, rec) => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open(name, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(store, { keyPath: 'id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    await new Promise((res, rej) => {
      const t = db.transaction(store, 'readwrite');
      t.objectStore(store).put(rec);
      t.oncomplete = res;
      t.onerror = () => rej(t.error);
    });
    db.close();
  };
  await put('spellforge-studio', 'templates', { id: 'tpl-ci-1', name: 'CI template', createdAt: Date.now(), card: card(2, 'Template card') });
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mP8z8Dwn4GBgYGJAQoAACMDAf+3cMQAAAAASUVORK5CYII='), (c) => c.charCodeAt(0));
  const pngUrl = `data:image/png;base64,${btoa(String.fromCharCode(...png))}`;
  // My frames' record shape (myframes.js), plus a binary field so binary values are compared too.
  await put('spellforge-frames', 'styles', { id: 'sci1', name: 'CI frame', createdAt: Date.now(), frame: pngUrl, pt: null, crown: null, thumb: pngUrl, ciBlob: new Blob([png], { type: 'image/png' }) });
  // My fonts' record shape (fonts.js), with a real font file (Manrope, OFL, shipped with the live app).
  const woff = new Uint8Array(await (await fetch(`${live}__spellforge/fonts/manrope.woff2`)).arrayBuffer());
  let bin = '';
  for (let i = 0; i < woff.length; i += 0x8000) bin += String.fromCharCode(...woff.subarray(i, i + 0x8000));
  await put('spellforge-fonts', 'fonts', { id: 'ci-font', name: 'CI Font', createdAt: Date.now(), faces: [{ weight: 400, italic: false, file: 'manrope.woff2', data: `data:font/woff2;base64,${btoa(bin)}` }] });

  // Settings the live app and Card Conjurer keep.
  localStorage.setItem('sf-favorites', JSON.stringify([cards[1]]));
  localStorage.setItem('sf-decks', JSON.stringify([{ id: 'd1', name: 'CI deck', cards: [cards[0]] }]));
  localStorage.setItem('sf-dash-prefs', JSON.stringify({ view: 'grid' }));
  localStorage.setItem('autoFrame', 'true');
  localStorage.setItem('high-res', 'false');
  localStorage.setItem('sf-sync', JSON.stringify({ owner: 'ci', repo: 'ci', token: 'not-a-real-token' }));

  // A Card Conjurer file the live app already downloaded (the test version may read it, never change it).
  const cc = await caches.keys().then((k) => k.find((n) => n.startsWith('sf-cc-')));
  const c = await caches.open(cc || `sf-cc-${'50961f62af7f'}`);
  await c.put(markerUrl, new Response(markerBody, { headers: { 'content-type': 'text/plain' } }));
  return { libraryKeys: host.libraryKeys() };
}


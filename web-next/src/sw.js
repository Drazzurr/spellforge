/*
 * Spellforge TEST version (web-next) service worker, derived from web/src/sw.js.
 *
 * It shares the site with the live app's worker, so it keeps to its own corner:
 *  - registered for its own folder only (the launcher registers it with scope './'); it never
 *    unregisters another worker;
 *  - its caches are sfn-shell-<version>, sfn-cc-<ref> and sfn-extras, and it only ever deletes
 *    caches with its own sfn- prefix. The live app's Card Conjurer and extras caches (sf-cc-*,
 *    sf-extras) are READ when they already hold a file, so nothing is downloaded twice; they are
 *    never written or deleted from here;
 *  - IndexedDB: it reads only 'spellforge-next' (the library snapshot), never the live databases.
 *
 * Serves two kinds of files:
 *  - Spellforge's own app shell (this site): cached on install, works offline.
 *  - Card Conjurer's files: never hosted by us. They are fetched straight from
 *    the upstream GitHub repository at a pinned commit the first time they are
 *    needed, then kept in the phone's cache so the app works offline afterwards.
 *
 * Card Conjurer pages are htmx fragments that its own server wraps with
 * globalHTML/header.html + footer.html; we do the same here, and inject the
 * Spellforge bridge scripts plus a snapshot of the card library.
 */
const CC_REF = '__CC_REF__';
const CC_STYLE = '__CC_STYLE__';
const SHELL_VERSION = '__SHELL_VERSION__';
const SHELL_FILES = __SHELL_FILES__;
const BUILD_BASE = '__BUILD_BASE__';
/** true when built as the main app (web-next/build.js MAIN=1), replacing the old web app at its address. */
const MAIN = __MAIN__;
const SHELL_CACHE = `sfn-shell-${SHELL_VERSION}`;
const CC_CACHE = `sfn-cc-${CC_REF.slice(0, 12)}`;
/** The live app's caches for the same Card Conjurer revision and extras: read-only here. */
const LIVE_CC_CACHE = `sf-cc-${CC_REF.slice(0, 12)}`;
const LIVE_EXTRAS_CACHE = 'sf-extras';
const OWN_PREFIX = 'sfn-';
const SOURCES = [
  `https://raw.githubusercontent.com/joshbirnholz/cardconjurer/${CC_REF}/`,
  `https://cdn.jsdelivr.net/gh/joshbirnholz/cardconjurer@${CC_REF}/`,
];
// Top-level folders of the Card Conjurer repository that the card creator uses. Nothing
// else from the site is ever loaded: other pages redirect to the creator.
const CC_ROOTS = new Set(['creator', 'css', 'js', 'img', 'fonts']);
const SITE_PAGES = new Set(['print', 'gallery', 'converter', 'phyrexian', 'theme', 'legal', 'about', 'tutorial', 'askurza']);
const JSZIP_CDN = /^https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/jszip\/[^/]+\/jszip(\.min)?\.js$/;

const MIME = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', ico: 'image/x-icon',
  ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2', txt: 'text/plain; charset=utf-8', mp3: 'audio/mpeg',
};
const mimeOf = (p) => MIME[(p.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';

const BASE = new URL(self.registration.scope).pathname; // the folder it was built for, e.g. "/spellforge-phone/next/"
if (BASE !== BUILD_BASE) console.warn(`[spellforge] this build was made for ${BUILD_BASE} but runs at ${BASE}: rebuild with BASE=${BASE}`);
// Extra assets from openly licensed community projects (src/assets/extras.js): fetched from
// their pinned upstream address the first time they are used, then kept for offline use.
importScripts('__spellforge/extras.js');
const EXTRAS = self.SpellforgeExtras;
const EXTRAS_CACHE = 'sfn-extras';

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      await cache.addAll(SHELL_FILES.map((f) => BASE + f));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      let replaced = false;
      for (const key of await caches.keys()) {
        // Only this version's own older shells (sfn-shell-*); the live app's sf-* caches are never touched.
        if (key.startsWith(`${OWN_PREFIX}shell-`) && key !== SHELL_CACHE) {
          await caches.delete(key);
          replaced = true;
        }
      }
      await self.clients.claim();
      // An app update: Home screens still showing the previous version reload into this one.
      // (Not on the first install: the launcher is already this version, and may be copying
      // cards from the main app. Editor pages are left alone so nothing being edited is
      // interrupted; they update next time they open.)
      if (!replaced) return;
      for (const c of await self.clients.matchAll({ type: 'window' })) {
        const path = new URL(c.url).pathname;
        if ((path === BASE || path === `${BASE}index.html`) && 'navigate' in c) c.navigate(c.url).catch(() => {});
      }
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) {
    if (JSZIP_CDN.test(req.url)) event.respondWith(shell('__spellforge/vendor/jszip.min.js'));
    // Set-code watermarks: Card Conjurer asks an unpinned CDN every time; use the cached copy.
    const kr = EXTRAS.KEYRUNE_CDN.exec(req.url);
    if (kr) event.respondWith(extraFile(`sfx/keyrune/${kr[1]}`));
    return; // everything else external (Scryfall, fonts...) goes to the network as usual
  }
  let rel = decodeURIComponent(url.pathname);
  rel = rel.startsWith(BASE) ? rel.slice(BASE.length) : rel.replace(/^\//, '');
  const top = rel.split('/')[0];
  // The new editor's page is this app's own (built from the editor and engine), not Card Conjurer's.
  if (rel === 'creator' || rel === 'creator/' || rel === 'creator/index.html') {
    // As the main app: a page of the old app still open when this version arrived can open the
    // editor before the launcher has copied the old app's cards. Send it to the launcher first.
    if (MAIN && req.mode === 'navigate') return event.respondWith(copyStarted().then((ok) => (ok ? editorPage(req) : Response.redirect(BASE, 302))));
    return event.respondWith(editorPage(req));
  }
  if (rel === '' || rel === 'index.html' || top === '__spellforge' || SHELL_FILES.includes(rel)) {
    if (rel === '__spellforge/library-snapshot.js') return event.respondWith(librarySnapshot(url.searchParams.get('open')));
    if (rel === '__spellforge/cc-fonts.css') return event.respondWith(fontsCss());
    // Card Conjurer's own creator page, unchanged: the engine reads its frame-group list from it.
    if (rel === '__spellforge/cc-creator.html') return event.respondWith(ccFile('creator/index.html').then(asHtml));
    return event.respondWith(shell(rel || 'index.html'));
  }
  if (top === 'sfx') event.respondWith(extraFile(rel));
  else if (CC_ROOTS.has(top)) event.respondWith(cardConjurer(rel, req));
  else if (SITE_PAGES.has(top) && req.mode === 'navigate') event.respondWith(Response.redirect(`${BASE}creator/`, 302));
});

async function shell(rel) {
  const hit = await caches.match(BASE + rel, { cacheName: SHELL_CACHE });
  return hit || fetch(BASE + rel);
}

const asHtml = async (res) => (res.ok ? new Response(await res.arrayBuffer(), { headers: { 'content-type': MIME.html, 'cache-control': 'no-store' } }) : res);

/** The editor page (built by web-next/build.js) with the library snapshot for the card being opened. */
async function editorPage(req) {
  const res = await shell('__spellforge/editor-page.html');
  if (!res.ok) return res;
  const open = new URL(req.url).searchParams.get('open');
  const tag = `<script src="${BASE}__spellforge/library-snapshot.js${open ? `?open=${encodeURIComponent(open)}` : ''}"></script>`;
  const html = (await res.text()).replace('<!--sfn:library-snapshot-->', tag);
  return new Response(html, { headers: { 'content-type': MIME.html, 'cache-control': 'no-store' } });
}

/**
 * A file the live app's worker already downloaded (same site, same Card Conjurer revision), or
 * null. Read-only: caches.match with a cacheName never creates the cache, and nothing is written.
 */
async function liveCopy(cacheName, key) {
  try {
    return (await caches.match(key, { cacheName })) || null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ extra assets
function extraType(buf, rel) {
  const b = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  return mimeOf(rel);
}
function extraLooksRight(buf, rel) {
  if (/\.svg$/i.test(rel)) return /<svg[\s>]/i.test(new TextDecoder().decode(buf.slice(0, 4096)));
  const b = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  return (b[0] === 0x89 && b[1] === 0x50) || (b[0] === 0xff && b[1] === 0xd8);
}
async function extraFile(rel) {
  if (rel === 'sfx/catalog.json') return new Response(JSON.stringify(EXTRAS.catalog()), { headers: { 'content-type': MIME.json } });
  const urls = EXTRAS.urlsFor(rel);
  if (!urls.length) return new Response('Not found', { status: 404 });
  const key = `${self.location.origin}/__extras/${rel.slice(4)}`;
  const cache = await caches.open(EXTRAS_CACHE);
  const hit = (await cache.match(key)) || (await liveCopy(LIVE_EXTRAS_CACHE, key));
  if (hit) return hit;
  if (inflight.has(key)) return (await inflight.get(key)).clone();
  const p = (async () => {
    let last = 'no mirror answered';
    for (const u of urls) {
      try {
        const res = await fetch(u, { mode: 'cors' });
        if (!res.ok) {
          last = `HTTP ${res.status}`;
          continue;
        }
        const body = await res.arrayBuffer();
        if (!extraLooksRight(body, rel)) {
          last = 'unexpected content';
          continue;
        }
        const out = new Response(body, { headers: { 'content-type': extraType(body, rel), 'access-control-allow-origin': '*' } });
        try {
          await cache.put(key, out.clone());
        } catch (err) {
          console.warn('[spellforge] could not cache', rel, err);
        }
        return out;
      } catch (err) {
        last = err && err.message;
      }
    }
    return new Response(`Offline and not downloaded yet: ${rel} (${last})`, { status: 504 });
  })();
  inflight.set(key, p);
  try {
    return (await p).clone();
  } finally {
    inflight.delete(key);
  }
}

// ------------------------------------------------------------------ Card Conjurer files
const inflight = new Map();

/** Returns the raw upstream file (from cache, else downloaded and cached). */
let ccCachePromise = null;
const ccCache = () => (ccCachePromise = ccCachePromise || caches.open(CC_CACHE));
async function ccFile(rel) {
  const key = `${self.location.origin}/__cc/${rel}`;
  const cache = await ccCache();
  const hit = (await cache.match(key)) || (await liveCopy(LIVE_CC_CACHE, key));
  if (hit) return hit;
  if (inflight.has(rel)) return (await inflight.get(rel)).clone();
  const p = (async () => {
    let lastErr = null;
    for (const src of SOURCES) {
      try {
        const res = await fetch(src + rel.split('/').map(encodeURIComponent).join('/'), { mode: 'cors' });
        if (res.status === 404) return new Response('Not found', { status: 404 });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = await res.arrayBuffer();
        const out = new Response(body, { headers: { 'content-type': mimeOf(rel), 'x-sf-size': String(body.byteLength) } });
        // A full phone (quota exceeded) must not stop the file being used right now.
        try {
          await cache.put(key, out.clone());
        } catch (err) {
          console.warn('[spellforge] could not cache', rel, err);
        }
        return out;
      } catch (err) {
        lastErr = err;
      }
    }
    return new Response(`Offline and not downloaded yet: ${rel} (${lastErr && lastErr.message})`, { status: 504 });
  })();
  inflight.set(rel, p);
  try {
    return (await p).clone();
  } finally {
    inflight.delete(rel);
  }
}

async function cardConjurer(rel, req) {
  // Folder URLs ("/creator", "/creator/") mean the folder's index.html.
  let file = rel;
  if (file.endsWith('/') || !/\.[a-z0-9]+$/i.test(file.split('/').pop())) file = file.replace(/\/?$/, '/index.html');
  // Card Conjurer's pages are never shown: its creator is replaced by the new editor (creator/).
  if (file.endsWith('.html')) return req.mode === 'navigate' ? Response.redirect(`${BASE}creator/`, 302) : new Response('Not found', { status: 404 });
  return ccFile(file);
}

/** The card fonts' @font-face rules from Card Conjurer's stylesheet, with absolute URLs. */
async function fontsCss() {
  const res = await ccFile(CC_STYLE);
  const css = res.ok ? await res.text() : '';
  const blocks = css.match(/@font-face\s*{[^}]*}/g) || [];
  const out = blocks.map((b) => b.replace(/url\((['"]?)\.\.\/fonts\//g, `url($1${BASE}fonts/`)).join('\n');
  return new Response(out, { headers: { 'content-type': MIME.css } });
}

// ------------------------------------------------------------------ card library snapshot
// The editor reads saved cards synchronously, so the page gets a snapshot of the test version's
// library ('spellforge-next', filled by the migration and this version's own saves) as a script.
// The live app's 'spellforge' database is never opened here.
const NEXT_DB = 'spellforge-next';
function openNextDb() {
  return new Promise((resolve, reject) => {
    // No version: an existing database opens as it is. The migration (on the launcher) creates
    // and upgrades it; a fresh, empty one made here is upgraded by the migration later.
    const r = indexedDB.open(NEXT_DB);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** Has the launcher's copy from the old app's storage started here (it makes the 'meta' store)? */
async function copyStarted() {
  try {
    const db = await openNextDb();
    try {
      return db.objectStoreNames.contains('meta');
    } finally {
      db.close();
    }
  } catch {
    return true; // never keep anyone out of the editor because of this check
  }
}

// Every card's name, but the text only of the card being opened, the auto-saved card and small
// cards. Big cards (uploaded art) are read by the editor itself later, when it is idle.
const SNAPSHOT_SMALL = 64 * 1024;
async function librarySnapshot(openKey) {
  let data = [];
  try {
    const db = await openNextDb();
    try {
      if (db.objectStoreNames.contains('cards') && db.objectStoreNames.contains('state')) {
        const get = (store, q, how = 'get') =>
          new Promise((resolve, reject) => {
            const r = db.transaction(store).objectStore(store)[how](q);
            r.onsuccess = () => resolve(r.result);
            r.onerror = () => reject(r.error);
          });
        const [keys, metas, autosave] = await Promise.all([get('cards', undefined, 'getAllKeys'), get('state', IDBKeyRange.bound('nmeta:', 'nmeta:\uffff'), 'getAll'), get('state', 'autosave').catch(() => null)]);
        const meta = new Map((metas || []).map((m) => [m.key.slice(6), m.rawRecord || {}]));
        let autoKey = null;
        try {
          autoKey = autosave?.rawRecord?.json ? JSON.parse(autosave.rawRecord.json)?.sfKey : null;
        } catch {}
        const want = new Set([openKey, autoKey].filter(Boolean));
        const rows = await Promise.all(
          keys.map(async (key) => {
            const m = meta.get(key);
            const full = !m || !m.size || m.size <= SNAPSHOT_SMALL || want.has(key);
            const c = full ? await get('cards', key) : null;
            const json = full && c && typeof c.raw === 'string' ? c.raw : null;
            return { key, createdAt: m?.createdAt ?? c?.createdAt ?? 0, json };
          }),
        );
        rows.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
        data = rows.map((r) => [r.key, r.json]);
      }
    } finally {
      db.close();
    }
  } catch {}
  const js = `window.__sfLibrary=${JSON.stringify(data).replace(/</g, '\\u003c')};`;
  return new Response(js, { headers: { 'content-type': MIME.js, 'cache-control': 'no-store' } });
}

// ------------------------------------------------------------------ messages from the app pages
// The launcher drives offline downloads in small batches, one message each, because the
// browser stops a service worker whose single event runs for more than a few minutes.
self.addEventListener('message', (event) => {
  const { id, type, files } = event.data || {};
  const reply = (msg) => event.source && event.source.postMessage({ id, ...msg });
  if (type === 'prefetch') {
    event.waitUntil(prefetch(files || [], (done, bytes) => reply({ type: 'progress', done, bytes })).then((r) => reply({ type: 'done', ...r })));
  } else if (type === 'cached') {
    event.waitUntil(cachedPaths().then((paths) => reply({ type: 'cached', paths }), (err) => reply({ type: 'error', message: String(err && err.message) })));
  } else if (type === 'clear-cc') {
    ccCachePromise = null;
    // Only this version's own copies; the live app's caches stay as they are.
    event.waitUntil(Promise.all([caches.delete(CC_CACHE), caches.delete(EXTRAS_CACHE)]).then(() => reply({ type: 'cleared' })));
  } else if (type === 'ping') {
    reply({ type: 'pong', version: SHELL_VERSION });
  }
});

async function cachedPaths() {
  const cache = await ccCache();
  const prefix = `${self.location.origin}/__cc/`;
  const keys = await cache.keys();
  // Files the live app already has count too (they are read from its cache, read-only).
  // caches.has first: opening a cache that isn't there would create it.
  if (await caches.has(LIVE_CC_CACHE)) keys.push(...(await (await caches.open(LIVE_CC_CACHE)).keys()));
  // Cache keys come back as URLs, so "fonts/Gill Sans.otf" reads "fonts/Gill%20Sans.otf".
  // Decode them, or files with spaces in their names never count as downloaded.
  return [...new Set(keys.map((r) => r.url))].map((u) => ({ url: u })).map((r) => {
    const raw = r.url.slice(prefix.length);
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  });
}

/** Downloads one batch. Returns how it went per file so the launcher can report it. */
async function prefetch(files, onProgress) {
  const cache = await ccCache();
  const todo = files.slice();
  let done = 0;
  let bytes = 0;
  const missing = []; // not in Card Conjurer's repository (404): retrying will not help
  const failed = []; // network or storage trouble: worth another try
  let last = 0;
  const worker = async () => {
    while (todo.length) {
      const [p, size] = todo.shift();
      const res = await ccFile(p);
      if (res.status === 404) missing.push(p);
      else if (!res.ok) failed.push(p);
      // ccFile hands the file back even when the phone's storage refused it.
      else if ((await cache.match(`${self.location.origin}/__cc/${p}`)) || (await liveCopy(LIVE_CC_CACHE, `${self.location.origin}/__cc/${p}`))) bytes += size || 0;
      else failed.push(p);
      done++;
      if (Date.now() - last > 400) {
        last = Date.now();
        onProgress(done, bytes);
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return { done, bytes, missing, failed };
}

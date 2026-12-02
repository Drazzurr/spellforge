/*
 * Spellforge phone app service worker.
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
const SHELL_VERSION = '__SHELL_VERSION__';
const SHELL_FILES = __SHELL_FILES__;
const SHELL_CACHE = `sf-shell-${SHELL_VERSION}`;
const CC_CACHE = `sf-cc-${CC_REF.slice(0, 12)}`;
const SOURCES = [
  `https://raw.githubusercontent.com/joshbirnholz/cardconjurer/${CC_REF}/`,
  `https://cdn.jsdelivr.net/gh/joshbirnholz/cardconjurer@${CC_REF}/`,
];
// Top-level folders of the Card Conjurer repository that the creator uses.
const CC_ROOTS = new Set(['creator', 'css', 'js', 'img', 'data', 'fonts', 'globalHTML', 'core', 'print', 'gallery', 'converter', 'phyrexian', 'theme', 'local_art', 'legal', 'about', 'tutorial']);
const JSZIP_CDN = /^https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/jszip\/[^/]+\/jszip(\.min)?\.js$/;

const MIME = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', ico: 'image/x-icon',
  ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2', txt: 'text/plain; charset=utf-8', mp3: 'audio/mpeg',
};
const mimeOf = (p) => MIME[(p.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';

const BASE = new URL(self.registration.scope).pathname; // "/" or "/repo-name/"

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
      for (const key of await caches.keys()) {
        if (key.startsWith('sf-shell-') && key !== SHELL_CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) {
    if (JSZIP_CDN.test(req.url)) event.respondWith(shell('__spellforge/vendor/jszip.min.js'));
    return; // everything else external (Scryfall, fonts...) goes to the network as usual
  }
  let rel = decodeURIComponent(url.pathname);
  rel = rel.startsWith(BASE) ? rel.slice(BASE.length) : rel.replace(/^\//, '');
  const top = rel.split('/')[0];
  if (rel === '' || rel === 'index.html' || top === '__spellforge' || SHELL_FILES.includes(rel)) {
    if (rel === '__spellforge/library-snapshot.js') return event.respondWith(librarySnapshot());
    return event.respondWith(shell(rel || 'index.html'));
  }
  if (CC_ROOTS.has(top)) event.respondWith(cardConjurer(rel, req));
});

async function shell(rel) {
  const hit = await caches.match(BASE + rel, { cacheName: SHELL_CACHE });
  return hit || fetch(BASE + rel);
}

// ------------------------------------------------------------------ Card Conjurer files
const inflight = new Map();

/** Returns the raw upstream file (from cache, else downloaded and cached). */
async function ccFile(rel) {
  const key = `${self.location.origin}/__cc/${rel}`;
  const cache = await caches.open(CC_CACHE);
  const hit = await cache.match(key);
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
        await cache.put(key, out.clone());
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
  const res = await ccFile(file);
  if (!file.endsWith('.html') || !res.ok) return res;
  let html = await res.text();
  // htmx in-page navigation asks for the bare fragment.
  if (req.headers.get('hx-request')) return new Response(html, { headers: { 'content-type': MIME.html } });
  if (!/<html[\s>]/i.test(html)) {
    const part = async (f) => {
      const r = await ccFile(`globalHTML/${f}`);
      return r.ok ? r.text() : '';
    };
    html = (await part('header.html')) + html + (await part('footer.html'));
  }
  return new Response(injectIntoHtml(html), { headers: { 'content-type': MIME.html, 'cache-control': 'no-store' } });
}

function injectIntoHtml(html) {
  const b = BASE;
  html = html.replace(/<link[^>]+rel=["']manifest["'][^>]*>/gi, '');
  html = html.replace(/<meta[^>]+name=["']viewport["'][^>]*>/gi, '');
  const head =
    `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">` +
    `<meta name="theme-color" content="#14161c"><link rel="manifest" href="${b}manifest.webmanifest">` +
    `<script>window.__SF_BASE__=${JSON.stringify(b)};</script>` +
    `<script src="${b}__spellforge/library-snapshot.js"></script>` +
    `<script src="${b}__spellforge/host.js"></script>` +
    `<script src="${b}__spellforge/bridge-early.js"></script>`;
  const body = `<link rel="stylesheet" href="${b}__spellforge/bridge.css"><link rel="stylesheet" href="${b}__spellforge/host.css"><script defer src="${b}__spellforge/bridge.js"></script>`;
  const headAt = html.search(/<head[^>]*>/i);
  if (headAt >= 0) {
    const end = html.indexOf('>', headAt) + 1;
    html = html.slice(0, end) + head + html.slice(end);
  } else html = head + html;
  const bodyEnd = html.lastIndexOf('</body>');
  return bodyEnd >= 0 ? html.slice(0, bodyEnd) + body + html.slice(bodyEnd) : html + body;
}

// ------------------------------------------------------------------ card library snapshot
// Card Conjurer reads saved cards synchronously (localStorage). The library lives in
// IndexedDB (no 5 MB cap), so the page gets a synchronous snapshot as a script.
function openDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('spellforge', 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      for (const s of ['cards', 'history', 'trash', 'state']) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, s === 'history' || s === 'trash' ? { autoIncrement: true } : { keyPath: 'key' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function librarySnapshot() {
  let cards = [];
  try {
    const db = await openDb();
    cards = await new Promise((resolve, reject) => {
      const q = db.transaction('cards').objectStore('cards').getAll();
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
    });
    db.close();
  } catch {}
  cards.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const data = cards.map((c) => [c.key, c.json]);
  const js = `window.__sfLibrary=${JSON.stringify(data).replace(/</g, '\\u003c')};`;
  return new Response(js, { headers: { 'content-type': MIME.js, 'cache-control': 'no-store' } });
}

// ------------------------------------------------------------------ messages from the app pages
self.addEventListener('message', (event) => {
  const { id, type, files } = event.data || {};
  const reply = (msg) => event.source && event.source.postMessage({ id, ...msg });
  if (type === 'prefetch') {
    event.waitUntil(prefetch(files, (done, bytes, failed) => reply({ type: 'progress', done, bytes, failed })).then((r) => reply({ type: 'done', ...r })));
  } else if (type === 'cached') {
    event.waitUntil(cachedPaths().then((paths) => reply({ type: 'cached', paths })));
  } else if (type === 'clear-cc') {
    event.waitUntil(caches.delete(CC_CACHE).then(() => reply({ type: 'cleared' })));
  }
});

let cancelPrefetch = false;
self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'cancel-prefetch') cancelPrefetch = true;
});

async function cachedPaths() {
  const cache = await caches.open(CC_CACHE);
  const prefix = `${self.location.origin}/__cc/`;
  return (await cache.keys()).map((r) => r.url.slice(prefix.length));
}

async function prefetch(files, onProgress) {
  cancelPrefetch = false;
  const have = new Set(await cachedPaths());
  const todo = files.filter(([p]) => !have.has(p));
  let done = files.length - todo.length;
  let bytes = 0;
  let failed = 0;
  let last = 0;
  const worker = async () => {
    while (todo.length && !cancelPrefetch) {
      const [p, size] = todo.shift();
      const res = await ccFile(p);
      if (res.ok) bytes += size || 0;
      else failed++;
      done++;
      if (Date.now() - last > 400) {
        last = Date.now();
        onProgress(done, bytes, failed);
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  onProgress(done, bytes, failed);
  return { done, failed, cancelled: cancelPrefetch };
}

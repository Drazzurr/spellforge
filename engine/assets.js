/**
 * Spellforge engine: asset loading (images, fonts, canvases) and path resolution.
 * See engine/CONTRACTS.md ("assets.js").
 *
 * - Every path stored in a card goes through normalizePath() first, so cards saved by older apps
 *   (absolute addresses of the desktop app, the phone app or cardconjurer.com) find the same
 *   built-in file, then through the app's resolveAsset() to get a loadable URL.
 * - Images are loaded once per URL (one shared Promise), as <img> elements when the page has a DOM,
 *   so SVG files get the same intrinsic size the old editor drew them at. A failed image resolves to
 *   null and is reported once through the caller's warn().
 * - Fonts are read from the @font-face rules of the asset CSS, but only loaded when a card asks for
 *   that family (ensureFont). They are fetched as bytes and registered with FontFace, which works
 *   even when a host serves font files with a wrong MIME type.
 */

const ABSOLUTE = /^[a-z][a-z0-9+.-]*:/i;

/** Hosts whose /img/... and /fonts/... addresses are our own built-in assets (old saved cards). */
const OWN_HOSTS = [
  /^app$/i, // cc://app (desktop)
  /^drazzurr\.github\.io$/i, // phone app (any base path)
  /^(www\.)?cardconjurer\.(com|app)$/i,
  /^card-conjurer\.storage\.googleapis\.com$/i,
  /^localhost(:\d+)?$/i,
  /^127\.0\.0\.1(:\d+)?$/i,
];

/** Upstream copies of the asset tree: raw GitHub and jsDelivr at any commit. */
const UPSTREAM = [
  /^https?:\/\/raw\.githubusercontent\.com\/[^/]+\/cardconjurer\/[^/]+\/((?:img|fonts)\/.*)$/i,
  /^https?:\/\/cdn\.jsdelivr\.net\/gh\/[^/]+\/cardconjurer@[^/]+\/((?:img|fonts)\/.*)$/i,
];

/**
 * Two frame files that some packs name but that do not exist upstream; Spellforge has always drawn
 * the nearest existing file instead (same rule as the old app).
 */
const MISSING_FRAME_REMAPS = [
  [/\/borderless\/m15GenericShowcaseFrameV\.png$/, '/borderless/m15GenericShowcaseFrameA.png'],
  [/\/innerCrowns\/new\/fullart\/([a-z]+)\.png$/, '/innerCrowns/new/nyx/$1.png'],
];

function currentHost() {
  try {
    return (globalThis.location && globalThis.location.host) || '';
  } catch {
    return '';
  }
}

/**
 * Turns any path a card may hold into its canonical form.
 * '/img/..' stays; 'img/..', './img/..', '../img/..' and our own old absolute addresses become
 * '/img/..' (same for /fonts/ and Spellforge's extra watermarks under /sfx/). data:, blob: and
 * foreign https: addresses are returned unchanged.
 * @param {string} path
 * @param {{ ownHosts?: (string|RegExp)[] }} [opts]
 */
export function normalizePath(path, opts = {}) {
  if (typeof path !== 'string') return '';
  let p = path.trim();
  if (!p) return '';
  if (/^(data|blob):/i.test(p)) return p;

  // protocol-relative //host/img/...
  if (p.startsWith('//')) p = 'https:' + p;

  if (ABSOLUTE.test(p)) {
    for (const re of UPSTREAM) {
      const m = p.match(re);
      if (m) return remapMissing('/' + m[1]);
    }
    const m = p.match(/^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)(\/[^?#]*)?/i);
    if (!m) return p;
    const scheme = m[1].toLowerCase();
    const host = m[2];
    const pathname = m[3] || '';
    const own =
      scheme === 'cc' ||
      OWN_HOSTS.some((re) => re.test(host)) ||
      (host && host === currentHost()) ||
      (opts.ownHosts || []).some((h) => (h instanceof RegExp ? h.test(host) : String(h).toLowerCase() === host.toLowerCase()));
    if (!own) return p;
    const rest = p.slice(m[0].length - pathname.length); // pathname + query/hash
    const hit = rest.match(/\/(img|fonts|sfx)\/[^]*$/);
    if (!hit) return scheme === 'cc' ? rest || '/' : p;
    return remapMissing(stripQuery(hit[0]));
  }

  // relative forms: img/.., ./img/.., ../../img/..
  const rel = p.match(/^(?:\.{1,2}\/)*((?:img|fonts|sfx)\/.*)$/);
  if (rel) return remapMissing('/' + rel[1]);
  if (p.startsWith('/')) return remapMissing(p);
  return p;
}

function stripQuery(p) {
  // Our own assets never carry a query; old addresses sometimes had a cache-buster.
  return p.replace(/[?#].*$/, '');
}

function remapMissing(p) {
  if (!p.startsWith('/img/frames/')) return p;
  for (const [re, to] of MISSING_FRAME_REMAPS) p = p.replace(re, to);
  return p;
}

/** True for paths that never need loading (Card Conjurer's transparent 1x1 placeholder). */
export function isBlankPath(path) {
  return typeof path !== 'string' || path === '' || /(^|\/)img\/blank\.png$/.test(normalizePath(path));
}

// ------------------------------------------------------------------------------------------ fonts

/**
 * Reads @font-face rules from CSS text.
 * @returns {{ family: string, urls: string[], descriptors: object }[]}
 */
export function parseFontFaces(cssText) {
  const out = [];
  if (typeof cssText !== 'string') return out;
  const css = cssText.replace(/\/\*[^]*?\*\//g, '');
  const ruleRe = /@font-face\s*\{([^}]*)\}/gi;
  let rule;
  while ((rule = ruleRe.exec(css))) {
    const decls = {};
    for (const part of splitDeclarations(rule[1])) {
      const i = part.indexOf(':');
      if (i < 0) continue;
      decls[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
    }
    const family = unquote(decls['font-family'] || '');
    if (!family) continue;
    const urls = [];
    const urlRe = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi;
    let u;
    while ((u = urlRe.exec(decls.src || ''))) urls.push(fontUrlToPath((u[1] ?? u[2] ?? u[3] ?? '').trim()));
    if (!urls.length) continue;
    const descriptors = {};
    if (decls['font-weight']) descriptors.weight = decls['font-weight'];
    if (decls['font-style']) descriptors.style = decls['font-style'];
    if (decls['font-stretch']) descriptors.stretch = decls['font-stretch'];
    if (decls['unicode-range']) descriptors.unicodeRange = decls['unicode-range'];
    if (decls['font-display']) descriptors.display = decls['font-display'];
    out.push({ family, urls, descriptors });
  }
  return out;
}

function splitDeclarations(body) {
  // ';' inside quotes or url(...) must not split.
  const parts = [];
  let cur = '';
  let quote = '';
  let depth = 0;
  for (const ch of body) {
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ';' && depth === 0) {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

function unquote(s) {
  s = String(s).trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) s = s.slice(1, -1);
  return s.trim();
}

/** '../fonts/x.ttf' (relative to /css/) -> '/fonts/x.ttf'; absolute and data: URLs unchanged. */
export function fontUrlToPath(u) {
  if (/^(data|blob):/i.test(u) || ABSOLUTE.test(u) || u.startsWith('//')) return normalizePath(u);
  const m = u.match(/^(?:\.{1,2}\/)*fonts\/(.*)$/);
  if (m) return '/fonts/' + m[1];
  if (u.startsWith('/')) return u;
  return '/css/' + u.replace(/^\.\//, '');
}

/** Lower-case family key without quotes; the first family of a list. */
export function fontKey(family) {
  const first = String(family || '').split(',')[0];
  return unquote(first).toLowerCase();
}

// --------------------------------------------------------------------------------------- canvases

/**
 * New canvas. OffscreenCanvas when the platform has it (also in workers); a DOM canvas otherwise,
 * or when `dom` is asked for (a canvas the caller will show or call toDataURL on).
 */
export function makeCanvas(w, h, { dom = false } = {}) {
  const width = Math.max(0, Math.floor(Number(w) || 0));
  const height = Math.max(0, Math.floor(Number(h) || 0));
  const hasDoc = typeof document !== 'undefined' && document.createElement;
  if ((dom && hasDoc) || typeof OffscreenCanvas === 'undefined') {
    if (!hasDoc) throw new Error('No canvas implementation available');
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    return c;
  }
  return new OffscreenCanvas(width, height);
}

// ----------------------------------------------------------------------------------------- assets

const IMAGE_CACHE_LIMIT = 400;
const POOL_IDLE_MS = 20000;
const POOL_PER_SIZE = 8;

/**
 * @param {object} opts
 * @param {(path:string)=>string} [opts.resolveAsset]
 * @param {string} [opts.fontCss]
 * @param {string} [opts.fontCssPath='/css/style-9.css']
 * @param {Array<{family:string,url:string}|FontFace>} [opts.extraFonts]
 * @param {(string|RegExp)[]} [opts.ownHosts]  extra hosts whose /img/ addresses are built-in assets
 * @param {(msg:string)=>void} [opts.warn]  default warning sink (console.warn)
 * @param {typeof fetch} [opts.fetch]
 */
/** Lower-case spellings of a built-in asset path to try when the path as saved is missing. */
export function caseVariants(path) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return [];
  const out = [];
  const cut = path.lastIndexOf('/');
  const file = path.slice(0, cut + 1) + path.slice(cut + 1).toLowerCase();
  if (file !== path) out.push(file);
  const all = path.toLowerCase();
  if (all !== path && all !== file) out.push(all);
  return out;
}

export function createAssets(opts = {}) {
  const resolveAsset = typeof opts.resolveAsset === 'function' ? opts.resolveAsset : (p) => p;
  const fontCssPath = opts.fontCssPath || '/css/style-9.css';
  const defaultWarn = typeof opts.warn === 'function' ? opts.warn : (m) => console.warn('[spellforge engine]', m);
  const doFetch = opts.fetch || ((...a) => globalThis.fetch(...a));
  const normOpts = { ownHosts: opts.ownHosts || [] };

  /** @type {Map<string, {promise: Promise<any>, value: any, settled: boolean, path: string}>} */
  const images = new Map();
  /** @type {Map<string, {family:string, urls:string[], descriptors:object, promise?:Promise<boolean>, face?:any, loaded?:boolean}>} */
  const fonts = new Map();
  const failedOnce = new Set();
  const invalidateListeners = new Set();
  let readyPromise = null;

  const url = (path) => {
    const p = normalizePath(path, normOpts);
    if (!p) return '';
    if (/^(data|blob):/i.test(p)) return p;
    return resolveAsset(p);
  };

  // A caller's warn() is told every time (renders collect their own warnings); the console only once.
  const report = (warn, key, msg) => {
    if (typeof warn === 'function') return warn(msg);
    if (failedOnce.has(key)) return;
    failedOnce.add(key);
    defaultWarn(msg);
  };

  function loadImageElement(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous'; // keeps every canvas exportable
      img.decoding = 'async';
      img.onload = () => {
        // decode() can reject for some SVGs in some browsers even though the image is usable.
        const done = () => resolve(img);
        if (typeof img.decode === 'function') img.decode().then(done, done);
        else done();
      };
      img.onerror = () => reject(new Error('could not load ' + shortName(src)));
      img.src = src;
    });
  }

  async function loadImageBitmap(src) {
    const res = await doFetch(src);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${shortName(src)}`);
    const blob = await res.blob();
    return createImageBitmap(blob);
  }

  /**
   * Card Conjurer's own auto-frame asks for some frame files with upper-case names
   * (e.g. /img/frames/etched/regular/holo/W.png) that exist only in lower case. On Windows the
   * desktop app found them because its disk ignores case, so saved cards keep those names: when a
   * built-in path fails, try it again with the file name, then the whole path, in lower case.
   */
  function withCaseFallback(path, key, load) {
    const first = load(key);
    const tries = caseVariants(path).map(url).filter((u) => u && u !== key);
    if (!tries.length) return first;
    return tries.reduce((p, u) => p.catch((err) => load(u).catch(() => { throw err; })), first);
  }

  /**
   * @param {string} path  a card path or URL
   * @param {((msg:string)=>void)|{warn?:Function}} [w]
   * @returns {Promise<HTMLImageElement|ImageBitmap|null>}
   */
  function image(path, w) {
    const warn = typeof w === 'function' ? w : w && w.warn;
    const key = url(path);
    if (!key) return Promise.resolve(null);
    let entry = images.get(key);
    if (entry) {
      // refresh LRU position
      images.delete(key);
      images.set(key, entry);
    } else {
      entry = { promise: null, value: undefined, settled: false, error: '', path: normalizePath(path, normOpts) };
      const e = entry;
      const loader = typeof Image !== 'undefined' ? loadImageElement : loadImageBitmap;
      e.promise = withCaseFallback(e.path, key, loader).then(
        (img) => {
          e.value = img;
          e.settled = true;
          return img;
        },
        (err) => {
          e.value = null;
          e.settled = true;
          e.error = err && err.message ? err.message : String(err);
          return null;
        },
      );
      images.set(key, entry);
      trimImages();
    }
    const e = entry;
    return e.promise.then((img) => {
      if (img === null) report(warn, 'img:' + key, `Image not found: ${shortName(path)}${e.error ? ' (' + e.error + ')' : ''}`);
      return img;
    });
  }

  /** Synchronous peek: the decoded image if already loaded, else undefined (null when it failed). */
  function peekImage(path) {
    const e = images.get(url(path));
    return e && e.settled ? e.value : undefined;
  }

  function trimImages() {
    if (images.size <= IMAGE_CACHE_LIMIT) return;
    for (const [k, e] of images) {
      if (images.size <= IMAGE_CACHE_LIMIT) break;
      if (!e.settled) continue;
      if (e.value && typeof e.value.close === 'function') {
        try {
          e.value.close();
        } catch {}
      }
      images.delete(k);
    }
  }

  /** Text of an asset (used for SVG frames that are reshaped). Not cached here. */
  async function text(path) {
    const get = async (u) => {
      const res = await doFetch(u);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${shortName(path)}`);
      return res.text();
    };
    return withCaseFallback(normalizePath(path, normOpts), url(path), get);
  }

  // ---------------------------------------------------------------- fonts
  function fontSet() {
    if (typeof document !== 'undefined' && document.fonts) return document.fonts;
    if (globalThis.fonts) return globalThis.fonts; // workers
    return null;
  }

  function registerFace(family, urls, descriptors = {}) {
    const k = fontKey(family);
    if (!k) return null;
    const existing = fonts.get(k);
    if (existing && !existing.promise) {
      existing.urls = urls;
      existing.descriptors = descriptors;
      return existing;
    }
    if (existing) return existing; // already loading/loaded: first definition wins
    const entry = { family: unquote(String(family).split(',')[0]), urls, descriptors };
    fonts.set(k, entry);
    return entry;
  }

  async function loadFace(entry) {
    const set = fontSet();
    if (typeof FontFace === 'undefined' || !set) return false;
    for (const u of entry.urls) {
      const src = url(u);
      if (!src) continue;
      let face = null;
      try {
        const res = await doFetch(src);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const buf = await res.arrayBuffer();
        face = new FontFace(entry.family, buf, entry.descriptors);
        await face.load();
      } catch (e1) {
        face = null;
        // fall back to letting the browser fetch it (e.g. a host where fetch() is not allowed)
        try {
          const f2 = new FontFace(entry.family, `url(${JSON.stringify(src)})`, entry.descriptors);
          await f2.load();
          face = f2;
        } catch {}
      }
      if (face) {
        set.add(face);
        entry.face = face;
        entry.loaded = true;
        return true;
      }
    }
    return false;
  }

  /** Waits until a font family can be drawn. Unknown families (system fonts) resolve at once. */
  async function ensureFont(family, w) {
    const warn = typeof w === 'function' ? w : w && w.warn;
    if (readyPromise) await readyPromise;
    const k = fontKey(family);
    const entry = fonts.get(k);
    if (!entry) return;
    if (entry.loaded) return;
    if (!entry.promise) entry.promise = loadFace(entry);
    const ok = await entry.promise;
    if (!ok) report(warn, 'font:' + k, `Font could not be loaded: ${entry.family}`);
  }

  function hasFont(family) {
    return fonts.has(fontKey(family));
  }

  /** Adds (or replaces before first use) a font: a URL/path, or a FontFace object. */
  function addFont(family, src) {
    if (typeof FontFace !== 'undefined' && family instanceof FontFace) {
      const face = family;
      const k = fontKey(face.family);
      const set = fontSet();
      const entry = { family: face.family, urls: [], descriptors: {}, face, loaded: false };
      entry.promise = face
        .load()
        .then(() => {
          if (set) set.add(face);
          entry.loaded = true;
          return true;
        })
        .catch(() => {
          report(null, 'font:' + k, `Font could not be loaded: ${face.family}`);
          return false;
        });
      fonts.set(k, entry);
      return entry.promise;
    }
    const k = fontKey(family);
    if (!k || !src) return Promise.resolve(false);
    const prev = fonts.get(k);
    if (prev && prev.face) {
      const set = fontSet();
      try {
        if (set) set.delete(prev.face);
      } catch {}
    }
    fonts.delete(k);
    const entry = registerFace(family, [src], {});
    entry.promise = loadFace(entry);
    return entry.promise;
  }

  /** Parses the font CSS (fetching it once if not given) and registers extra fonts. Never rejects. */
  function ready() {
    if (readyPromise) return readyPromise;
    readyPromise = (async () => {
      let css = opts.fontCss;
      if (typeof css !== 'string') {
        try {
          const res = await doFetch(url(fontCssPath));
          if (!res.ok) throw new Error('HTTP ' + res.status);
          css = await res.text();
        } catch (e) {
          defaultWarn(`Font list (${fontCssPath}) could not be loaded: ${e && e.message ? e.message : e}`);
          css = '';
        }
      }
      for (const f of parseFontFaces(css)) registerFace(f.family, f.urls, f.descriptors);
      for (const f of opts.extraFonts || []) {
        if (!f) continue;
        if (typeof FontFace !== 'undefined' && f instanceof FontFace) addFont(f);
        else if (f.family && f.url) registerFace(f.family, [f.url], f.descriptors || {});
      }
    })();
    return readyPromise;
  }

  /** Drops cached images (all, or one path) and tells the frame cache. */
  function invalidate(path) {
    if (path === undefined || path === null) {
      images.clear();
      failedOnce.clear();
    } else {
      const key = url(path);
      const norm = normalizePath(path, normOpts);
      for (const [k, e] of images) if (k === key || e.path === norm) images.delete(k);
      failedOnce.delete('img:' + key);
    }
    for (const fn of invalidateListeners) {
      try {
        fn(path === undefined || path === null ? undefined : normalizePath(path, normOpts));
      } catch {}
    }
  }

  function onInvalidate(fn) {
    invalidateListeners.add(fn);
    return () => invalidateListeners.delete(fn);
  }

  // ---------------------------------------------------------------- scratch canvas pool
  const pool = new Map(); // 'WxH' -> canvas[]
  let poolTimer = null;
  function acquireCanvas(w, h) {
    const key = `${w}x${h}`;
    const list = pool.get(key);
    const c = list && list.pop();
    if (c) {
      // clear it and reset its drawing state: ctx.reset() does what setting the width does,
      // without freeing and allocating the card-sized pixel memory again
      let done = false;
      try {
        const ctx = c.getContext('2d');
        if (ctx && typeof ctx.reset === 'function') {
          ctx.reset();
          done = true;
        }
      } catch {}
      if (!done) c.width = w;
      return c;
    }
    return makeCanvas(w, h);
  }
  function releaseCanvas(c) {
    if (!c || !c.width || !c.height) return;
    const key = `${c.width}x${c.height}`;
    let list = pool.get(key);
    if (!list) pool.set(key, (list = []));
    if (list.length < POOL_PER_SIZE && !list.includes(c)) list.push(c);
    if (poolTimer) clearTimeout(poolTimer);
    poolTimer = setTimeout(() => {
      poolTimer = null;
      for (const l of pool.values()) for (const cv of l) shrink(cv);
      pool.clear();
    }, POOL_IDLE_MS);
    if (poolTimer && typeof poolTimer.unref === 'function') poolTimer.unref();
  }

  return {
    ready,
    url,
    normalize: (p) => normalizePath(p, normOpts),
    image,
    peekImage,
    text,
    ensureFont,
    hasFont,
    addFont,
    invalidate,
    onInvalidate,
    makeCanvas,
    acquireCanvas,
    releaseCanvas,
    warn: defaultWarn,
  };
}

function shrink(c) {
  try {
    c.width = 0;
    c.height = 0;
  } catch {}
}

function shortName(p) {
  const s = String(p || '');
  if (s.startsWith('data:')) return s.slice(0, 30) + '…';
  return s.length > 160 ? s.slice(0, 157) + '…' : s;
}

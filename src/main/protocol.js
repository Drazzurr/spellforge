'use strict';
/**
 * Serves the local Card Conjurer copy over a private `cc://app/` scheme.
 *
 * Why a custom scheme rather than file:// or a localhost server: Card Conjurer
 * uses root-relative paths ("/img/frames/...") and fetch(), which break on
 * file://, and a localhost port can collide with other apps. The scheme is
 * registered as standard + secure, so localStorage, fetch and canvas exports
 * behave exactly as on a website.
 *
 * Spellforge's own scripts live under /__spellforge/ and are injected into
 * Card Conjurer's pages without modifying any of its files.
 */
const fs = require('node:fs');
const path = require('node:path');
const { protocol, net } = require('electron');
const { pathToFileURL } = require('node:url');
const { injectIntoHtml, wrapFragment, isCreatorPath, fontFaceCss } = require('./protocol-html');
const extras = require('../assets/extras');

const SCHEME = 'cc';
const ORIGIN = `${SCHEME}://app`;

function registerPrivileges() {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  ]);
}

/** Extra files served under /__spellforge/: our injected scripts and offline copies of CDN libraries. */
function ownFiles(appRoot) {
  return {
    'bridge-early.js': path.join(appRoot, 'src', 'inject', 'bridge-early.js'),
    'bridge.js': path.join(appRoot, 'src', 'inject', 'bridge.js'),
    'bridge.css': path.join(appRoot, 'src', 'inject', 'bridge.css'),
    'presets.json': path.join(appRoot, 'src', 'presets', 'presets.json'),
    'ui.css': path.join(appRoot, 'src', 'ui', 'ui.css'),
    'ui.js': path.join(appRoot, 'src', 'ui', 'ui.js'),
    'myframes.js': path.join(appRoot, 'src', 'ui', 'myframes.js'),
    'faces.js': path.join(appRoot, 'src', 'ui', 'faces.js'),
    'tts.js': path.join(appRoot, 'src', 'ui', 'tts.js'),
    'sets.js': path.join(appRoot, 'src', 'ui', 'sets.js'),
    'reminders.js': path.join(appRoot, 'src', 'ui', 'reminders.js'),
    'engrave.js': path.join(appRoot, 'src', 'ui', 'engrave.js'),
    'fonts.js': path.join(appRoot, 'src', 'ui', 'fonts.js'),
    'decks.js': path.join(appRoot, 'src', 'ui', 'decks.js'),
    'deck-stats.js': path.join(appRoot, 'src', 'ui', 'deck-stats.js'),
    'theme.css': path.join(appRoot, 'src', 'ui', 'theme.css'),
    'studio-core.js': path.join(appRoot, 'src', 'ui', 'studio-core.js'),
    'studio-store.js': path.join(appRoot, 'src', 'ui', 'studio-store.js'),
    'dash.js': path.join(appRoot, 'src', 'ui', 'dash.js'),
    'dash-screens.js': path.join(appRoot, 'src', 'ui', 'dash-screens.js'),
    'deck-screens.js': path.join(appRoot, 'src', 'ui', 'deck-screens.js'),
    'dash.css': path.join(appRoot, 'src', 'ui', 'dash.css'),
    'home-desktop.js': path.join(appRoot, 'src', 'ui', 'home-desktop.js'),
    'help.js': path.join(appRoot, 'src', 'ui', 'help.js'),
    'sync-core.js': path.join(appRoot, 'src', 'ui', 'sync-core.js'),
    'sync.js': path.join(appRoot, 'src', 'ui', 'sync.js'),
    'sfm-codec.js': path.join(appRoot, 'src', 'ui', 'sfm-codec.js'),
    'sfm-guard.js': path.join(appRoot, 'src', 'ui', 'sfm-guard.js'),
    'sfm-legacy-web.js': path.join(appRoot, 'src', 'ui', 'sfm-legacy-web.js'),
    'sfm-zip.js': path.join(appRoot, 'src', 'ui', 'sfm-zip.js'),
    'sfm-backup.js': path.join(appRoot, 'src', 'ui', 'sfm-backup.js'),
    'backup-zip.js': path.join(appRoot, 'src', 'ui', 'backup-zip.js'),
    'fonts/manrope.woff2': path.join(appRoot, 'src', 'ui', 'fonts', 'manrope.woff2'),
    'vendor/jszip.min.js': require.resolve('jszip/dist/jszip.min.js'),
  };
}

/**
 * Installs the handler. getCcDir() is read on every request so the user can
 * switch Card Conjurer folders without restarting.
 */
function handle(getCcDir, appRoot, getExtrasDir) {
  const own = ownFiles(appRoot);
  protocol.handle(SCHEME, async (request) => {
    const url = new URL(request.url);
    let rel = decodeURIComponent(url.pathname);

    if (rel.startsWith('/sfx/')) return extraFile(rel.slice(1), getExtrasDir && getExtrasDir());

    if (rel === '/__spellforge/cc-fonts.css') {
      const root = getCcDir();
      return new Response(root ? ccFontsCss(root) : '', { headers: { 'content-type': 'text/css; charset=utf-8' } });
    }
    if (rel.startsWith('/__spellforge/')) {
      const file = own[rel.slice('/__spellforge/'.length)];
      if (!file) return new Response('Not found', { status: 404 });
      return net.fetch(pathToFileURL(file).toString());
    }

    const root = getCcDir();
    if (!root) return new Response('Card Conjurer is not set up yet', { status: 503 });
    let file = path.join(root, rel);
    if (!path.resolve(file).startsWith(path.resolve(root))) return new Response('Forbidden', { status: 403 });
    try {
      if (fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    } catch {
      return new Response('Not found', { status: 404 });
    }

    if (file.endsWith('.html')) {
      // Spellforge is the card creator only: other pages of the site go to the creator.
      if (!isCreatorPath(rel) && !request.headers.get('hx-request')) return Response.redirect(`${ORIGIN}/creator/${url.search}`, 302);
      let html;
      try {
        html = fs.readFileSync(file, 'utf8');
      } catch {
        return new Response('Not found', { status: 404 });
      }
      // htmx fragment requests (Card Conjurer's in-page navigation) are passed through untouched.
      if (request.headers.get('hx-request')) return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
      // Card Conjurer's pages (creator/, print/...) are fragments; its web server wraps them in
      // globalHTML/header.html + footer.html. Do the same, so each tool opens as a full page.
      if (!/<html[\s>]/i.test(html)) html = wrapFragment(html);
      html = injectIntoHtml(html);
      return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    return net.fetch(pathToFileURL(file).toString());
  });
}

// ------------------------------------------------------------------ extra assets (src/assets/extras.js)
const EXTRA_MIME = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', json: 'application/json' };
const extraInflight = new Map();

/** Sniffs the real picture type (the card back may come from the JPEG fallback). */
function sniffType(buf, rel) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  return EXTRA_MIME[rel.split('.').pop().toLowerCase()] || 'application/octet-stream';
}

/** True if the bytes are the kind of file asked for (not an HTML error page from a mirror). */
function looksRight(buf, rel) {
  if (/\.svg$/i.test(rel)) return /<svg[\s>]/i.test(buf.subarray(0, 4096).toString('utf8'));
  return (buf[0] === 0x89 && buf[1] === 0x50) || (buf[0] === 0xff && buf[1] === 0xd8);
}

/**
 * Serves sfx/<source>/<path>: from <userData>/extras if downloaded before, else from the
 * first upstream mirror that answers, saved for next time (and for offline use).
 */
async function extraFile(rel, dir, fetchImpl = (u) => net.fetch(u)) {
  if (rel === 'sfx/catalog.json') return new Response(JSON.stringify(extras.catalog()), { headers: { 'content-type': 'application/json' } });
  const urls = extras.urlsFor(rel);
  if (!urls.length) return new Response('Not found', { status: 404 });
  const file = dir ? path.join(dir, ...rel.slice(4).split('/')) : null;
  if (file && !path.resolve(file).startsWith(path.resolve(dir))) return new Response('Forbidden', { status: 403 });
  const send = (buf) => new Response(buf, { headers: { 'content-type': sniffType(buf, rel), 'access-control-allow-origin': '*' } });
  if (file) {
    try {
      return send(fs.readFileSync(file));
    } catch {}
  }
  if (!extraInflight.has(rel)) {
    extraInflight.set(
      rel,
      (async () => {
        let last = 'no mirror answered';
        for (const u of urls) {
          try {
            const res = await fetchImpl(u);
            if (!res.ok) {
              last = `HTTP ${res.status}`;
              if (res.status === 404 && u === urls[urls.length - 1]) return null;
              continue;
            }
            const buf = Buffer.from(await res.arrayBuffer());
            if (!looksRight(buf, rel)) {
              last = 'unexpected content';
              continue;
            }
            if (file) {
              try {
                fs.mkdirSync(path.dirname(file), { recursive: true });
                fs.writeFileSync(file, buf);
              } catch {}
            }
            return buf;
          } catch (err) {
            last = err.message;
          }
        }
        throw new Error(last);
      })().finally(() => extraInflight.delete(rel)),
    );
  }
  try {
    const buf = await extraInflight.get(rel);
    return buf ? send(buf) : new Response('Not found', { status: 404 });
  } catch (err) {
    return new Response(`Offline and not downloaded yet: ${rel} (${err.message})`, { status: 504 });
  }
}

let fontsCache = null;
function ccFontsCss(root) {
  if (fontsCache?.root === root) return fontsCache.css;
  let css = '';
  try {
    const name = fs.readdirSync(path.join(root, 'css')).filter((f) => /^style-\d+\.css$/.test(f)).sort((a, b) => parseInt(a.slice(6)) - parseInt(b.slice(6))).pop();
    if (name) css = fontFaceCss(fs.readFileSync(path.join(root, 'css', name), 'utf8'));
  } catch {}
  fontsCache = { root, css };
  return css;
}

/** Card Conjurer loads a few libraries from CDNs; point them at bundled copies so it works offline. */
const OFFLINE_REDIRECTS = [
  { match: /^https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/jszip\/[^/]+\/jszip(\.min)?\.js$/, to: `${ORIGIN}/__spellforge/vendor/jszip.min.js` },
];

function installOfflineRedirects(session) {
  session.webRequest.onBeforeRequest({ urls: ['https://*/*'] }, (details, cb) => {
    const hit = OFFLINE_REDIRECTS.find((r) => r.match.test(details.url));
    if (hit) return cb({ redirectURL: hit.to });
    // Set-code watermarks: Card Conjurer asks an unpinned CDN every time; use the cached copy.
    const kr = extras.KEYRUNE_CDN.exec(details.url);
    cb(kr ? { redirectURL: `${ORIGIN}/sfx/keyrune/${kr[1]}` } : {});
  });
}

module.exports = { SCHEME, ORIGIN, registerPrivileges, handle, injectIntoHtml, wrapFragment, installOfflineRedirects, extraFile };

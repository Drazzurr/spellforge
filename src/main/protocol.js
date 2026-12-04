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
    'vendor/jszip.min.js': require.resolve('jszip/dist/jszip.min.js'),
  };
}

/**
 * Installs the handler. getCcDir() is read on every request so the user can
 * switch Card Conjurer folders without restarting.
 */
function handle(getCcDir, appRoot) {
  const own = ownFiles(appRoot);
  protocol.handle(SCHEME, async (request) => {
    const url = new URL(request.url);
    let rel = decodeURIComponent(url.pathname);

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
    cb(hit ? { redirectURL: hit.to } : {});
  });
}

module.exports = { SCHEME, ORIGIN, registerPrivileges, handle, injectIntoHtml, wrapFragment, installOfflineRedirects };

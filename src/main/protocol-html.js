'use strict';
/** Pure HTML helpers for the cc:// protocol (no Electron imports, so they are unit-testable). */
const fs = require('node:fs');
const path = require('node:path');

const INJECT_HEAD = `<script src="/__spellforge/bridge-early.js"></script>`;
const INJECT_BODY = `<link rel="stylesheet" href="/__spellforge/bridge.css"><script defer src="/__spellforge/bridge.js"></script>`;

const SHELL_DIR = path.join(__dirname, '..', 'ui');

/**
 * Card Conjurer's creator page is an htmx fragment its web server wraps in the site's
 * header/footer (navigation, menu, other tools). Spellforge wraps it in its own minimal
 * shell instead, so only the card creator itself is ever shown.
 */
function wrapFragment(fragment, shellDir = SHELL_DIR) {
  const head = fs.readFileSync(path.join(shellDir, 'shell-head.html'), 'utf8');
  const tail = fs.readFileSync(path.join(shellDir, 'shell-tail.html'), 'utf8');
  return head + fragment + tail;
}

/** Only the card creator is part of Spellforge; every other page of the site leads there. */
function isCreatorPath(rel) {
  return /^\/?creator(\/|\/index\.html)?$/i.test(rel);
}

/** The @font-face rules from Card Conjurer's site stylesheet (the card fonts), with absolute URLs. */
function fontFaceCss(css) {
  const blocks = css.match(/@font-face\s*{[^}]*}/g) || [];
  return blocks.map((b) => b.replace(/url\((['"]?)\.\.\/fonts\//g, 'url($1/fonts/')).join('\n');
}

function injectIntoHtml(html) {
  const headAt = html.search(/<head[^>]*>/i);
  if (headAt >= 0) {
    const end = html.indexOf('>', headAt) + 1;
    html = html.slice(0, end) + INJECT_HEAD + html.slice(end);
  } else {
    html = INJECT_HEAD + html;
  }
  const bodyEnd = html.lastIndexOf('</body>');
  return bodyEnd >= 0 ? html.slice(0, bodyEnd) + INJECT_BODY + html.slice(bodyEnd) : html + INJECT_BODY;
}

module.exports = { injectIntoHtml, wrapFragment, isCreatorPath, fontFaceCss, SHELL_DIR, INJECT_HEAD, INJECT_BODY };

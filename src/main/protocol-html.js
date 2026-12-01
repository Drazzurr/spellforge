'use strict';
/** Pure HTML helpers for the cc:// protocol (no Electron imports, so they are unit-testable). */
const fs = require('node:fs');
const path = require('node:path');

const INJECT_HEAD = `<script src="/__spellforge/bridge-early.js"></script>`;
const INJECT_BODY = `<link rel="stylesheet" href="/__spellforge/bridge.css"><script defer src="/__spellforge/bridge.js"></script>`;

function wrapFragment(root, fragment) {
  const read = (f) => {
    try {
      return fs.readFileSync(path.join(root, 'globalHTML', f), 'utf8');
    } catch {
      return '';
    }
  };
  const header = read('header.html') || '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>';
  const footer = read('footer.html') || '</body></html>';
  return header + fragment + footer;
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

module.exports = { injectIntoHtml, wrapFragment, INJECT_HEAD, INJECT_BODY };

'use strict';
/** Serves the phone web build (web/dist) the way GitHub Pages does, under /spellforge/. */
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const BASE = '/spellforge/';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };

function serve(dist) {
  const server = http.createServer((q, s) => {
    const u = decodeURIComponent(q.url.split('?')[0]);
    if (!u.startsWith(BASE) || u.includes('..')) return s.writeHead(404).end();
    let f = path.join(dist, u.slice(BASE.length));
    if (u.endsWith('/')) f = path.join(f, 'index.html');
    fs.readFile(f, (e, d) => (e ? s.writeHead(404).end() : s.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }).end(d)));
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, origin: `http://127.0.0.1:${server.address().port}`, base: BASE })));
}

module.exports = { serve, BASE };

'use strict';
/**
 * Development server for the engine.
 *   /            -> a Card Conjurer folder (assets, and the old engine for reference renders)
 *   /__sf/       -> this repository
 *   /__ref/      -> Card Conjurer's creator page in a minimal wrapper (old engine, reference only)
 * Usage: node engine/dev/server.js --cc-dir <folder> [--port 8765]
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.gif': 'image/gif', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2' };
const REPO = path.resolve(__dirname, '..', '..');

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : def;
}

function sendFile(res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'content-length': st.size, 'access-control-allow-origin': '*', 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
}

function refPage(ccDir) {
  const fragment = fs.readFileSync(path.join(ccDir, 'creator', 'index.html'), 'utf8');
  const style = fs.readdirSync(path.join(ccDir, 'css')).filter((f) => /^style-\d+\.css$/.test(f)).sort((a, b) => parseInt(a.slice(6)) - parseInt(b.slice(6))).pop();
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/css/reset.css"><link rel="stylesheet" href="/css/${style}"><script defer src="/js/main-1.js"></script></head><body><div class="notification-container"></div>${fragment}</body></html>`;
}

function createServer(ccDir) {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let rel = decodeURIComponent(url.pathname);
    if (rel.includes('\0')) return res.end();
    if (rel === '/__ref/' || rel === '/__ref/creator/') {
      res.writeHead(200, { 'content-type': TYPES['.html'] });
      return res.end(refPage(ccDir));
    }
    const base = rel.startsWith('/__sf/') ? REPO : ccDir;
    if (rel.startsWith('/__sf/')) rel = rel.slice('/__sf'.length);
    const file = path.resolve(base, '.' + rel);
    if (!file.startsWith(path.resolve(base))) return res.end();
    sendFile(res, file);
  });
}

if (require.main === module) {
  const ccDir = path.resolve(arg('--cc-dir', process.env.CC_DIR || ''));
  const port = Number(arg('--port', 8765));
  createServer(ccDir).listen(port, () => console.log(`engine dev server on http://localhost:${port}  (cc: ${ccDir})`));
}

module.exports = { createServer };

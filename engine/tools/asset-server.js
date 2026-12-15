'use strict';
/**
 * Local HTTP server for rendering with the engine outside the app (render-jobs.js).
 *
 *   /__sf/engine/...  -> this repository's engine/ folder (nothing else of the repository is served)
 *   anything else     -> a Card Conjurer file at a pinned commit (/img/..., /fonts/..., /css/..., /js/frames/...)
 *
 * Card Conjurer files come from a local folder (ccDir) when one is given, otherwise they are fetched
 * on demand from raw.githubusercontent.com (jsDelivr as a fallback) at the pinned commit and kept in a
 * cache folder (cacheDir), so a CI run downloads only the few hundred files the cards use instead of
 * the whole 8 GB repository. Nothing is ever written inside the repository.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};
const REPO = path.resolve(__dirname, '..', '..');
const ENGINE_DIR = path.join(REPO, 'engine');
const CC_OWNER_REPO = 'joshbirnholz/cardconjurer';

function typeOf(file) {
  return TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

/** '/img/a b.png' -> 'img/a%20b.png' (each segment encoded, slashes kept). */
function encodePath(rel) {
  return rel
    .replace(/^\/+/, '')
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');
}

/**
 * @param {object} o
 * @param {string} o.ccRef               Card Conjurer commit
 * @param {string} [o.ccDir]             local Card Conjurer folder (used instead of downloading)
 * @param {string} [o.cacheDir]          where downloaded files are kept
 * @param {(msg:string)=>void} [o.log]
 * @param {typeof fetch} [o.fetchImpl]
 */
function createAssetServer(o) {
  const ccRef = o.ccRef;
  const ccDir = o.ccDir ? path.resolve(o.ccDir) : null;
  const cacheDir = o.cacheDir ? path.resolve(o.cacheDir) : null;
  const log = o.log || (() => {});
  const fetchImpl = o.fetchImpl || globalThis.fetch;
  if (!ccDir && !cacheDir) throw new Error('createAssetServer: ccDir or cacheDir is required');
  if (!ccDir && !/^[0-9a-f]{7,40}$/i.test(String(ccRef || ''))) throw new Error(`createAssetServer: bad ccRef "${ccRef}"`);
  const stats = { served: 0, downloaded: 0, downloadedBytes: 0, cached: 0, missing: new Set(), failed: new Map() };
  const inflight = new Map(); // rel -> Promise<string|null> (file path, or null when it doesn't exist upstream)
  const MISSING = '.missing';

  async function download(rel) {
    const target = path.join(cacheDir, rel);
    if (!target.startsWith(cacheDir + path.sep)) return null;
    if (fs.existsSync(target)) {
      stats.cached++;
      return target;
    }
    if (fs.existsSync(target + MISSING)) return null;
    const enc = encodePath(rel);
    const urls = [`https://raw.githubusercontent.com/${CC_OWNER_REPO}/${ccRef}/${enc}`, `https://cdn.jsdelivr.net/gh/${CC_OWNER_REPO}@${ccRef}/${enc}`];
    let lastErr = null;
    let notFound = 0;
    for (const url of urls) {
      if (notFound) break;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await fetchImpl(url);
          if (res.status === 404) {
            notFound++;
            break;
          }
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const buf = Buffer.from(await res.arrayBuffer());
          fs.mkdirSync(path.dirname(target), { recursive: true });
          const tmp = `${target}.${process.pid}.${Date.now()}.part`;
          fs.writeFileSync(tmp, buf);
          fs.renameSync(tmp, target);
          stats.downloaded++;
          stats.downloadedBytes += buf.length;
          return target;
        } catch (e) {
          lastErr = new Error(`${url.split('/')[2]}: ${e && e.message ? e.message : e}`);
          await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
        }
      }
    }
    // raw.githubusercontent.com answers 404 for a file that isn't in the commit: that is final.
    if (notFound > 0) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target + MISSING, '');
      return null;
    }
    throw lastErr || new Error('download failed');
  }

  function ccFile(rel) {
    if (ccDir) {
      const f = path.resolve(ccDir, '.' + rel);
      if (!f.startsWith(ccDir + path.sep)) return Promise.resolve(null);
      return Promise.resolve(fs.existsSync(f) && fs.statSync(f).isFile() ? f : null);
    }
    if (!inflight.has(rel)) {
      const p = download(rel.replace(/^\/+/, ''));
      inflight.set(rel, p);
      p.catch(() => inflight.delete(rel)); // a failed download may be retried by a later request
    }
    return inflight.get(rel);
  }

  function send(res, file) {
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain' });
        return res.end('Not found');
      }
      stats.served++;
      res.writeHead(200, { 'content-type': typeOf(file), 'content-length': st.size, 'access-control-allow-origin': '*', 'cache-control': 'no-cache' });
      fs.createReadStream(file).pipe(res);
    });
  }

  const server = http.createServer((req, res) => {
    let rel;
    try {
      rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    } catch {
      res.writeHead(400);
      return res.end();
    }
    if (rel.includes('\0') || rel.split('/').includes('..')) {
      res.writeHead(400);
      return res.end();
    }
    if (rel.startsWith('/__sf/engine/')) {
      const file = path.resolve(ENGINE_DIR, '.' + rel.slice('/__sf/engine'.length));
      if (!file.startsWith(ENGINE_DIR + path.sep)) {
        res.writeHead(404);
        return res.end();
      }
      return send(res, file);
    }
    if (rel.startsWith('/__sf/')) {
      res.writeHead(404);
      return res.end();
    }
    if (rel === '/favicon.ico') {
      res.writeHead(204);
      return res.end();
    }
    ccFile(rel).then(
      (file) => {
        if (file) return send(res, file);
        stats.missing.add(rel);
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('Not found');
      },
      (e) => {
        stats.failed.set(rel, String(e && e.message ? e.message : e));
        log(`asset download failed: ${rel}: ${e && e.message ? e.message : e}`);
        res.writeHead(502, { 'content-type': 'text/plain' });
        res.end('Download failed');
      },
    );
  });

  return {
    server,
    stats,
    listen(port = 0) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
      });
    },
    close() {
      return new Promise((r) => server.close(() => r()));
    },
  };
}

module.exports = { createAssetServer, encodePath, typeOf };

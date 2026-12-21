/*
 * One local origin with both apps, the way they sit on drazzurr.github.io:
 *   /spellforge-phone/   the live web app (a checkout of Drazzurr/spellforge-phone)
 *   <base>               the test version's build (web-next/dist), e.g. /spellforge-phone/next/
 *   /ci-blank.html       a neutral page outside both apps' folders (storage checks run there)
 * setNext(dir) swaps the test version's files, to check that an update reaches a returning visitor.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.ico': 'image/x-icon',
};

export function startServer({ liveDir, nextDir, base, port = 0 }) {
  const mounts = () => [
    // The longer folder first: the test version may live inside the live app's folder.
    [base, nextDir],
    ['/spellforge-phone/', liveDir],
  ].sort((a, b) => b[0].length - a[0].length);
  const server = http.createServer((req, res) => {
    let url;
    try {
      url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    } catch {
      return void res.writeHead(400).end('bad request');
    }
    if (url === '/ci-blank.html') return void res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-store' }).end('<!doctype html><title>blank</title><p>blank');
    const m = mounts().find(([prefix]) => url.startsWith(prefix) || `${url}/` === prefix);
    if (!m) return void res.writeHead(404).end('not found');
    if (`${url}/` === m[0]) return void res.writeHead(301, { location: m[0] }).end();
    const dir = path.resolve(m[1]);
    let file = path.resolve(dir, `.${url.slice(m[0].length - 1)}`);
    if (file !== dir && !file.startsWith(dir + path.sep)) return void res.writeHead(403).end('forbidden');
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) return void res.writeHead(404).end('not found');
    res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) =>
    server.listen(port, '127.0.0.1', () =>
      resolve({
        origin: `http://127.0.0.1:${server.address().port}`,
        setNext: (dir) => void (nextDir = dir),
        close: () => new Promise((r) => server.close(r)),
      }),
    ),
  );
}

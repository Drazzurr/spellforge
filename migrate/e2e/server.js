'use strict';
/*
 * Serves the live web app and the migration side by side on ONE origin, the way the test
 * version would sit next to the live app on drazzurr.github.io:
 *   /live/  the deployed web app (a checkout of Drazzurr/spellforge-phone, LIVE_DIR)
 *   /test/  the migration's status page and scripts (built from migrate/)
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT || 4173);
const LIVE_DIR = path.resolve(process.env.LIVE_DIR || path.join(__dirname, '..', '..', '..', 'spellforge-phone'));
const TEST_DIR = path.join(__dirname, '.build');
require('child_process').execFileSync(process.execPath, [path.join(__dirname, '..', 'build.js'), TEST_DIR], { stdio: 'inherit' });

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml' };

http
  .createServer((req, res) => {
    const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const [, mount, ...rest] = url.split('/');
    const base = mount === 'live' ? LIVE_DIR : mount === 'test' ? TEST_DIR : null;
    const file = base && path.join(base, rest.join('/') || 'index.html');
    if (!file || !file.startsWith(base + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  })
  .listen(PORT, () => console.log(`live app ${LIVE_DIR} and migration on http://localhost:${PORT}`));

'use strict';
/**
 * Speed check of the phone web build with a realistic library: fills the app's storage with
 * N cards that each carry uploaded art, then times opening Home, refreshing it, opening a
 * card in the editor and going back. Run it before and after a speed change.
 *
 *   node web/build.js && node web/scripts/bench.js [--cards 60] [--art-kb 2500] [--runs 3]
 * Needs Playwright with Chromium, and network access to GitHub (to fetch Card Conjurer).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { chromium, devices } = require('playwright');

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? Number(args[args.indexOf(n) + 1]) : d);
const N = opt('--cards', 60);
const SHOW = args.includes('--show');
const ART_KB = opt('--art-kb', 2500);
const RUNS = opt('--runs', 3);
const dist = path.join(__dirname, '..', 'dist');
const BASE = '/spellforge/';
const presets = JSON.parse(fs.readFileSync(path.join(dist, '__spellforge', 'presets.json'), 'utf8')).presets;

function serve() {
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };
  const server = http.createServer((q, s) => {
    const u = decodeURIComponent(q.url.split('?')[0]);
    if (!u.startsWith(BASE)) return s.writeHead(404).end();
    let f = path.join(dist, u.slice(BASE.length));
    if (u.endsWith('/')) f = path.join(f, 'index.html');
    fs.readFile(f, (e, d) => (e ? s.writeHead(404).end() : s.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }).end(d)));
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

(async () => {
  const server = await serve();
  const origin = `http://127.0.0.1:${server.address().port}`;
  const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1' } : undefined;
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-bench-')), { proxy, ignoreHTTPSErrors: true, ...devices['Pixel 7'] });
  const page = ctx.pages()[0] || (await ctx.newPage());
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const goto = async (url) => {
    for (let i = 0; ; i++) {
      try {
        return await page.goto(url);
      } catch (e) {
        if (i === 3) throw e;
        await page.waitForTimeout(2000);
      }
    }
  };
  await goto(origin + BASE);
  await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 60000 });
  await page.waitForTimeout(1500);

  // Warm Card Conjurer's files once, so the timings are about Spellforge and not the download.
  await goto(`${origin}${BASE}creator/?preset=creature&automation=1`);
  await page.waitForFunction(() => window.__spellforgeReady === true, null, { timeout: 180000 });
  await page.evaluate(() => window.spellforge.whenIdle());

  // Fill the library: N copies of real presets, each with one big art picture and a thumbnail.
  await goto(origin + BASE);
  await page.waitForSelector('.sf-d-tab', { timeout: 60000 });
  const cards = Array.from({ length: N }, (_, i) => {
    const p = presets[i % presets.length];
    const key = `Bench Card ${String(i + 1).padStart(3, '0')}`;
    return { key, card: { ...p.card, sfKey: key, text: { ...p.card.text, title: { ...(p.card.text?.title || {}), text: key } } } };
  });
  await page.evaluate(
    async ({ cards, artKb }) => {
      const c = document.createElement('canvas');
      c.width = 1024;
      c.height = 1536;
      const g = c.getContext('2d');
      for (let y = 0; y < c.height; y += 8) for (let x = 0; x < c.width; x += 8) (g.fillStyle = `hsl(${(x * y) % 360} 60% ${30 + ((x + y) % 40)}%)`), g.fillRect(x, y, 8, 8);
      let art = c.toDataURL('image/jpeg', 0.98);
      while (art.length < artKb * 1024) art += art.slice(23, 23 + Math.min(artKb * 1024 - art.length, art.length - 23)); // same size as a real upload
      const t = document.createElement('canvas');
      t.width = 300;
      t.height = 419;
      t.getContext('2d').drawImage(c, 0, 0, 300, 419);
      const thumb = t.toDataURL('image/jpeg', 0.8);
      const db = await new Promise((r) => {
        const q = indexedDB.open('spellforge', 1);
        q.onsuccess = () => r(q.result);
      });
      const now = Date.now();
      for (const [i, x] of cards.entries()) {
        const tx = db.transaction(['cards', 'state', 'history'], 'readwrite');
        const json = JSON.stringify({ ...x.card, artSource: art });
        tx.objectStore('cards').put({ key: x.key, json, savedAt: now - i * 6e4, createdAt: now - i * 6e4 });
        tx.objectStore('state').put({ key: `thumb:${x.key}`, dataUrl: thumb });
        for (let v = 0; v < 3; v++) tx.objectStore('history').add({ key: x.key, json, savedAt: now - v });
        await new Promise((r) => (tx.oncomplete = r));
      }
    },
    { cards, artKb: ART_KB },
  );
  const usage = await page.evaluate(async () => (await navigator.storage.estimate()).usage);
  console.log(`library: ${N} cards, ${ART_KB} KB art each, storage ${(usage / 1048576).toFixed(0)} MB`);

  const t = { home: [], refresh: [], open: [], back: [], save: [] };
  for (let run = 0; run < RUNS; run++) {
    let s = Date.now();
    await goto(origin + BASE);
    await page.waitForFunction(() => document.querySelectorAll('.sf-d-thumb').length >= 2, null, { timeout: 120000 }).catch(async (e) => {
      await page.screenshot({ path: '/tmp/bench-home.png' });
      console.log('home stuck:', await page.evaluate(() => [document.querySelectorAll('.sf-d-thumb').length, document.body.innerText.slice(0, 300)]));
      throw e;
    });
    t.home.push(Date.now() - s);

    t.refresh.push(
      await page.evaluate(async () => {
        const s = performance.now();
        document.dispatchEvent(new Event('visibilitychange'));
        await window.spellforgeDashReady?.();
        await new Promise((r) => setTimeout(r, 0));
        // list() is what a refresh waits on; time it directly as well
        return performance.now() - s;
      }),
    );

    s = Date.now();
    await goto(`${origin}${BASE}creator/?open=${encodeURIComponent(cards[run].key)}`);
    await page.waitForFunction(() => window.__spellforgeReady === true, null, { timeout: 180000 });
    await page.evaluate(() => window.spellforge.whenIdle());
    t.open.push(Date.now() - s);

    t.save.push(
      await page.evaluate(async () => {
        window.card.text.rules.text += ' ';
        const s = performance.now();
        await window.spellforge.saveToLibrary({ quiet: true });
        return performance.now() - s;
      }),
    );

    s = Date.now();
    await goto(origin + BASE);
    await page.waitForFunction(() => document.querySelectorAll('.sf-d-thumb').length >= 2, null, { timeout: 60000 });
    t.back.push(Date.now() - s);
  }
  const listMs = await page.evaluate(async () => {
    const s = performance.now();
    await new Promise((r) => {
      const q = indexedDB.open('spellforge', 1);
      q.onsuccess = () => {
        const g = q.result.transaction('cards').objectStore('cards').getAll();
        g.onsuccess = r;
      };
    });
    return performance.now() - s;
  });
  for (const [k, v] of Object.entries(t)) console.log(`${k.padEnd(8)} median ${Math.round(median(v))} ms  (${v.map(Math.round).join(', ')})`);
  console.log(`read all cards (getAll) ${Math.round(listMs)} ms`);
  if (errors.length) console.log('errors:', errors.slice(0, 5));
  await ctx.close();
  server.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

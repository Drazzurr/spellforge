'use strict';
/**
 * Smoke test of the phone web build: every home screen opens without errors, and every
 * built-in preset opens in the editor and draws a card. Prints timings so slow presets
 * and screens stand out.
 *
 *   node web/build.js && node web/scripts/smoke.js [--only id,id] [--shots dir] [--desktop]
 * Needs Playwright with Chromium, and network access to GitHub (to fetch Card Conjurer).
 * Exits non-zero on a failure.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { chromium, devices } = require('playwright');

const args = process.argv.slice(2);
const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);
const only = opt('--only')?.split(',');
const shots = opt('--shots');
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

let failures = 0;
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures++;
};

(async () => {
  if (!fs.existsSync(path.join(dist, 'sw.js'))) throw new Error('run node web/build.js first');
  const server = await serve();
  const origin = `http://127.0.0.1:${server.address().port}`;
  const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1' } : undefined;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-smoke-'));
  const device = args.includes('--desktop') ? { viewport: { width: 1400, height: 900 } } : devices['Pixel 7'];
  const ctx = await chromium.launchPersistentContext(dir, { proxy, ignoreHTTPSErrors: true, ...device });
  const page = ctx.pages()[0] || (await ctx.newPage());
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !/api\.scryfall|ERR_TUNNEL|net::ERR|Failed to load resource/.test(m.text()) && errors.push(`console: ${m.text()}`));
  page.on('dialog', (d) => (errors.push(`dialog: ${d.message()}`), d.dismiss()));
  const takeErrors = () => errors.splice(0);
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const goto = async (url) => {
    for (let i = 0; ; i++) {
      try {
        return await page.goto(url);
      } catch (e) {
        if (i === 3) throw e; // the service worker can reload the page once while it updates
        await page.waitForTimeout(2000);
      }
    }
  };

  await goto(origin + BASE);
  await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 60000 });
  await page.waitForTimeout(2000);
  takeErrors();

  // ---- home screens
  if (!only) {
    await goto(origin + BASE);
    await page.waitForSelector('.sf-d-tab', { timeout: 60000 });
    const tabs = await page.$$eval('.sf-d-tab', (b) => b.map((x) => x.dataset.tab));
    for (const tab of tabs) {
      const t = Date.now();
      await page.click(`.sf-d-tab[data-tab="${tab}"]`);
      await page.waitForTimeout(1200);
      const e = takeErrors();
      check(!e.length, `screen ${tab} (${Date.now() - t} ms)${e.length ? ': ' + e.join(' / ') : ''}`);
      if (shots) await page.screenshot({ path: path.join(shots, `screen-${tab}.png`) });
      if (tab === 'create') await page.goBack().catch(() => {});
    }
  }

  // ---- every preset
  const times = [];
  for (const p of presets) {
    if (only && !only.includes(p.id)) continue;
    const t = Date.now();
    try {
      await goto(`${origin}${BASE}creator/?preset=${encodeURIComponent(p.id)}`);
      await page.waitForFunction(() => window.__spellforgeReady === true, null, { timeout: 180000 });
      await page.evaluate(() => window.spellforge.whenIdle());
      const ms = Date.now() - t;
      const r = await page.evaluate(() => {
        const c = window.cardCanvas;
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let lit = 0;
        for (let i = 0; i < d.length; i += 4 * 97) if (d[i] + d[i + 1] + d[i + 2] > 60) lit++;
        return { lit: lit / (d.length / (4 * 97)), title: window.card.text?.title?.text, frames: window.card.frames.length };
      });
      const want = p.card.text?.title?.text;
      const e = takeErrors();
      const ok = !e.length && r.lit > 0.02 && r.frames > 0 && (!want || r.title === want);
      times.push([ms, p.id]);
      check(ok, `preset ${p.id} (${ms} ms, ${r.frames} frames, ${(r.lit * 100).toFixed(0)}% drawn)${r.title !== want ? ` title "${r.title}" != "${want}"` : ''}${e.length ? ': ' + e.join(' / ') : ''}`);
      if (shots) await page.screenshot({ path: path.join(shots, `preset-${p.id}.png`) });
      if (p.card.sfDFC?.other) {
        await page.evaluate(() => window.spellforgeFaces.showSide('back'));
        await page.evaluate(() => window.spellforge.whenIdle());
        const e2 = takeErrors();
        check(!e2.length, `preset ${p.id} back face${e2.length ? ': ' + e2.join(' / ') : ''}`);
      }
    } catch (err) {
      check(false, `preset ${p.id}: ${err.message.split('\n')[0]}`);
    }
  }
  times.sort((a, b) => b[0] - a[0]);
  if (times.length) console.log('slowest:', times.slice(0, 5).map(([ms, id]) => `${id} ${ms} ms`).join(', '));
  await ctx.close();
  server.close();
  console.log(failures ? `${failures} failure(s)` : 'all ok');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

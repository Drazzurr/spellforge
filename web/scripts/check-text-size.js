'use strict';
/**
 * Browser check for the text size field (bridge.js "text size that does something"):
 * every step of the size field changes the card, or says why it can't, on a short and a
 * long rules text and a long title, on a desktop and a phone screen.
 *
 *   node web/build.js && node web/scripts/check-text-size.js
 * Needs Playwright with Chromium, and network access to GitHub (to fetch Card Conjurer).
 * Exits non-zero on a failure.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { chromium, devices } = require('playwright');

const dist = path.join(__dirname, '..', 'dist');
const BASE = '/spellforge/';
const SHORT = 'Flying\nWhen this creature enters, draw a card.';
const LONG = 'Flying, trample, haste. When this creature enters, each opponent loses 3 life and you draw two cards. At the beginning of your upkeep, create a 1/1 red Goblin creature token with haste. Sacrifice another creature: This creature gets +2/+0 until end of turn.';

function serve() {
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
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

async function run(origin, label, contextOptions) {
  const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1' } : undefined;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-size-'));
  const ctx = await chromium.launchPersistentContext(dir, { proxy, ignoreHTTPSErrors: true, ...contextOptions });
  const page = ctx.pages()[0] || (await ctx.newPage());
  page.on('pageerror', (e) => check(false, `${label}: page error ${e.message}`));
  try {
    await page.goto(origin + BASE);
    await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 60000 });
    await page.waitForTimeout(2000);
    for (let i = 0; ; i++) {
      try {
        await page.goto(origin + BASE + 'creator/?blank');
        break;
      } catch (e) {
        if (i === 3) throw e; // the service worker can reload the page once while it updates
        await page.waitForTimeout(2000);
      }
    }
    await page.waitForFunction(() => window.__spellforgeReady && window.card?.text?.rules, null, { timeout: 180000 });
    await page.evaluate(() => window.spellforge.whenIdle());
    await page.evaluate(() => [...document.querySelectorAll('.sf-rail-btn')].find((b) => b.textContent.trim() === 'Text')?.click());
    const idle = async () => {
      await page.waitForTimeout(800);
      await page.evaluate(() => window.spellforge.whenIdle());
    };
    const picture = () =>
      page.evaluate(() => {
        const d = window.cardCanvas.getContext('2d').getImageData(0, 0, window.cardCanvas.width, window.cardCanvas.height).data;
        let h = 0;
        for (let i = 0; i < d.length; i += 61) h = (h * 31 + d[i]) | 0;
        return h;
      });
    const selectBox = (key) => page.evaluate((k) => document.querySelector('#text-options').children[Object.keys(window.card.text).indexOf(k)].click(), key);
    const setText = async (key, text) => {
      await selectBox(key);
      await page.evaluate((t) => {
        const e = document.querySelector('#text-editor');
        e.value = t;
        e.dispatchEvent(new Event('input'));
      }, text);
      await page.fill('#text-editor-font-size', '0');
      await idle();
    };
    const step = async (key) => {
      await page.evaluate(() => document.querySelectorAll('.sf-toast').forEach((t) => t.remove()));
      const before = await picture();
      await page.focus('#text-editor-font-size');
      await page.keyboard.press(key);
      await idle();
      const after = await picture();
      return {
        changed: after !== before,
        note: await page.evaluate(() => document.querySelector('.sf-toast')?.textContent || ''),
        field: await page.inputValue('#text-editor-font-size'),
      };
    };
    const steps = async (box, keys) => {
      const out = [];
      for (const k of keys) out.push(await step(k));
      const size = await page.evaluate((b) => String(window.card.text[b].fontSize), box);
      return { out, size };
    };

    // Short rules text: room to grow, so every step changes the card.
    await setText('rules', SHORT);
    let r = await steps('rules', ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowDown']);
    check(r.out.every((s) => s.changed && !s.note), `${label}: short rules text, every step changes the card`);
    check(r.size === '-1' && r.out.at(-1).field === '-1', `${label}: short rules text ends at -1 (got ${r.size}, field ${r.out.at(-1).field})`);

    // Typing a size (a phone has no arrows): the number stays exactly as typed.
    const typeSize = async (box, text) => {
      await page.evaluate(() => document.querySelectorAll('.sf-toast').forEach((t) => t.remove()));
      await page.click('#text-editor-font-size', { clickCount: 3 });
      await page.keyboard.press('Backspace');
      await page.keyboard.type(text, { delay: 80 });
      await idle();
      return {
        field: await page.inputValue('#text-editor-font-size'),
        size: await page.evaluate((b) => String(window.card.text[b].fontSize), box),
        note: await page.evaluate(() => document.querySelector('.sf-toast')?.textContent || ''),
      };
    };
    for (const t of ['1', '12', '-3', '0']) {
      const got = await typeSize('rules', t);
      check(got.field === t && got.size === t, `${label}: short rules text, typing ${t} keeps ${t} (field ${got.field}, size ${got.size})`);
    }

    // Long rules text: already shrunk to fit. Up says why it can't grow; down always shrinks.
    await setText('rules', LONG);
    r = await steps('rules', ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown']);
    check(r.out.slice(0, 2).every((s) => !s.changed && /as big as fits/.test(s.note) && s.field === '0'), `${label}: full rules box, up shows a note and keeps 0`);
    check(r.out.slice(2).every((s) => s.changed), `${label}: full rules box, every step down shrinks the text`);
    const down = r.out[2].field;
    {
      const got = await typeSize('rules', '1');
      check(got.field === '1' && got.size === '1' && /as big as fits/.test(got.note), `${label}: full rules box, typing 1 keeps 1 and shows the note (field ${got.field}, size ${got.size})`);
      await typeSize('rules', r.out[3].field); // back where the steps down left it
    }
    r = await steps('rules', ['ArrowUp']);
    check(r.out[0].changed && Number(r.out[0].field) === Number(down), `${label}: full rules box, back up grows again right away`);

    // A long title (one line, shrinks to fit its width).
    await setText('title', 'Goblin Warchief of the Burning Mountain Pass');
    r = await steps('title', ['ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowUp']);
    check(!r.out[0].changed && /as big as fits/.test(r.out[0].note), `${label}: long title, up shows a note`);
    check(r.out.slice(1).every((s) => s.changed), `${label}: long title, steps down and back up change the card`);

    // Nothing left stale: a full redraw gives the same picture.
    const now = await picture();
    await page.evaluate(() => window.spellforge.redrawAll());
    await idle();
    check((await picture()) === now, `${label}: card matches a full redraw`);
  } finally {
    await ctx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

(async () => {
  const server = await serve();
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    await run(origin, 'desktop', { viewport: { width: 1400, height: 1000 } });
    await run(origin, 'phone', { ...devices['Pixel 7'] });
  } finally {
    server.close();
  }
  console.log(failures ? `${failures} failed` : 'all passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

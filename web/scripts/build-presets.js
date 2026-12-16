'use strict';
/**
 * Renders every preset in src/presets/definitions.js through the real Card Conjurer
 * engine (the phone web build, served locally) and writes src/presets/presets.json.
 * Also writes preview PNGs to --previews <dir> for checking by eye (not committed:
 * they contain Card Conjurer frame art).
 *
 *   node web/build.js && node web/scripts/build-presets.js [--previews dir] [--only id,id] [--out file]
 * --out writes somewhere else (presets not in --only are still copied from src/presets/presets.json),
 * so several --only runs can render in parallel and be merged afterwards.
 * Needs Playwright with Chromium, and network access to GitHub (to fetch Card Conjurer).
 */
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');
const defs = require('../../src/presets/definitions');
const { PINNED_REF } = require('../../src/main/cc-manager');

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const previews = opt('--previews');
const only = opt('--only')?.split(',');
const dist = path.join(__dirname, '..', 'dist');
const BASE = '/spellforge/';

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

async function build(page, def) {
  return page.evaluate(
    async ({ def, AUTO }) => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const until = async (fn, ms = 20000) => {
        const t = Date.now();
        while (!fn()) {
          if (Date.now() - t > ms) throw new Error('timed out');
          await sleep(100);
        }
      };
      if (def.spec) {
        const style = def.autoFrame || AUTO;
        if (![...document.querySelectorAll('#autoFrame option')].some((o) => o.value === style)) throw new Error(`unknown auto-frame style ${style}`);
        const card = await spellforge.importSpec(def.spec, { frame: style });
        return { autoFrame: style, card };
      }
      const { group, pack, frames } = def.pack;
      document.querySelector('#autoFrame').value = 'false';
      setAutoFrame();
      document.querySelector('#selectFrameGroup').value = group;
      loadScript(`/js/frames/group${group}.js`);
      await until(() => [...document.querySelectorAll('#selectFramePack option')].some((o) => o.value === pack));
      window.availableFrames = [];
      document.querySelector('#selectFramePack').value = pack;
      loadScript(`/js/frames/pack${pack}.js`);
      await until(() => frames.every((n) => availableFrames.some((f) => f.name === n)));
      document.querySelector('#loadFrameVersion').click();
      await spellforge.whenIdle();
      card.frames = [];
      for (const name of frames) {
        const idx = availableFrames.findIndex((f) => f.name === name);
        document.querySelector('#frame-picker').children[idx].click();
        await addFrame();
        await spellforge.whenIdle();
      }
      for (const [k, v] of Object.entries(def.text || {})) {
        if (card.text[k]) card.text[k].text = v;
        else console.warn(`preset ${def.id}: no text field "${k}"`);
      }
      for (const [k, v] of Object.entries(def.patch || {})) card[k] = { ...(card[k] || {}), ...v };
      const json = spellforge.getCard();
      await spellforge.loadCard(json);
      return { autoFrame: 'false', card: spellforge.getCard() };
    },
    { def, AUTO: defs.AUTO },
  );
}

function rarityFor(card) {
  const type = String(card.text?.type?.text || '');
  if (/basic land|token|emblem/i.test(type)) return 'C';
  if (/legendary|planeswalker|battle|saga|class|case/i.test(type)) return 'R';
  return /creature/i.test(type) ? 'U' : 'C';
}

(async () => {
  if (!fs.existsSync(path.join(dist, 'sw.js'))) throw new Error('run node web/build.js first');
  const server = await serve();
  const origin = `http://127.0.0.1:${server.address().port}`;
  const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1,localhost' } : undefined;
  const browser = await chromium.launch({ proxy });
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.dismiss());
  page.on('console', (m) => m.type() === 'warning' && m.text().startsWith('preset') && console.log('  warn:', m.text()));
  await page.goto(origin + BASE);
  await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 30000 });

  const outFile = opt('--out') ? path.resolve(opt('--out')) : path.join(__dirname, '..', '..', 'src', 'presets', 'presets.json');
  const baseFile = path.join(__dirname, '..', '..', 'src', 'presets', 'presets.json');
  const existing = fs.existsSync(baseFile) ? JSON.parse(fs.readFileSync(baseFile, 'utf8')).presets : [];
  const presets = [];
  if (previews) fs.mkdirSync(previews, { recursive: true });
  for (const def of defs) {
    if (only && !only.includes(def.id)) {
      const keep = existing.find((p) => p.id === def.id);
      if (keep) presets.push(keep);
      continue;
    }
    await page.goto(`${origin}${BASE}creator/?automation`);
    await page.waitForFunction(() => window.__spellforgeReady === true, null, { timeout: 180000 });
    const r = await build(page, def);
    if (def.twoSided) {
      // Give it its back face the way the editor's "Make this card two-sided" does.
      r.card = await page.evaluate(async (ts) => {
        const t = { mana: '', title: '', type: '', rules: '', pt: '', ...ts.back };
        await window.spellforgeFaces.makeTwoSided({ style: ts.style, icon: ts.icon, backText: t });
        await spellforge.whenIdle();
        return spellforge.getCard();
      }, def.twoSided);
      if (!r.card.sfDFC?.other) throw new Error(`${def.id}: no back face`);
    }
    // A printed-looking collector line ("001 R") instead of Card Conjurer's page defaults
    // (the current year as the number and "P" for promo).
    r.card.infoNumber = def.number || '001';
    r.card.infoRarity = def.rarity || rarityFor(r.card);
    presets.push({ id: def.id, name: def.name, category: def.category, autoFrame: r.autoFrame, card: r.card });
    if (previews) {
      const png = await page.evaluate(() => spellforge.exportPNG({ type: 'image/jpeg', quality: 0.7 }));
      fs.writeFileSync(path.join(previews, `${def.id}.jpg`), Buffer.from(png.split(',')[1], 'base64'));
      if (def.twoSided) {
        await page.evaluate(() => window.spellforgeFaces.showSide('back'));
        await page.evaluate(() => spellforge.whenIdle());
        const back = await page.evaluate(() => spellforge.exportPNG({ type: 'image/jpeg', quality: 0.7 }));
        fs.writeFileSync(path.join(previews, `${def.id}-back.jpg`), Buffer.from(back.split(',')[1], 'base64'));
      }
    }
    console.log(`ok  ${def.id} (${r.card.version}, ${r.card.frames.length} frames)`);
  }
  // Card Conjurer stores some image paths as absolute URLs; keep them site-relative.
  const json = JSON.stringify({ format: 'spellforge-presets', version: 1, ccRef: PINNED_REF, presets }, null, 1).replace(/https?:\/\/127\.0\.0\.1:\d+\//g, '/');
  fs.writeFileSync(outFile, json);
  console.log(`wrote ${presets.length} presets -> ${outFile}`);
  await browser.close();
  server.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

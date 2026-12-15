'use strict';
/**
 * Draws fixtures with TODAY's Spellforge (the phone web build, which runs Card Conjurer at the
 * pinned commit) and saves one full-size PNG per card face. These are the reference images.
 *
 * Needs Playwright with Chromium, web/dist built (node web/build.js), and network access to
 * GitHub (the web app's service worker fetches Card Conjurer's files from there).
 *
 * Each card is drawn in a fresh editor page, exported, redrawn from scratch and exported again;
 * if the two exports differ the card is drawn a third time and marked unstable in capture.json.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const png = require('./png');
const { dhash } = require('./diff');
const fixtures = require('./fixtures');
const { serve } = require('./server');

async function build(page, f, presetCards) {
  const s = f.sample;
  const art = s.art ? { ...s.art, url: fixtures.artDataUrl(s.art.file) } : null;
  const presetCard = s.build.preset ? presetCards[s.build.preset] : null;
  if (s.build.preset && !presetCard) throw new Error(`${f.id}: unknown preset ${s.build.preset}`);
  return page.evaluate(
    async ({ s, art, presetCard }) => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const until = async (fn, ms = 20000) => {
        const t = Date.now();
        while (!fn()) {
          if (Date.now() - t > ms) throw new Error('timed out');
          await sleep(100);
        }
      };
      const idle = () => spellforge.whenIdle();
      const sel = document.querySelector('#autoFrame');
      const setAuto = (v) => {
        if (![...sel.options].some((o) => o.value === v)) throw new Error(`unknown auto-frame style ${v}`);
        sel.value = v;
        try { localStorage.setItem('autoFrame', v); } catch {}
      };
      let autoFrame;
      const b = s.build;
      if (b.spec) {
        autoFrame = b.autoFrame || 'M15Regular-1';
        setAuto(autoFrame);
        await spellforge.importSpec(b.spec, { frame: autoFrame });
      } else if (b.preset) {
        autoFrame = presetCard.autoFrame || 'false';
        setAuto(autoFrame);
        await spellforge.loadCard(presetCard.card);
      } else if (b.pack) {
        autoFrame = 'false';
        setAuto('false');
        setAutoFrame();
        const { group, pack, frames } = b.pack;
        document.querySelector('#selectFrameGroup').value = group;
        loadScript(`/js/frames/group${group}.js`);
        await until(() => [...document.querySelectorAll('#selectFramePack option')].some((o) => o.value === pack));
        window.availableFrames = [];
        document.querySelector('#selectFramePack').value = pack;
        loadScript(`/js/frames/pack${pack}.js`);
        await until(() => frames.every((n) => availableFrames.some((x) => x.name === n)));
        document.querySelector('#loadFrameVersion').click();
        await idle();
        card.frames = [];
        for (const name of frames) {
          document.querySelector('#frame-picker').children[availableFrames.findIndex((x) => x.name === name)].click();
          await addFrame();
          await idle();
        }
      } else throw new Error('sample has no build');
      await idle();
      const warnings = [];
      for (const [k, v] of Object.entries(s.text || {})) {
        if (card.text[k]) card.text[k].text = v;
        else warnings.push(`no text field "${k}"`);
      }
      if (s.text) {
        await spellforge.loadCard(spellforge.getCard());
      }
      if (art) {
        await new Promise((resolve) => {
          window.art.addEventListener('load', resolve, { once: true });
          uploadArt(art.url, 'autoFit');
          setTimeout(resolve, 15000);
        });
        await idle();
        const q = (id) => document.querySelector(id);
        const z0 = parseFloat(q('#art-zoom').value);
        const z1 = z0 * (art.zoom || 1);
        const w = window.art.width, h = window.art.height;
        // zoom about the picture's centre, then move by dx/dy (card fractions)
        q('#art-x').value = Math.round(parseFloat(q('#art-x').value) - (w * (z1 - z0)) / 200 + (art.dx || 0) * card.width);
        q('#art-y').value = Math.round(parseFloat(q('#art-y').value) - (h * (z1 - z0)) / 200 + (art.dy || 0) * card.height);
        q('#art-zoom').value = z1.toFixed(1);
        q('#art-rotate').value = art.rotate || 0;
        artEdited();
        await idle();
      }
      if (s.setSymbol) {
        const { code, rarity } = s.setSymbol;
        await new Promise((resolve) => {
          const done = () => setTimeout(resolve, 50);
          window.setSymbol.addEventListener('load', done, { once: true });
          uploadSetSymbol(fixUri(`/img/setSymbols/official/${code}-${rarity}.svg`), 'resetSetSymbol');
          setTimeout(resolve, 15000);
        });
        await idle();
      }
      if (s.watermark) {
        const wm = s.watermark;
        await new Promise((resolve) => {
          const done = () => setTimeout(resolve, 50);
          window.watermark.addEventListener('load', done, { once: true });
          uploadWatermark(fixUri(wm.src), 'resetWatermark');
          setTimeout(resolve, 15000);
        });
        await idle();
        if (wm.opacity != null) document.querySelector('#watermark-opacity').value = Math.round(wm.opacity * 100);
        if (wm.right) watermarkRightColor(wm.right);
        watermarkLeftColor(wm.left || 'default');
        await idle();
      }
      if (s.info) {
        const set = (id, v) => {
          const el = document.querySelector(id);
          if (el && v != null) el.value = v;
        };
        set('#info-number', s.info.number);
        set('#info-rarity', s.info.rarity);
        set('#info-set', s.info.set);
        set('#info-language', s.info.language);
        if (s.info.artist) artistEdited(s.info.artist);
        await bottomInfoEdited();
        await idle();
      }
      for (const [k, v] of Object.entries(s.patch || {})) card[k] = { ...(card[k] || {}), ...v };
      // save and reopen, so the saved object is exactly what draws
      const saved = spellforge.getCard();
      await spellforge.loadCard(saved);
      await idle();
      return { autoFrame, card: spellforge.getCard(), warnings };
    },
    { s, art, presetCard },
  );
}

async function draw(page, f) {
  return page.evaluate(
    async ({ card, autoFrame, side }) => {
      const sel = document.querySelector('#autoFrame');
      if (autoFrame && [...sel.options].some((o) => o.value === autoFrame)) {
        sel.value = autoFrame;
        try { localStorage.setItem('autoFrame', autoFrame); } catch {}
      }
      await spellforge.loadCard(card);
      if (side === 'back') {
        await window.spellforgeFaces.showSide('back');
        await spellforge.whenIdle();
      }
      const title = window.card?.text?.title?.text ?? null;
      return { title };
    },
    { card: f.card, autoFrame: f.autoFrame, side: f.side },
  );
}

async function exportOnce(page, fresh) {
  return page.evaluate(async (fresh) => {
    if (fresh) await spellforge.redrawAll();
    await spellforge.whenIdle();
    return window.cardCanvas.toDataURL('image/png');
  }, fresh);
}

/**
 * Frame file names, as the desktop app finds them.
 *
 * Today's desktop app runs on Windows, where file names ignore case: when Card Conjurer asks
 * for img/frames/etched/regular/holo/W.png it gets .../w.png. The phone web app fetches the
 * same files from GitHub, where case matters, so that request fails, and one missing frame
 * stops the whole card drawing (the export is a blank canvas). The references are drawn the
 * way the desktop app draws them: a frame file whose name differs only in case is loaded by its
 * real name. The card data is left as it is, so the new engine gets the same request and has to
 * find the file the same way. PARITY_CASE_SENSITIVE=1 draws like the web app instead.
 * Frame files that still aren't found are listed per card in capture.json (missingAssets).
 */
let ccImages = null;
function ccImageList() {
  if (!ccImages) ccImages = JSON.parse(fs.readFileSync(path.join(fixtures.ROOT, 'web', 'src', 'cc-index.json'), 'utf8')).files.map((f) => f[0]).filter((p) => p.startsWith('img/'));
  return ccImages;
}
async function desktopFileNames(page) {
  await page.evaluate(({ files, ci }) => {
    const exact = new Set(files);
    const lower = new Map(files.map((p) => [p.toLowerCase(), p]));
    window.__parityMissing = [];
    window.__parityCaseFixed = [];
    const prev = window.fixUri;
    window.fixUri = (input) => {
      const out = typeof prev === 'function' ? prev(input) : input;
      if (typeof out !== 'string' || out.startsWith('data:') || out.startsWith('blob:')) return out;
      const m = out.match(/^(|.*?\/)(img\/frames\/[^?#]*)(.*)$/);
      if (!m) return out;
      let rel = m[2];
      try { rel = decodeURIComponent(rel); } catch {}
      // a/b/../c is c, as the browser asks for it
      const parts = [];
      for (const seg of rel.split('/')) seg === '..' ? parts.pop() : seg !== '.' && parts.push(seg);
      rel = parts.join('/');
      if (exact.has(rel)) return out;
      const real = ci && lower.get(rel.toLowerCase());
      if (real) {
        if (!window.__parityCaseFixed.includes(rel)) window.__parityCaseFixed.push(rel);
        return m[1] + real + m[3];
      }
      // thumbnails only show in the editor's pickers, never on the card
      if (!/Thumb\.png$/.test(rel) && !window.__parityMissing.includes(rel)) window.__parityMissing.push(rel);
      return out;
    };
  }, { files: ccImageList(), ci: process.env.PARITY_CASE_SENSITIVE !== '1' });
}
const fileNotes = (page) => page.evaluate(() => ({ missingAssets: window.__parityMissing || [], caseFixed: window.__parityCaseFixed || [] }));

/** Rejects when p takes longer than ms; the caller closes the page, which ends the stuck call. */
function within(ms, what, p) {
  let timer;
  p.catch(() => {});
  return Promise.race([p, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} took over ${Math.round(ms / 1000)} s`)), ms); })]).finally(() => clearTimeout(timer));
}
const CARD_MS = Number(process.env.PARITY_CARD_TIMEOUT_MS || 180000);

const pngOf = (dataUrl) => Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

/**
 * opts: { dist, out, only, resolve (rebuild samples from their definitions and save them),
 *         jobs, log }
 * Returns the capture manifest (also written to <out>/capture.json).
 */
async function capture(opts) {
  const { chromium } = require('playwright');
  const log = opts.log || console.log;
  const dist = opts.dist || path.join(fixtures.ROOT, 'web', 'dist');
  if (!fs.existsSync(path.join(dist, 'sw.js'))) throw new Error('web/dist is missing: run node web/build.js first');
  const out = path.resolve(opts.out);
  fs.mkdirSync(out, { recursive: true });
  // opts.list: fixtures given directly (the mutation test draws changed copies of cards)
  const { ccRef, fixtures: list } = opts.list ? { ccRef: fixtures.load({ only: [] }).ccRef, fixtures: opts.list } : fixtures.load({ only: opts.only });
  const presetCards = Object.fromEntries(JSON.parse(fs.readFileSync(fixtures.PRESETS_FILE, 'utf8')).presets.map((p) => [p.id, p]));

  // samples to (re)build first: unresolved ones, or all with --resolve
  const toBuild = list.filter((f) => f.kind === 'sample' && (opts.resolve || !f.card));
  const { server, origin, base } = await serve(dist);
  const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1,localhost' } : undefined;
  // PARITY_CHROMIUM_ARGS: extra browser switches, e.g. other font hinting for the noise test
  const browser = await chromium.launch({ proxy, args: (process.env.PARITY_CHROMIUM_ARGS || '').split(/\s+/).filter(Boolean) });
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 1, locale: 'en-US', timezoneId: 'UTC' });
  const results = {};
  const t0 = Date.now();
  try {
    const first = await ctx.newPage();
    first.on('dialog', (d) => d.dismiss());
    await first.goto(origin + base);
    await first.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 120000 });
    await first.close();

    const openEditor = async () => {
      const page = await ctx.newPage();
      page.on('dialog', (d) => d.dismiss());
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      for (let i = 0; ; i++) {
        try {
          await page.goto(`${origin}${base}creator/?automation`);
          await page.waitForFunction(() => window.__spellforgeReady === true, null, { timeout: 180000 });
          await desktopFileNames(page);
          break;
        } catch (e) {
          if (i === 2) throw e;
          await page.waitForTimeout(2000);
        }
      }
      return { page, errors };
    };

    const pool = async (items, fn) => {
      let next = 0;
      const n = Math.max(1, Math.min(opts.jobs || 3, items.length));
      await Promise.all(Array.from({ length: n }, async () => {
        while (next < items.length) {
          const item = items[next++];
          await fn(item);
        }
      }));
    };

    if (toBuild.length) log(`building ${toBuild.length} sample card(s) from their definitions`);
    await pool(toBuild, async (f) => {
      const { page, errors } = await openEditor();
      try {
        const r = await within(CARD_MS, 'building the card', build(page, f, presetCards));
        f.card = r.card;
        f.autoFrame = r.autoFrame;
        fixtures.saveResolved(f.id, r.autoFrame, r.card, out);
        log(`built ${f.id}${r.warnings.length ? ' (warnings: ' + r.warnings.join('; ') + ')' : ''}${errors.length ? ' (page errors: ' + errors.join(' / ') + ')' : ''}`);
      } catch (e) {
        log(`FAIL build ${f.id}: ${e.message.split('\n')[0]}`);
        results[f.key] = { key: f.key, error: `build failed: ${e.message.split('\n')[0]}` };
      } finally {
        await page.close().catch(() => {});
      }
    });

    const drawList = list.filter((f) => f.card);
    let done = 0;
    await pool(drawList, async (f) => {
      const t = Date.now();
      const { page, errors } = await openEditor();
      try {
        const { info, final, stable } = await within(CARD_MS, 'drawing the card', (async () => {
          const info = await draw(page, f);
          const a = pngOf(await exportOnce(page, false));
          const b = pngOf(await exportOnce(page, true));
          if (a.equals(b)) return { info, final: b, stable: true };
          const c = pngOf(await exportOnce(page, true));
          return { info, final: c, stable: c.equals(b) ? 'settled' : false };
        })());
        fs.writeFileSync(path.join(out, `${f.key}.png`), final);
        const img = png.decode(final);
        const notes = await fileNotes(page).catch(() => ({ missingAssets: [], caseFixed: [] }));
        results[f.key] = { key: f.key, file: `${f.key}.png`, width: img.width, height: img.height, sha256: sha(final), dhash: dhash(img), stable, ms: Date.now() - t, title: info.title, pageErrors: errors.slice(0, 5), ...(notes.missingAssets.length ? { missingAssets: notes.missingAssets } : {}), ...(notes.caseFixed.length ? { caseFixed: notes.caseFixed } : {}) };
        log(`ok   ${f.key} (${Date.now() - t} ms${stable === true ? '' : stable ? ', settled on redraw' : ', UNSTABLE'})${errors.length ? ' page errors: ' + errors.slice(0, 2).join(' / ') : ''}${notes.caseFixed.length ? ' file name case as on Windows: ' + notes.caseFixed.join(', ') : ''}${notes.missingAssets.length ? ' FILES NOT FOUND: ' + notes.missingAssets.join(', ') : ''}`);
      } catch (e) {
        results[f.key] = { key: f.key, error: e.message.split('\n')[0] };
        log(`FAIL ${f.key}: ${e.message.split('\n')[0]}`);
      } finally {
        await page.close().catch(() => {});
      }
      done++;
      if (done % 25 === 0) log(`${done}/${drawList.length} cards drawn`);
    });
  } finally {
    await browser.close();
    server.close();
  }
  const manifest = {
    format: 'spellforge-parity-capture',
    version: 1,
    ccRef,
    playwright: require('playwright/package.json').version,
    browser: 'chromium',
    // frame file names matched as on Windows (the desktop app), or exactly (the phone web app)
    fileNames: process.env.PARITY_CASE_SENSITIVE === '1' ? 'exact' : 'case-insensitive',
    created: new Date().toISOString(),
    seconds: Math.round((Date.now() - t0) / 1000),
    cards: list.map((f) => results[f.key] || { key: f.key, error: 'not drawn' }),
  };
  // Every sample card drawn here goes beside its picture, so later comparisons give the
  // new engine exactly the card this picture was drawn from.
  for (const f of list) if (f.kind === 'sample' && f.card) {
    const file = path.join(out, 'cards', `${f.id}.json`);
    if (!fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ format: 'spellforge-parity-card', version: 1, id: f.id, autoFrame: f.autoFrame, card: f.card }, null, 1) + '\n');
    }
  }
  fs.writeFileSync(path.join(out, 'capture.json'), JSON.stringify(manifest, null, 1));
  return manifest;
}

module.exports = { capture };

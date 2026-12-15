#!/usr/bin/env node
'use strict';
/**
 * Renders a parity jobs file (format "spellforge-render-jobs", see parity/ENGINE-INTERFACE.md on the
 * parity/cards-on-speed branch) with the new engine in headless Chromium, one PNG per job.
 *
 *   node engine/tools/render-jobs.js <jobs.json> <outDir> [options]
 *
 * Options (environment variables in brackets):
 *   --jobs N          pages rendering in parallel (SF_RENDER_JOBS, default 4)
 *   --cc-dir DIR      local Card Conjurer folder at the jobs' ccRef (SF_CC_DIR); without it the files
 *                     are downloaded on demand into --cache-dir
 *   --cache-dir DIR   download cache (SF_CC_CACHE, default <tmp>/spellforge-cc-<ccRef>)
 *   --only a,b        only these job keys
 *   --timeout S       seconds per card before it counts as failed (default 180)
 *   --warm-timing     after rendering, draw every card again in one page with everything loaded and
 *                     report the steady-state time per card (nothing is written for this pass)
 *
 * For each job it writes <outDir>/<job.out>, or <outDir>/<job.key>.error.txt when the card can't be
 * drawn, and carries on. It prints a text summary and writes <outDir>/render-jobs.summary.json.
 * Card Conjurer files are never written inside the repository.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAssetServer } = require('./asset-server');

const T_START = Date.now();
const REPO = path.resolve(__dirname, '..', '..');
const FORMAT = 'spellforge-render-jobs';

function parseArgs(argv) {
  const pos = [];
  const o = { jobs: Number(process.env.SF_RENDER_JOBS || 4), ccDir: process.env.SF_CC_DIR || '', cacheDir: process.env.SF_CC_CACHE || '', only: null, timeout: 180, warmTiming: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--jobs') o.jobs = Number(next());
    else if (a === '--cc-dir') o.ccDir = next();
    else if (a === '--cache-dir') o.cacheDir = next();
    else if (a === '--only') o.only = new Set(next().split(',').map((s) => s.trim()).filter(Boolean));
    else if (a === '--timeout') o.timeout = Number(next());
    else if (a === '--warm-timing') o.warmTiming = true;
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else pos.push(a);
  }
  if (pos.length < 2) throw new Error('usage: node engine/tools/render-jobs.js <jobs.json> <outDir> [--jobs N] [--cc-dir DIR] [--cache-dir DIR] [--only a,b] [--timeout S] [--warm-timing]');
  o.jobsFile = path.resolve(pos[0]);
  o.outDir = path.resolve(pos[1]);
  if (!Number.isFinite(o.jobs) || o.jobs < 1) o.jobs = 1;
  o.jobs = Math.min(16, Math.floor(o.jobs));
  if (!Number.isFinite(o.timeout) || o.timeout <= 0) o.timeout = 180;
  return o;
}

/** File-name-safe version of a job key (the parity check uses keys as file names already). */
function safeKey(key) {
  const k = String(key);
  return /^[\w.#-]+$/.test(k) && !/^\.+$/.test(k) ? k : k.replace(/[^\w.#-]+/g, '_');
}

function loadPlaywright() {
  const tries = [process.cwd(), REPO, path.join(REPO, 'node_modules'), '/opt/node22/lib/node_modules'];
  for (const p of tries) {
    try {
      return require(require.resolve('playwright', { paths: [p] }));
    } catch {}
  }
  throw new Error('playwright is not installed (npm install --no-save playwright && npx playwright install chromium)');
}

function faceOf(job) {
  if (job.side === 'back') {
    const other = job.card && job.card.sfDFC && job.card.sfDFC.other;
    if (!other || typeof other !== 'object') throw new Error('side "back" but the card has no sfDFC.other');
    return other;
  }
  return job.card;
}

/** Render options matching the app's export with default settings (editor/render-loop.js renderOptions({})). */
const RENDER_OPTS = { options: { hideReminderText: false, italicizeReminderText: false, collectorInfo: true, copyright: null }, guidelines: false, grayscaleArt: false };

function stat(nums) {
  const a = nums.filter((n) => Number.isFinite(n)).sort((x, y) => x - y);
  if (!a.length) return null;
  const q = (p) => a[Math.min(a.length - 1, Math.floor(p * (a.length - 1) + 0.5))];
  return { n: a.length, mean: Math.round(a.reduce((s, n) => s + n, 0) / a.length), median: Math.round(q(0.5)), p95: Math.round(q(0.95)), max: Math.round(a[a.length - 1]), min: Math.round(a[0]) };
}

function fmtStat(s) {
  return s ? `mean ${s.mean} ms, median ${s.median} ms, p95 ${s.p95} ms, min ${s.min} ms, max ${s.max} ms (n=${s.n})` : 'n/a';
}

function withTimeout(p, ms, what) {
  let timer;
  return Promise.race([p, new Promise((_, rej) => (timer = setTimeout(() => rej(new Error(`${what} timed out after ${Math.round(ms / 1000)} s`)), ms)))]).finally(() => clearTimeout(timer));
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const data = JSON.parse(fs.readFileSync(o.jobsFile, 'utf8'));
  if (!data || data.format !== FORMAT || !Array.isArray(data.jobs)) throw new Error(`${o.jobsFile} is not a ${FORMAT} file`);
  const ccRef = String(data.ccRef || '');
  let jobs = data.jobs;
  if (o.only) jobs = jobs.filter((j) => o.only.has(j.key));
  fs.mkdirSync(o.outDir, { recursive: true });

  const cacheDir = o.ccDir ? null : path.resolve(o.cacheDir || path.join(os.tmpdir(), `spellforge-cc-${ccRef.slice(0, 12)}`));
  const assets = createAssetServer({ ccRef, ccDir: o.ccDir || null, cacheDir, log: (m) => console.log(m) });
  const origin = await assets.listen(0);
  console.log(`render-jobs: ${jobs.length} jobs, ${o.jobs} pages, Card Conjurer ${ccRef.slice(0, 12)} from ${o.ccDir ? o.ccDir : 'GitHub (cache ' + cacheDir + ')'}`);

  const results = new Map(); // key -> { ok, file?, error?, warnings, wallMs, ms }
  const writeError = (job, msg) => {
    fs.writeFileSync(path.join(o.outDir, `${safeKey(job.key)}.error.txt`), String(msg).slice(0, 4000) + '\n');
  };

  // Jobs that can't be drawn at all are answered before the browser starts.
  const todo = [];
  for (const job of jobs) {
    if (!job || !job.key || !job.out) continue;
    try {
      faceOf(job);
      todo.push(job);
    } catch (e) {
      writeError(job, e.message);
      results.set(job.key, { ok: false, error: e.message, warnings: [], wallMs: 0 });
    }
  }

  const { chromium } = loadPlaywright();
  const tLaunch = Date.now();
  const browser = await chromium.launch({ args: (process.env.PARITY_CHROMIUM_ARGS || '').split(/\s+/).filter(Boolean) });
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 1, locale: 'en-US', timezoneId: 'UTC' });
  const pageUrl = `${origin}/__sf/engine/tools/render-page.html`;
  const tLaunched = Date.now();
  let firstRenderAt = null;
  let firstPageReadyMs = null;

  async function openPage() {
    const page = await ctx.newPage();
    page.__sfLog = [];
    page.on('pageerror', (e) => page.__sfLog.push(`page error: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error') page.__sfLog.push(`console error: ${m.text()}`.slice(0, 400));
    });
    page.on('crash', () => page.__sfLog.push('page crashed'));
    const t = Date.now();
    await page.goto(pageUrl);
    await page.waitForFunction('window.__engineReady === true', null, { timeout: 60000 });
    if (firstPageReadyMs == null) firstPageReadyMs = Date.now() - t;
    return page;
  }

  async function renderOn(page, job) {
    const face = faceOf(job);
    page.__sfLog.length = 0;
    return withTimeout(
      page.evaluate(({ card, opts }) => window.renderJob(card, opts), { card: face, opts: RENDER_OPTS }),
      o.timeout * 1000,
      'render',
    );
  }

  let next = 0;
  async function worker(id) {
    let page = null;
    while (next < todo.length) {
      const job = todo[next++];
      const t = Date.now();
      try {
        if (!page) page = await openPage();
        const r = await renderOn(page, job);
        const b64 = String(r.png).replace(/^data:image\/png;base64,/, '');
        const buf = Buffer.from(b64, 'base64');
        if (!buf.length) throw new Error('the engine returned an empty picture');
        const file = path.resolve(o.outDir, String(job.out));
        if (!file.startsWith(o.outDir + path.sep)) throw new Error(`bad output name ${job.out}`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, buf);
        if (firstRenderAt == null) firstRenderAt = Date.now();
        const warnings = [...(r.warnings || []), ...page.__sfLog];
        if (r.width !== job.width || r.height !== job.height) warnings.push(`size ${r.width}x${r.height}, job asks for ${job.width}x${job.height}`);
        results.set(job.key, { ok: true, file, warnings, wallMs: Date.now() - t, ms: r.ms, page: id });
      } catch (e) {
        const extra = page && page.__sfLog.length ? '\n' + page.__sfLog.join('\n') : '';
        const msg = `${e && e.message ? e.message : e}${extra}`;
        writeError(job, msg);
        results.set(job.key, { ok: false, error: msg.split('\n')[0], warnings: page ? [...page.__sfLog] : [], wallMs: Date.now() - t, page: id });
        // A timed-out or crashed page may still be busy: start a fresh one for the next card.
        if (page) await page.close().catch(() => {});
        page = null;
      }
    }
    if (page) await page.close().catch(() => {});
  }

  const tRender = Date.now();
  await Promise.all(Array.from({ length: Math.min(o.jobs, Math.max(1, todo.length)) }, (_, i) => worker(i)));
  const renderWallMs = Date.now() - tRender;

  // Optional steady-state timing: every card again, one page, all assets loaded and cached.
  let warm = null;
  if (o.warmTiming && todo.length) {
    const page = await openPage();
    const times = [];
    for (const job of todo) {
      if (!results.get(job.key) || !results.get(job.key).ok) continue;
      try {
        const r = await renderOn(page, job);
        times.push({ key: job.key, total: r.ms.ready + r.ms.draw + r.ms.encode, draw: r.ms.draw, encode: r.ms.encode });
      } catch {}
    }
    await page.close().catch(() => {});
    warm = { total: stat(times.map((x) => x.total)), draw: stat(times.map((x) => x.draw)), encode: stat(times.map((x) => x.encode)), slowest: times.sort((a, b) => b.draw - a.draw).slice(0, 5).map((x) => `${x.key} ${Math.round(x.draw)} ms`) };
  }

  await browser.close().catch(() => {});
  await assets.close();

  // ---------------------------------------------------------------- summary (text only)
  const lines = [];
  const all = jobs.filter((j) => j && j.key && results.has(j.key));
  const ok = all.filter((j) => results.get(j.key).ok);
  lines.push('');
  lines.push('render-jobs summary');
  lines.push('key | status | wall ms | draw ms | warnings');
  for (const j of all) {
    const r = results.get(j.key);
    const w = r.warnings && r.warnings.length ? r.warnings.join(' ; ').slice(0, 600) : '';
    lines.push(`${j.key} | ${r.ok ? 'ok' : 'ERROR: ' + r.error} | ${r.wallMs} | ${r.ms ? Math.round(r.ms.draw) : '-'} | ${w}`);
  }
  const wall = stat(ok.map((j) => results.get(j.key).wallMs));
  const draw = stat(ok.map((j) => (results.get(j.key).ms ? results.get(j.key).ms.draw : NaN)));
  const encode = stat(ok.map((j) => (results.get(j.key).ms ? results.get(j.key).ms.encode : NaN)));
  const s = assets.stats;
  const summary = {
    jobs: all.length,
    rendered: ok.length,
    errors: all.length - ok.length,
    withWarnings: ok.filter((j) => results.get(j.key).warnings.length).length,
    pages: o.jobs,
    timing: {
      processStartToFirstPictureMs: firstRenderAt ? firstRenderAt - T_START : null,
      browserLaunchMs: tLaunched - tLaunch,
      firstPageReadyMs,
      renderPhaseWallMs: renderWallMs,
      wallPerCardParallel: wall,
      throughputMsPerCard: ok.length ? Math.round(renderWallMs / ok.length) : null,
      drawPerCardCold: draw,
      encodePerCard: encode,
      warm,
    },
    assets: { served: s.served, downloaded: s.downloaded, downloadedMB: +(s.downloadedBytes / 1048576).toFixed(1), fromCache: s.cached, missing: [...s.missing].sort(), failed: Object.fromEntries(s.failed) },
  };
  lines.push('');
  lines.push(`rendered ${summary.rendered}/${summary.jobs}, errors ${summary.errors}, cards with warnings ${summary.withWarnings}`);
  lines.push(`time to first picture: ${summary.timing.processStartToFirstPictureMs} ms from start (browser launch ${summary.timing.browserLaunchMs} ms, first engine page ready ${firstPageReadyMs} ms)`);
  lines.push(`render phase: ${renderWallMs} ms wall for ${ok.length} cards on ${o.jobs} pages = ${summary.timing.throughputMsPerCard} ms per card throughput`);
  lines.push(`per card wall (cold, parallel): ${fmtStat(wall)}`);
  lines.push(`per card draw (cold, parallel, includes asset loading): ${fmtStat(draw)}`);
  lines.push(`per card PNG encode: ${fmtStat(encode)}`);
  if (warm) {
    lines.push(`per card warm (one page, assets cached) total: ${fmtStat(warm.total)}`);
    lines.push(`per card warm draw: ${fmtStat(warm.draw)}; slowest: ${warm.slowest.join(', ')}`);
  }
  lines.push(`assets: ${s.served} served, ${s.downloaded} downloaded (${summary.assets.downloadedMB} MB), ${s.cached} from cache, ${s.missing.size} missing, ${s.failed.size} failed`);
  if (s.missing.size) lines.push(`missing assets: ${[...s.missing].sort().join(', ')}`);
  if (s.failed.size) lines.push(`failed downloads: ${[...s.failed.keys()].sort().join(', ')}`);
  console.log(lines.join('\n'));
  fs.writeFileSync(path.join(o.outDir, 'render-jobs.summary.json'), JSON.stringify({ summary, cards: Object.fromEntries(all.map((j) => { const r = results.get(j.key); return [j.key, { ok: r.ok, error: r.error, warnings: r.warnings, wallMs: r.wallMs, ms: r.ms }]; })) }, null, 1));
  return summary.errors ? 1 : 0;
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(`render-jobs failed: ${e && e.stack ? e.stack : e}`);
      process.exit(2);
    },
  );
}

module.exports = { parseArgs, faceOf, safeKey, stat };

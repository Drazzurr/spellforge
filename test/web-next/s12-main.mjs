/*
 * The go-live check, in a real browser: the new web app (web-next built with MAIN=1) replaces the
 * CURRENT live web app at its own address, /spellforge-phone/, on a device that already uses it.
 *
 *  1. The live app (a checkout of Drazzurr/spellforge-phone) is installed and given cards, older
 *     versions, a deleted card, a template, a frame, a font and settings, through its own code.
 *  2. The site's files are swapped for the new build, as a deploy does.
 *  3. Checks: the visitor's worker updates to the new one in the same registration; the launcher
 *     copies everything into 'spellforge-next'; the editor opens with those cards; the old app's
 *     databases, settings and caches are exactly as before; the install name and id are kept;
 *     there is no "test version" wording and no "Delete this version's copy".
 *  4. A second device whose old page opens the editor right after the swap, before the launcher
 *     has run: it is sent to the launcher first, and the launcher copies the cards.
 *
 * Prints text only (no screenshots, no Card Conjurer files kept).
 */
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.mjs';
import { dumpLiveState, seedLive } from './helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const LIVE_DIR = path.resolve(process.env.LIVE_DIR || path.join(repo, '..', 'spellforge-phone'));
const BASE = '/spellforge-phone/';
const LIVE_DBS = ['spellforge', 'spellforge-studio', 'spellforge-frames', 'spellforge-fonts'];
const CARDS = ['Shadow Monarch', 'Igris, Blood-Red Commander', 'Beru, Ant King', 'Test Card 4'];

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(page, fn, arg, timeout = 30000, what = 'condition') {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    try {
      const v = await page.evaluate(fn, arg);
      if (v) return v;
    } catch (err) {
      last = err;
    }
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${String(last.message || last).split('\n')[0]}` : ''}`);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfn-s12-'));
const MAIN_DIR = path.join(tmp, 'main');
process.stdout.write(execFileSync(process.execPath, [path.join(repo, 'web-next', 'build.js')], { env: { ...process.env, MAIN: '1', BASE, OUT: MAIN_DIR }, encoding: 'utf8' }));
const mainShell = JSON.parse(fs.readFileSync(path.join(MAIN_DIR, 'build-info.json'), 'utf8')).shell;

/** Installs the live app in a fresh browser context and gives it data. */
async function liveDevice(ctx, O) {
  let page = await ctx.newPage();
  await page.goto(`${O}${BASE}`);
  await waitFor(page, () => !!navigator.serviceWorker.controller && !!window.SpellforgeDash, null, 45000, 'the live worker');
  await sleep(3000);
  await page.close();
  page = await ctx.newPage();
  await page.goto(`${O}${BASE}`);
  await waitFor(page, () => !!navigator.serviceWorker.controller && !!window.SpellforgeDash, null, 30000, 'the live launcher');
  const seeded = await page.evaluate(seedLive, { live: BASE, cards: CARDS, markerUrl: `${O}/__cc/img/sfn-ci-marker.txt`, markerBody: 'live cache marker (CI only)' });
  await page.close();
  // The live launcher opens once more with that data (it may tidy its own storage now, before
  // the snapshot), as it would on a friend's device before the deploy.
  page = await ctx.newPage();
  await page.goto(`${O}${BASE}`);
  await waitFor(page, () => !!window.SpellforgeDash && !document.body.classList.contains('loading'), null, 30000, 'the live launcher with the seeded data');
  await sleep(2500);
  await page.close();
  return seeded;
}

/** From a page outside the app's folder: update the registration until the new worker is active. */
async function updateWorker(blank, shell) {
  return waitFor(
    blank,
    async (shell) => {
      const reg = await navigator.serviceWorker.getRegistration('/spellforge-phone/');
      if (!reg) return false;
      await reg.update().catch(() => {});
      const names = await caches.keys();
      return !reg.installing && !reg.waiting && !!reg.active && reg.active.state === 'activated' && names.includes(`sfn-shell-${shell}`);
    },
    shell,
    60000,
    'the new worker to take over the registration',
  );
}

const srv = await startServer({ liveDir: LIVE_DIR, nextDir: LIVE_DIR, base: BASE });
const O = srv.origin;
const browser = await chromium.launch();
const errors = [];
const watch = (ctx) =>
  ctx.on('page', (p) => {
    p.on('pageerror', (e) => errors.push(`${new URL(p.url()).pathname}: ${String(e.message || e).slice(0, 200)}`));
    p.on('dialog', (d) => d.dismiss().catch(() => {}));
  });
try {
  // ---------------------------------------------------------------- device 1: launcher first
  console.log(`\n=== device 1: the live app, then the new app at ${BASE} ===`);
  const ctx = await browser.newContext();
  watch(ctx);
  const seeded = await liveDevice(ctx, O);
  check('live app has cards (seeded through its own code)', CARDS.slice(0, 3).every((k) => seeded.libraryKeys.includes(k)), seeded.libraryKeys.join(', '));
  const blank = await ctx.newPage();
  await blank.goto(`${O}/ci-blank.html`);
  // Sync was connected on this device (a made-up key; auto off, so nothing calls GitHub).
  const SYNC = JSON.stringify({ token: `ghp_${'x'.repeat(36)}`, owner: 'someone', name: 'spellforge-sync', device: 'Phone', auto: false });
  await blank.evaluate((v) => (localStorage.setItem('sf-sync', v), localStorage.setItem('sf-sync-state', JSON.stringify({ base: { 'card:Gone': 'abc' }, head: 'x' }))), SYNC);
  const before = await blank.evaluate(dumpLiveState, { liveDbs: LIVE_DBS });
  const liveCards = Object.fromEntries((before.idb.spellforge?.stores.cards.rows || []).map(([k, v]) => [k, v.json]));

  // The deploy.
  srv.setNext(MAIN_DIR);
  let page = await ctx.newPage();
  await page.goto(`${O}${BASE}`);
  await updateWorker(blank, mainShell);
  check('the new worker took over the same registration', true);
  // The launcher (reloaded into the new version) copies the old app's storage.
  const end = Date.now() + 120000;
  let report = null;
  while (!report && Date.now() < end) {
    await page.goto(`${O}${BASE}`).catch(() => {});
    report = await waitFor(page, () => window.__sfnMigration && window.__sfnMigration.last && JSON.parse(JSON.stringify(window.__sfnMigration.last)), null, 20000, 'the copy report').catch(() => null);
  }
  check('the launcher copied the old app\'s storage and checked it', report && report.status === 'done', report ? `status ${report.status}` : 'no report');
  await page.goto(`${O}${BASE}`);
  await waitFor(page, () => !!navigator.serviceWorker.controller && !!window.SpellforgeDash, null, 30000, 'the new launcher');
  const info = await page.evaluate(async () => {
    const reqP = (r) => new Promise((res, rej) => ((r.onsuccess = () => res(r.result)), (r.onerror = () => rej(r.error))));
    const db = await reqP(window.__sfn.realIndexedDB.open('spellforge-next'));
    const all = async (s) => (db.objectStoreNames.contains(s) ? reqP(db.transaction(s).objectStore(s).getAll()) : []);
    const out = { cards: (await all('cards')).map((c) => [c.key, c.raw]), history: (await all('history')).length, trash: (await all('trash')).length, templates: (await all('templates')).length, frames: (await all('frames')).length, fonts: (await all('fonts')).length };
    db.close();
    out.listed = (await window.SpellforgeNextStore.list()).map((r) => r.key);
    out.title = document.title;
    out.ctl = navigator.serviceWorker.controller.scriptURL;
    out.manifest = await (await fetch('manifest.webmanifest')).json();
    out.autorun = await (await fetch('__spellforge/migrate/autorun.js')).text();
    out.bodyText = document.body.innerText;
    out.fav = localStorage.getItem('sf-favorites');
    out.sync = localStorage.getItem('sf-sync');
    out.syncState = localStorage.getItem('sf-sync-state');
    out.syncOn = !!(window.SpellforgeSync && window.SpellforgeSync.config());
    return out;
  });
  const got = Object.fromEntries(info.cards);
  const keys = Object.keys(liveCards);
  const differ = keys.filter((k) => got[k] !== liveCards[k]);
  check('every old card is in the new app with identical text', keys.length >= 3 && !differ.length, `${keys.length} old, ${info.cards.length} new${differ.length ? `; differ: ${differ.join(', ')}` : ''}`);
  check('older versions, deleted card, template, frame and font came over', info.history >= 1 && info.trash >= 1 && info.templates >= 1 && info.frames >= 1 && info.fonts >= 1, `history ${info.history}, trash ${info.trash}, templates ${info.templates}, frames ${info.frames}, fonts ${info.fonts}`);
  check('the new launcher lists the cards', keys.every((k) => info.listed.includes(k)), info.listed.join(', '));
  check('settings came over (favorites)', info.fav === before.ls['sf-favorites'], info.fav ? 'copied' : 'missing');
  check('Sync stays connected (same key, kept on this device only)', info.sync === SYNC && info.syncOn, info.syncOn ? 'on' : 'off');
  check("Sync starts from a fresh compare (the old record of the last sync isn't taken)", info.syncState === null, info.syncState ? 'taken' : 'not taken');
  check('the page is controlled by the same worker address', info.ctl === `${O}${BASE}sw.js`, info.ctl);
  check('install name and id are the old app\'s', info.manifest.name === 'Spellforge' && info.manifest.id === './' && info.manifest.start_url === './', JSON.stringify({ name: info.manifest.name, id: info.manifest.id }));
  check('no test-version wording on the launcher', info.title === 'Spellforge' && !/test version|Spellforge Test/i.test(info.bodyText), info.title);
  check("no \"Delete this version's copy\" button", !info.autorun.includes('data-act="delete">'));

  // The editor opens with the copied cards.
  await page.goto(`${O}${BASE}creator/?open=${encodeURIComponent(CARDS[0])}`);
  const ed = await waitFor(page, () => Array.isArray(window.__sfLibrary) && window.__sfLibrary.length && { path: location.pathname, keys: window.__sfLibrary.map(([k]) => k) }, null, 45000, 'the editor');
  check('the editor opens with the copied cards', ed.path === `${BASE}creator/` && keys.every((k) => ed.keys.includes(k)), ed.keys.join(', '));
  await page.close();

  // The old app's data is exactly as it was.
  const after = await blank.evaluate(dumpLiveState, { liveDbs: LIVE_DBS });
  const changedStores = [];
  for (const db of new Set([...Object.keys(before.idb), ...Object.keys(after.idb)]))
    for (const s of new Set([...Object.keys(before.idb[db]?.stores || {}), ...Object.keys(after.idb[db]?.stores || {})]))
      if (JSON.stringify(before.idb[db]?.stores?.[s]) !== JSON.stringify(after.idb[db]?.stores?.[s])) changedStores.push(`${db}/${s}`);
  if (JSON.stringify(after.idb) !== JSON.stringify(before.idb) && !changedStores.length) changedStores.push('database list or versions');
  check("the old app's databases are unchanged", !changedStores.length, changedStores.join(', '));
  const changedKeys = [...new Set([...Object.keys(before.ls), ...Object.keys(after.ls)])].filter((k) => before.ls[k] !== after.ls[k]);
  check("the old app's settings are unchanged", !changedKeys.length, changedKeys.join(', '));
  const oldCaches = (d) => Object.fromEntries(Object.entries(d.caches).filter(([n]) => !n.startsWith('sfn-')));
  check("the old app's caches are unchanged (kept for going back)", JSON.stringify(oldCaches(after)) === JSON.stringify(oldCaches(before)), after.cacheNames.join(', '));
  await ctx.close();

  // ---------------------------------------------------------------- device 2: editor first
  console.log('\n=== device 2: an old page opens the editor right after the deploy ===');
  srv.setNext(LIVE_DIR);
  const ctx2 = await browser.newContext();
  watch(ctx2);
  await liveDevice(ctx2, O);
  const blank2 = await ctx2.newPage();
  await blank2.goto(`${O}/ci-blank.html`);
  srv.setNext(MAIN_DIR);
  await updateWorker(blank2, mainShell);
  const p2 = await ctx2.newPage();
  await p2.goto(`${O}${BASE}creator/`);
  check('the editor sends it to the launcher before the first copy', new URL(p2.url()).pathname === BASE, new URL(p2.url()).pathname);
  const r2 = await waitFor(p2, () => window.__sfnMigration && window.__sfnMigration.last && JSON.parse(JSON.stringify(window.__sfnMigration.last)), null, 120000, 'the copy report').catch(() => null);
  check('the launcher then copied the cards', r2 && r2.status === 'done', r2 ? `status ${r2.status}` : 'no report');
  await p2.goto(`${O}${BASE}creator/`);
  check('after the copy the editor opens', new URL(p2.url()).pathname === `${BASE}creator/`, new URL(p2.url()).pathname);
  await ctx2.close();
} catch (err) {
  check('run finished', false, String(err.message || err).split('\n')[0]);
} finally {
  await browser.close();
  await srv.close();
}
if (errors.length) console.log(`page errors:\n  ${errors.slice(0, 20).join('\n  ')}`);
check('no page errors', errors.length === 0, `${errors.length}`);
console.log(`\n${failures ? `${failures} FAILED` : 'all passed'}`);
process.exit(failures ? 1 : 0);

/*
 * Review item S11, in a real browser: the test version (web-next) sits beside the CURRENT live
 * web app on one site and leaves it exactly as it was.
 *
 *   LIVE_DIR=<checkout of Drazzurr/spellforge-phone> node test/web-next/s11.mjs
 *   (BASES=/spellforge-phone/next/,/spellforge-next/ by default; each gets its own build and browser)
 *
 * For each base:
 *  1. The live app is visited first, so its service worker installs (and fills its sf-shell cache).
 *     Live storage is seeded the way the live app writes it: cards with an older version, a deleted
 *     card and an auto-save in IndexedDB 'spellforge' (through the live app's own host.js), a
 *     template, a My frames style and a My font in the other three live databases, sf-* and Card
 *     Conjurer settings in localStorage, and a file in the live Card Conjurer cache.
 *  2. Snapshot: the four live databases (version, every record, binary values hashed), every
 *     localStorage key that isn't sfn:, every cache that isn't sfn-* (each entry's body hashed),
 *     the service worker registrations.
 *  3. The test version's launcher, then its editor, are opened.
 *  4. Checks: the test version's pages are controlled by its own registration (not the live one);
 *     the live registration still exists with its scope; the live databases, keys and caches are
 *     byte-identical; nothing new was made under a live name; the migrated cards are in
 *     spellforge-next with identical text; a live Card Conjurer file is read from the live cache
 *     without changing it; an update of the test version reaches a returning visitor; the live
 *     app still loads and lists its cards.
 * Prints text only (no screenshots, no Card Conjurer files kept).
 */
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const LIVE_DIR = path.resolve(process.env.LIVE_DIR || path.join(repo, '..', 'spellforge-phone'));
const BASES = (process.env.BASES || '/spellforge-phone/next/,/spellforge-next/').split(',').map((s) => s.trim()).filter(Boolean);
const LIVE = '/spellforge-phone/';
const LIVE_DBS = ['spellforge', 'spellforge-studio', 'spellforge-frames', 'spellforge-fonts'];
const CARDS = ['Shadow Monarch', 'Igris, Blood-Red Commander', 'Beru, Ant King', 'Test Card 4'];
const MARKER_PATH = 'img/sfn-ci-marker.txt';
const MARKER_BODY = 'live cache marker (CI only)';

let failures = 0;
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok });
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Polls fn in the page until it returns something truthy (survives the page reloading meanwhile). */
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

function build(base, out, note = '') {
  const log = execFileSync(process.execPath, [path.join(repo, 'web-next', 'build.js')], { env: { ...process.env, BASE: base, OUT: out, BUILD_NOTE: note }, encoding: 'utf8' });
  process.stdout.write(log);
  return JSON.parse(fs.readFileSync(path.join(out, 'build-info.json'), 'utf8')).shell;
}

// ------------------------------------------------------------------ in-page helpers
/** Everything of the live app's that must not change, as one canonical JSON string. */
async function dumpLiveState({ liveDbs }) {
  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const sha = async (buf) => hex(await crypto.subtle.digest('SHA-256', buf));
  async function canon(v) {
    if (v instanceof Blob) return { $blob: v.type, size: v.size, sha: await sha(await v.arrayBuffer()) };
    if (v instanceof ArrayBuffer) return { $ab: await sha(v) };
    if (ArrayBuffer.isView(v)) return { $view: v.constructor.name, sha: await sha(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)) };
    if (v instanceof Date) return { $date: v.getTime() };
    if (Array.isArray(v)) return Promise.all(v.map(canon));
    if (v && typeof v === 'object') {
      const o = {};
      for (const k of Object.keys(v).sort()) o[k] = await canon(v[k]);
      return o;
    }
    return v;
  }
  const reqP = (r) => new Promise((res, rej) => ((r.onsuccess = () => res(r.result)), (r.onerror = () => rej(r.error))));
  const out = { idb: {}, ls: {}, caches: {}, dbNames: [], cacheNames: [] };
  const names = (await indexedDB.databases()).map((d) => d.name).sort();
  out.dbNames = names;
  for (const name of liveDbs) {
    if (!names.includes(name)) {
      out.idb[name] = null;
      continue;
    }
    const db = await reqP(indexedDB.open(name)); // no version: opens as it is, never upgrades
    const entry = { version: db.version, stores: {} };
    for (const s of [...db.objectStoreNames].sort()) {
      const st = db.transaction(s, 'readonly').objectStore(s);
      const [keys, vals] = await Promise.all([reqP(st.getAllKeys()), reqP(st.getAll())]);
      entry.stores[s] = { keyPath: st.keyPath, autoIncrement: st.autoIncrement, rows: await canon(keys.map((k, i) => [k, vals[i]])) };
    }
    db.close();
    out.idb[name] = entry;
  }
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k.startsWith('sfn:')) out.ls[k] = localStorage.getItem(k);
  }
  out.ls = Object.fromEntries(Object.entries(out.ls).sort(([a], [b]) => (a < b ? -1 : 1)));
  out.cacheNames = (await caches.keys()).sort();
  for (const name of out.cacheNames) {
    if (name.startsWith('sfn-')) continue;
    const c = await caches.open(name); // exists (listed above), so this doesn't create anything
    const rows = [];
    for (const req of await c.keys()) {
      const res = await c.match(req);
      rows.push([req.url, res.status, [...res.headers].sort(), await sha(await res.arrayBuffer())]);
    }
    out.caches[name] = rows.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  }
  out.registrations = (await navigator.serviceWorker.getRegistrations()).map((r) => ({ scope: r.scope, script: (r.active || r.waiting || r.installing)?.scriptURL || null })).sort((a, b) => (a.scope < b.scope ? -1 : 1));
  return out;
}

async function seedLive({ live, cards, markerUrl, markerBody }) {
  const load = (src) =>
    new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = res;
      s.onerror = () => rej(new Error(`could not load ${src}`));
      document.head.appendChild(s);
    });
  const reqP = (r) => new Promise((res, rej) => ((r.onsuccess = () => res(r.result)), (r.onerror = () => rej(r.error))));
  const presets = (await (await fetch(`${live}__spellforge/presets.json`)).json()).presets;
  const card = (i, title) => {
    const p = JSON.parse(JSON.stringify(presets[i % presets.length].card));
    p.text = { ...p.text, title: { ...(p.text?.title || {}), text: title } };
    p.sfKey = title;
    return p;
  };
  // The live editor's own storage host, as the live editor page loads it.
  window.__SF_BASE__ = live;
  window.__sfLibrary = [];
  await load(`${live}__spellforge/host.js`);
  const host = window.spellforgeHost;
  cards.forEach((n, i) => host.librarySet(n, JSON.stringify(card(i, n))));
  await host.flush();
  await new Promise((r) => setTimeout(r, 30));
  host.librarySet(cards[0], JSON.stringify({ ...card(0, cards[0]), sfNote: 'edited once' })); // an older version
  host.libraryRemove(cards[3]); // a deleted card
  host.autosave(JSON.stringify({ ...card(1, cards[1]), sfNote: 'unsaved edit' }));
  await host.flush();

  // The other three live databases, with the live app's own layouts.
  const put = async (name, store, rec) => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open(name, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(store, { keyPath: 'id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    await new Promise((res, rej) => {
      const t = db.transaction(store, 'readwrite');
      t.objectStore(store).put(rec);
      t.oncomplete = res;
      t.onerror = () => rej(t.error);
    });
    db.close();
  };
  await put('spellforge-studio', 'templates', { id: 'tpl-ci-1', name: 'CI template', createdAt: Date.now(), card: card(2, 'Template card') });
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mP8z8Dwn4GBgYGJAQoAACMDAf+3cMQAAAAASUVORK5CYII='), (c) => c.charCodeAt(0));
  const pngUrl = `data:image/png;base64,${btoa(String.fromCharCode(...png))}`;
  // My frames' record shape (myframes.js), plus a binary field so binary values are compared too.
  await put('spellforge-frames', 'styles', { id: 'sci1', name: 'CI frame', createdAt: Date.now(), frame: pngUrl, pt: null, crown: null, thumb: pngUrl, ciBlob: new Blob([png], { type: 'image/png' }) });
  // My fonts' record shape (fonts.js), with a real font file (Manrope, OFL, shipped with the live app).
  const woff = new Uint8Array(await (await fetch(`${live}__spellforge/fonts/manrope.woff2`)).arrayBuffer());
  let bin = '';
  for (let i = 0; i < woff.length; i += 0x8000) bin += String.fromCharCode(...woff.subarray(i, i + 0x8000));
  await put('spellforge-fonts', 'fonts', { id: 'ci-font', name: 'CI Font', createdAt: Date.now(), faces: [{ weight: 400, italic: false, file: 'manrope.woff2', data: `data:font/woff2;base64,${btoa(bin)}` }] });

  // Settings the live app and Card Conjurer keep.
  localStorage.setItem('sf-favorites', JSON.stringify([cards[1]]));
  localStorage.setItem('sf-decks', JSON.stringify([{ id: 'd1', name: 'CI deck', cards: [cards[0]] }]));
  localStorage.setItem('sf-dash-prefs', JSON.stringify({ view: 'grid' }));
  localStorage.setItem('autoFrame', 'true');
  localStorage.setItem('high-res', 'false');
  localStorage.setItem('sf-sync', JSON.stringify({ owner: 'ci', repo: 'ci', token: 'not-a-real-token' }));

  // A Card Conjurer file the live app already downloaded (the test version may read it, never change it).
  const cc = await caches.keys().then((k) => k.find((n) => n.startsWith('sf-cc-')));
  const c = await caches.open(cc || `sf-cc-${'50961f62af7f'}`);
  await c.put(markerUrl, new Response(markerBody, { headers: { 'content-type': 'text/plain' } }));
  return { libraryKeys: host.libraryKeys() };
}

// ------------------------------------------------------------------ one base
function diffKeys(a, b) {
  const out = [];
  for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) if (JSON.stringify(a?.[k]) !== JSON.stringify(b?.[k])) out.push(k);
  return out;
}

async function runBase(base) {
  console.log(`\n=== test version at ${base} (live app at ${LIVE}) ===`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfn-s11-'));
  const distA = path.join(tmp, 'a');
  const distB = path.join(tmp, 'b');
  const verA = build(base, distA);
  const verB = build(base, distB, 'update-check');
  check('two builds give two versions', verA !== verB, `${verA} / ${verB}`);
  const srv = await startServer({ liveDir: LIVE_DIR, nextDir: distA, base });
  const O = srv.origin;
  const browser = await chromium.launch();
  const ctx = await browser.newContext();
  const errors = [];
  ctx.on('page', (p) => {
    // Text only: the message and where it was thrown (file:line, no page content).
    p.on('pageerror', (e) => errors.push(`${new URL(p.url()).pathname}: ${String(e.message || e).slice(0, 200)} @ ${String(e.stack || '').split('\n').slice(1, 4).map((l) => l.trim().replace(/^at /, '').replace(/https?:\/\/[^/]+/g, '')).join(' < ')}`));
    p.on('dialog', (d) => d.dismiss().catch(() => {}));
  });
  const markerUrl = `${O}/__cc/${MARKER_PATH}`;
  try {
    // 1. The live app first: its worker installs and takes the page.
    // (The live worker reloads its launcher when it activates, so this page may navigate meanwhile.)
    let page = await ctx.newPage();
    await page.goto(`${O}${LIVE}`);
    await waitFor(page, () => !!navigator.serviceWorker.controller && !!window.SpellforgeDash, null, 45000, 'the live worker');
    await sleep(3000);
    await page.close();
    page = await ctx.newPage();
    await page.goto(`${O}${LIVE}`);
    await waitFor(page, () => !!navigator.serviceWorker.controller && !!window.SpellforgeDash, null, 30000, 'the live launcher');
    const liveCtl = await page.evaluate(() => navigator.serviceWorker.controller.scriptURL);
    check('live app is controlled by its own worker', liveCtl === `${O}${LIVE}sw.js`, liveCtl);
    const seeded = await page.evaluate(seedLive, { live: LIVE, cards: CARDS, markerUrl, markerBody: MARKER_BODY });
    check('live library seeded through the live app', CARDS.slice(0, 3).every((k) => seeded.libraryKeys.includes(k)), seeded.libraryKeys.join(', '));
    await page.close();
    // The live launcher opens with that data (it may tidy its own storage now, before the snapshot).
    page = await ctx.newPage();
    await page.goto(`${O}${LIVE}`);
    await waitFor(page, () => !!window.SpellforgeDash && !document.body.classList.contains('loading'), null, 30000, 'the live launcher with the seeded data');
    await sleep(2500);
    await page.close();

    // 2. Snapshot from a neutral page outside both apps' folders.
    const blank = await ctx.newPage();
    await blank.goto(`${O}/ci-blank.html`);
    const before = await blank.evaluate(dumpLiveState, { liveDbs: LIVE_DBS });
    check('snapshot has the four live databases', LIVE_DBS.every((n) => before.idb[n]), Object.keys(before.idb).filter((n) => before.idb[n]).join(', '));
    check('snapshot has a live shell cache', before.cacheNames.some((n) => n.startsWith('sf-shell-')), before.cacheNames.join(', '));
    check('snapshot has the live registration', before.registrations.some((r) => r.scope === `${O}${LIVE}`), before.registrations.map((r) => r.scope).join(', '));
    const liveCards = Object.fromEntries((before.idb.spellforge.stores.cards.rows || []).map(([k, v]) => [k, v.json]));

    // 3. The test version's launcher: its worker installs, the migration copies the live cards.
    page = await ctx.newPage();
    await page.goto(`${O}${base}`);
    const report = await waitFor(page, () => window.__sfnMigration && window.__sfnMigration.last && JSON.parse(JSON.stringify(window.__sfnMigration.last)), null, 120000, 'the migration report');
    check('migration ran and checked itself', report.status === 'done', `status ${report.status}${report.error ? `, ${report.error}` : ''}${report.stats ? `, stats ${JSON.stringify(report.stats)}` : ''}`);
    await waitFor(page, () => navigator.serviceWorker.ready.then(() => true), null, 30000, 'the test version worker');
    await page.goto(`${O}${base}`);
    await waitFor(page, () => !!navigator.serviceWorker.controller && !!window.SpellforgeDash, null, 30000, 'a controlled launcher');
    await waitFor(page, () => localStorage.getItem('sf-favorites') != null, null, 30000, 'settings from the live app');
    const ctl = await page.evaluate(async () => ({ script: navigator.serviceWorker.controller.scriptURL, scope: (await navigator.serviceWorker.getRegistration(location.href))?.scope }));
    check('test version pages are controlled by its own worker', ctl.script === `${O}${base}sw.js`, ctl.script);
    check('test version registration has its own scope', ctl.scope === `${O}${base}`, ctl.scope);
    const next = await page.evaluate(async () => {
      const reqP = (r) => new Promise((res, rej) => ((r.onsuccess = () => res(r.result)), (r.onerror = () => rej(r.error))));
      const db = await reqP(window.__sfn.realIndexedDB.open('spellforge-next'));
      const all = async (s) => (db.objectStoreNames.contains(s) ? reqP(db.transaction(s).objectStore(s).getAll()) : []);
      const out = { cards: (await all('cards')).map((c) => [c.key, c.raw]), history: (await all('history')).length, trash: (await all('trash')).length, templates: (await all('templates')).length, frames: (await all('frames')).length, fonts: (await all('fonts')).length };
      db.close();
      out.listed = (await window.SpellforgeNextStore.list()).map((r) => r.key);
      out.fav = localStorage.getItem('sf-favorites'); // read through sfn-env.js: the sfn: copy
      const res = await fetch(`${window.location.pathname}${'img/sfn-ci-marker.txt'}`);
      out.marker = { status: res.status, body: await res.text() };
      return out;
    });
    const nextCards = Object.fromEntries(next.cards);
    const live3 = Object.keys(liveCards);
    check('every live card is in spellforge-next with identical text', live3.length >= 3 && live3.every((k) => nextCards[k] === liveCards[k]), `${live3.length} live, ${next.cards.length} copied`);
    check('older versions, deleted card, template, frame and font were copied', next.history >= 1 && next.trash >= 1 && next.templates >= 1 && next.frames >= 1 && next.fonts >= 1, `history ${next.history}, trash ${next.trash}, templates ${next.templates}, frames ${next.frames}, fonts ${next.fonts}`);
    check('the test version lists the migrated cards', live3.every((k) => next.listed.includes(k)), next.listed.join(', '));
    check("live settings were picked up under sfn: (favorites)", next.fav === before.ls['sf-favorites'], next.fav ? 'copied' : 'missing');
    check('a live Card Conjurer file is read from the live cache (no download)', next.marker.status === 200 && next.marker.body === MARKER_BODY, `HTTP ${next.marker.status}`);

    // The settings panel (migration rows) loads.
    const panel = await page.evaluate(async () => {
      const f = document.createElement('iframe');
      f.src = '__spellforge/migrate/runner.html?panel';
      document.body.appendChild(f);
      await new Promise((r) => (f.onload = r));
      await new Promise((r) => setTimeout(r, 1500));
      const d = f.contentDocument;
      const out = { buttons: [...d.querySelectorAll('button')].map((b) => b.textContent.trim()), status: d.querySelector('.sf-migrate-status')?.textContent || '', accept: d.querySelector('.sf-migrate-restore input[type=file]')?.accept || '' };
      f.remove();
      return out;
    });
    check('Settings panel has Copy again and Delete this version\'s copy', panel.buttons.includes('Copy again') && panel.buttons.includes("Delete this version's copy") && panel.buttons.includes('Back up everything'), `${panel.buttons.join(' | ')}; "${panel.status.slice(0, 120)}"`);
    check('the restore picker accepts .zip and .sfbackup files', /\.zip\b/.test(panel.accept) && /\.sfbackup\b/.test(panel.accept), panel.accept);

    // A zip backup as the current app makes it (Settings > Backup: README.txt plus the .sfbackup
    // inside) restores in the test version. Restoring writes only spellforge-next, add-only.
    const zipRestore = await page.evaluate(async () => {
      const f = document.createElement('iframe');
      f.src = '__spellforge/migrate/runner.html';
      document.body.appendChild(f);
      await new Promise((r) => (f.onload = r));
      const w = f.contentWindow;
      const M = w.SpellforgeMigrate;
      const out = { zipLoaded: !!(M && M.zip) };
      try {
        const text = await (await M.backup.createBackup({ app: 'spellforge-web' })).blob.text();
        const sink = M.zip.blobSink();
        const zw = M.zip.createWriter(sink);
        await zw.add('README.txt', 'Spellforge backup');
        await zw.add('Spellforge backup 2026-12-15.sfbackup', text);
        await zw.finish();
        const zip = new w.File([sink.blob()], 'Spellforge backup 2026-12-15.zip', { type: 'application/zip' });
        const res = await M.restoreFile(zip, { targetName: 'spellforge-next' });
        out.status = res.report.status;
        out.missing = (res.report.verify && res.report.verify.missing) || null;
      } catch (err) {
        out.error = String((err && err.message) || err);
      }
      f.remove();
      out.listed = (await window.SpellforgeNextStore.list()).map((r) => r.key);
      return out;
    });
    check('a zip backup from the current app restores in the test version', zipRestore.zipLoaded && zipRestore.status === 'done' && CARDS.slice(0, 3).every((k) => zipRestore.listed.includes(k)), zipRestore.error || `status ${zipRestore.status}${zipRestore.missing ? `, missing ${JSON.stringify(zipRestore.missing).slice(0, 200)}` : ''}`);

    // Settings > Backup in the test version: the same zip as the main app's (README.txt plus the
    // .sfbackup), made without loading the main app's backup files, and it imports back add-only.
    const zipRoundTrip = await page.evaluate(async () => {
      const out = { shim: !!(window.SpellforgeBackupZip && window.SpellforgeBackupZip.exportBackup && window.SpellforgeBackupZip.pickAndImport) };
      const said = [];
      const ctx = { A: { platform: 'web' }, ask: async (title, buttons, detail) => (said.push(`${title}: ${detail || ''}`), 'go'), toast: (m) => said.push(m) };
      const picker = window.showSaveFilePicker;
      const make = URL.createObjectURL;
      let blob = null;
      window.showSaveFilePicker = undefined;
      URL.createObjectURL = (b) => ((blob = b), make.call(URL, b));
      try {
        const summary = await window.SpellforgeBackupZip.exportBackup(ctx);
        out.summary = summary;
        const w = document.querySelector('iframe[src$="migrate/runner.html"]').contentWindow;
        out.entries = blob ? (await w.SpellforgeMigrate.zip.entries(blob)).map((e) => e.name) : [];
        out.loadedMainFiles = [...document.scripts].some((x) => /sfm-|backup-zip\.js/.test(x.src));
        const first = await window.SpellforgeBackupZip.importBackup(ctx, new File([blob], 'Spellforge backup.zip', { type: 'application/zip' }));
        out.first = first && first.added;
        const again = await window.SpellforgeBackupZip.importBackup(ctx, new File([blob], 'Spellforge backup.zip', { type: 'application/zip' }));
        out.again = again && again.added;
      } catch (err) {
        out.error = String((err && err.message) || err);
      } finally {
        window.showSaveFilePicker = picker;
        URL.createObjectURL = make;
      }
      out.said = said.slice(-4);
      out.listed = (await window.SpellforgeNextStore.list()).map((r) => r.key);
      return out;
    });
    check('Settings > Backup makes a zip like the main app\'s', zipRoundTrip.shim && !zipRoundTrip.loadedMainFiles && zipRoundTrip.summary && zipRoundTrip.summary.cards >= 3 && zipRoundTrip.entries.includes('README.txt') && zipRoundTrip.entries.some((n) => /\.sfbackup$/.test(n)), zipRoundTrip.error || JSON.stringify({ summary: zipRoundTrip.summary, entries: zipRoundTrip.entries, said: zipRoundTrip.said }).slice(0, 400));
    check('importing that zip adds nothing twice and keeps every card', zipRoundTrip.again === 0 && CARDS.slice(0, 3).every((k) => zipRoundTrip.listed.includes(k)), zipRoundTrip.error || JSON.stringify({ first: zipRoundTrip.first, again: zipRoundTrip.again, said: zipRoundTrip.said }).slice(0, 400));

    // 4. The editor (new editor on the new engine) with a migrated card.
    const ed = await ctx.newPage();
    await ed.goto(`${O}${base}creator/?open=${encodeURIComponent(CARDS[0])}`);
    await ed.waitForFunction(() => window.spellforgeHost && window.__SF_EDITOR__, null, { timeout: 30000 });
    const edInfo = await ed.evaluate(() => ({ keys: window.spellforgeHost.libraryKeys(), opened: window.spellforgeHost.libraryGet(new URLSearchParams(location.search).get('open')), ctl: navigator.serviceWorker.controller?.scriptURL, cfg: window.__SF_EDITOR__.settingsPrefix }));
    check('editor page is served by the test version and reads spellforge-next', edInfo.ctl === `${O}${base}sw.js` && CARDS.slice(0, 3).every((k) => edInfo.keys.includes(k)) && edInfo.opened === liveCards[CARDS[0]], `${edInfo.keys.length} cards, settingsPrefix ${edInfo.cfg}`);
    let editorUp = false;
    try {
      await ed.waitForFunction(() => !!window.spellforgeEditor, null, { timeout: 90000 });
      editorUp = true;
    } catch {}
    console.log(`INFO  new editor mounted: ${editorUp ? 'yes' : 'no (needs Card Conjurer files from GitHub; storage checks still apply)'}`);
    await sleep(5000); // let auto-save and settings writes land
    await ed.close();
    await page.close();

    // 5. Everything of the live app's is as it was.
    const after = await blank.evaluate(dumpLiveState, { liveDbs: LIVE_DBS });
    for (const n of LIVE_DBS) check(`live database ${n} is byte-identical (version ${before.idb[n]?.version})`, JSON.stringify(before.idb[n]) === JSON.stringify(after.idb[n]), diffKeys(before.idb[n]?.stores, after.idb[n]?.stores).join(', '));
    const lsDiff = diffKeys(before.ls, after.ls);
    check('every non-sfn localStorage key is byte-identical (none added or removed)', lsDiff.length === 0, lsDiff.length ? `changed: ${lsDiff.join(', ')}` : `${Object.keys(before.ls).length} keys`);
    const liveCachesBefore = before.cacheNames.filter((n) => !n.startsWith('sfn-'));
    const liveCachesAfter = after.cacheNames.filter((n) => !n.startsWith('sfn-'));
    check('no live cache was added or deleted', JSON.stringify(liveCachesBefore) === JSON.stringify(liveCachesAfter), `${liveCachesBefore.join(', ')} -> ${liveCachesAfter.join(', ')}`);
    const cDiff = diffKeys(before.caches, after.caches);
    check('every live cache entry is byte-identical', cDiff.length === 0, cDiff.length ? cDiff.join(', ') : `${liveCachesBefore.length} caches`);
    const ownCaches = after.cacheNames.filter((n) => !before.cacheNames.includes(n));
    check("the test version's caches are all sfn-*", ownCaches.length > 0 && ownCaches.every((n) => n.startsWith('sfn-')), ownCaches.join(', '));
    const newDbs = after.dbNames.filter((n) => !before.dbNames.includes(n));
    check('the only new databases are spellforge-next*', newDbs.includes('spellforge-next') && newDbs.every((n) => n === 'spellforge-next' || n === 'spellforge-next-catalog'), newDbs.join(', '));
    const regs = after.registrations;
    check('the live registration still exists with its scope', regs.some((r) => r.scope === `${O}${LIVE}` && r.script === `${O}${LIVE}sw.js`), regs.map((r) => `${r.scope} -> ${r.script}`).join('; '));
    check("the test version's registration has only its own folder", regs.some((r) => r.scope === `${O}${base}` && r.script === `${O}${base}sw.js`) && regs.length === 2, regs.map((r) => r.scope).join(', '));

    // 6. An update of the test version reaches a returning visitor.
    srv.setNext(distB);
    page = await ctx.newPage();
    await page.goto(`${O}${base}`);
    let updated = false;
    try {
      await waitFor(page, async ([a, b]) => {
        const k = await caches.keys();
        return k.includes(`sfn-shell-${b}`) && !k.includes(`sfn-shell-${a}`) && !!navigator.serviceWorker.controller;
      }, [verA, verB], 60000, 'the update');
      updated = true;
    } catch (err) {
      console.log(`INFO  ${err.message}`);
    }
    check('an update reaches a returning visitor (new shell active, old one removed)', updated, `${verA} -> ${verB}`);
    await page.close();
    const after2 = await blank.evaluate(dumpLiveState, { liveDbs: LIVE_DBS });
    check('after the update, live storage and caches are still byte-identical', JSON.stringify({ i: before.idb, l: before.ls, c: before.caches }) === JSON.stringify({ i: after2.idb, l: after2.ls, c: after2.caches }));

    // 7. The live app still loads, with its worker and its cards.
    page = await ctx.newPage();
    await page.goto(`${O}${LIVE}`);
    await waitFor(page, () => !!window.SpellforgeDash && !document.body.classList.contains('loading') && !!navigator.serviceWorker.controller, null, 30000, 'the live launcher afterwards');
    const liveAgain = await page.evaluate(async () => {
      const reqP = (r) => new Promise((res, rej) => ((r.onsuccess = () => res(r.result)), (r.onerror = () => rej(r.error))));
      const db = await reqP(indexedDB.open('spellforge'));
      const keys = await reqP(db.transaction('cards').objectStore('cards').getAllKeys());
      db.close();
      await new Promise((r) => setTimeout(r, 2000));
      return { ctl: navigator.serviceWorker.controller.scriptURL, keys, text: document.body.innerText.slice(0, 4000) };
    });
    check('the live app still loads afterwards, under its own worker', liveAgain.ctl === `${O}${LIVE}sw.js`, liveAgain.ctl);
    check('the live app still has its cards', CARDS.slice(0, 3).every((k) => liveAgain.keys.includes(k)), `${liveAgain.keys.length} cards`);
    console.log(`INFO  live Home shows a seeded card name: ${CARDS.slice(0, 3).some((k) => liveAgain.text.includes(k.split(',')[0])) ? 'yes' : 'no'}`);
    await page.close();
  } finally {
    if (errors.length) {
      console.log(`INFO  page errors (${errors.length}):`);
      for (const e of [...new Set(errors)].slice(0, 15)) console.log(`      ${e}`);
    }
    await browser.close();
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (!fs.existsSync(path.join(LIVE_DIR, 'sw.js'))) {
  console.error(`LIVE_DIR ${LIVE_DIR} is not a checkout of the live web app`);
  process.exit(2);
}
for (const base of BASES) {
  try {
    await runBase(base);
  } catch (err) {
    failures++;
    console.log(`FAIL  ${base}: ${String((err && err.stack) || err).split('\n').slice(0, 4).join(' | ')}`);
  }
}
console.log(`\n${results.length - results.filter((r) => !r.ok).length} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);

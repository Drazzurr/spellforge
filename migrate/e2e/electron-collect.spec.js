'use strict';
/*
 * The desktop (Electron) app's daily storage copy, in a real browser. The editor page
 * replaces window.localStorage with its wrapper (src/inject/bridge-early.js, the real file)
 * that answers library cards from the library folder; the copy must still read the REAL
 * stored values, and must leave the Sync token out. The page-side code is the very code
 * src/main/browser-backup.js runs in the app (its collect()).
 *
 * The page is made up here (page.route), on the test server's own origin, so it has real
 * localStorage and IndexedDB; nothing is added to server.js.
 */
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.join(__dirname, '..', '..');
const bb = require(path.join(REPO, 'src', 'main', 'browser-backup.js'));
const BRIDGE_EARLY = fs.readFileSync(path.join(REPO, 'src', 'inject', 'bridge-early.js'), 'utf8');
const PAGE = '/__electron-collect/';

const card = (title) => JSON.stringify({ frames: [{ name: 'Regular', src: '/img/frames/m15/regular/m15FrameW.png' }], text: { title: { name: 'Title', text: title } } });
const STORED_CARD = card('Shadow Monarch (stored copy)');
const LIBRARY_CARD = card('Shadow Monarch (library copy)');
const LOOSE_CARD = card('Old Loose Card');
const TOKEN = 'ghp_E2ESECRETE2ESECRET';

/** The desktop editor's page: real storage first, then the host and the editor's wrapper. */
async function openEditorPage(page) {
  await page.route(
    (url) => url.pathname.startsWith(PAGE),
    (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head><title>editor</title></head><body></body></html>' }),
  );
  await page.goto(PAGE);
  await page.evaluate(
    async ({ STORED_CARD, LOOSE_CARD, TOKEN }) => {
      localStorage.setItem('sf-sync', JSON.stringify({ token: TOKEN, owner: 'someone', name: 'spellforge-sync', device: 'pc', auto: true }));
      localStorage.setItem('sf-sync-state', JSON.stringify({ last: 'abc' }));
      localStorage.setItem('sf-decks', JSON.stringify([{ id: 'd1', name: 'Shadow Army', cards: [{ key: 'Shadow Monarch', count: 1 }] }]));
      localStorage.setItem('autoFrame', 'M15Regular-1');
      localStorage.setItem('cardKeys', JSON.stringify(['Old Loose Card']));
      localStorage.setItem('Shadow Monarch', STORED_CARD); // also in the library, with other content
      localStorage.setItem('Old Loose Card', LOOSE_CARD); // only here
      localStorage.setItem('ledger-character-1', '{"name":"another app"}');
      await new Promise((res, rej) => {
        const r = indexedDB.open('spellforge-studio', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('templates', { keyPath: 'id' });
        r.onerror = () => rej(r.error);
        r.onsuccess = () => {
          const t = r.result.transaction('templates', 'readwrite');
          t.objectStore('templates').put({ id: 't1', name: 'My Creature Template', card: { frames: [], text: {} } });
          t.oncomplete = () => {
            r.result.close();
            res();
          };
          t.onerror = () => rej(t.error);
        };
      });
    },
    { STORED_CARD, LOOSE_CARD, TOKEN },
  );
  // The desktop host's library (a folder in the app), as the preload exposes it.
  await page.evaluate((LIBRARY_CARD) => {
    const library = { 'Shadow Monarch': LIBRARY_CARD };
    window.spellforgeHost = {
      libraryKeys: () => Object.keys(library),
      libraryGet: (k) => (k in library ? library[k] : null),
      librarySet: (k, v) => (library[k] = v),
      libraryRemove: (k) => delete library[k],
    };
  }, LIBRARY_CARD);
  await page.addScriptTag({ content: BRIDGE_EARLY });
  const shim = await page.evaluate(() => ({
    own: !!Object.getOwnPropertyDescriptor(window, 'localStorage').get,
    proto: !!Object.getOwnPropertyDescriptor(Window.prototype, 'localStorage'),
    card: localStorage.getItem('Shadow Monarch'),
    cardKeys: localStorage.getItem('cardKeys'),
  }));
  // Chromium: localStorage lives on the window itself, and the wrapper now answers for it.
  expect(shim.proto).toBe(false);
  expect(shim.own).toBe(true);
  expect(shim.card).toBe(LIBRARY_CARD);
  expect(shim.cardKeys).toBe(JSON.stringify(['Shadow Monarch']));
}

/** Everything really stored, read without the wrapper (test's own reader). */
const realDump = (page) =>
  page.evaluate(() => {
    const f = document.createElement('iframe');
    f.hidden = true;
    document.body.append(f);
    try {
      const ls = f.contentWindow.localStorage;
      const out = {};
      for (let i = 0; i < ls.length; i++) out[ls.key(i)] = ls.getItem(ls.key(i));
      return JSON.stringify(out);
    } finally {
      f.remove();
    }
  });

/** Runs browser-backup.js's own page code in the page and returns the file's text. */
async function collectFile(page) {
  const chunks = [];
  const exec = (code) => page.evaluate((c) => (0, eval)(c), code);
  const meta = await bb.collect(exec, (text) => chunks.push(text));
  expect(meta.ok).toBe(true);
  expect(chunks.length).toBe(meta.parts);
  expect(await page.evaluate(() => window.__sfBrowserBackup)).toBeUndefined();
  return chunks.join('');
}
/** A format 2 backup's lines: { head, ls, end, rows }. */
function parseLines(text) {
  const lines = text.trimEnd().split('\n').map((l) => JSON.parse(l));
  return { head: lines[0], ls: lines.find((l) => l.t === 'ls'), end: lines[lines.length - 1], rows: lines.filter((l) => l.t === 'r') };
}

test('desktop storage copy reads the real localStorage behind the editor wrapper and leaves the sync token out', async ({ page }) => {
  await openEditorPage(page);
  const before = await realDump(page);
  const text = await collectFile(page);
  expect(text.startsWith('{"format":"spellforge-backup"')).toBe(true);
  expect(text).not.toContain(TOKEN);
  const doc = parseLines(text);
  expect(doc.head.version).toBe(2);
  expect(doc.end.t).toBe('end');
  const ls = doc.ls.values;
  // The stored values, not what the wrapper shows.
  expect(ls.cardKeys).toBe(JSON.stringify(['Old Loose Card']));
  expect(doc.ls.looseCards['Shadow Monarch']).toBe(STORED_CARD);
  expect(doc.ls.looseCards['Old Loose Card']).toBe(LOOSE_CARD);
  expect(ls['sf-decks']).toBe(JSON.stringify([{ id: 'd1', name: 'Shadow Army', cards: [{ key: 'Shadow Monarch', count: 1 }] }]));
  expect(ls.autoFrame).toBe('M15Regular-1');
  expect(ls['sf-sync-state']).toBe(JSON.stringify({ last: 'abc' }));
  const sync = JSON.parse(ls['sf-sync']);
  expect(sync.token).toBeUndefined();
  expect(sync.tokenRemovedForBackup).toBe(true);
  expect(sync.owner).toBe('someone');
  expect(ls['ledger-character-1']).toBeUndefined();
  expect(doc.ls.errors).toEqual([]);
  expect(doc.end.summary.templates).toBe(1);
  expect(doc.rows.filter((r) => r.db === 'spellforge-studio' && r.s === 'templates').length).toBe(1);
  // Read-only: the real storage is exactly as it was, and the wrapper is still in place.
  expect(await realDump(page)).toBe(before);
  expect(JSON.parse(before)['sf-sync']).toContain(TOKEN);
  expect(await page.evaluate(() => localStorage.getItem('Shadow Monarch'))).toBe(LIBRARY_CARD);
});

test('desktop storage copy says so when only the wrapper can be read, and still leaves the sync token out', async ({ page }) => {
  await openEditorPage(page);
  await page.evaluate(() => {
    const make = document.createElement.bind(document);
    document.createElement = (tag, opts) => {
      if (String(tag).toLowerCase() === 'iframe') throw new Error('no frames here');
      return make(tag, opts);
    };
  });
  const text = await collectFile(page);
  expect(text).not.toContain(TOKEN);
  const doc = parseLines(text);
  expect(doc.ls.errors.some((e) => e.where === 'localStorage' && /wrapper/.test(e.message))).toBe(true);
  expect(doc.ls.values['sf-decks']).toBeTruthy();
});

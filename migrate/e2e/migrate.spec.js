'use strict';
/*
 * End to end, in a real browser, with the live web app's own files:
 *  1. Use the live app's code to make cards (with history, a deleted card, an auto-save),
 *     a template, favorites, decks, a My frames style from a real PNG and a My fonts font
 *     from a real font file, plus Card Conjurer settings and a sync key.
 *  2. Open the test version's page on the same site and copy everything across.
 *  3. Check every item arrived with identical content and the live app's storage is
 *     byte-for-byte unchanged and still opens.
 *  4. Back up everything, restore the file on a "new computer" (empty browser), and check
 *     everything is there and nothing was made under the live app's names.
 */
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');

const TARGET = 'spellforge-next';

// Runs in the page: every record of the live app's four databases and all of localStorage.
async function dumpLive() {
  const dbs = ['spellforge', 'spellforge-studio', 'spellforge-frames', 'spellforge-fonts'];
  const names = new Set((await indexedDB.databases()).map((d) => d.name));
  const out = { idb: {}, ls: {} };
  for (const name of dbs) {
    if (!names.has(name)) continue;
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open(name);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    out.idb[name] = {};
    for (const s of db.objectStoreNames) {
      const t = db.transaction(s, 'readonly').objectStore(s);
      const [keys, vals] = await Promise.all([new Promise((r) => (t.getAllKeys().onsuccess = (e) => r(e.target.result))), new Promise((r) => (t.getAll().onsuccess = (e) => r(e.target.result)))]);
      out.idb[name][s] = keys.map((k, i) => [k, vals[i]]);
    }
    db.close();
  }
  for (let i = 0; i < localStorage.length; i++) out.ls[localStorage.key(i)] = localStorage.getItem(localStorage.key(i));
  return JSON.stringify(out);
}

// Runs in the page: the new storage's records.
async function dumpNext(name) {
  const db = await new Promise((res, rej) => {
    const r = indexedDB.open(name);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const out = {};
  for (const s of db.objectStoreNames) out[s] = await new Promise((r) => (db.transaction(s, 'readonly').objectStore(s).getAll().onsuccess = (e) => r(e.target.result)));
  db.close();
  return out;
}

async function seedWithLiveApp(page) {
  page.on('dialog', (d) => (d.type() === 'prompt' ? d.accept('Gold Frame') : d.accept()));
  await page.goto('/live/index.html');
  await page.waitForFunction(() => window.SpellforgeStudio);
  return page.evaluate(async () => {
    const load = (src) =>
      new Promise((res, rej) => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = res;
        s.onerror = () => rej(new Error(`could not load ${src}`));
        document.head.appendChild(s);
      });
    const presets = (await (await fetch('/live/__spellforge/presets.json')).json()).presets;
    const art = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mP8z8Dwn4GBgYGJAQoAACMDAf+3cMQAAAAASUVORK5CYII=';
    const card = (i, title, extra = {}) => Object.assign(JSON.parse(JSON.stringify(presets[i % presets.length].card)), { artSource: art }, extra, { text: { ...presets[i % presets.length].card.text, title: { ...presets[i % presets.length].card.text.title, text: title } } });
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    // The editor's storage host, as the live editor loads it.
    window.__SF_BASE__ = '/live/';
    window.__sfLibrary = [];
    await load('/live/__spellforge/host.js');
    const host = window.spellforgeHost;
    const names = ['Shadow Monarch', 'Igris, Blood-Red Commander', 'Beru, Ant King', 'Test Card 4', 'Test Card 5'];
    names.forEach((n, i) => host.librarySet(n, JSON.stringify(card(i, n, { sfKey: n }))));
    await host.flush();
    for (const e of [2, 3]) {
      await sleep(5);
      host.librarySet(names[0], JSON.stringify(card(0, names[0], { sfKey: names[0], infoNote: `edit ${e}` })));
      await host.flush();
    }
    host.librarySet('Doomed Card', JSON.stringify(card(3, 'Doomed Card')));
    await host.flush();
    host.libraryRemove('Doomed Card');
    await host.flush();
    await host.librarySetThumb(names[1], 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2w==');
    host.autosave(JSON.stringify(card(4, 'Unsaved Work')));
    await host.flush();

    // Studio: template, favorites; decks and a collection.
    const studio = window.SpellforgeStudio;
    await studio.saveTemplate({ name: 'My Creature Template', card: card(5, 'Template') });
    studio.setFavorite(names[0], true);
    studio.setFrameFavorite('m15-regular', true);
    localStorage.setItem('sf-decks', JSON.stringify([{ id: 'd1', name: 'Shadow Army', cards: [{ key: names[0], count: 1 }, { key: names[1], count: 4 }] }]));

    // My frames from a real transparent PNG (art window cut out), through the live importer.
    await load('/live/__spellforge/myframes.js');
    const c = document.createElement('canvas');
    c.width = 2010;
    c.height = 2814;
    const g = c.getContext('2d');
    g.fillStyle = '#b8860b';
    g.fillRect(0, 0, 2010, 2814);
    g.clearRect(170, 340, 1670, 1220);
    const png = await new Promise((r) => c.toBlob(r, 'image/png'));
    const frames = await window.SpellforgeFrameImport.importFiles([new File([png], 'gold-frame.png', { type: 'image/png' })]);

    // My fonts from a real font file, through the live importer.
    await load('/live/__spellforge/fonts.js');
    const font = await (await fetch('/live/__spellforge/fonts/manrope.woff2')).blob();
    const fams = await window.SpellforgeFonts.import([new File([font], 'Manrope-Regular.woff2', { type: 'font/woff2' })]);

    // Card Conjurer's settings, a card saved by Card Conjurer alone, a sync key, another app's key.
    localStorage.setItem('autoFrame', 'M15Regular-1');
    localStorage.setItem('Old Loose Card', JSON.stringify(card(6, 'Old Loose Card')));
    localStorage.setItem('cardKeys', JSON.stringify(['Old Loose Card']));
    localStorage.setItem('sf-sync', JSON.stringify({ token: 'ghp_SECRETSECRET', owner: 'someone', name: 'spellforge-sync', device: 'pc', auto: true }));
    localStorage.setItem('ledger-character-1', '{"name":"another app"}');
    return { frames: frames.length, fonts: fams.length };
  });
}

test('every item made with the live app reaches the test version; the live app is untouched', async ({ page, browser }) => {
  const seeded = await seedWithLiveApp(page);
  expect(seeded).toEqual({ frames: 1, fonts: 1 });
  await page.waitForTimeout(1500); // let the live page finish its own background writes
  const before = await page.evaluate(dumpLive);
  const old = JSON.parse(before);
  expect(old.idb.spellforge.cards.length).toBe(5);
  expect(old.idb.spellforge.history.length).toBe(2);
  expect(old.idb.spellforge.trash.length).toBe(1);

  // The test version, same site.
  await page.goto('/test/check.html');
  await page.waitForSelector('body[data-ready="1"]');
  await expect(page.locator('#inv')).toContainText('Saved cards6');
  await page.click('#go');
  await page.waitForFunction(() => window.__sfReport);
  const report = await page.evaluate(() => window.__sfReport);
  expect(report.status, JSON.stringify(report.verify && report.verify.missing)).toBe('done');
  expect(report.verify.ok).toBe(true);

  const next = await page.evaluate(dumpNext, TARGET);
  for (const [, c] of old.idb.spellforge.cards) expect(next.cards.find((n) => n.key === c.key).raw).toBe(c.json);
  expect(next.cards.find((n) => n.key === 'Old Loose Card')).toBeTruthy();
  for (const [, h] of old.idb.spellforge.history) expect(next.history.some((n) => n.raw === h.json && n.key === h.key)).toBe(true);
  expect(next.trash.map((t) => t.key)).toEqual(['Doomed Card']);
  expect(next.templates.map((t) => t.rawRecord)).toEqual(old.idb['spellforge-studio'].templates.map(([, v]) => v));
  expect(next.frames.map((t) => t.rawRecord)).toEqual(old.idb['spellforge-frames'].styles.map(([, v]) => v));
  expect(next.fonts.map((t) => t.rawRecord)).toEqual(old.idb['spellforge-fonts'].fonts.map(([, v]) => v));
  for (const k of ['sf-decks', 'sf-favorites', 'sf-favorite-frames', 'autoFrame', 'cardKeys']) expect(next.settings.find((s) => s.key === k).value).toBe(old.ls[k]);
  expect(next.settings.find((s) => s.key === 'ledger-character-1')).toBeFalsy();
  expect(next.state.find((s) => s.key === 'autosave')).toBeTruthy();

  // Nothing of the live app's changed, and it still opens with every card.
  expect(await page.evaluate(dumpLive)).toBe(before);
  await page.goto('/live/index.html');
  await page.waitForFunction(() => window.SpellforgeStudio);
  const after = JSON.parse(await page.evaluate(dumpLive));
  // (Opening Home makes the live app save its own auto-save as a card: that's the live app's
  // normal behaviour. Every card it had is still there, unchanged.)
  for (const s of ['cards', 'history', 'trash']) for (const row of old.idb.spellforge[s]) expect(after.idb.spellforge[s]).toContainEqual(row);

  // Backup from the test version.
  await page.goto('/test/check.html');
  await page.waitForSelector('body[data-ready="1"]');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('[data-act="backup"]')]);
  expect(download.suggestedFilename()).toMatch(/^Spellforge backup \d{4}-\d{2}-\d{2}\.sfbackup$/);
  const file = await download.path();
  const text = fs.readFileSync(file, 'utf8');
  expect(text).not.toContain('ghp_SECRETSECRET');
  expect(text).not.toContain('another app');
  // One record per line; the last line closes the file and carries the counts.
  const lines = text.trimEnd().split('\n').map((l) => JSON.parse(l));
  expect(lines[0]).toMatchObject({ format: 'spellforge-backup', version: 2 });
  const end = lines[lines.length - 1];
  expect(end.t).toBe('end');
  expect(end.summary).toMatchObject({ cards: after.idb.spellforge.cards.length + 1, versions: 2, deleted: 1, templates: 1, frames: 1, fonts: 1 });

  // A new computer: empty browser, restore the file.
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const fresh = await ctx.newPage();
  await fresh.goto('/test/check.html');
  await fresh.waitForSelector('body[data-ready="1"]');
  await fresh.setInputFiles('.sf-migrate-restore input[type=file]', file);
  await expect(fresh.locator('.sf-migrate-note')).toContainText('Restored', { timeout: 60000 });
  const restored = await fresh.evaluate(dumpNext, TARGET);
  for (const [, c] of old.idb.spellforge.cards) expect(restored.cards.find((n) => n.key === c.key).raw).toBe(c.json);
  expect(restored.history.length).toBe(next.history.length);
  expect(restored.frames.map((t) => t.rawRecord)).toEqual(next.frames.map((t) => t.rawRecord));
  expect(restored.fonts.map((t) => t.rawRecord)).toEqual(next.fonts.map((t) => t.rawRecord));
  const dbNames = (await fresh.evaluate(async () => (await indexedDB.databases()).map((d) => d.name))).sort();
  expect(dbNames).toEqual([TARGET]);
  expect(await fresh.evaluate(() => localStorage.length)).toBe(0);
  await ctx.close();
});

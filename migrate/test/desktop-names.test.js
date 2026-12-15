'use strict';
/*
 * Desktop versions and deleted cards are filed under the card they belong to, also after a
 * delete and when the desktop app reuses a freed file name (review finding S8). The files
 * are written by the live desktop app's own library code.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fresh, REPO } = require('./helpers/env');
const { cardFrom, presets } = require('./helpers/seed');
const { Library } = require(path.join(REPO, 'src', 'main', 'library.js'));
const { readDesktopLibrary, encodeSnapshot } = require('../src/desktop-library');

// The desktop app names history files by the millisecond, so space saves apart.
const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
const newLib = () => {
  const libDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-desk-names-')), 'Library');
  return { libDir, lib: new Library(libDir) };
};
const save = (lib, key, title, extra) => {
  lib.set(key, JSON.stringify(cardFrom(presets[0], title, extra)));
  pause();
};
const rows = (snap, store) => snap.idb.spellforge.stores[store].rows.map((r) => r.value);
const countBy = (vals) => vals.reduce((m, v) => ((m[v.key] = (m[v.key] || 0) + 1), m), {});

async function migrated(libDir) {
  const M = fresh();
  const snap = await encodeSnapshot(readDesktopLibrary({ libraryDir: libDir }), M.codec);
  const target = await M.migrate.idbTarget({}, 'spellforge-next');
  const report = await M.migrate.run({ source: M.legacyWeb.fromSnapshot(snap), target });
  assert.equal(report.status, 'done', JSON.stringify(report.verify && report.verify.missing));
  const out = { history: countBy(await target.all('history')), trash: (await target.all('trash')).map((t) => t.key) };
  target.close();
  return out;
}

test('a deleted card keeps its versions and its deleted copy under its own name', async () => {
  const { libDir, lib } = newLib();
  for (const n of [1, 2, 3]) save(lib, 'Lightning Bolt!', 'Lightning Bolt!', { infoNote: `v${n}` });
  lib.remove('Lightning Bolt!');
  assert.ok(fs.existsSync(path.join(libDir, 'history', 'Lightning-Bolt')));

  const snap = readDesktopLibrary({ libraryDir: libDir });
  assert.deepEqual(countBy(rows(snap, 'history')), { 'Lightning Bolt!': 2 });
  assert.deepEqual(rows(snap, 'trash').map((t) => t.key), ['Lightning Bolt!']);
  assert.deepEqual(snap.unreadable, []);

  const t = await migrated(libDir);
  assert.deepEqual(t.history, { 'Lightning Bolt!': 2 });
  assert.deepEqual(t.trash, ['Lightning Bolt!']);
});

test('a reused file name: the deleted card and its old versions stay under the old name', async () => {
  const { libDir, lib } = newLib();
  save(lib, 'Bolt!', 'Bolt!', { infoNote: 'a1' });
  save(lib, 'Bolt!', 'Bolt!', { infoNote: 'a2' });
  lib.remove('Bolt!');
  pause();
  // The freed file name Bolt.json goes to the next card that makes it.
  for (const n of [1, 2, 3]) save(lib, 'Bolt', 'Bolt', { infoNote: `b${n}` });
  assert.equal(lib.index.cards.Bolt.file, 'Bolt.json');

  const snap = readDesktopLibrary({ libraryDir: libDir });
  assert.deepEqual(countBy(rows(snap, 'history')), { 'Bolt!': 1, Bolt: 2 });
  assert.deepEqual(rows(snap, 'trash').map((t) => t.key), ['Bolt!']);
  // Each version is the right card's.
  for (const h of rows(snap, 'history')) assert.match(JSON.parse(h.json).infoNote, h.key === 'Bolt!' ? /^a/ : /^b/);

  const t = await migrated(libDir);
  assert.deepEqual(t.history, { 'Bolt!': 1, Bolt: 2 });
  assert.deepEqual(t.trash, ['Bolt!']);
});

test('a reused file name with the same title on both cards: the saved key inside each copy decides', () => {
  const { libDir, lib } = newLib();
  // As the app saves: the library key rides inside the card (sfKey); both titles read the same.
  save(lib, 'Bolt!', 'Lightning Bolt', { sfKey: 'Bolt!', infoNote: 'a1' });
  save(lib, 'Bolt!', 'Lightning Bolt', { sfKey: 'Bolt!', infoNote: 'a2' });
  lib.remove('Bolt!');
  pause();
  for (const n of [1, 2]) save(lib, 'Bolt', 'Lightning Bolt', { sfKey: 'Bolt', infoNote: `b${n}` });
  const snap = readDesktopLibrary({ libraryDir: libDir });
  assert.deepEqual(countBy(rows(snap, 'history')), { 'Bolt!': 1, Bolt: 1 });
  assert.deepEqual(rows(snap, 'trash').map((t) => t.key), ['Bolt!']);
});

test('a reused file name and no saved key: versions go with the card that held the name when they were saved', () => {
  const { libDir, lib } = newLib();
  save(lib, 'Bolt!', 'Lightning Bolt', { infoNote: 'a1' });
  save(lib, 'Bolt!', 'Lightning Bolt', { infoNote: 'a2' });
  lib.remove('Bolt!');
  pause();
  for (const n of [1, 2, 3]) save(lib, 'Bolt', 'Lightning Bolt', { infoNote: `b${n}` });
  const snap = readDesktopLibrary({ libraryDir: libDir });
  const deletedName = rows(snap, 'trash')[0].key; // only the title is left to name it by
  assert.notEqual(deletedName, 'Bolt', 'the deleted card is not filed under the card that reused its file name');
  const hist = rows(snap, 'history');
  assert.deepEqual(
    hist.filter((h) => h.key === deletedName).map((h) => JSON.parse(h.json).infoNote),
    ['a1'],
  );
  assert.deepEqual(hist.filter((h) => h.key === 'Bolt').map((h) => JSON.parse(h.json).infoNote).sort(), ['b1', 'b2']);
});

test('Windows: `Bolt` and `bolt` share one history folder; each version is filed under its own card', () => {
  const { libDir, lib } = newLib();
  save(lib, 'Bolt', 'Bolt', { infoNote: 'A1' });
  save(lib, 'Bolt', 'Bolt', { infoNote: 'A2' });
  lib.remove('Bolt');
  pause();
  for (const n of [1, 2, 3]) save(lib, 'bolt', 'bolt', { infoNote: `b${n}` });
  assert.equal(lib.index.cards.bolt.file, 'bolt.json');
  // On Windows history/bolt is the same folder as history/Bolt: move the versions there.
  const lower = path.join(libDir, 'history', 'bolt');
  for (const f of fs.readdirSync(lower)) fs.renameSync(path.join(lower, f), path.join(libDir, 'history', 'Bolt', f));
  fs.rmdirSync(lower);

  const snap = readDesktopLibrary({ libraryDir: libDir });
  assert.deepEqual(countBy(rows(snap, 'history')), { Bolt: 1, bolt: 2 });
  for (const h of rows(snap, 'history')) assert.match(JSON.parse(h.json).infoNote, h.key === 'Bolt' ? /^A/ : /^b/);
  assert.deepEqual(rows(snap, 'trash').map((t) => t.key), ['Bolt']);
});

test("Card Conjurer's temporary card keys are kept but marked", () => {
  const { libDir, lib } = newLib();
  save(lib, 'Real Card', 'Real Card');
  save(lib, '__temp_current_card_state__', 'Scratch');
  save(lib, '__spellforge_temp__', 'Scratch 2');
  const snap = readDesktopLibrary({ libraryDir: libDir });
  const cards = rows(snap, 'cards');
  assert.equal(cards.length, 3);
  assert.deepEqual(snap.transientCards.sort(), ['__spellforge_temp__', '__temp_current_card_state__']);
  for (const c of cards) assert.equal(!!c.transient, c.key !== 'Real Card');
  assert.match(cards.find((c) => c.transient).note, /temporary/);
});

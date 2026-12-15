'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { fresh, REPO } = require('./helpers/env');
const { cardFrom, presets } = require('./helpers/seed');
// The desktop app's own library code (live, branch phase1-desktop-shell).
const { Library } = require(path.join(REPO, 'src', 'main', 'library.js'));
const { readDesktopLibrary, encodeSnapshot, stampToMs } = require('../src/desktop-library');

function hashTree(dir) {
  const h = crypto.createHash('sha256');
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      h.update(path.relative(dir, p));
      if (e.isDirectory()) walk(p);
      else h.update(fs.readFileSync(p));
    }
  };
  walk(dir);
  return h.digest('hex');
}

// The desktop app names history files by the millisecond, so space saves apart.
const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);

function makeDesktop() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-desktop-'));
  const libDir = path.join(root, 'Library');
  const userData = path.join(root, 'AppData');
  const lib = new Library(libDir);
  lib.set('Shadow Monarch', JSON.stringify(cardFrom(presets[0], 'Shadow Monarch')));
  pause();
  lib.set('Shadow Monarch', JSON.stringify(cardFrom(presets[0], 'Shadow Monarch', { infoNote: 'v2' })));
  pause();
  lib.set('Shadow Monarch', JSON.stringify(cardFrom(presets[0], 'Shadow Monarch', { infoNote: 'v3' })));
  lib.set('Igris', JSON.stringify(cardFrom(presets[1], 'Igris')));
  lib.setThumb('Igris', 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2w==');
  lib.set('Gone', JSON.stringify(cardFrom(presets[2], 'Gone')));
  lib.remove('Gone');
  // A card file the index doesn't know about (app closed mid-save).
  fs.writeFileSync(path.join(libDir, 'cards', 'Orphan.json'), JSON.stringify(cardFrom(presets[3], 'Orphan Card')));
  fs.mkdirSync(path.join(userData, 'autosave'), { recursive: true });
  fs.writeFileSync(path.join(userData, 'autosave', 'current.json'), JSON.stringify({ savedAt: new Date().toISOString(), name: 'WIP', json: JSON.stringify(cardFrom(presets[4], 'WIP')) }));
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ libraryDir: libDir }));
  return { root, libDir, userData, lib };
}

test('desktop library: every card, version, deleted card and the auto-save migrate; files untouched', async () => {
  const M = fresh();
  const d = makeDesktop();
  const before = hashTree(d.root);
  const snap = await encodeSnapshot(readDesktopLibrary({ libraryDir: d.libDir, userDataDir: d.userData }), M.codec);
  assert.deepEqual(snap.unreadable, [], 'every file was read');
  const target = await M.migrate.idbTarget({}, 'spellforge-next');
  const report = await M.migrate.run({ source: M.legacyWeb.fromSnapshot(snap), target });
  assert.equal(report.status, 'done', JSON.stringify(report.verify.missing));
  assert.equal(hashTree(d.root), before, 'desktop files are not changed');
  for (const key of d.lib.keys()) assert.equal((await target.get('cards', key)).raw, d.lib.get(key));
  assert.ok(await target.get('cards', 'Orphan Card'), 'a card file missing from the index is kept');
  const hist = await target.all('history');
  assert.equal(hist.filter((h) => h.key === 'Shadow Monarch').length, 2);
  const trash = await target.all('trash');
  assert.equal(trash.length, 1);
  assert.equal(trash[0].key, 'Gone');
  assert.ok(await target.get('state', 'autosave'));
  assert.ok(await target.get('state', 'thumb:Igris'));
  assert.ok(await target.get('settings', 'sf-desktop-config'));
  target.close();
});

test('desktop library: the browser storage exported inside Electron is merged in', async () => {
  let M = fresh();
  // Pretend the Electron page had My frames and decks (web reader output, as the app exports it).
  const { putRaw } = require('./helpers/seed');
  await putRaw('spellforge-frames', 'styles', { id: 'f1', name: 'Gold Frame', createdAt: 1, frame: 'data:image/png;base64,AAAA' });
  localStorage.setItem('sf-decks', '[{"id":"d","name":"Deck","cards":[]}]');
  const browser = await M.legacyWeb.snapshot();
  M = fresh();
  const d = makeDesktop();
  const snap = await encodeSnapshot(readDesktopLibrary({ libraryDir: d.libDir, userDataDir: d.userData, browserSnapshot: browser }), M.codec);
  const target = await M.migrate.idbTarget({}, 'spellforge-next');
  const report = await M.migrate.run({ source: M.legacyWeb.fromSnapshot(snap), target });
  assert.equal(report.status, 'done', JSON.stringify(report.verify.missing));
  assert.equal((await target.all('frames'))[0].rawRecord.name, 'Gold Frame');
  assert.equal((await target.get('settings', 'sf-decks')).value, '[{"id":"d","name":"Deck","cards":[]}]');
  target.close();
});

test('desktop backup command writes a backup the test app restores', async () => {
  const d = makeDesktop();
  const out = path.join(d.root, 'out.sfbackup');
  const before = hashTree(d.libDir);
  execFileSync(process.execPath, [path.join(__dirname, '..', 'cli', 'desktop-backup.js'), '--library', d.libDir, '--userdata', d.userData, '--out', out], { stdio: 'pipe' });
  assert.equal(hashTree(d.libDir), before);
  const M = fresh();
  const text = fs.readFileSync(out, 'utf8');
  assert.ok(text.split('\n').length > 4, 'one record per line');
  const res = await M.backup.restoreBackup(text, { targetName: 'spellforge-next' });
  assert.equal(res.report.status, 'done', JSON.stringify(res.report.verify.missing));
  const T = await M.migrate.idbTarget({}, 'spellforge-next');
  assert.equal((await T.all('cards')).length, 3);
  T.close();
});

test('history stamps read back as times', () => {
  assert.equal(stampToMs('2026-12-11T08-23-50-123Z.json'), Date.parse('2026-12-11T08:23:50.123Z'));
});

'use strict';
/*
 * The desktop (Electron) app's daily copy of its own browser storage. Runs the page-side
 * code against storage the live studio code wrote, behind the editor's localStorage wrapper,
 * and checks the file restores into the new storage with everything there.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { fresh, REPO } = require('./helpers/env');
const { seedLibrary } = require('./helpers/seed');
const bb = require(path.join(REPO, 'src', 'main', 'browser-backup.js'));

function fakePage() {
  // The real localStorage, reachable the way the code reaches it in Electron.
  const real = globalThis.localStorage;
  globalThis.Window = function Window() {};
  Object.defineProperty(globalThis.Window.prototype, 'localStorage', { configurable: true, get: () => real });
  // The editor's wrapper shows card keys from the library folder instead.
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 };
  return { executeJavaScript: async (code) => vm.runInThisContext(code) };
}

test('desktop editor storage is copied to a dated backup file, read-only, sync key left out', async () => {
  fresh();
  await seedLibrary();
  const before = JSON.stringify(globalThis.localStorage.dump());
  const page = fakePage();
  const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-docs-'));
  const app = { getPath: () => docs };
  const file = await bb.run(page, app, () => {});
  assert.ok(file && path.basename(file).startsWith(bb.PREFIX));
  assert.equal(await bb.run(page, app, () => {}), null, 'once a day');
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(!text.includes('ghp_SECRETSECRET'));
  const doc = JSON.parse(text);
  assert.equal(doc.summary.templates, 1);
  assert.equal(doc.summary.frames, 1);
  assert.equal(doc.summary.fonts, 1);
  assert.ok(doc.legacy.localStorage['sf-decks']);
  const realLs = Object.getOwnPropertyDescriptor(globalThis.Window.prototype, 'localStorage').get();
  assert.equal(JSON.stringify(realLs.dump()), before, 'page storage unchanged');
  // The new app restores it.
  const M = fresh();
  const res = await M.backup.restoreBackup(text, { targetName: 'spellforge-next' });
  assert.equal(res.report.status, 'done', JSON.stringify(res.report.verify.missing));
  delete globalThis.Window;
});

test('only the newest 7 daily files are kept, and only those files are touched', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-bk-'));
  for (let d = 1; d <= 10; d++) fs.writeFileSync(path.join(dir, `${bb.PREFIX}2026-12-${String(d).padStart(2, '0')}.sfbackup`), '{}');
  fs.writeFileSync(path.join(dir, 'Spellforge backup 2026-01-01.sfbackup'), '{}');
  bb.prune(dir);
  const left = fs.readdirSync(dir).sort();
  assert.equal(left.length, 8);
  assert.ok(left.includes('Spellforge backup 2026-01-01.sfbackup'));
  assert.ok(!left.includes(`${bb.PREFIX}2026-12-03.sfbackup`));
});

'use strict';
/*
 * The desktop (Electron) app's daily copy of its own browser storage. Runs the page-side
 * code against storage the live studio code wrote, behind the editor's real localStorage
 * wrapper (src/inject/bridge-early.js), and checks the file restores into the new storage
 * with everything there.
 *
 * Modelled on Chromium: localStorage is an own property of the window (there is no
 * Window.prototype.localStorage), the editor's wrapper replaces it, and a same-origin
 * about:blank frame still sees the real storage.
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

const LIBRARY_COPY = JSON.stringify({ frames: [], text: { title: { text: 'library copy' } } });

/**
 * Installs the editor's real localStorage wrapper over the pretend browser's storage, with a
 * library that has a card under the same name as a card in the real storage. `frame` says
 * whether a same-origin frame can reach the real storage. Returns { real, page, restore }.
 */
function editorPage({ frame = true } = {}) {
  assert.equal(globalThis.Window, undefined, 'no Window.prototype.localStorage to lean on');
  const real = globalThis.localStorage;
  const library = { 'Old Loose Card': LIBRARY_COPY };
  const saved = { host: globalThis.spellforgeHost, img: globalThis.HTMLImageElement, createElement: globalThis.document.createElement, append: globalThis.document.body.appendChild };
  globalThis.spellforgeHost = {
    libraryKeys: () => Object.keys(library),
    libraryGet: (k) => (k in library ? library[k] : null),
    librarySet: (k, v) => (library[k] = v),
    libraryRemove: (k) => delete library[k],
  };
  globalThis.HTMLImageElement = class {};
  Object.defineProperty(globalThis.HTMLImageElement.prototype, 'src', { configurable: true, enumerable: true, get() {}, set() {} });
  const file = path.join(REPO, 'src', 'inject', 'bridge-early.js');
  vm.runInThisContext(fs.readFileSync(file, 'utf8'), { filename: file });
  assert.ok(Object.getOwnPropertyDescriptor(globalThis, 'localStorage').get, 'wrapper installed on the window itself');
  assert.equal(globalThis.localStorage.getItem('Old Loose Card'), LIBRARY_COPY, 'the wrapper answers library cards from the library');
  globalThis.document.createElement = (tag) => (tag === 'iframe' ? { hidden: false, remove() {}, contentWindow: frame ? { localStorage: real } : null } : saved.createElement(tag));
  globalThis.document.body.appendChild = () => {};
  const page = { executeJavaScript: async (code) => vm.runInThisContext(code), close() {}, where: 'test page' };
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    Object.defineProperty(globalThis, 'localStorage', { value: real, writable: true, configurable: true, enumerable: true });
    globalThis.spellforgeHost = saved.host;
    globalThis.HTMLImageElement = saved.img;
    globalThis.document.createElement = saved.createElement;
    globalThis.document.body.appendChild = saved.append;
    delete globalThis.__spellforgePendingImages;
  };
  return { real, page, restore };
}

const docsDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sf-docs-'));
const appFor = (docs) => ({ getPath: (n) => (n === 'userData' ? path.join(docs, 'userData') : docs) });

test('desktop editor storage is copied to a dated backup file from the real storage, read-only, sync key left out', async () => {
  fresh();
  await seedLibrary();
  const { real, page, restore } = editorPage();
  try {
    const before = JSON.stringify(real.dump());
    const docs = docsDir();
    const app = appFor(docs);
    const logs = [];
    const file = await bb.run(null, app, (m) => logs.push(m), { openHidden: async () => page });
    assert.ok(file && path.basename(file).startsWith(bb.PREFIX), logs.join('\n'));
    assert.equal(await bb.run(null, app, () => {}, { openHidden: async () => page }), null, 'once a day');
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(!text.includes('ghp_SECRETSECRET'));
    const lines = text.trimEnd().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines[0].format, 'spellforge-backup');
    assert.equal(lines[0].version, 2, 'one record per line');
    const end = lines.at(-1);
    assert.equal(end.t, 'end');
    assert.equal(end.summary.templates, 1);
    assert.equal(end.summary.frames, 1);
    assert.equal(end.summary.fonts, 1);
    const ls = lines.find((l) => l.t === 'ls');
    assert.ok(ls.values['sf-decks']);
    const sync = JSON.parse(ls.values['sf-sync']);
    assert.equal(sync.token, undefined);
    assert.equal(sync.tokenRemovedForBackup, true);
    assert.equal(sync.owner, 'someone');
    // The real stored values, not what the wrapper shows.
    assert.equal(ls.values.cardKeys, JSON.stringify(['Old Loose Card']));
    assert.equal(ls.looseCards['Old Loose Card'], real.getItem('Old Loose Card'));
    assert.notEqual(ls.looseCards['Old Loose Card'], LIBRARY_COPY);
    assert.deepEqual(ls.errors, []);
    assert.equal(JSON.stringify(real.dump()), before, 'page storage unchanged');
    assert.equal(globalThis.__sfBrowserBackup, undefined, 'nothing left in the page');
    restore();
    // The new app restores it.
    const M = fresh();
    const res = await M.backup.restoreBackup(text, { targetName: 'spellforge-next' });
    assert.equal(res.report.status, 'done', JSON.stringify(res.report.verify.missing));
  } finally {
    restore();
  }
});

test('if the real storage cannot be reached, the copy says so instead of passing off the wrapper values', async () => {
  fresh();
  await seedLibrary();
  const { page, restore } = editorPage({ frame: false });
  try {
    const file = await bb.run(null, appFor(docsDir()), () => {}, { openHidden: async () => page });
    const text = fs.readFileSync(file, 'utf8');
    const ls = text.split('\n').map((l) => l && JSON.parse(l)).find((l) => l && l.t === 'ls');
    assert.ok(ls.errors.some((e) => e.where === 'localStorage' && /wrapper/.test(e.message)));
    assert.ok(!text.includes('ghp_SECRETSECRET'));
  } finally {
    restore();
  }
});

test('an unchanged storage gets no new file; a changed one does', async () => {
  fresh();
  await seedLibrary();
  const { real, page, restore } = editorPage();
  try {
    const app = appFor(docsDir());
    const dir = bb.backupDir(app);
    const opts = { openHidden: async () => page };
    const first = await bb.run(null, app, () => {}, opts);
    // Pretend it was written on an earlier day.
    const earlier = path.join(dir, `${bb.PREFIX}2000-01-01.sfbackup`);
    fs.renameSync(first, earlier);
    const state = JSON.parse(fs.readFileSync(path.join(dir, bb.STATE_FILE), 'utf8'));
    const backdate = () => fs.writeFileSync(path.join(dir, bb.STATE_FILE), JSON.stringify({ ...state, file: path.basename(earlier), checkedOn: '2000-01-01' }));
    backdate();
    const logs = [];
    assert.equal(await bb.run(null, app, (m) => logs.push(m), opts), null, logs.join('\n'));
    assert.match(logs.join('\n'), /unchanged/);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.sfbackup')), [path.basename(earlier)]);
    assert.equal(await bb.run(null, app, () => {}, opts), null, 'checked today already');
    // A change makes a new file.
    real.setItem('sf-decks', JSON.stringify([]));
    backdate();
    const second = await bb.run(null, app, () => {}, opts);
    assert.ok(second && fs.existsSync(second));
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
  } finally {
    restore();
  }
});

test('falls back to the editor page when no hidden window can be opened; too big is skipped with a log line; never throws', async () => {
  fresh();
  await seedLibrary();
  const { page, restore } = editorPage();
  try {
    const logs = [];
    const file = await bb.run(page, appFor(docsDir()), (m) => logs.push(m), {
      openHidden: async () => {
        throw new Error('no windows here');
      },
    });
    assert.ok(file, logs.join('\n'));
    assert.match(logs.join('\n'), /reading in the editor page/);
    const huge = { executeJavaScript: async (code) => (code.includes('__sfBrowserBackup = { parts }') ? { ok: false, name: 'RangeError', error: 'Invalid string length' } : 0), close() {} };
    const logs2 = [];
    const docs = docsDir();
    assert.equal(await bb.run(null, appFor(docs), (m) => logs2.push(m), { openHidden: async () => huge }), null);
    assert.match(logs2.join('\n'), /too big/);
    assert.deepEqual(fs.readdirSync(bb.backupDir(appFor(docs))), [], 'nothing written');
    const broken = { executeJavaScript: async () => ({ ok: true, parts: 2, chars: 10, summary: {} }), close() {} };
    assert.equal(await bb.run(null, appFor(docsDir()), () => {}, { openHidden: async () => broken }), null);
  } finally {
    restore();
  }
});

test('only the newest 3 daily files are kept, and only those files are touched; our stale .tmp files are removed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-bk-'));
  for (let d = 1; d <= 10; d++) fs.writeFileSync(path.join(dir, `${bb.PREFIX}2026-12-${String(d).padStart(2, '0')}.sfbackup`), '{}');
  fs.writeFileSync(path.join(dir, 'Spellforge backup 2026-01-01.sfbackup'), '{}');
  fs.writeFileSync(path.join(dir, `${bb.PREFIX}2026-12-11.sfbackup.tmp`), '{');
  fs.writeFileSync(path.join(dir, 'Spellforge desktop backup 2026-12-11.sfbackup.tmp'), '{');
  bb.prune(dir);
  bb.removeStaleTemps(dir);
  assert.deepEqual(fs.readdirSync(dir).sort(), [
    'Spellforge backup 2026-01-01.sfbackup',
    'Spellforge desktop backup 2026-12-11.sfbackup.tmp',
    `${bb.PREFIX}2026-12-08.sfbackup`,
    `${bb.PREFIX}2026-12-09.sfbackup`,
    `${bb.PREFIX}2026-12-10.sfbackup`,
  ]);
});

test('paths.json is left alone when a launch uses a library folder from the command line', () => {
  const docs = docsDir();
  const app = appFor(docs);
  const normal = path.join(docs, 'Spellforge', 'Library');
  const file = bb.writePaths(app, normal);
  const before = fs.readFileSync(file, 'utf8');
  const logs = [];
  // Even when that folder is a real library (it has a library.json).
  const scratch = path.join(docs, 'Scratch Library');
  fs.mkdirSync(scratch, { recursive: true });
  fs.writeFileSync(path.join(scratch, 'library.json'), '{"cards":{}}');
  assert.equal(bb.writePaths(app, scratch, (m) => logs.push(m), { fromCommandLine: true }), null);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'still names the normal library');
  assert.match(logs.join('\n'), /command line/);
});

test('paths.json points at the documents, library and backups folders', () => {
  const docs = docsDir();
  const app = appFor(docs);
  const file = bb.writePaths(app, path.join(docs, 'Spellforge', 'Library'));
  assert.equal(file, path.join(docs, 'userData', 'paths.json'));
  const p = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(p), ['documents', 'library', 'backups', 'writtenAt']);
  assert.equal(p.documents, docs);
  assert.equal(p.library, path.join(docs, 'Spellforge', 'Library'));
  assert.equal(p.backups, path.join(docs, 'Spellforge', 'Backups'));
  assert.equal(
    bb.writePaths({
      getPath: () => {
        throw new Error('no');
      },
    }, 'x'),
    null,
    'never throws',
  );
});

'use strict';
/**
 * Settings > Backup on the Windows app: the library's new methods, the save path in the main
 * process (written to a .part file, checked, then renamed), and backups moving between the
 * Windows app and the web app in both directions.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Library } = require('../src/main/library');
const { registerBackupIpc, verifyBackupFile } = require('../src/main/backup-zip');
const { fresh, idb } = require('./helpers/browser-env');

const FILES = ['studio-core.js', 'studio-store.js', 'sfm-codec.js', 'sfm-guard.js', 'sfm-legacy-web.js', 'sfm-zip.js', 'sfm-backup.js', 'backup-zip.js'];
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sf-bk-'));
const card = (title, extra = {}) => JSON.stringify({ frames: [{ src: '/img/frames/m15.png' }], text: { title: { text: title } }, ...extra });

function ctxFor(platform, answers = []) {
  const asked = [];
  return {
    asked,
    toasts: [],
    A: { platform, autoSave: async () => null },
    h: (tag, attrs = {}) => ({ tag, textContent: attrs.text || '' }),
    overlay: () => ({ close() {} }),
    ask: async (text, options, detail) => {
      asked.push({ text, detail });
      if (answers.length) return answers.shift();
      return (options.find((o) => o.primary) || options[0]).id;
    },
    toast() {},
    refresh: async () => {},
  };
}

/** The Windows app's main process and preload bridge, minus Electron. */
function desktop(root, savePath) {
  const libraryDir = path.join(root, 'Library');
  const userDataDir = path.join(root, 'AppData');
  fs.mkdirSync(userDataDir, { recursive: true });
  const library = new Library(libraryDir);
  const handlers = {};
  registerBackupIpc({
    ipcMain: { handle: (name, fn) => (handlers[name] = fn) },
    dialog: { showSaveDialog: async () => ({ canceled: !savePath, filePath: savePath }) },
    BrowserWindow: { fromWebContents: () => null },
    getLibrary: () => library,
    libraryDir: () => libraryDir,
    userDataDir: () => userDataDir,
    backupsDir: () => path.join(root, 'Backups'),
  });
  const call = (name) => async (...args) => handlers[name]({ sender: {} }, ...args);
  const host = {
    libraryKeys: () => library.keys(),
    libraryHas: (k) => library.has(k),
    libraryGet: (k) => library.get(k),
    librarySet: (k, v) => library.set(k, v),
    librarySetThumb: async (k, d) => library.setThumb(k, d),
    backupLibraryOpen: call('backup:library-open'),
    backupLibraryRows: call('backup:library-rows'),
    backupLibraryClose: call('backup:library-close'),
    backupSaveBegin: call('backup:save-begin'),
    backupSaveChunk: call('backup:save-chunk'),
    backupSaveEnd: call('backup:save-end'),
    backupSaveAbort: call('backup:save-abort'),
    backupVersionCount: call('backup:version-count'),
    backupAddVersion: call('backup:add-version'),
    backupAddDeleted: call('backup:add-deleted'),
  };
  return { library, host, libraryDir, userDataDir };
}

test('library: added versions and deleted cards are new files, never replacing any, and the same one is not added twice', () => {
  const lib = new Library(tmp());
  lib.set('Bolt', card('Bolt'));
  assert.equal(lib.versionCount('Bolt'), 0);
  assert.equal(lib.addVersion('Bolt', card('Bolt v1'), 1000), 'added');
  assert.equal(lib.addVersion('Bolt', card('Bolt v2'), 1000), 'added', 'same time, different content: both kept');
  assert.equal(lib.addVersion('Bolt', card('Bolt v1'), 5000), 'same');
  assert.equal(lib.versionCount('Bolt'), 2);
  assert.equal(lib.history('Bolt').length, 2);
  assert.equal(lib.addDeleted('Old', card('Old'), 2000), 'added');
  assert.equal(lib.addDeleted('Old', card('Old'), 3000), 'same');
  assert.equal(lib.addDeleted('Old', card('Old 2'), 2000), 'added');
  assert.equal(fs.readdirSync(path.join(lib.dir, 'trash')).length, 2);
  assert.equal(lib.get('Bolt'), card('Bolt'), 'the card itself is untouched');
});

test('main process: the zip is written to a .part file, checked, then given its name; a cut-short file is refused', async () => {
  const root = tmp();
  const d = desktop(root, path.join(root, 'out', 'b.zip'));
  fs.mkdirSync(path.join(root, 'out'));
  const begin = await d.host.backupSaveBegin('x.zip');
  assert.equal(begin.path, path.join(root, 'out', 'b.zip'));
  await d.host.backupSaveChunk(begin.id, new Uint8Array([1, 2, 3]));
  await assert.rejects(d.host.backupSaveEnd(begin.id));
  assert.deepEqual(fs.readdirSync(path.join(root, 'out')), [], 'nothing is left behind');
  // Cancelling the save dialog writes nothing.
  const none = desktop(tmp(), null);
  assert.equal(await none.host.backupSaveBegin('x.zip'), null);
});

test('Windows app backup imports into the web app with everything', async () => {
  const root = tmp();
  const zip = path.join(root, 'Spellforge backup.zip');
  const d = desktop(root, zip);
  // Library.set names each earlier version by the millisecond, so saves are spaced out as a person's are.
  const pause = () => new Promise((r) => setTimeout(r, 5));
  d.library.set('Fire Drake', card('Fire Drake v1'));
  await pause();
  d.library.set('Fire Drake', card('Fire Drake v2'));
  await pause();
  d.library.set('Fire Drake', card('Fire Drake'));
  d.library.set('Gone', card('Gone'));
  d.library.remove('Gone');
  fs.mkdirSync(path.join(d.userDataDir, 'autosave'), { recursive: true });
  fs.writeFileSync(path.join(d.userDataDir, 'autosave', 'current.json'), JSON.stringify({ json: card('Unsaved Angel'), name: 'Unsaved Angel', savedAt: 5 }));
  fresh(FILES);
  window.spellforgeHost = d.host;
  localStorage.setItem('sf-decks', JSON.stringify([{ id: 'd1', name: 'Dragons', cards: [{ key: 'Fire Drake', count: 3 }] }]));
  localStorage.setItem('sf-sync', JSON.stringify({ token: 'ghp_SECRET' }));
  const ctx = ctxFor('desktop');
  const summary = await window.SpellforgeBackupZip.exportBackup(ctx);
  assert.ok(summary, JSON.stringify(ctx.asked));
  assert.ok(fs.existsSync(zip));
  assert.equal(fs.readdirSync(root).filter((f) => f.includes('.part')).length, 0);
  const checked = await verifyBackupFile(zip);
  assert.ok(checked, 'the main process re-read the saved zip');
  assert.equal(checked.cards, summary.cards);
  // A damaged copy (one byte changed inside the compressed backup) fails the check.
  const bad = Buffer.from(fs.readFileSync(zip));
  bad[200] ^= 0xff;
  fs.writeFileSync(path.join(root, 'bad.zip'), bad);
  await assert.rejects(verifyBackupFile(path.join(root, 'bad.zip')));

  fresh(FILES);
  const ictx = ctxFor('web', ['go']);
  await window.SpellforgeBackupZip.importBackup(ictx, await fs.openAsBlob(zip));
  const D = idb();
  const db = await D.app();
  const keys = (await D.all(db, 'cards')).map((c) => c.key).sort();
  assert.deepEqual(keys, ['Fire Drake', 'Unsaved Angel (unsaved, from backup)']);
  assert.equal((await D.get(db, 'cards', 'Fire Drake')).json.includes('"Fire Drake"'), true);
  assert.equal((await D.all(db, 'history')).filter((h) => h.key === 'Fire Drake').length, 2);
  assert.equal((await D.all(db, 'trash')).length, 1);
  assert.deepEqual(JSON.parse(localStorage.getItem('sf-decks'))[0].cards, [{ key: 'Fire Drake', count: 3 }]);
  assert.equal(localStorage.getItem('sf-sync'), null);
  assert.match(ictx.asked.at(-1).detail, /^Added/);
});

test('web backup imports into the Windows app, keeping what is there', async () => {
  const env = fresh(FILES);
  const D = idb();
  const db = await D.app();
  await D.put(db, 'cards', { key: 'Bolt', json: card('Bolt', { sfKey: 'Bolt' }), savedAt: 2, createdAt: 1 }, { key: 'Shock', json: card('Shock', { sfKey: 'Shock' }), savedAt: 2, createdAt: 1 });
  await D.add(db, 'history', { key: 'Bolt', json: card('Bolt old', { sfKey: 'Bolt' }), savedAt: 1 });
  await D.add(db, 'trash', { key: 'Zap', json: card('Zap', { sfKey: 'Zap' }), deletedAt: 3 });
  await window.SpellforgeBackupZip.exportBackup(ctxFor('web'));
  const blob = env.downloads[0].blob;

  const root = tmp();
  const d = desktop(root, null);
  d.library.set('Bolt', card('My own Bolt'));
  fresh(FILES);
  window.spellforgeHost = d.host;
  const ctx = ctxFor('desktop', ['go']);
  await window.SpellforgeBackupZip.importBackup(ctx, blob);
  assert.deepEqual(d.library.keys().sort(), ['Bolt', 'Bolt (2)', 'Shock']);
  assert.equal(d.library.get('Bolt'), card('My own Bolt'));
  assert.equal(JSON.parse(d.library.get('Bolt (2)')).sfKey, 'Bolt (2)');
  assert.equal(d.library.versionCount('Bolt (2)'), 1);
  assert.equal(d.library.versionCount('Bolt'), 0);
  assert.equal(fs.readdirSync(path.join(d.libraryDir, 'trash')).length, 1);
  // Again: nothing new.
  await window.SpellforgeBackupZip.importBackup(ctxFor('desktop', ['go']), blob);
  assert.deepEqual(d.library.keys().sort(), ['Bolt', 'Bolt (2)', 'Shock']);
  assert.equal(fs.readdirSync(path.join(d.libraryDir, 'trash')).length, 1);
});

test('main process: the library is read a batch at a time, with the same rows as a full read', async () => {
  const { readDesktopLibrary, loadRow } = require('../src/main/desktop-library');
  const root = tmp();
  const d = desktop(root, null);
  const big = 'x'.repeat(3 * 1024 * 1024);
  for (let i = 0; i < 6; i++) d.library.set(`Card ${i}`, card(`Card ${i}`, { art: big + i }));
  d.library.set('Card 0', card('Card 0 again'));
  d.library.set('Gone', card('Gone'));
  d.library.remove('Gone');
  const eager = readDesktopLibrary({ libraryDir: d.libraryDir, userDataDir: d.userDataDir });
  const lazy = readDesktopLibrary({ libraryDir: d.libraryDir, userDataDir: d.userDataDir, lazy: true });
  for (const s of ['cards', 'history', 'trash', 'state']) {
    const full = eager.idb.spellforge.stores[s].rows.map(({ key, value }) => ({ key, value }));
    assert.deepEqual(lazy.idb.spellforge.stores[s].rows.map(loadRow), full, s);
    assert.ok(lazy.idb.spellforge.stores[s].rows.every((r) => !r.value.json), `${s} holds no content`);
  }
  // Batches stop at about 8 MB of content: Card 0 is small now, then 3 MB cards, three at most.
  const lib = await d.host.backupLibraryOpen();
  const sizes = [];
  for (let i = 0; ; ) {
    const got = await d.host.backupLibraryRows(lib.id, 'cards', i, 40);
    if (got.next === i) break;
    sizes.push(got.rows.length);
    i = got.next;
  }
  assert.deepEqual(sizes, [4, 2]);
  // A file removed after the list was made is left out and named, not a failed backup.
  const lib2 = await d.host.backupLibraryOpen();
  fs.rmSync(path.join(d.libraryDir, 'cards', d.library.index.cards['Card 1'].file));
  const got = await d.host.backupLibraryRows(lib2.id, 'cards', 0, 40);
  assert.deepEqual(got.rows.map((r) => r.key), ['Card 0', 'Card 2', 'Card 3', 'Card 4']);
  assert.equal(got.problems.length, 1);
});

test('main process: a window closed mid-export leaves no unfinished file behind', async () => {
  const root = tmp();
  const out = path.join(root, 'b.zip');
  const libraryDir = path.join(root, 'Library');
  const handlers = {};
  registerBackupIpc({
    ipcMain: { handle: (name, fn) => (handlers[name] = fn) },
    dialog: { showSaveDialog: async () => ({ canceled: false, filePath: out }) },
    BrowserWindow: { fromWebContents: () => null },
    getLibrary: () => new Library(libraryDir),
    libraryDir: () => libraryDir,
    userDataDir: () => root,
    backupsDir: () => path.join(root, 'Backups'),
  });
  const listeners = {};
  const sender = { once: (ev, fn) => (listeners[ev] = fn) };
  const t = await handlers['backup:save-begin']({ sender }, 'b.zip');
  await handlers['backup:save-chunk']({ sender }, t.id, new Uint8Array([1, 2, 3]));
  assert.equal(fs.readdirSync(root).filter((f) => f.includes('.part-')).length, 1);
  listeners.destroyed();
  assert.equal(fs.readdirSync(root).filter((f) => f.includes('.part-')).length, 0);
  await assert.rejects(async () => handlers['backup:save-chunk']({ sender }, t.id, new Uint8Array([1])));
});

'use strict';
/*
 * Files that can't be read (antivirus EBUSY/EPERM, OneDrive online-only files while offline,
 * a file removed mid-read) are reported, never dropped silently (review finding S7).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { REPO } = require('./helpers/env');
const { cardFrom, presets } = require('./helpers/seed');
const { Library } = require(path.join(REPO, 'src', 'main', 'library.js'));
const { readDesktopLibrary } = require('../src/desktop-library');

const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);

function makeLib() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-desk-unread-'));
  const libDir = path.join(root, 'Library');
  const lib = new Library(libDir);
  for (const n of [1, 2]) {
    lib.set('Kept', JSON.stringify(cardFrom(presets[0], 'Kept', { infoNote: `v${n}` })));
    pause();
  }
  lib.set('Locked', JSON.stringify(cardFrom(presets[1], 'Locked')));
  lib.set('Doomed', JSON.stringify(cardFrom(presets[2], 'Doomed')));
  lib.remove('Doomed');
  fs.writeFileSync(path.join(libDir, 'cards', 'Orphan.json'), JSON.stringify(cardFrom(presets[3], 'Orphan')));
  const histFile = path.join(libDir, 'history', 'Kept', fs.readdirSync(path.join(libDir, 'history', 'Kept'))[0]);
  const trashFile = path.join(libDir, 'trash', fs.readdirSync(path.join(libDir, 'trash'))[0]);
  return { root, libDir, lib, histFile, trashFile, cardFile: path.join(libDir, 'cards', 'Locked.json') };
}

/** Makes fs.readFileSync fail for the given paths with the given codes while fn runs. */
function failing(map, fn) {
  const orig = fs.readFileSync;
  fs.readFileSync = function (p, ...rest) {
    const code = map[path.resolve(String(p))];
    if (code) throw Object.assign(new Error(`${code}: simulated, open '${p}'`), { code });
    return orig.call(this, p, ...rest);
  };
  try {
    return fn();
  } finally {
    fs.readFileSync = orig;
  }
}

test('unreadable card, version and deleted-card files are each listed with path and code', () => {
  const d = makeLib();
  const snap = failing({ [d.cardFile]: 'EBUSY', [d.histFile]: 'EPERM', [d.trashFile]: 'UNKNOWN' }, () => readDesktopLibrary({ libraryDir: d.libDir }));
  assert.deepEqual(
    snap.unreadable.map((u) => [u.path, u.code, u.kind]).sort(),
    [
      [d.cardFile, 'EBUSY', 'card'],
      [d.histFile, 'EPERM', 'history'],
      [d.trashFile, 'UNKNOWN', 'trash'],
    ].sort(),
  );
  for (const u of snap.unreadable) assert.ok(snap.problems.some((p) => typeof p === 'string' && p.includes(u.path) && p.includes(u.code)), `problems names ${u.path}`);
  // What could be read is all there.
  const keys = snap.idb.spellforge.stores.cards.rows.map((r) => r.key).sort();
  assert.deepEqual(keys, ['Kept', 'Orphan']);
});

test('nothing unreadable: the list is empty', () => {
  const d = makeLib();
  const snap = readDesktopLibrary({ libraryDir: d.libDir });
  assert.deepEqual(snap.unreadable, []);
  assert.deepEqual(snap.problems, []);
});

test('a card file removed between listing and reading is noted; one removed after reading keeps its content', () => {
  const d = makeLib();
  const orphan = path.join(d.libDir, 'cards', 'Orphan.json');
  // Removed before it could be read.
  let snap = failing({ [orphan]: 'ENOENT' }, () => readDesktopLibrary({ libraryDir: d.libDir }));
  assert.deepEqual(snap.unreadable, [{ path: orphan, code: 'ENOENT', kind: 'card' }]);
  assert.match(snap.problems[0], /disappeared/);
  // Removed after it was read but before its date was looked up: no crash, card kept.
  const origStat = fs.statSync;
  fs.statSync = function (p, ...rest) {
    if (path.resolve(String(p)) === orphan) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return origStat.call(this, p, ...rest);
  };
  try {
    snap = readDesktopLibrary({ libraryDir: d.libDir });
  } finally {
    fs.statSync = origStat;
  }
  const row = snap.idb.spellforge.stores.cards.rows.find((r) => r.key === 'Orphan');
  assert.ok(row && row.value.json.includes('Orphan'));
  assert.ok(row.value.savedAt > 0);
});

test('backup command: warns and exits 2 when files could not be read, still writes the backup; exits 0 otherwise', () => {
  const d = makeLib();
  const cli = path.join(__dirname, '..', 'cli', 'desktop-backup.js');
  const out = path.join(d.root, 'out.sfbackup');
  const userData = path.join(d.root, 'AppData');
  fs.mkdirSync(userData);
  // A preload that makes one file fail to read inside the command's own process.
  const preload = path.join(d.root, 'fail-read.js');
  fs.writeFileSync(
    preload,
    `const fs = require('node:fs'); const path = require('node:path'); const orig = fs.readFileSync;
     fs.readFileSync = function (p, ...r) { if (path.resolve(String(p)) === ${JSON.stringify(d.histFile)}) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return orig.call(this, p, ...r); };`,
  );
  const args = [cli, '--library', d.libDir, '--userdata', userData, '--out', out];
  const env = { ...process.env, HOME: d.root, USERPROFILE: d.root };
  const bad = spawnSync(process.execPath, ['--require', preload, ...args], { encoding: 'utf8', env });
  assert.equal(bad.status, 2, bad.stderr);
  assert.match(bad.stderr, /could not be read/);
  assert.ok(bad.stderr.includes(d.histFile) && bad.stderr.includes('EBUSY'));
  const lsLine = (f) => fs.readFileSync(f, 'utf8').split('\n').map((l) => l && JSON.parse(l)).find((o) => o && o.t === 'ls');
  assert.equal(lsLine(out).unreadable.length, 1);
  fs.rmSync(out);
  const good = spawnSync(process.execPath, args, { encoding: 'utf8', env });
  assert.equal(good.status, 0, good.stderr);
  assert.ok(fs.existsSync(out));
  assert.deepEqual(lsLine(out).unreadable, []);
});

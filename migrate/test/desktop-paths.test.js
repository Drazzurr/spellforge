'use strict';
/*
 * The backup command finds the desktop app's real folders (review finding S9): the app's own
 * paths.json first, then config.json, then the real Documents folder (registry, OneDrive),
 * then <home>/Documents. Environment, platform and registry are faked; no real registry.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { resolveDesktopPaths, newestStorageBackup, registryDocuments, expandEnv } = require('../src/desktop-paths');

function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-desk-paths-'));
  const home = path.join(root, 'home');
  const userData = path.join(root, 'AppData', 'Roaming', 'Spellforge');
  fs.mkdirSync(path.join(home, 'Documents'), { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  return { root, home, userData, appData: path.join(root, 'AppData', 'Roaming') };
}
const mk = (...p) => {
  const dir = path.join(...p);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const noReg = () => {
  throw new Error('registry not to be read');
};

test("the desktop app's paths.json gives the library, Documents and Backups folders", () => {
  const w = world();
  const docs = mk(w.root, 'OneDrive', 'Documents');
  const library = mk(docs, 'Spellforge', 'Library');
  const backups = mk(docs, 'Spellforge', 'Backups');
  fs.writeFileSync(path.join(w.userData, 'paths.json'), JSON.stringify({ documents: docs, library, backups, writtenAt: new Date().toISOString() }));
  // config.json naming another folder doesn't win over the app's own record.
  fs.writeFileSync(path.join(w.userData, 'config.json'), JSON.stringify({ libraryDir: path.join(w.root, 'elsewhere') }));
  const p = resolveDesktopPaths({ env: { APPDATA: w.appData }, platform: 'win32', homedir: w.home, regQuery: noReg });
  assert.equal(p.userDataDir, w.userData);
  assert.equal(p.documentsDir, docs);
  assert.equal(p.libraryDir, library);
  assert.equal(p.backupsDir, backups);
  assert.equal(p.outFile('2026-12-15'), path.join(backups, 'Spellforge desktop backup 2026-12-15.sfbackup'));
  assert.match(p.libraryFrom, /paths\.json/);
});

test('without paths.json: config.json libraryDir, then the Documents folder', () => {
  const w = world();
  fs.writeFileSync(path.join(w.userData, 'config.json'), JSON.stringify({ libraryDir: path.join(w.root, 'MyLib') }));
  let p = resolveDesktopPaths({ userdata: w.userData, env: {}, platform: 'linux', homedir: w.home });
  assert.equal(p.libraryDir, path.join(w.root, 'MyLib'));
  assert.equal(p.documentsDir, path.join(w.home, 'Documents'));
  assert.equal(p.backupsDir, path.join(w.home, 'Documents', 'Spellforge', 'Backups'));
  fs.rmSync(path.join(w.userData, 'config.json'));
  p = resolveDesktopPaths({ userdata: w.userData, env: {}, platform: 'linux', homedir: w.home });
  assert.equal(p.libraryDir, path.join(w.home, 'Documents', 'Spellforge', 'Library'));
});

test('OneDrive Documents (in env order) is used when it holds Spellforge, for library, backups and --out alike', () => {
  const w = world();
  const consumer = mk(w.root, 'OneDrive - Personal');
  const commercial = mk(w.root, 'OneDrive - Work');
  mk(commercial, 'Documents', 'Spellforge', 'Library');
  mk(consumer, 'Documents'); // exists, but no Spellforge in it
  const env = { APPDATA: w.appData, OneDriveConsumer: consumer, OneDriveCommercial: commercial };
  const p = resolveDesktopPaths({ env, platform: 'linux', homedir: w.home });
  const docs = path.join(commercial, 'Documents');
  assert.equal(p.documentsDir, docs);
  assert.equal(p.libraryDir, path.join(docs, 'Spellforge', 'Library'));
  assert.equal(p.backupsDir, path.join(docs, 'Spellforge', 'Backups'));
  assert.equal(path.dirname(p.outFile('d')), p.backupsDir);
  assert.match(p.documentsFrom, /OneDriveCommercial/);
  // With no Spellforge anywhere, the first Documents that exists is used.
  fs.rmSync(path.join(docs, 'Spellforge'), { recursive: true });
  assert.equal(resolveDesktopPaths({ env, platform: 'linux', homedir: w.home }).documentsDir, path.join(consumer, 'Documents'));
});

test('Windows registry Documents (with %VARS%) comes before the OneDrive guesses; failures are ignored', () => {
  const w = world();
  const profile = mk(w.root, 'Users', 'jm');
  mk(profile, 'Redirected Docs', 'Spellforge', 'Library');
  const oneDrive = mk(w.root, 'OneDrive');
  mk(oneDrive, 'Documents', 'Spellforge', 'Library');
  const env = { APPDATA: w.appData, USERPROFILE: profile, OneDrive: oneDrive };
  const calls = [];
  const regQuery = (key, value) => {
    calls.push([key, value]);
    return `\r\nHKEY_CURRENT_USER\\${key.slice(5)}\r\n    Personal    REG_EXPAND_SZ    %userprofile%${path.sep}Redirected Docs\r\n\r\n`;
  };
  let p = resolveDesktopPaths({ env, platform: 'win32', homedir: w.home, regQuery });
  assert.equal(p.documentsDir, path.join(profile, 'Redirected Docs'));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], 'Personal');
  assert.match(calls[0][0], /User Shell Folders$/);
  // reg.exe failing or timing out: on to OneDrive.
  p = resolveDesktopPaths({ env, platform: 'win32', homedir: w.home, regQuery: noReg });
  assert.equal(p.documentsDir, path.join(oneDrive, 'Documents'));
  // Not Windows: the registry isn't asked.
  p = resolveDesktopPaths({ env, platform: 'linux', homedir: w.home, regQuery: noReg });
  assert.equal(p.documentsDir, path.join(oneDrive, 'Documents'));
});

test('a paths.json naming folders that are gone is passed over, with a note', () => {
  const w = world();
  fs.writeFileSync(path.join(w.userData, 'paths.json'), JSON.stringify({ documents: path.join(w.root, 'gone'), library: path.join(w.root, 'gone', 'Spellforge', 'Library'), backups: path.join(w.root, 'gone', 'B') }));
  const p = resolveDesktopPaths({ userdata: w.userData, env: {}, platform: 'linux', homedir: w.home });
  assert.equal(p.documentsDir, path.join(w.home, 'Documents'));
  assert.equal(p.libraryDir, path.join(w.home, 'Documents', 'Spellforge', 'Library'));
  assert.equal(p.backupsDir, path.join(w.home, 'Documents', 'Spellforge', 'Backups'));
  assert.ok(p.notes.length >= 2);
  // A broken paths.json is ignored too.
  fs.writeFileSync(path.join(w.userData, 'paths.json'), '{not json');
  assert.equal(resolveDesktopPaths({ userdata: w.userData, env: {}, platform: 'linux', homedir: w.home }).libraryDir, p.libraryDir);
});

test('command-line folders win; a fake fs can stand in for the disk', () => {
  const dirs = new Set(['/fake/docs', '/fake/docs/Spellforge']);
  const files = { '/fake/ud/paths.json': JSON.stringify({ documents: '/fake/docs', library: '/fake/lib' }) };
  const fakeFs = {
    statSync: (p) => {
      if (!dirs.has(p)) throw Object.assign(new Error('nope'), { code: 'ENOENT' });
      return { isDirectory: () => true };
    },
    readFileSync: (p) => {
      if (!(p in files)) throw Object.assign(new Error('nope'), { code: 'ENOENT' });
      return files[p];
    },
  };
  const base = { userdata: '/fake/ud', env: {}, platform: 'linux', homedir: '/fake/home', fs: fakeFs, path: path.posix };
  let p = resolveDesktopPaths(base);
  assert.equal(p.documentsDir, '/fake/docs');
  assert.equal(p.libraryDir, '/fake/docs/Spellforge/Library', '/fake/lib does not exist, so not used');
  dirs.add('/fake/lib');
  assert.equal(resolveDesktopPaths(base).libraryDir, '/fake/lib');
  p = resolveDesktopPaths({ ...base, library: '/cli/lib', out: '/cli/out.sfbackup' });
  assert.equal(p.libraryDir, '/cli/lib');
  assert.equal(p.outFile('d'), '/cli/out.sfbackup');
});

test('helpers: %VAR% expansion, registry output parsing, newest storage copy', () => {
  assert.equal(expandEnv('%UserProfile%\\Docs %NOPE%', { USERPROFILE: 'C:\\Users\\jm' }), 'C:\\Users\\jm\\Docs %NOPE%');
  assert.equal(registryDocuments({ OneDrive: 'D:\\OD' }, () => '    Personal    REG_EXPAND_SZ    %OneDrive%\\Documents\r\n'), 'D:\\OD\\Documents');
  assert.equal(registryDocuments({}, () => '    Personal    REG_SZ    E:\\Docs\r\n'), 'E:\\Docs');
  assert.equal(registryDocuments({}, () => '    Personal    REG_EXPAND_SZ    %MISSING%\\Documents\r\n'), null, 'an unexpanded %VAR% is not a folder');
  assert.equal(registryDocuments({}, () => ''), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-desk-bk-'));
  assert.equal(newestStorageBackup(dir), null);
  for (const f of ['Spellforge desktop storage 2026-12-01.sfbackup', 'Spellforge desktop storage 2026-12-14.sfbackup', 'Spellforge desktop backup 2026-12-15.sfbackup']) fs.writeFileSync(path.join(dir, f), '');
  assert.equal(newestStorageBackup(dir), path.join(dir, 'Spellforge desktop storage 2026-12-14.sfbackup'));
  assert.equal(newestStorageBackup(path.join(dir, 'missing')), null);
});

test('backup command: uses the folders from paths.json and says which it used', () => {
  const w = world();
  const docs = mk(w.root, 'OneDrive', 'Documents');
  const library = mk(docs, 'Spellforge', 'Library');
  const backups = mk(docs, 'Spellforge', 'Backups');
  fs.writeFileSync(path.join(library, 'library.json'), JSON.stringify({ version: 1, cards: {} }));
  fs.writeFileSync(path.join(w.userData, 'paths.json'), JSON.stringify({ documents: docs, library, backups, writtenAt: new Date().toISOString() }));
  const cli = path.join(__dirname, '..', 'cli', 'desktop-backup.js');
  // home/Documents has no library: the old command would have said "No Spellforge library".
  const r = spawnSync(process.execPath, [cli, '--userdata', w.userData], { encoding: 'utf8', env: { ...process.env, HOME: w.home, USERPROFILE: w.home } });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(`Library folder: ${library}`), r.stdout);
  assert.ok(r.stdout.includes(`Documents folder: ${docs}`), r.stdout);
  const written = fs.readdirSync(backups).filter((f) => f.startsWith('Spellforge desktop backup '));
  assert.equal(written.length, 1);
});

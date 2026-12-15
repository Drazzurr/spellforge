#!/usr/bin/env node
'use strict';
/*
 * Makes a Spellforge backup file (.sfbackup) from the Electron desktop app's files, without
 * changing them. The test build can restore it (Settings > Restore from a backup).
 *
 *   node migrate/cli/desktop-backup.js [--library <dir>] [--userdata <dir>]
 *        [--browser <backup made inside the Electron app>] [--out <file>]
 *
 * Defaults: the folders the desktop app itself uses. They come from %APPDATA%\Spellforge\paths.json
 * (written by the desktop app), else libraryDir in config.json, else the real Documents folder
 * (the registry's Documents folder, OneDrive's Documents, then <home>\Documents):
 *                     --library  Documents\Spellforge\Library
 *                     --userdata %APPDATA%\Spellforge
 *                     --out      Documents\Spellforge\Backups\Spellforge desktop backup <date>.sfbackup
 *
 * Exit code: 0 when every file was read; 2 when some files could not be read (the backup is
 * still written, but is incomplete: run it again once they can be read); 1 on failure.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = path.join(__dirname, '..', 'src');
for (const f of ['codec.js', 'legacy-web.js', 'migrate.js', 'backup.js']) vm.runInThisContext(fs.readFileSync(path.join(SRC, f), 'utf8'), { filename: f });
const { codec, backup } = globalThis.SpellforgeMigrate;
const { readDesktopLibrary, encodeSnapshot } = require('../src/desktop-library');
const { resolveDesktopPaths, newestStorageBackup } = require('../src/desktop-paths');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : null;
}

async function main() {
  const paths = resolveDesktopPaths({ library: arg('library'), userdata: arg('userdata'), out: arg('out') });
  const { userDataDir, libraryDir } = paths;
  console.log(`Documents folder: ${paths.documentsDir} (from ${paths.documentsFrom})`);
  console.log(`Library folder: ${libraryDir} (from ${paths.libraryFrom})`);
  for (const n of paths.notes) console.log(`Note: ${n}`);
  if (!fs.existsSync(libraryDir)) throw new Error(`No Spellforge library at ${libraryDir}. Use --library to point at it.`);
  let browserSnapshot = null;
  // The desktop app's daily copy of its own browser storage (frames, fonts, templates,
  // decks, favorites, settings), if it has made one: the newest is used unless --browser says.
  let browserFile = arg('browser');
  if (!browserFile) {
    browserFile = newestStorageBackup(paths.backupsDir);
    console.log(browserFile ? `Desktop storage copy: ${browserFile}` : `No desktop storage copy in ${paths.backupsDir} (from ${paths.backupsFrom})`);
  }
  if (browserFile) browserSnapshot = (await backup.readBackup(fs.readFileSync(browserFile, 'utf8'))).legacy;

  const snap = await encodeSnapshot(readDesktopLibrary({ libraryDir, userDataDir, browserSnapshot }), codec);
  if (snap.localStorage['sf-sync']) snap.localStorage['sf-sync'] = backup.scrubSync(snap.localStorage['sf-sync']);
  const createdAt = new Date().toISOString();
  const doc = { format: backup.FORMAT, version: backup.VERSION, createdAt, app: { name: 'Spellforge desktop (Electron)', libraryDir }, summary: backup.summarize(snap, null), legacy: snap, next: null };
  const out = paths.outFile(createdAt.slice(0, 10));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(`${out}.tmp`, JSON.stringify(doc));
  fs.renameSync(`${out}.tmp`, out);
  console.log(`Backup written: ${out}`);
  console.log(JSON.stringify(doc.summary));
  for (const p of snap.problems || []) console.log(`Note: ${p}`);
  const unreadable = snap.unreadable || [];
  if (unreadable.length) {
    console.error(`WARNING: ${unreadable.length} file${unreadable.length === 1 ? '' : 's'} could not be read, so this backup is INCOMPLETE:`);
    for (const u of unreadable) console.error(`  ${u.path} (${u.code})`);
    console.error('Close the desktop app, make sure these files are on this computer (OneDrive: "Always keep on this device") and not locked by antivirus, then run this again.');
    process.exitCode = 2;
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});

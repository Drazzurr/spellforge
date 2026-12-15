#!/usr/bin/env node
'use strict';
/*
 * Makes a Spellforge backup file (.sfbackup) from the Electron desktop app's files, without
 * changing them. The test build can restore it (Settings > Restore from a backup).
 *
 *   node migrate/cli/desktop-backup.js [--library <dir>] [--userdata <dir>]
 *        [--browser <backup made inside the Electron app>] [--out <file>]
 *
 * Defaults (Windows): --library  Documents\Spellforge\Library (or libraryDir from config.json)
 *                     --userdata %APPDATA%\Spellforge
 *                     --out      Documents\Spellforge\Backups\Spellforge desktop backup <date>.sfbackup
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const SRC = path.join(__dirname, '..', 'src');
for (const f of ['codec.js', 'legacy-web.js', 'migrate.js', 'backup.js']) vm.runInThisContext(fs.readFileSync(path.join(SRC, f), 'utf8'), { filename: f });
const { codec, backup } = globalThis.SpellforgeMigrate;
const { readDesktopLibrary, encodeSnapshot } = require('../src/desktop-library');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : null;
}

async function main() {
  const home = os.homedir();
  const userDataDir = arg('userdata') || path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Spellforge');
  let libraryDir = arg('library');
  if (!libraryDir) {
    try {
      libraryDir = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).libraryDir || null;
    } catch {}
  }
  libraryDir = libraryDir || path.join(home, 'Documents', 'Spellforge', 'Library');
  if (!fs.existsSync(libraryDir)) throw new Error(`No Spellforge library at ${libraryDir}. Use --library to point at it.`);
  let browserSnapshot = null;
  // The desktop app's daily copy of its own browser storage (frames, fonts, templates,
  // decks, favorites, settings), if it has made one: the newest is used unless --browser says.
  let browserFile = arg('browser');
  if (!browserFile) {
    const dir = path.join(home, 'Documents', 'Spellforge', 'Backups');
    try {
      const newest = fs.readdirSync(dir).filter((f) => f.startsWith('Spellforge desktop storage ') && f.endsWith('.sfbackup')).sort().pop();
      if (newest) browserFile = path.join(dir, newest);
    } catch {}
  }
  if (browserFile) browserSnapshot = (await backup.readBackup(fs.readFileSync(browserFile, 'utf8'))).legacy;

  const snap = await encodeSnapshot(readDesktopLibrary({ libraryDir, userDataDir, browserSnapshot }), codec);
  if (snap.localStorage['sf-sync']) snap.localStorage['sf-sync'] = backup.scrubSync(snap.localStorage['sf-sync']);
  const createdAt = new Date().toISOString();
  const doc = { format: backup.FORMAT, version: backup.VERSION, createdAt, app: { name: 'Spellforge desktop (Electron)', libraryDir }, summary: backup.summarize(snap, null), legacy: snap, next: null };
  const out = arg('out') || path.join(home, 'Documents', 'Spellforge', 'Backups', `Spellforge desktop backup ${createdAt.slice(0, 10)}.sfbackup`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(`${out}.tmp`, JSON.stringify(doc));
  fs.renameSync(`${out}.tmp`, out);
  console.log(`Backup written: ${out}`);
  console.log(JSON.stringify(doc.summary));
  for (const p of snap.problems || []) console.log(`Note: ${p}`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});

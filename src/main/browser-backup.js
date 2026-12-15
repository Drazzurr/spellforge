'use strict';
/**
 * Copies what the desktop editor keeps in its own browser storage (My frames, My fonts,
 * templates, decks, collections, favorites, Card Conjurer and Spellforge settings) to a
 * backup file once a day, so the new Spellforge can bring it across. Saved cards are files
 * already and aren't part of this.
 *
 * Only reads the page's storage; never writes, upgrades or deletes anything in it. The
 * GitHub sync key is left out. Files go to Documents\Spellforge\Backups as
 * "Spellforge desktop storage YYYY-MM-DD.sfbackup"; the newest 7 are kept (only files
 * with that name are ever removed).
 */
const fs = require('node:fs');
const path = require('node:path');

const MIGRATE_SRC = path.join(__dirname, '..', '..', 'migrate', 'src');
const SCRIPTS = ['codec.js', 'legacy-web.js', 'migrate.js', 'backup.js'];
const PREFIX = 'Spellforge desktop storage ';
const KEEP = 7;

// Runs in the page. The editor wraps localStorage so card keys come from the library
// folder; the real storage is read directly instead.
const COLLECT = `(async () => {
  const M = window.SpellforgeMigrate;
  const realLs = Object.getOwnPropertyDescriptor(Window.prototype, 'localStorage').get.call(window);
  const snap = await M.legacyWeb.snapshot({ localStorage: realLs });
  for (const k of Object.keys(snap.localStorage || {})) if (k === 'sf-sync') snap.localStorage[k] = M.backup.scrubSync(snap.localStorage[k]);
  const doc = { format: M.backup.FORMAT, version: M.backup.VERSION, createdAt: new Date().toISOString(), app: 'spellforge-desktop-electron', summary: M.backup.summarize(snap, null), legacy: snap, next: null };
  return JSON.stringify(doc);
})()`;

function backupDir(app) {
  return path.join(app.getPath('documents'), 'Spellforge', 'Backups');
}

/** Today's file, or null if it was already written today. */
function dueFile(dir, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const file = path.join(dir, `${PREFIX}${day}.sfbackup`);
  return fs.existsSync(file) ? null : file;
}

function prune(dir) {
  const ours = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(PREFIX) && f.endsWith('.sfbackup'))
    .sort();
  for (const f of ours.slice(0, Math.max(0, ours.length - KEEP))) fs.rmSync(path.join(dir, f), { force: true });
}

/** Called once the editor page has loaded. Never throws; returns the file written or null. */
async function run(webContents, app, log = () => {}) {
  try {
    const dir = backupDir(app);
    fs.mkdirSync(dir, { recursive: true });
    const file = dueFile(dir);
    if (!file) return null;
    const src = SCRIPTS.map((f) => fs.readFileSync(path.join(MIGRATE_SRC, f), 'utf8')).join('\n;\n');
    await webContents.executeJavaScript(`${src}\n;0`);
    const json = await webContents.executeJavaScript(COLLECT);
    const doc = JSON.parse(json);
    if (doc.format !== 'spellforge-backup' || !doc.legacy) throw new Error('unexpected backup shape');
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, json);
    fs.renameSync(tmp, file);
    prune(dir);
    log(`browser storage backed up to ${file} (${JSON.stringify(doc.summary)})`);
    return file;
  } catch (err) {
    log(`browser storage backup skipped: ${err && err.message}`);
    return null;
  }
}

module.exports = { run, dueFile, prune, backupDir, PREFIX, COLLECT, SCRIPTS, MIGRATE_SRC };

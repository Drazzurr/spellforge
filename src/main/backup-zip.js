'use strict';
/**
 * Windows app side of Settings > Backup (src/ui/backup-zip.js does the rest in the page).
 *
 * Export: the page asks for the library (Documents\Spellforge\Library and the auto-save) as
 * backup rows, a batch at a time, and streams the finished zip here to a file the user picked.
 * The file is written as "<name>.part-<pid>", read back and checked, and only then renamed
 * into place, so a failed or cancelled backup never leaves a half file under the real name.
 *
 * Import: adds earlier versions and deleted cards to the library folders. Nothing already
 * there is replaced, pruned or removed (see Library.addVersion / addDeleted).
 *
 * Only reads the library for export; the library files are never changed by it.
 */
const fs = require('node:fs');
const path = require('node:path');
const { readDesktopLibrary } = require('./desktop-library');

const UI = path.join(__dirname, '..', 'ui');
let migrate = null;
/** The backup reader shared with the page (codec, zip, backup), loaded into this process once. */
function backupModules() {
  if (!migrate) {
    for (const f of ['sfm-codec.js', 'sfm-zip.js', 'sfm-backup.js']) require(path.join(UI, f));
    migrate = globalThis.SpellforgeMigrate;
  }
  return migrate;
}

/**
 * Reads a finished backup file back: it must open, every line must be there with the end
 * line last, and the zip's check numbers must match. Returns the backup's summary.
 */
async function verifyBackupFile(file) {
  if (typeof fs.openAsBlob !== 'function') return null; // older runtime: nothing to read it with
  const M = backupModules();
  const b = await M.backup.openBackup(await fs.openAsBlob(file));
  let lines = 0;
  let end = null;
  for await (const line of b.source.lines()) {
    lines++;
    if (line.startsWith('{"t":"end"')) end = JSON.parse(line);
  }
  if (!end || end.lines !== lines) throw new Error('The saved file did not read back correctly. Try again, and keep the old backup until a new one works.');
  return end.summary || null;
}

function registerBackupIpc({ ipcMain, dialog, BrowserWindow, getLibrary, libraryDir, userDataDir, backupsDir, log = () => {} }) {
  let seq = 0;
  const reads = new Map(); // id -> library snapshot (export)
  const saves = new Map(); // id -> { fd, tmp, final }

  ipcMain.handle('backup:library-open', () => {
    const snap = readDesktopLibrary({ libraryDir: libraryDir(), userDataDir: userDataDir() });
    const id = ++seq;
    reads.set(id, snap);
    const stores = {};
    for (const [s, st] of Object.entries(snap.idb.spellforge.stores)) stores[s] = { keyPath: st.keyPath, autoIncrement: st.autoIncrement, count: st.rows.length };
    return { id, stores, localStorage: snap.localStorage, problems: snap.problems, unreadable: snap.unreadable, transientCards: snap.transientCards };
  });
  ipcMain.handle('backup:library-rows', (_e, id, store, start, count) => {
    const snap = reads.get(id);
    const st = snap && snap.idb.spellforge.stores[store];
    if (!st) return [];
    return st.rows.slice(start, start + Math.min(200, Math.max(1, count))).map(({ key, value }) => ({ key, value }));
  });
  ipcMain.handle('backup:library-close', (_e, id) => void reads.delete(id));

  ipcMain.handle('backup:save-begin', async (e, name) => {
    fs.mkdirSync(backupsDir(), { recursive: true });
    const res = await dialog.showSaveDialog(BrowserWindow.fromWebContents(e.sender), {
      defaultPath: path.join(backupsDir(), String(name || 'Spellforge backup.zip').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '')),
      filters: [{ name: 'Spellforge backup', extensions: ['zip'] }],
    });
    if (res.canceled || !res.filePath) return null;
    const final = /\.zip$/i.test(res.filePath) ? res.filePath : `${res.filePath}.zip`;
    const tmp = `${final}.part-${process.pid}`;
    const fd = fs.openSync(tmp, 'w');
    const id = ++seq;
    saves.set(id, { fd, tmp, final });
    return { id, path: final };
  });
  ipcMain.handle('backup:save-chunk', (_e, id, bytes) => {
    const s = saves.get(id);
    if (!s) throw new Error('This backup was already closed.');
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let off = 0; off < buf.length; ) off += fs.writeSync(s.fd, buf, off);
    return true;
  });
  const dropSave = (id) => {
    const s = saves.get(id);
    if (!s) return;
    saves.delete(id);
    try {
      fs.closeSync(s.fd);
    } catch {}
    fs.rmSync(s.tmp, { force: true });
  };
  ipcMain.handle('backup:save-abort', (_e, id) => dropSave(id));
  ipcMain.handle('backup:save-end', async (_e, id) => {
    const s = saves.get(id);
    if (!s) throw new Error('This backup was already closed.');
    try {
      fs.fsyncSync(s.fd);
      fs.closeSync(s.fd);
      s.fd = null;
      const summary = await verifyBackupFile(s.tmp);
      fs.renameSync(s.tmp, s.final);
      saves.delete(id);
      log(`backup saved: ${s.final}`);
      return { path: s.final, summary };
    } catch (err) {
      saves.delete(id);
      if (s.fd != null) {
        try {
          fs.closeSync(s.fd);
        } catch {}
      }
      fs.rmSync(s.tmp, { force: true });
      throw err;
    }
  });

  // Import: earlier versions and deleted cards go into the library's own folders.
  ipcMain.handle('backup:version-count', (_e, key) => getLibrary().versionCount(String(key)));
  ipcMain.handle('backup:add-version', (_e, key, json, savedAt) => getLibrary().addVersion(String(key), String(json), Number(savedAt) || 0));
  ipcMain.handle('backup:add-deleted', (_e, key, json, deletedAt) => getLibrary().addDeleted(String(key), String(json), Number(deletedAt) || 0));
}

module.exports = { registerBackupIpc, verifyBackupFile };

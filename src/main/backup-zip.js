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
const zlib = require('node:zlib');
const { readDesktopLibrary, loadRow } = require('./desktop-library');

/** Most a batch of rows carries, so a big library never sits in memory at once. */
const BATCH_BYTES = 8 * 1024 * 1024;

const UI = path.join(__dirname, '..', 'ui');
let migrate = null;
/** The backup reader shared with the page (codec, zip, backup), loaded into this process once. */
function backupModules() {
  if (!migrate) {
    for (const f of ['sfm-codec.js', 'sfm-guard.js', 'sfm-zip.js', 'sfm-backup.js']) require(path.join(UI, f));
    migrate = globalThis.SpellforgeMigrate;
  }
  return migrate;
}

/**
 * Reads a finished backup file back: the zip's table of contents must open, the backup inside
 * must decompress with matching check numbers, and every line must be there with the end line
 * last. Returns the backup's summary. Streams the file with Node's own zlib, a piece at a time,
 * so a large backup is never held in memory.
 */
async function verifyBackupFile(file) {
  if (typeof fs.openAsBlob !== 'function') return null; // older runtime: nothing to read it with
  const Z = backupModules().zip;
  const blob = await fs.openAsBlob(file);
  const entry = await Z.findBackup(blob);
  if (!entry || (entry.method !== 0 && entry.method !== 8) || entry.flags & 1) throw new Error(READ_BACK_FAILED);
  const lh = Buffer.alloc(30);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, lh, 0, 30, entry.offset);
  } finally {
    fs.closeSync(fd);
  }
  if (lh.readUInt32LE(0) !== 0x04034b50) throw new Error(READ_BACK_FAILED);
  const dataStart = entry.offset + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
  const raw = fs.createReadStream(file, { start: dataStart, end: dataStart + entry.compressedSize - 1, highWaterMark: 1024 * 1024 });
  const data = entry.method === 8 ? raw.pipe(zlib.createInflateRaw()) : raw;
  raw.on('error', (err) => data.destroy(err));
  let crc = 0;
  let size = 0;
  let lines = 0;
  let tail = Buffer.alloc(0); // the bytes after the last line break seen so far
  let last = ''; // the last whole line
  for await (const chunk of data) {
    crc = Z.crc32(chunk, crc);
    size += chunk.length;
    let from = 0;
    for (let i = chunk.indexOf(10); i !== -1; i = chunk.indexOf(10, i + 1)) {
      const line = Buffer.concat([tail, chunk.subarray(from, i)]);
      tail = Buffer.alloc(0);
      from = i + 1;
      if (line.length) {
        lines++;
        if (line.length < 1 << 20) last = line.toString('utf8');
        else last = '';
      }
    }
    // A line longer than one piece is kept whole until its end only if it is short enough to be the end line.
    const rest = chunk.subarray(from);
    tail = tail.length + rest.length <= 1 << 20 ? Buffer.concat([tail, rest]) : Buffer.from('x');
  }
  if (tail.length) {
    lines++;
    last = tail.toString('utf8');
  }
  if (crc >>> 0 !== entry.crc >>> 0 || size !== entry.size) throw new Error(READ_BACK_FAILED);
  let end = null;
  try {
    if (last.startsWith('{"t":"end"')) end = JSON.parse(last);
  } catch {}
  if (!end || end.lines !== lines) throw new Error(READ_BACK_FAILED);
  return end.summary || null;
}
const READ_BACK_FAILED = 'The saved file did not read back correctly. Try again, and keep the old backup until a new one works.';

function registerBackupIpc({ ipcMain, dialog, BrowserWindow, getLibrary, libraryDir, userDataDir, backupsDir, log = () => {} }) {
  let seq = 0;
  const reads = new Map(); // id -> library snapshot (export)
  const saves = new Map(); // id -> { fd, tmp, final }
  // A window closed or reloaded mid-backup: let go of its reads and remove its unfinished file.
  const watched = new WeakSet();
  const ownedBy = (e, id, map) => {
    const wc = e && e.sender;
    if (!wc || typeof wc.once !== 'function') return;
    if (!watched.has(wc)) {
      watched.add(wc);
      wc.once('destroyed', () => {
        for (const [rid, r] of reads) if (r.owner === wc) reads.delete(rid);
        for (const [sid, sv] of saves) if (sv.owner === wc) dropSave(sid);
      });
    }
    map.get(id).owner = wc;
  };

  ipcMain.handle('backup:library-open', (e) => {
    // Lazy: only names and file paths are held here; each batch's files are read when asked for.
    const snap = readDesktopLibrary({ libraryDir: libraryDir(), userDataDir: userDataDir(), lazy: true });
    const id = ++seq;
    reads.set(id, snap);
    ownedBy(e, id, reads);
    const stores = {};
    for (const [s, st] of Object.entries(snap.idb.spellforge.stores)) stores[s] = { keyPath: st.keyPath, autoIncrement: st.autoIncrement, count: st.rows.length };
    return { id, stores, localStorage: snap.localStorage, problems: snap.problems, unreadable: snap.unreadable, transientCards: snap.transientCards };
  });
  // { rows: [{ key, value }], next, problems }: from `start`, up to `count` rows or about
  // BATCH_BYTES of content. A file that can no longer be read is left out and named in problems.
  ipcMain.handle('backup:library-rows', (_e, id, store, start, count) => {
    const snap = reads.get(id);
    const st = snap && snap.idb.spellforge.stores[store];
    if (!st) return { rows: [], next: start, problems: [] };
    const rows = [];
    const problems = [];
    const max = Math.min(200, Math.max(1, count));
    let i = start;
    let bytes = 0;
    for (; i < st.rows.length && rows.length < max && bytes < BATCH_BYTES; i++) {
      const r = st.rows[i];
      try {
        const row = loadRow(r);
        bytes += (row.value && (row.value.json || row.value.dataUrl || '').length) || 0;
        rows.push(row);
      } catch (err) {
        problems.push(`Could not read ${r.file || r.thumbFile} (${(err && err.code) || err.message}); it is not in this backup.`);
      }
    }
    return { rows, next: i, problems };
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
    ownedBy(e, id, saves);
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

'use strict';
/**
 * Copies what the desktop editor keeps in its own browser storage (My frames, My fonts,
 * templates, decks, collections, favorites, Card Conjurer and Spellforge settings) to a
 * backup file once a day, so the new Spellforge can bring it across. Saved cards are files
 * already and aren't part of this.
 *
 * Only reads the page's storage; never writes, upgrades or deletes anything in it. The
 * GitHub sync key is left out. Files go to Documents\Spellforge\Backups as
 * "Spellforge desktop storage YYYY-MM-DD.sfbackup"; the newest 3 are kept, a day whose
 * storage is the same as the newest file's gets no new file, and only files with that name,
 * our own leftover "....sfbackup.tmp" files and our small state file are ever touched.
 *
 * The reading is done in a hidden window on the editor's own session and site (cc://app)
 * that runs none of the editor's code, so the editor's page doesn't stall for it. The file's
 * text is built there in chunks and streamed to disk, hashed on the way.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MIGRATE_SRC = path.join(__dirname, '..', '..', 'migrate', 'src');
const SCRIPTS = ['codec.js', 'guard.js', 'legacy-web.js', 'migrate.js', 'backup.js'];
const PREFIX = 'Spellforge desktop storage ';
/** { file, contentHash, bytes, checkedOn }: the newest file's data hash, and the last day checked. */
const STATE_FILE = 'Spellforge desktop storage state.json';
const KEEP = 3;
/** Larger snapshots are skipped (with a log line) rather than written. */
const MAX_BYTES = 1.5 * 1024 ** 3;
/** A small file the cc:// protocol serves with no scripts: the hidden window's page. */
const HIDDEN_PAGE = '/__spellforge/bridge.css';
const HEAD_RE = /^\{"format":"spellforge-backup","version":\d+,"layout":"lines","createdAt":"[^"]+","app":"spellforge-desktop-electron"\}\n$/;
/** The last line of a complete file. */
const TAIL_RE = /\n\{"t":"end","summary":\{[^\n]*\}\n$/;

/**
 * Runs in the page. Reads IndexedDB and the REAL localStorage (the editor replaces
 * window.localStorage with a wrapper that answers card keys from the library folder; the
 * real one is read from a hidden same-origin about:blank frame), leaves the Sync token out
 * and builds the backup file's text as chunks kept in window.__sfBrowserBackup, yielding
 * between chunks. Resolves { ok, parts, chars, summary } or { ok: false, name, error }.
 * The text is backup format 2 (one record per line). Chunk 0 is line 1 alone, the only part
 * that changes on every run (createdAt); the other chunks are the data lines.
 */
const COLLECT = `(async () => {
  const M = window.SpellforgeMigrate;
  const CHUNK = 8 * 1024 * 1024;
  try {
    const problems = [];
    let frame = null;
    let realLs = null;
    let legacy;
    try {
      try {
        frame = document.createElement('iframe');
        frame.hidden = true;
        (document.body || document.documentElement).appendChild(frame);
        realLs = (frame.contentWindow && frame.contentWindow.localStorage) || null;
      } catch (e) {
        realLs = null;
      }
      if (!realLs) {
        const d = Object.getOwnPropertyDescriptor(window, 'localStorage');
        const wrapped = !!window.spellforgeHost || !!(d && d.get && !/\\[native code\\]/.test(Function.prototype.toString.call(d.get)));
        realLs = window.localStorage;
        if (wrapped)
          problems.push({ where: 'localStorage', message: 'The real localStorage could not be reached, so it was read through the editor wrapper: "cardKeys" and any key named like a library card hold the library values, not the stored ones.' });
      }
      legacy = await M.backup.liveLegacy({ localStorage: realLs });
    } finally {
      try {
        if (frame) frame.remove();
      } catch (e) {}
    }
    legacy.ls.errors = (legacy.ls.errors || []).concat(problems);
    // The time of the read is in line 1 (createdAt), so the data lines don't change unless the data does.
    legacy.ls.takenAt = null;
    const parts = [];
    let buf = '';
    let chars = 0;
    let summary = null;
    const flush = async () => {
      if (!buf) return;
      parts.push(buf);
      chars += buf.length;
      buf = '';
      await new Promise((r) => setTimeout(r, 0));
    };
    // One record per line (backup format 2); the Sync key is left out by backupLines.
    // Line 1 alone in part 0: it is the only part that changes on every run.
    let first = true;
    for await (const line of M.backup.backupLines({ legacy, app: 'spellforge-desktop-electron' })) {
      if (first) {
        parts.push(line);
        chars += line.length;
        first = false;
        continue;
      }
      if (line.startsWith('{"t":"end"')) summary = JSON.parse(line).summary;
      buf += line;
      if (buf.length >= CHUNK) await flush();
    }
    await flush();
    window.__sfBrowserBackup = { parts };
    return { ok: true, parts: parts.length, chars, summary };
  } catch (err) {
    delete window.__sfBrowserBackup;
    return { ok: false, name: (err && err.name) || 'Error', error: String((err && err.message) || err) };
  }
})()`;

const takePart = (i) => `(() => { const b = window.__sfBrowserBackup; const s = b && b.parts[${Number(i)}]; if (b) b.parts[${Number(i)}] = null; return s; })()`;
const DROP = 'delete window.__sfBrowserBackup; 0';

function backupDir(app) {
  return path.join(app.getPath('documents'), 'Spellforge', 'Backups');
}

const today = (now = new Date()) => now.toISOString().slice(0, 10);

function readState(dir) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(dir, STATE_FILE), 'utf8'));
    return s && typeof s === 'object' ? s : {};
  } catch {
    return {};
  }
}

function writeAtomic(file, text) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/** Our dated files, oldest first. */
function ownFiles(dir) {
  return fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(PREFIX) && f.endsWith('.sfbackup'))
    .sort();
}

/** Today's file, or null if it was already written (or found unchanged) today. */
function dueFile(dir, now = new Date()) {
  const day = today(now);
  const file = path.join(dir, `${PREFIX}${day}.sfbackup`);
  if (fs.existsSync(file)) return null;
  if (readState(dir).checkedOn === day) return null;
  return file;
}

function prune(dir) {
  const ours = ownFiles(dir);
  for (const f of ours.slice(0, Math.max(0, ours.length - KEEP))) fs.rmSync(path.join(dir, f), { force: true });
}

/** Removes our own unfinished files left by an earlier run that was cut short. */
function removeStaleTemps(dir) {
  for (const f of fs.readdirSync(dir)) if (f.startsWith(PREFIX) && f.endsWith('.sfbackup.tmp')) fs.rmSync(path.join(dir, f), { force: true });
}

function withTimeout(promise, ms, what) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => (t = setTimeout(() => rej(new Error(`${what} timed out`)), ms)))]).finally(() => clearTimeout(t));
}

/**
 * Loads the migration scripts into a page, runs COLLECT there and hands each chunk of the
 * file's text to sink(text, index), in order. exec(code) runs code in the page and resolves
 * its value. Resolves COLLECT's result; throws if the page couldn't build the file or the
 * chunks don't look like a backup file.
 */
async function collect(exec, sink, { maxChars = MAX_BYTES, timeoutMs = 10 * 60 * 1000 } = {}) {
  const src = SCRIPTS.map((f) => fs.readFileSync(path.join(MIGRATE_SRC, f), 'utf8')).join('\n;\n');
  await withTimeout(Promise.resolve().then(() => exec(`${src}\n;0`)), 60000, 'loading the migration scripts');
  try {
    const meta = await withTimeout(Promise.resolve().then(() => exec(COLLECT)), timeoutMs, 'reading the storage');
    if (!meta || !meta.ok) {
      const e = new Error((meta && meta.error) || 'the page returned nothing');
      e.name = (meta && meta.name) || 'Error';
      throw e;
    }
    if (!(meta.parts >= 2) || !meta.summary || typeof meta.summary !== 'object') throw new Error('unexpected backup shape');
    if (meta.chars > maxChars) {
      const e = new Error(`the snapshot is ${meta.chars} characters, over the ${maxChars} limit`);
      e.code = 'TOO_BIG';
      throw e;
    }
    for (let i = 0; i < meta.parts; i++) {
      const s = await withTimeout(Promise.resolve().then(() => exec(takePart(i))), 120000, 'copying the storage');
      if (typeof s !== 'string') throw new Error(`chunk ${i} is missing`);
      // A cheap shape check in place of parsing the whole file.
      if (i === 0 && !HEAD_RE.test(s)) throw new Error('unexpected backup shape');
      if (i === meta.parts - 1 && !TAIL_RE.test(s)) throw new Error('unexpected backup shape (end)');
      await sink(s, i);
    }
    return meta;
  } finally {
    await Promise.resolve()
      .then(() => exec(DROP))
      .catch(() => {});
  }
}

/** A hidden window on the editor's session, showing a script-free cc://app page. */
async function openHiddenPage(editorWc) {
  const { BrowserWindow } = require('electron');
  const { ORIGIN } = require('./protocol');
  const win = new BrowserWindow({
    show: false,
    width: 320,
    height: 240,
    skipTaskbar: true,
    focusable: false,
    paintWhenInitiallyHidden: false,
    webPreferences: { session: editorWc.session, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
  });
  const close = () => {
    try {
      if (!win.isDestroyed()) win.destroy();
    } catch {}
  };
  try {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await withTimeout(win.loadURL(`${ORIGIN}${HIDDEN_PAGE}`), 30000, 'opening the hidden page');
    if (!win.webContents.getURL().startsWith(`${ORIGIN}/`)) throw new Error("the hidden page is not on the editor's site");
    return { executeJavaScript: (code) => win.webContents.executeJavaScript(code), close, where: 'a hidden window' };
  } catch (err) {
    close();
    throw err;
  }
}

function tooBig(err) {
  return !!err && (err.code === 'TOO_BIG' || err.name === 'RangeError' || /Invalid string length|Array buffer allocation failed/i.test(String(err.message)));
}

/**
 * Called once the editor page has loaded. Never throws; returns the file written or null.
 * deps.openHidden(editorWebContents) replaces the hidden window (tests).
 */
async function run(webContents, app, log = () => {}, deps = {}) {
  let page = null;
  let tmp = null;
  let fd = null;
  let onGone = null;
  try {
    const dir = backupDir(app);
    fs.mkdirSync(dir, { recursive: true });
    removeStaleTemps(dir);
    const file = dueFile(dir);
    if (!file) return null;

    try {
      page = await (deps.openHidden || openHiddenPage)(webContents);
    } catch (err) {
      // Fall back to the editor's own page: the read then shares its thread, in chunks.
      log(`browser storage backup: no hidden window (${err && err.message}); reading in the editor page`);
      page = { executeJavaScript: (code) => webContents.executeJavaScript(code), close() {}, where: 'the editor page' };
    }
    onGone = () => page && page.close();
    if (webContents && typeof webContents.once === 'function') webContents.once('destroyed', onGone);

    tmp = `${file}.tmp`;
    fd = fs.openSync(tmp, 'w');
    const hash = crypto.createHash('sha256'); // of the data only: chunk 0 changes on every run
    let bytes = 0;
    const meta = await collect(
      (code) => page.executeJavaScript(code),
      (text, i) => {
        const b = Buffer.from(text, 'utf8');
        bytes += b.length;
        if (bytes > MAX_BYTES) {
          const e = new Error(`the snapshot is over ${MAX_BYTES} bytes`);
          e.code = 'TOO_BIG';
          throw e;
        }
        if (i > 0) hash.update(b);
        fs.writeSync(fd, b);
      },
    );
    page.close();
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    const contentHash = hash.digest('hex');

    const state = readState(dir);
    const newest = ownFiles(dir).pop();
    let newestSize = -1;
    try {
      if (newest) newestSize = fs.statSync(path.join(dir, newest)).size;
    } catch {}
    if (newest && state.file === newest && state.contentHash === contentHash && state.bytes === newestSize) {
      fs.rmSync(tmp, { force: true });
      tmp = null;
      writeAtomic(path.join(dir, STATE_FILE), JSON.stringify({ ...state, checkedOn: today() }));
      log(`browser storage unchanged since ${newest}; no new backup file (read in ${page.where})`);
      return null;
    }
    fs.renameSync(tmp, file);
    tmp = null;
    writeAtomic(path.join(dir, STATE_FILE), JSON.stringify({ file: path.basename(file), contentHash, bytes, checkedOn: today() }));
    prune(dir);
    log(`browser storage backed up to ${file} (${bytes} bytes, read in ${page.where}; ${JSON.stringify(meta.summary)})`);
    return file;
  } catch (err) {
    if (tooBig(err)) log(`browser storage backup skipped: the storage is too big for one backup file (${err.name}: ${err.message}); nothing was written`);
    else log(`browser storage backup skipped: ${err && err.message}`);
    return null;
  } finally {
    if (onGone && webContents && typeof webContents.removeListener === 'function') webContents.removeListener('destroyed', onGone);
    if (fd != null)
      try {
        fs.closeSync(fd);
      } catch {}
    if (tmp)
      try {
        fs.rmSync(tmp, { force: true });
      } catch {}
    if (page)
      try {
        page.close();
      } catch {}
  }
}

/**
 * Writes <userData>/paths.json = { documents, library, backups, writtenAt } so tools outside
 * the app (the migration's desktop backup command) can find these folders. Atomic; never throws.
 * Not written when this launch uses a library folder given on the command line (a one-off
 * folder, e.g. for testing): paths.json keeps naming the library the app normally uses.
 */
function writePaths(app, libraryDir, log = () => {}, { fromCommandLine = false } = {}) {
  if (fromCommandLine) {
    log('paths.json not updated: this launch uses a library folder from the command line');
    return null;
  }
  try {
    const file = path.join(app.getPath('userData'), 'paths.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const doc = { documents: app.getPath('documents'), library: libraryDir, backups: backupDir(app), writtenAt: new Date().toISOString() };
    writeAtomic(file, `${JSON.stringify(doc, null, 2)}\n`);
    return file;
  } catch (err) {
    log(`paths.json not written: ${err && err.message}`);
    return null;
  }
}

module.exports = { run, collect, writePaths, dueFile, prune, removeStaleTemps, backupDir, PREFIX, STATE_FILE, KEEP, MAX_BYTES, COLLECT, SCRIPTS, MIGRATE_SRC };

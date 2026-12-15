'use strict';
/*
 * Spellforge migration: read-only reader for the Electron desktop app's files.
 *
 * Turns Documents/Spellforge/Library (cards, history, trash, previews) and the auto-save in
 * %APPDATA%/Spellforge into the same snapshot shape the web reader makes, so the one
 * migration (migrate.js) and one backup format cover both apps. Files are only read.
 *
 * What the desktop app keeps in its own browser storage (My frames, My fonts, templates,
 * decks, collections, favorites) can't be read from outside Electron. Pass the snapshot the
 * Electron app exported of it (`browserSnapshot`) and it is merged in.
 *
 * Usable from Node (tests, the CLI, Electron's main process).
 */
const fs = require('node:fs');
const path = require('node:path');

/** Card Conjurer's own scratch keys: card-shaped, so they can land in the library, but no one saved them as cards. */
const TRANSIENT_KEYS = new Set(['__temp_current_card_state__', '__spellforge_temp__']);
const TRANSIENT_NOTE = "Card Conjurer's temporary card state, not a card anyone saved (kept anyway)";

/** history/<card>/2026-12-11T08-23-50-123Z.json -> ms */
function stampToMs(name) {
  const m = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z/.exec(name);
  return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) || 0 : 0;
}
/**
 * The name a saved card gives itself: its library key (sfKey, which the app puts in the card
 * when it is saved), else its title (Card Conjurer's text.title.text, without {codes}).
 * Returns { name, from: 'sfKey' | 'title' } or null.
 */
function ownName(json) {
  try {
    const c = JSON.parse(json);
    if (!c || typeof c !== 'object') return null;
    if (typeof c.sfKey === 'string' && c.sfKey.trim()) return { name: c.sfKey, from: 'sfKey' };
    const t = c.text && c.text.title && c.text.title.text;
    if (typeof t === 'string') {
      const n = t.replace(/\{[^}]*\}/g, '').trim();
      if (n) return { name: n, from: 'title' };
    }
  } catch {}
  return null;
}
/** A name for a card file whose library entry is unknown: its own key, title, or the fallback. */
function keyFromCard(json, fallback) {
  const own = ownName(json);
  return own ? own.name : fallback;
}

/**
 * Reads the desktop app's data. Options:
 *   libraryDir       Documents/Spellforge/Library (or the folder set in config.json)
 *   userDataDir      %APPDATA%/Spellforge (auto-save, config); optional
 *   browserSnapshot  snapshot of the Electron page's browser storage; optional
 *   lazy             keep file paths, not file contents: rows that came from a file carry
 *                    `file` (and `thumbFile`) and a value without its content; loadRow(row)
 *                    reads it. For big libraries, so the whole library is never in memory.
 * Returns a snapshot ({ format:'spellforge-snapshot', idb, localStorage, ... }) with plain
 * values; encode it with codec.encode for a backup file.
 *
 * Files that exist but could not be read (EBUSY/EPERM from antivirus, OneDrive files that
 * are online-only while offline, a file removed while it was being read) are listed in
 * snap.unreadable as { path, code, kind } and described in snap.problems; when that list is
 * not empty the snapshot is incomplete.
 */
function readDesktopLibrary({ libraryDir, userDataDir = null, browserSnapshot = null, lazy = false }) {
  const cards = [];
  const history = [];
  const trash = [];
  const state = [];
  const problems = [];
  const unreadable = [];
  const transientCards = [];

  const failed = (file, kind, err, what) => {
    const code = (err && err.code) || 'UNKNOWN';
    unreadable.push({ path: file, code, kind });
    const why = code === 'ENOENT' ? 'it disappeared while being read' : (err && err.message) || 'read error';
    problems.push(`Could not read ${what}: ${file} (${code}: ${why}). It is not in this copy.`);
  };
  // `optional`: the file not being there at all is normal (not a failed read).
  const readFile = (file, kind, what, { optional = false, encoding = 'utf8' } = {}) => {
    try {
      return fs.readFileSync(file, encoding);
    } catch (err) {
      if (optional && err && err.code === 'ENOENT') return null;
      failed(file, kind, err, what);
      return null;
    }
  };
  const listDir = (dir, kind) => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      if (err && err.code === 'ENOENT') return [];
      failed(dir, kind, err, 'the folder');
      return [];
    }
  };
  const markTransient = (value) => {
    if (TRANSIENT_KEYS.has(value.key)) {
      value.transient = true;
      value.note = value.note ? `${value.note}; ${TRANSIENT_NOTE}` : TRANSIENT_NOTE;
      if (!transientCards.includes(value.key)) transientCards.push(value.key);
    }
    return value;
  };
  // Lazy: the row keeps where its content is; the content (read above only to name the row) is let go.
  const kept = (row, file) => {
    if (!lazy) return row;
    row.value.json = null;
    row.file = file;
    return row;
  };

  let index = { cards: {} };
  const idxText = readFile(path.join(libraryDir, 'library.json'), 'index', 'the library index', { optional: true });
  if (idxText) {
    try {
      const v = JSON.parse(idxText);
      if (v && typeof v.cards === 'object') index = v;
    } catch (err) {
      problems.push(`library.json could not be read (${err.message}); cards are taken from the cards folder instead`);
    }
  }
  // Card file name -> its current owner. createdAt (ms, or null when unknown) tells versions
  // and deleted copies of an earlier card that used the same file name apart from this one's.
  const owners = new Map();
  for (const [key, e] of Object.entries(index.cards || {})) {
    if (!e || !e.file) continue;
    owners.set(e.file, { key, createdAt: Date.parse(e.createdAt || '') || null });
    const file = path.join(libraryDir, 'cards', e.file);
    let json = null;
    try {
      // Lazy: the key comes from the index, so the card's file is only checked here.
      if (lazy) fs.accessSync(file, fs.constants.R_OK);
      else json = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') problems.push(`${key}: its file ${e.file} is missing`);
      else failed(file, 'card', err, `the card "${key}"`);
      continue;
    }
    cards.push(kept({ key, value: markTransient({ key, json, savedAt: Date.parse(e.updatedAt || e.createdAt || '') || 0, createdAt: Date.parse(e.createdAt || '') || 0, desktopFile: e.file }) }, file));
    if (e.thumb) {
      const thumbFile = path.join(libraryDir, 'thumbs', e.thumb);
      if (lazy) {
        if (fs.existsSync(thumbFile)) state.push({ key: `thumb:${key}`, value: { key: `thumb:${key}`, dataUrl: null }, thumbFile });
      } else {
        const buf = readFile(thumbFile, 'thumb', `the preview picture of "${key}"`, { optional: true, encoding: null });
        if (buf) state.push({ key: `thumb:${key}`, value: { key: `thumb:${key}`, dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}` } });
      }
    }
  }
  // Card files the index doesn't list (e.g. the app closed between writing the card and the
  // index): still cards, so they are kept.
  const taken = new Set(cards.map((c) => c.key));
  for (const d of listDir(path.join(libraryDir, 'cards'), 'folder')) {
    if (!d.isFile() || !d.name.endsWith('.json') || owners.has(d.name)) continue;
    const file = path.join(libraryDir, 'cards', d.name);
    const json = readFile(file, 'card', 'the card file');
    if (json == null) continue;
    let key = keyFromCard(json, d.name.replace(/\.json$/, ''));
    for (let i = 2; taken.has(key); i++) key = `${keyFromCard(json, d.name)} (${i})`;
    taken.add(key);
    let mtime = Date.now();
    try {
      mtime = fs.statSync(file).mtimeMs;
    } catch {} // removed after it was read: the content is in hand, only its date isn't
    cards.push(kept({ key, value: markTransient({ key, json, savedAt: Math.round(mtime), createdAt: Math.round(mtime), desktopFile: d.name, note: 'not in library.json' }) }, file));
    owners.set(d.name, { key, createdAt: null });
  }
  // The owner of a file name; on Windows `bolt` and `Bolt` are the same file and folder.
  const ownerOf = (file) => {
    if (owners.has(file)) return owners.get(file);
    const lower = file.toLowerCase();
    const hits = [...owners.entries()].filter(([f]) => f.toLowerCase() === lower);
    return hits.length === 1 ? hits[0][1] : null;
  };

  // Deleted cards. The desktop app frees a card's file name when it deletes the card and
  // reuses it for the next card whose name makes the same file name, so the current owner
  // of the name says nothing about a deleted copy: the copy's own name comes first.
  const deletions = new Map(); // lower-case card file name -> [{ deletedAt, key }] oldest first
  for (const f of listDir(path.join(libraryDir, 'trash'), 'folder')) {
    if (!f.isFile() || !f.name.endsWith('.json')) continue;
    const trashFile = path.join(libraryDir, 'trash', f.name);
    const json = readFile(trashFile, 'trash', 'the deleted card');
    if (json == null) continue;
    const m = /^(\d+)-(.+)$/.exec(f.name);
    const file = m ? m[2] : f.name;
    const deletedAt = m ? Number(m[1]) : 0;
    const own = ownName(json);
    const owner = ownerOf(file);
    const key = own ? own.name : owner ? owner.key : file.replace(/\.json$/, '');
    trash.push(kept({ key: `desktop:trash/${f.name}`, value: markTransient({ key, json, deletedAt }) }, trashFile));
    if (deletedAt) {
      const list = deletions.get(file.toLowerCase()) || [];
      list.push({ deletedAt, key });
      deletions.set(file.toLowerCase(), list);
    }
  }
  for (const list of deletions.values()) list.sort((a, b) => a.deletedAt - b.deletedAt);

  // Earlier versions. A folder (named after the card file) can hold versions of several
  // cards: of a deleted card whose file name was reused, and, on Windows, of `Bolt` and
  // `bolt`. Each version is filed under: the key saved inside it (sfKey); else the card that
  // held the file name when it was saved (a card deleted after that moment, else the
  // current owner if it already existed then); else its own title; else the folder name.
  for (const d of listDir(path.join(libraryDir, 'history'), 'folder')) {
    if (!d.isDirectory()) continue;
    const base = d.name;
    const owner = ownerOf(`${base}.json`);
    const dels = deletions.get(`${base}.json`.toLowerCase()) || [];
    for (const f of listDir(path.join(libraryDir, 'history', base), 'folder')) {
      if (!f.isFile() || !f.name.endsWith('.json')) continue;
      const histFile = path.join(libraryDir, 'history', base, f.name);
      const json = readFile(histFile, 'history', 'the earlier version');
      if (json == null) continue;
      const savedAt = stampToMs(f.name);
      const own = ownName(json);
      let key = null;
      if (own && own.from === 'sfKey') key = own.name;
      if (!key && savedAt) {
        const del = dels.find((x) => x.deletedAt >= savedAt);
        if (del) key = del.key;
      }
      if (!key && owner && (owner.createdAt == null || !savedAt || savedAt >= owner.createdAt)) key = owner.key;
      if (!key) key = own ? own.name : base;
      history.push(kept({ key: `desktop:history/${base}/${f.name}`, value: markTransient({ key, json, savedAt }) }, histFile));
    }
  }
  const localStorage = {};
  if (userDataDir) {
    const auto = readFile(path.join(userDataDir, 'autosave', 'current.json'), 'autosave', 'the auto-save', { optional: true });
    if (auto) {
      try {
        const a = JSON.parse(auto);
        if (a && typeof a.json === 'string') state.push({ key: 'autosave', value: { key: 'autosave', json: a.json, name: a.name || '', savedAt: Date.parse(a.savedAt || '') || 0 } });
      } catch {
        problems.push('the auto-save file could not be read');
      }
    }
    const cfg = readFile(path.join(userDataDir, 'config.json'), 'config', 'the settings file', { optional: true });
    if (cfg) localStorage['sf-desktop-config'] = cfg;
  }

  const snap = {
    format: 'spellforge-snapshot',
    version: 1,
    takenAt: new Date().toISOString(),
    origin: 'desktop',
    idb: {
      spellforge: {
        version: 1,
        stores: {
          cards: { keyPath: 'key', autoIncrement: false, rows: cards },
          history: { keyPath: null, autoIncrement: false, rows: history },
          trash: { keyPath: null, autoIncrement: false, rows: trash },
          state: { keyPath: 'key', autoIncrement: false, rows: state },
        },
      },
    },
    localStorage,
    looseCards: {},
    otherLocalStorageKeys: 0,
    problems,
    unreadable,
    transientCards,
  };
  if (browserSnapshot) {
    // The Electron page's own storage. Its 'spellforge' database isn't used on the desktop
    // (cards are files), but if it holds anything it is kept too, beside the files.
    for (const [name, entry] of Object.entries(browserSnapshot.idb || {})) {
      if (name !== 'spellforge') snap.idb[name] = entry;
      else
        for (const [s, st] of Object.entries(entry.stores || {}))
          for (const r of st.rows || []) {
            const k = r.key && typeof r.key === 'object' ? JSON.stringify(r.key) : r.key;
            snap.idb.spellforge.stores[s].rows.push({ key: s === 'cards' || s === 'state' ? r.key : `desktop-browser:${s}/${k}`, value: r.value, encoded: true });
          }
    }
    Object.assign(snap.localStorage, browserSnapshot.localStorage || {});
    Object.assign(snap.looseCards, browserSnapshot.looseCards || {});
  }
  return snap;
}

/**
 * A row of a lazy snapshot with its content read in: { key, value }. Throws if the file can no
 * longer be read. Rows without a file are returned as they are.
 */
function loadRow(row) {
  if (row.file) return { key: row.key, value: { ...row.value, json: fs.readFileSync(row.file, 'utf8') } };
  if (row.thumbFile) return { key: row.key, value: { ...row.value, dataUrl: `data:image/jpeg;base64,${fs.readFileSync(row.thumbFile).toString('base64')}` } };
  return { key: row.key, value: row.value };
}

/** Encodes a desktop snapshot so it can be saved as JSON (rows from browserSnapshot already are). */
async function encodeSnapshot(snap, codec) {
  const out = JSON.parse(JSON.stringify({ ...snap, idb: {} }));
  out.idb = {};
  for (const [name, entry] of Object.entries(snap.idb)) {
    out.idb[name] = { version: entry.version, stores: {} };
    for (const [s, st] of Object.entries(entry.stores)) {
      const rows = [];
      for (const r of st.rows) rows.push(r.encoded || entry !== snap.idb.spellforge ? { key: r.key, value: r.value } : { key: await codec.encode(r.key), value: await codec.encode(r.value) });
      out.idb[name].stores[s] = { keyPath: st.keyPath, autoIncrement: st.autoIncrement, rows };
    }
  }
  return out;
}

module.exports = { readDesktopLibrary, loadRow, encodeSnapshot, stampToMs, keyFromCard, ownName, TRANSIENT_KEYS };

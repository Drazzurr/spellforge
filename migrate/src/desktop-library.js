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

const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};
const listDir = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};
/** history/<card>/2026-12-11T08-23-50-123Z.json -> ms */
function stampToMs(name) {
  const m = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z/.exec(name);
  return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) || 0 : 0;
}
/** A name for a card file whose library entry is unknown: its own key, title, or file name. */
function keyFromCard(json, fallback) {
  try {
    const c = JSON.parse(json);
    const k = (c && (c.sfKey || (c.text && c.text.title && c.text.title.text))) || '';
    if (typeof k === 'string' && k.trim()) return k.replace(/\{[^}]*\}/g, '').trim() || fallback;
  } catch {}
  return fallback;
}

/**
 * Reads the desktop app's data. Options:
 *   libraryDir       Documents/Spellforge/Library (or the folder set in config.json)
 *   userDataDir      %APPDATA%/Spellforge (auto-save, config); optional
 *   browserSnapshot  snapshot of the Electron page's browser storage; optional
 * Returns a snapshot ({ format:'spellforge-snapshot', idb, localStorage, ... }) with plain
 * values; encode it with codec.encode for a backup file.
 */
function readDesktopLibrary({ libraryDir, userDataDir = null, browserSnapshot = null }) {
  const cards = [];
  const history = [];
  const trash = [];
  const state = [];
  const problems = [];

  let index = { cards: {} };
  const idxText = readText(path.join(libraryDir, 'library.json'));
  if (idxText) {
    try {
      const v = JSON.parse(idxText);
      if (v && typeof v.cards === 'object') index = v;
    } catch (err) {
      problems.push(`library.json could not be read (${err.message}); cards are taken from the cards folder instead`);
    }
  }
  const fileToKey = new Map();
  for (const [key, e] of Object.entries(index.cards || {})) {
    if (!e || !e.file) continue;
    fileToKey.set(e.file, key);
    const json = readText(path.join(libraryDir, 'cards', e.file));
    if (json == null) {
      problems.push(`${key}: its file ${e.file} is missing`);
      continue;
    }
    cards.push({ key, value: { key, json, savedAt: Date.parse(e.updatedAt || e.createdAt || '') || 0, createdAt: Date.parse(e.createdAt || '') || 0, desktopFile: e.file } });
    if (e.thumb) {
      const buf = (() => {
        try {
          return fs.readFileSync(path.join(libraryDir, 'thumbs', e.thumb));
        } catch {
          return null;
        }
      })();
      if (buf) state.push({ key: `thumb:${key}`, value: { key: `thumb:${key}`, dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}` } });
    }
  }
  // Card files the index doesn't list (e.g. the app closed between writing the card and the
  // index): still cards, so they are kept.
  const taken = new Set(cards.map((c) => c.key));
  for (const d of listDir(path.join(libraryDir, 'cards'))) {
    if (!d.isFile() || !d.name.endsWith('.json') || fileToKey.has(d.name)) continue;
    const json = readText(path.join(libraryDir, 'cards', d.name));
    if (json == null) continue;
    let key = keyFromCard(json, d.name.replace(/\.json$/, ''));
    for (let i = 2; taken.has(key); i++) key = `${keyFromCard(json, d.name)} (${i})`;
    taken.add(key);
    const mtime = fs.statSync(path.join(libraryDir, 'cards', d.name)).mtimeMs;
    cards.push({ key, value: { key, json, savedAt: Math.round(mtime), createdAt: Math.round(mtime), desktopFile: d.name, note: 'not in library.json' } });
    fileToKey.set(d.name, key);
  }
  for (const d of listDir(path.join(libraryDir, 'history'))) {
    if (!d.isDirectory()) continue;
    const base = d.name;
    const key = fileToKey.get(`${base}.json`) || base;
    for (const f of listDir(path.join(libraryDir, 'history', base))) {
      if (!f.isFile() || !f.name.endsWith('.json')) continue;
      const json = readText(path.join(libraryDir, 'history', base, f.name));
      if (json != null) history.push({ key: `desktop:history/${base}/${f.name}`, value: { key, json, savedAt: stampToMs(f.name) } });
    }
  }
  for (const f of listDir(path.join(libraryDir, 'trash'))) {
    if (!f.isFile() || !f.name.endsWith('.json')) continue;
    const json = readText(path.join(libraryDir, 'trash', f.name));
    if (json == null) continue;
    const m = /^(\d+)-(.+)$/.exec(f.name);
    const file = m ? m[2] : f.name;
    trash.push({ key: `desktop:trash/${f.name}`, value: { key: fileToKey.get(file) || keyFromCard(json, file.replace(/\.json$/, '')), json, deletedAt: m ? Number(m[1]) : 0 } });
  }
  const localStorage = {};
  if (userDataDir) {
    const auto = readText(path.join(userDataDir, 'autosave', 'current.json'));
    if (auto) {
      try {
        const a = JSON.parse(auto);
        if (a && typeof a.json === 'string') state.push({ key: 'autosave', value: { key: 'autosave', json: a.json, name: a.name || '', savedAt: Date.parse(a.savedAt || '') || 0 } });
      } catch {
        problems.push('the auto-save file could not be read');
      }
    }
    const cfg = readText(path.join(userDataDir, 'config.json'));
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

module.exports = { readDesktopLibrary, encodeSnapshot, stampToMs, keyFromCard };

'use strict';
/**
 * File-backed card library.
 *
 * Card Conjurer keeps saved cards in the browser's localStorage, which is
 * capped at about 5 MB (a few dozen cards with uploaded art). Spellforge
 * transparently redirects those saved cards to one JSON file per card in
 * Documents/Spellforge/Library, so the library is unlimited, easy to back up,
 * and every one of Card Conjurer's own save/load/delete buttons keeps working.
 */
const fs = require('node:fs');
const path = require('node:path');

const INDEX = 'library.json';

class Library {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(path.join(dir, 'cards'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'history'), { recursive: true });
    this.index = this.#readIndex();
  }

  #readIndex() {
    try {
      const idx = JSON.parse(fs.readFileSync(path.join(this.dir, INDEX), 'utf8'));
      if (idx && typeof idx.cards === 'object') return idx;
    } catch {}
    return { version: 1, cards: {} }; // key -> { file, updatedAt }
  }

  #writeIndex() {
    writeAtomic(path.join(this.dir, INDEX), JSON.stringify(this.index, null, 2));
  }

  keys() {
    return Object.keys(this.index.cards).sort((a, b) => a.localeCompare(b));
  }

  has(key) {
    return Object.hasOwn(this.index.cards, key);
  }

  get(key) {
    const entry = this.index.cards[key];
    if (!entry) return null;
    try {
      return fs.readFileSync(path.join(this.dir, 'cards', entry.file), 'utf8');
    } catch {
      return null;
    }
  }

  /** Saves a card. The previous version is kept in history/ (simple revision tracking). */
  set(key, json) {
    let entry = this.index.cards[key];
    if (!entry) {
      entry = { file: uniqueFileName(path.join(this.dir, 'cards'), key), createdAt: new Date().toISOString() };
      this.index.cards[key] = entry;
    } else {
      const current = path.join(this.dir, 'cards', entry.file);
      if (fs.existsSync(current)) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const histDir = path.join(this.dir, 'history', entry.file.replace(/\.json$/, ''));
        fs.mkdirSync(histDir, { recursive: true });
        fs.copyFileSync(current, path.join(histDir, `${stamp}.json`));
        pruneHistory(histDir, 50);
      }
    }
    writeAtomic(path.join(this.dir, 'cards', entry.file), json);
    entry.updatedAt = new Date().toISOString();
    const set = setIdOf(json);
    if (set) entry.set = set;
    else delete entry.set;
    this.#writeIndex();
  }

  remove(key) {
    const entry = this.index.cards[key];
    if (!entry) return;
    // Deleted cards go to a trash folder rather than vanishing.
    const trash = path.join(this.dir, 'trash');
    fs.mkdirSync(trash, { recursive: true });
    const src = path.join(this.dir, 'cards', entry.file);
    if (fs.existsSync(src)) fs.renameSync(src, path.join(trash, `${Date.now()}-${entry.file}`));
    if (entry.thumb) fs.rmSync(path.join(this.dir, 'thumbs', entry.thumb), { force: true });
    delete this.index.cards[key];
    this.#writeIndex();
  }

  /** Every card with its dates and preview picture (a small JPEG data URL, or null). */
  list() {
    return this.keys().map((key) => {
      const e = this.index.cards[key];
      let thumb = null;
      if (e.thumb) {
        try {
          thumb = `data:image/jpeg;base64,${fs.readFileSync(path.join(this.dir, 'thumbs', e.thumb)).toString('base64')}`;
        } catch {}
      }
      return { key, createdAt: e.createdAt || null, updatedAt: e.updatedAt || e.createdAt || null, thumb, set: e.set || null };
    });
  }

  /** Stores a card's preview picture (data:image/jpeg;base64,...). */
  setThumb(key, dataUrl) {
    const e = this.index.cards[key];
    const m = /^data:image\/jpeg;base64,(.+)$/.exec(String(dataUrl || ''));
    if (!e || !m) return false;
    fs.mkdirSync(path.join(this.dir, 'thumbs'), { recursive: true });
    const file = e.file.replace(/\.json$/, '.jpg');
    writeAtomic(path.join(this.dir, 'thumbs', file), Buffer.from(m[1], 'base64'));
    if (e.thumb !== file) {
      e.thumb = file;
      this.#writeIndex();
    }
    return true;
  }

  history(key) {
    const entry = this.index.cards[key];
    if (!entry) return [];
    const histDir = path.join(this.dir, 'history', entry.file.replace(/\.json$/, ''));
    try {
      return fs.readdirSync(histDir).filter((f) => f.endsWith('.json')).sort().reverse();
    } catch {
      return [];
    }
  }
}

/** The id of the Spellforge set a saved card belongs to (card.sfSet.id), without parsing the whole card. */
function setIdOf(json) {
  const m = /"sfSet":\{"id":"([^"\\]{1,80})"/.exec(String(json));
  return m ? m[1] : null;
}

function uniqueFileName(dir, key) {
  const base = key.normalize('NFKD').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 80) || 'card';
  let name = `${base}.json`;
  for (let i = 2; fs.existsSync(path.join(dir, name)); i++) name = `${base}-${i}.json`;
  return name;
}

function pruneHistory(dir, keep) {
  const files = fs.readdirSync(dir).sort();
  for (const f of files.slice(0, Math.max(0, files.length - keep))) fs.rmSync(path.join(dir, f), { force: true });
}

/** Write to a temp file then rename, so a crash mid-write never corrupts a card. */
function writeAtomic(file, data) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

/** True when a localStorage value is a saved Card Conjurer card (rather than a setting). */
function looksLikeCard(value) {
  if (typeof value !== 'string' || value.length < 20 || value[0] !== '{') return false;
  try {
    const o = JSON.parse(value);
    return !!o && typeof o === 'object' && Array.isArray(o.frames) && typeof o.text === 'object';
  } catch {
    return false;
  }
}

module.exports = { Library, looksLikeCard, writeAtomic, setIdOf };

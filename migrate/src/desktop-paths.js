'use strict';
/*
 * Spellforge migration: finds the Electron desktop app's folders the way the app itself does.
 *
 * Electron puts the library under the real Documents folder (app.getPath('documents')), which
 * Windows often redirects to OneDrive, so os.homedir()/Documents can be the wrong place. In
 * order, each folder comes from:
 *   1. <userData>/paths.json, which the desktop app writes with the folders it really uses:
 *      { documents, library, backups, writtenAt }
 *   2. the library folder set in <userData>/config.json (libraryDir)
 *   3. the Documents folder: on Windows the registry's User Shell Folders "Personal" entry
 *      (what Electron reads), then %OneDrive%, %OneDriveConsumer%, %OneDriveCommercial%
 *      \Documents, then <home>/Documents. The first of these that holds a Spellforge folder
 *      wins; failing that, the first that exists.
 * Only reads; every outside call (files, environment, registry) can be passed in for tests.
 */
const realFs = require('node:fs');
const os = require('node:os');
const nodePath = require('node:path');
const { execFileSync } = require('node:child_process');

const SHELL_FOLDERS = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders';

/** %VAR% expanded from env (names compared ignoring case, as Windows does). */
function expandEnv(s, env) {
  return String(s).replace(/%([^%]+)%/g, (all, name) => {
    const k = Object.keys(env).find((x) => x.toLowerCase() === name.toLowerCase());
    return k != null && env[k] != null ? env[k] : all;
  });
}

/** The Documents folder from the registry, or null. Any failure (no reg.exe, timeout) is ignored. */
function registryDocuments(env, run = defaultRegQuery) {
  try {
    const out = run(SHELL_FOLDERS, 'Personal');
    const m = /^\s*Personal\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m.exec(String(out || ''));
    if (!m) return null;
    const dir = expandEnv(m[1], env);
    return /%[^%]+%/.test(dir) ? null : dir;
  } catch {
    return null;
  }
}

function defaultRegQuery(key, value) {
  return execFileSync('reg', ['query', key, '/v', value], { encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
}

/** Electron's default userData folder for an app named Spellforge. */
function defaultUserData({ env, platform, homedir, path }) {
  if (platform === 'win32') return path.join(env.APPDATA || path.join(homedir, 'AppData', 'Roaming'), 'Spellforge');
  if (platform === 'darwin') return path.join(homedir, 'Library', 'Application Support', 'Spellforge');
  // Kept for running against a copied Windows profile on another system: APPDATA if set.
  if (env.APPDATA) return path.join(env.APPDATA, 'Spellforge');
  return path.join(env.XDG_CONFIG_HOME || path.join(homedir, '.config'), 'Spellforge');
}

/**
 * Works out the desktop app's folders. Options (all optional):
 *   library, userdata, out   what the user passed on the command line
 *   env, platform, homedir   default: the real ones
 *   fs                       { existsSync, readFileSync, statSync }; default node:fs
 *   regQuery(key, value)     returns `reg query` output; only called when platform is win32
 *   path                     node:path flavour; default node:path
 * Returns { userDataDir, documentsDir, documentsFrom, libraryDir, libraryFrom, backupsDir,
 * backupsFrom, browserBackupDir, outFile(date) , notes[] }. The *From fields say in words
 * where each folder came from, for printing.
 */
function resolveDesktopPaths(opts = {}) {
  const env = opts.env || process.env;
  const platform = opts.platform || process.platform;
  const homedir = opts.homedir || os.homedir();
  const fs = opts.fs || realFs;
  const path = opts.path || nodePath;
  const notes = [];
  const isDir = (p) => {
    try {
      return !!p && fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  const readJson = (file) => {
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf8'));
      return v && typeof v === 'object' ? v : null;
    } catch {
      return null;
    }
  };

  const userDataDir = opts.userdata || defaultUserData({ env, platform, homedir, path });
  const pointerFile = path.join(userDataDir, 'paths.json');
  const pointer = readJson(pointerFile) || {};
  const str = (v) => (typeof v === 'string' && v.trim() ? v : null);
  const config = readJson(path.join(userDataDir, 'config.json')) || {};

  // Documents.
  let documentsDir = null;
  let documentsFrom = null;
  if (str(pointer.documents) && isDir(pointer.documents)) {
    documentsDir = pointer.documents;
    documentsFrom = `the desktop app's own record (${pointerFile})`;
  } else {
    if (str(pointer.documents)) notes.push(`${pointerFile} names ${pointer.documents} as Documents, but that folder isn't there`);
    const candidates = [];
    if (platform === 'win32') {
      const reg = (opts.regQuery ? registryDocuments(env, opts.regQuery) : registryDocuments(env)) || null;
      if (reg) candidates.push({ dir: reg, from: 'the Windows registry (User Shell Folders)' });
    }
    for (const v of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) if (str(env[v])) candidates.push({ dir: path.join(env[v], 'Documents'), from: `%${v}%\\Documents` });
    candidates.push({ dir: path.join(homedir, 'Documents'), from: 'your home folder' });
    const pick = candidates.find((c) => isDir(path.join(c.dir, 'Spellforge'))) || candidates.find((c) => isDir(c.dir)) || candidates[candidates.length - 1];
    documentsDir = pick.dir;
    documentsFrom = pick.from;
  }

  // Library.
  let libraryDir;
  let libraryFrom;
  if (opts.library) {
    libraryDir = opts.library;
    libraryFrom = '--library';
  } else if (str(pointer.library) && isDir(pointer.library)) {
    libraryDir = pointer.library;
    libraryFrom = `the desktop app's own record (${pointerFile})`;
  } else if (str(config.libraryDir)) {
    if (str(pointer.library)) notes.push(`${pointerFile} names ${pointer.library} as the library, but that folder isn't there`);
    libraryDir = config.libraryDir;
    libraryFrom = `the desktop app's settings (${path.join(userDataDir, 'config.json')})`;
  } else {
    if (str(pointer.library)) notes.push(`${pointerFile} names ${pointer.library} as the library, but that folder isn't there`);
    libraryDir = path.join(documentsDir, 'Spellforge', 'Library');
    libraryFrom = `the Documents folder (${documentsFrom})`;
  }

  // Backups: where the desktop app keeps its storage copies, and the default for --out.
  let backupsDir;
  let backupsFrom;
  if (str(pointer.backups) && isDir(pointer.backups)) {
    backupsDir = pointer.backups;
    backupsFrom = `the desktop app's own record (${pointerFile})`;
  } else {
    backupsDir = path.join(documentsDir, 'Spellforge', 'Backups');
    backupsFrom = `the Documents folder (${documentsFrom})`;
  }

  return {
    userDataDir,
    documentsDir,
    documentsFrom,
    libraryDir,
    libraryFrom,
    backupsDir,
    backupsFrom,
    outFile: (date) => opts.out || path.join(backupsDir, `Spellforge desktop backup ${date}.sfbackup`),
    notes,
  };
}

/** The newest "Spellforge desktop storage *.sfbackup" in dir, or null. */
function newestStorageBackup(dir, fs = realFs, path = nodePath) {
  try {
    const newest = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith('Spellforge desktop storage ') && f.endsWith('.sfbackup'))
      .sort()
      .pop();
    return newest ? path.join(dir, newest) : null;
  } catch {
    return null;
  }
}

module.exports = { resolveDesktopPaths, newestStorageBackup, registryDocuments, expandEnv, SHELL_FOLDERS };

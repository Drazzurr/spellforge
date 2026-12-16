'use strict';
/**
 * Moves this (Electron) Spellforge to the new Spellforge app (Tauri, new editor and engine).
 *
 * The new app is published as GitHub releases tagged app-v<x.y.z> with
 * Spellforge-App-Setup-<x.y.z>.exe and its .sha256 (build-app.yml). Those releases are never
 * marked "latest", so electron-updater never offers them; this file does instead:
 *
 *  1. On launch, if the new app is installed, open it and close this one. The first time that is
 *     done without asking (the person already chose to switch); after that, this app asks, so it
 *     stays usable as the fallback.
 *  2. Otherwise, a few seconds after launch, download the newest new-app installer in the
 *     background and check it against its SHA-256. When it is ready, offer "Switch now"; with
 *     "Later" it installs when this app is closed, and the next start opens the new app.
 *  3. Nothing of this app is changed or removed: its cards (Documents\Spellforge\Library), its
 *     settings and its browser storage stay as they are. The new app only reads them, once, on
 *     its first start, and keeps its own copy in its own folders.
 *
 * Installed copies only (not the portable exe, not a run from source, Windows only). Any failure
 * (offline, GitHub down, no release yet) leaves this app working as before and tries again on
 * the next launch.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');

const RELEASES = 'https://api.github.com/repos/Drazzurr/spellforge/releases?per_page=40';
const TAG_PREFIX = 'app-v';
const assetName = (v) => `Spellforge-App-Setup-${v}.exe`;
/** Where the new app's installer records its folder (Tauri NSIS: Software\<publisher>\<product>). */
const REG_KEY = 'HKCU\\Software\\Spellforge\\Spellforge';
const EXE = 'spellforge.exe';

function parseVersion(s) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(s || '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** The newest published (not draft) new-app release with an installer and its checksum. */
function pickRelease(releases) {
  let best = null;
  for (const r of Array.isArray(releases) ? releases : []) {
    if (!r || r.draft) continue;
    const tag = String(r.tag_name || '');
    if (!tag.startsWith(TAG_PREFIX)) continue;
    const version = tag.slice(TAG_PREFIX.length);
    const v = parseVersion(version);
    if (!v) continue;
    const find = (n) => (r.assets || []).find((a) => a && a.name === n)?.browser_download_url;
    const url = find(assetName(version));
    const shaUrl = find(`${assetName(version)}.sha256`);
    if (!url || !shaUrl) continue;
    if (best && cmp(best.v, v) >= 0) continue;
    best = { v, version, url, shaUrl };
  }
  return best && { version: best.version, url: best.url, shaUrl: best.shaUrl };
}

/** The installed new app's exe, or null. `env`/`exists`/`regQuery` are for tests. */
function findInstalledNewApp({ env = process.env, exists = fs.existsSync, regQuery = queryRegistryDefault } = {}) {
  const dirs = [];
  try {
    const d = regQuery(REG_KEY);
    if (d) dirs.push(d);
  } catch {}
  if (env.LOCALAPPDATA) dirs.push(path.win32.join(env.LOCALAPPDATA, 'Spellforge'));
  for (const d of dirs) {
    const exe = path.win32.join(d, EXE);
    if (exists(exe)) return exe;
  }
  return null;
}

function queryRegistryDefault(key) {
  const out = execFileSync('reg', ['query', key, '/ve'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  for (const line of out.split(/\r?\n/)) {
    const i = line.indexOf('REG_SZ');
    if (i >= 0) return line.slice(i + 'REG_SZ'.length).trim() || null;
  }
  return null;
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

async function fetchOk(url, as) {
  const res = await fetch(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'Spellforge' }, redirect: 'follow' });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  return as === 'json' ? res.json() : as === 'text' ? res.text() : Buffer.from(await res.arrayBuffer());
}

/** Downloads and checks the installer; returns its path. Nothing is run here. */
async function download(rel, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, assetName(rel.version));
  const want = String(await fetchOk(rel.shaUrl, 'text')).trim().split(/\s+/)[0].toLowerCase();
  if (fs.existsSync(file) && sha256(fs.readFileSync(file)) === want) return file;
  const bytes = await fetchOk(rel.url, 'buffer');
  if (!/^[0-9a-f]{64}$/.test(want) || sha256(bytes) !== want) throw new Error("the download didn't match its checksum, so it was thrown away");
  const part = `${file}.part`;
  fs.writeFileSync(part, bytes);
  fs.renameSync(part, file);
  return file;
}

/**
 * Opens the new app after this process has exited (so this app's storage is no longer locked
 * when the new app reads it on its first start).
 */
function openAfterExit(exe) {
  const child = spawn('cmd.exe', ['/d', '/s', '/c', `"ping -n 4 127.0.0.1 >nul & start "" "${exe}""`], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    windowsVerbatimArguments: true,
  });
  child.unref();
}

function createMover({ app, dialog, userData, log = () => {} }) {
  const stateFile = path.join(userData, 'new-app.json');
  const readState = () => {
    try {
      return JSON.parse(fs.readFileSync(stateFile, 'utf8')) || {};
    } catch {
      return {};
    }
  };
  const writeState = (s) => {
    try {
      fs.writeFileSync(stateFile, JSON.stringify({ ...readState(), ...s }, null, 2));
    } catch (err) {
      log(`new app: couldn't write ${stateFile}: ${err.message}`);
    }
  };
  // Never this app's own exe (a custom install folder could share the new app's default one).
  const findNew = () => {
    const exe = findInstalledNewApp();
    return exe && path.win32.resolve(exe).toLowerCase() !== path.win32.resolve(process.execPath).toLowerCase() ? exe : null;
  };
  const enabled = () => process.platform === 'win32' && app.isPackaged && !process.env.PORTABLE_EXECUTABLE_DIR;
  let installer = null;
  let installOnQuit = false;

  /** Runs the installer silently and waits for it; the new app's exe once it is installed. */
  async function install(file) {
    await new Promise((resolve) => {
      const child = spawn(file, ['/S'], { windowsHide: true, stdio: 'ignore' });
      const timer = setTimeout(() => resolve(), 10 * 60 * 1000);
      child.on('error', (err) => (log(`new app: installer failed: ${err.message}`), clearTimeout(timer), resolve()));
      child.on('exit', (code) => (code && log(`new app: installer exit code ${code}`), clearTimeout(timer), resolve()));
    });
    return findNew();
  }

  function switchTo(exe) {
    writeState({ switchedAt: new Date().toISOString(), exe });
    openAfterExit(exe);
    app.quit();
  }

  return {
    /** Before any window opens. Returns true when this app is closing to open the new one. */
    async atLaunch() {
      if (!enabled()) return false;
      let exe = null;
      try {
        exe = findNew();
      } catch (err) {
        log(`new app: ${err.message}`);
      }
      if (!exe) return false;
      const state = readState();
      if (!state.switchedAt) {
        switchTo(exe);
        return true;
      }
      const { response } = await dialog.showMessageBox({
        type: 'info',
        buttons: ['Open the new Spellforge', 'Use this older app'],
        defaultId: 0,
        cancelId: 1,
        message: 'Spellforge has moved to its new app',
        detail: 'This is the older Spellforge app. Your cards are in the new app; this one keeps everything as it was before the switch.',
      });
      if (response === 0) {
        switchTo(exe);
        return true;
      }
      return false;
    },
    /** True once the new app is installed: the old app's own updates are then off. */
    movedAlready() {
      try {
        return enabled() && !!findNew();
      } catch {
        return false;
      }
    },
    /** After the window is open: download in the background, then offer the switch. */
    start(getWindow) {
      if (!enabled()) return;
      setTimeout(async () => {
        try {
          if (findNew()) return;
          const rel = pickRelease(await fetchOk(RELEASES, 'json'));
          if (!rel) return log('new app: no release published yet');
          installer = await download(rel, path.join(userData, 'new-app'));
          installOnQuit = true;
          const { response } = await dialog.showMessageBox(getWindow(), {
            type: 'info',
            buttons: ['Switch now', 'Later'],
            defaultId: 0,
            cancelId: 1,
            message: 'The new Spellforge is ready',
            detail:
              'It has a new, faster card editor. Your cards, frames, fonts, templates, decks and settings come with you, and this older app stays installed with everything as it is.\n\nSave your card first if you changed it. If you choose Later, the new app installs when you close Spellforge.',
          });
          if (response !== 0) return;
          installOnQuit = false;
          const exe = await install(installer);
          if (exe) switchTo(exe);
          else dialog.showMessageBox(getWindow(), { type: 'warning', message: "The new Spellforge couldn't be installed.", detail: 'This app keeps working as before, and it will try again the next time it starts.' });
        } catch (err) {
          log(`new app: ${err.message}`);
        }
      }, 8000);
    },
    /** On quit: install it then, if the person chose Later. Nothing is opened. */
    onQuit() {
      if (!installOnQuit || !installer) return;
      installOnQuit = false;
      try {
        spawn(installer, ['/S'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      } catch (err) {
        log(`new app: ${err.message}`);
      }
    },
  };
}

module.exports = { createMover, pickRelease, findInstalledNewApp, parseVersion, REG_KEY };

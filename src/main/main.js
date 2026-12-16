'use strict';
/**
 * Spellforge desktop shell (Electron main process).
 *
 *   npm start                                   open the app
 *   npm run render -- card.json --out card.png  render without UI (automation)
 */
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, Menu, ipcMain, dialog, shell, session, nativeTheme } = require('electron');
const protocolMod = require('./protocol');
const cc = require('./cc-manager');
const { Library, writeAtomic } = require('./library');
const { parseArgs, runRender, runSelfTest } = require('./render-cli');
const updater = require('./updater');
const { createMover } = require('./move-to-new-app');
const { runBench } = require('./bench');
const { registerBackupIpc } = require('./backup-zip');

protocolMod.registerPrivileges();

const APP_ROOT = path.join(__dirname, '..', '..');
const args = parseArgs(process.argv.slice(app.isPackaged ? 1 : 2));
if (args.userData) app.setPath('userData', path.resolve(args.userData));

const configPath = () => path.join(app.getPath('userData'), 'config.json');
function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(configPath(), 'utf8'));
  } catch {
    return {};
  }
}
function writeConfig(patch) {
  const next = { ...readConfig(), ...patch };
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  writeAtomic(configPath(), JSON.stringify(next, null, 2));
  return next;
}

/** Card Conjurer folder: --cc-dir, then SPELLFORGE_CC_DIR, then saved config, then the default download location. */
function ccDir() {
  const candidates = [args.ccDir, process.env.SPELLFORGE_CC_DIR, readConfig().ccDir, path.join(app.getPath('userData'), 'cardconjurer')];
  return candidates.find((d) => d && cc.isCardConjurerDir(d)) || null;
}

let library;
let mainWindow;
/** When the previous session ended cleanly (null after a crash). Read once at start-up. */
let previousCleanExit = null;
/** The auto-save file as it was when the app started (before this session wrote to it). */
let startupRecovery = null;
const autosaveFile = () => path.join(app.getPath('userData'), 'autosave', 'current.json');

function libraryDir() {
  return args.libraryDir ? path.resolve(args.libraryDir) : readConfig().libraryDir || path.join(app.getPath('documents'), 'Spellforge', 'Library');
}

/** Window-button strip colours; match --sf-bg / --sf-text in src/ui/theme.css, the editor's
 * top bar height (--top-h in src/ui/ui.css) and the setup page. */
const THEME_BG = '#141419';
const TITLE_BAR = {
  editor: { color: THEME_BG, symbolColor: '#f5f5f7', height: 60 },
  setup: { color: THEME_BG, symbolColor: '#f5f5f7', height: 40 },
};

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1500,
    height: 950,
    minWidth: 900,
    minHeight: 600,
    title: 'Spellforge',
    backgroundColor: THEME_BG,
    // Our own top bar is the title bar: the window buttons sit on it in the same colours,
    // and the File/Edit/View menu opens from the app menu button instead of a menu strip.
    titleBarStyle: 'hidden',
    titleBarOverlay: TITLE_BAR.editor,
    show: false, // shown once the first paint is ready, so there is no white flash
    webPreferences: { preload: path.join(__dirname, '..', 'preload', 'preload.js'), contextIsolation: true, sandbox: false, spellcheck: false },
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  setTimeout(() => mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible() && mainWindow.show(), 4000);
  watchRenderer(mainWindow);
  mainWindow.webContents.on('did-navigate', (_e, url) => {
    try {
      mainWindow.setTitleBarOverlay(url.startsWith('file:') ? TITLE_BAR.setup : TITLE_BAR.editor);
    } catch {}
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // Card Conjurer opens some links (tutorial, Scryfall) in new tabs: send web links to the real browser.
    if (/^https?:/.test(url)) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });
  if (ccDir()) {
    mainWindow.loadURL(`${protocolMod.ORIGIN}/creator/`);
    // Once a day, copy the editor's own browser storage (frames, fonts, templates, decks,
    // favorites, settings) to Documents\Spellforge\Backups for the new Spellforge. Read-only;
    // read in a hidden window on the same session, so the editor isn't held up.
    if (!args.screenshot)
      mainWindow.webContents.once('did-finish-load', () =>
        setTimeout(() => {
          if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.getURL().startsWith(protocolMod.ORIGIN)) require('./browser-backup').run(mainWindow.webContents, app, log);
        }, 8000),
      );
  } else mainWindow.loadFile(path.join(__dirname, '..', 'setup', 'setup.html'));
  if (process.env.SPELLFORGE_DEBUG) mainWindow.webContents.on('console-message', (e) => console.log('[page]', e.message));
  if (args.screenshot) {
    // Smoke test: wait for the page (and the bridge, if Card Conjurer loaded), save a screenshot, quit.
    mainWindow.webContents.once('did-finish-load', async () => {
      const deadline = Date.now() + 60000;
      while (Date.now() < deadline) {
        const ready = await mainWindow.webContents.executeJavaScript('window.__spellforgeReady === true || !!document.querySelector("#download")').catch(() => false);
        if (ready) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      if (process.env.SPELLFORGE_SHOT_JS) {
        await mainWindow.webContents.executeJavaScript(process.env.SPELLFORGE_SHOT_JS).catch((e) => console.log('shot js failed', e.message));
        await new Promise((r) => setTimeout(r, 1500));
      }
      if (process.env.SPELLFORGE_SHOT_SIZE) {
        const [w, h] = process.env.SPELLFORGE_SHOT_SIZE.split('x').map(Number);
        mainWindow.setMinimumSize(200, 200);
        mainWindow.setContentSize(w, h);
        await new Promise((r) => setTimeout(r, 800));
      }
      const img = await mainWindow.webContents.capturePage();
      fs.writeFileSync(path.resolve(args.screenshot), img.toPNG());
      app.quit();
    });
  }
}

/** Keeps the editor alive: reload after a renderer crash (auto-save brings the card back), offer to wait or reload when it hangs. */
function watchRenderer(win) {
  let lastCrash = 0;
  win.webContents.on('render-process-gone', (_e, details) => {
    log(`renderer gone: ${details.reason} (exit ${details.exitCode})`);
    if (details.reason === 'clean-exit' || win.isDestroyed()) return;
    // Two crashes within a minute: stop reloading in a loop and tell the user.
    if (Date.now() - lastCrash < 60000) {
      dialog.showMessageBox(win, { type: 'error', message: 'Spellforge\'s editor keeps closing unexpectedly.', detail: `Reason: ${details.reason}. Your last card is kept in auto-save. Use View > Reload to try again.` });
      return;
    }
    lastCrash = Date.now();
    win.webContents.reload();
  });
  win.on('unresponsive', async () => {
    log('window unresponsive');
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Keep waiting', 'Reload editor'],
      defaultId: 0,
      cancelId: 0,
      message: 'Spellforge is taking a long time to respond.',
      detail: 'A very large image or frame may still be drawing. Reloading keeps your card (it is auto-saved).',
    });
    if (response === 1 && !win.isDestroyed()) win.webContents.reload();
  });
}

/** Small rolling log in the user data folder, for diagnosing problems on Windows. */
function log(msg) {
  try {
    const file = path.join(app.getPath('userData'), 'logs', 'main.log');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (fs.statSync(file).size > 1e6) fs.renameSync(file, `${file}.old`);
    } catch {}
    fs.appendFileSync(file, `${new Date().toISOString()} ${msg}\n`);
  } catch {}
}
process.on('uncaughtException', (err) => log(`uncaught: ${err?.stack || err}`));
process.on('unhandledRejection', (err) => log(`unhandled rejection: ${err?.stack || err}`));

function send(name) {
  const win = BrowserWindow.getFocusedWindow() || mainWindow;
  win?.webContents.send('command', name);
}

function buildMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        { label: 'New Card from Type…', accelerator: 'CmdOrCtrl+N', click: () => send('new-from-preset') },
        { type: 'separator' },
        { label: 'Save to Library', accelerator: 'CmdOrCtrl+S', click: () => send('save') },
        { label: 'Save Card File…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('save-file-as') },
        { label: 'Open Card File…', accelerator: 'CmdOrCtrl+O', click: () => send('open-file') },
        { type: 'separator' },
        { label: 'Export PNG…', accelerator: 'CmdOrCtrl+E', click: () => send('export-png') },
        { label: 'Export JPEG…', accelerator: 'CmdOrCtrl+Shift+E', click: () => send('export-jpeg') },
        { label: 'Tabletop Simulator Deck…', accelerator: 'CmdOrCtrl+T', click: () => send('tts-deck') },
        { label: 'Print Sheets (PDF)…', accelerator: 'CmdOrCtrl+P', click: () => send('print-sheets') },
        { label: 'Import Deck List…', accelerator: 'CmdOrCtrl+D', click: () => send('import-deck') },
        { label: 'Library…', accelerator: 'CmdOrCtrl+L', click: () => mainWindow?.webContents.executeJavaScript('window.spellforgeUI && spellforgeUI.openLibrary()').catch(() => {}) },
        { type: 'separator' },
        { label: 'Open Library Folder', click: () => shell.openPath(libraryDir()) },
        { label: 'Open Exports Folder', click: () => shell.openPath(exportsDir()) },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo Card Change', accelerator: 'CmdOrCtrl+Z', click: () => send('undo'), registerAccelerator: false },
        { label: 'Redo Card Change', accelerator: 'CmdOrCtrl+Y', click: () => send('redo'), registerAccelerator: false },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'Card Conjurer',
      submenu: [
        { label: 'Open Card Conjurer Folder', click: () => ccDir() && shell.openPath(ccDir()) },
        { label: 'Check for Frame Updates…', click: checkForUpdates },
        { label: 'Use a Different Folder…', click: chooseFolderAndReload },
      ],
    },
    {
      label: 'View',
      submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Help and Tutorials', accelerator: 'F1', click: () => mainWindow?.webContents.executeJavaScript('window.SpellforgeHelp && SpellforgeHelp.openGuide()').catch(() => {}) },
        { type: 'separator' },
        { label: 'Check for Spellforge Updates…', click: () => updater.checkNow(() => mainWindow) },
        { label: 'Open Log Folder', click: () => shell.openPath(path.join(app.getPath('userData'), 'logs')) },
        { label: `Version ${app.getVersion()}`, enabled: false },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function chooseFolder(win) {
  const res = await dialog.showOpenDialog(win, { title: 'Choose your Card Conjurer folder', properties: ['openDirectory'] });
  if (res.canceled || !res.filePaths[0]) return null;
  const dir = res.filePaths[0];
  if (!cc.isCardConjurerDir(dir)) {
    await dialog.showMessageBox(win, { type: 'error', message: 'That folder does not look like Card Conjurer.', detail: 'It should contain creator/index.html and js/creator-*.js.' });
    return null;
  }
  writeConfig({ ccDir: dir });
  return dir;
}

async function chooseFolderAndReload() {
  if (await chooseFolder(mainWindow)) mainWindow.loadURL(`${protocolMod.ORIGIN}/creator/`);
}

async function checkForUpdates() {
  const dir = ccDir();
  const current = dir && cc.readSourceInfo(dir);
  let latest;
  try {
    latest = await cc.latestUpstreamRef();
  } catch (err) {
    return dialog.showMessageBox(mainWindow, { type: 'warning', message: 'Could not reach GitHub.', detail: String(err.message || err) });
  }
  if (current?.ref === latest.sha) return dialog.showMessageBox(mainWindow, { message: 'Card Conjurer is up to date.' });
  if (!current) {
    return dialog.showMessageBox(mainWindow, {
      message: 'Your Card Conjurer folder was not downloaded by Spellforge.',
      detail: 'Update it yourself (for example with git pull), or use Card Conjurer > Use a Different Folder.',
    });
  }
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    buttons: ['Download update', 'Cancel'],
    message: 'A newer Card Conjurer is available.',
    detail: `Latest: ${latest.message} (${latest.date}).\nThe download is about 4.5 GB. Your cards are stored separately and are not affected.`,
  });
  if (response !== 0) return;
  await runDownload(mainWindow, latest.sha);
  mainWindow.loadURL(`${protocolMod.ORIGIN}/creator/`);
}

async function runDownload(win, ref) {
  const dest = path.join(app.getPath('userData'), 'cardconjurer');
  await cc.downloadCardConjurer({
    destDir: dest,
    ref,
    onProgress: (p) => {
      win?.webContents.send('setup:progress', p);
      if (p.total) win?.setProgressBar(p.done / p.total);
    },
  });
  win?.setProgressBar(-1);
  writeConfig({ ccDir: dest });
  return dest;
}

function registerIpc() {
  // Library (sync, for the localStorage shim)
  ipcMain.on('library:keys', (e) => (e.returnValue = library.keys()));
  ipcMain.on('library:has', (e, k) => (e.returnValue = library.has(k)));
  ipcMain.on('library:get', (e, k) => (e.returnValue = library.get(k)));
  ipcMain.on('library:set', (e, k, v) => {
    library.set(k, v);
    e.returnValue = true;
  });
  ipcMain.on('library:remove', (e, k) => {
    library.remove(k);
    e.returnValue = true;
  });
  ipcMain.handle('library:list', () => library.list());
  ipcMain.handle('library:set-thumb', (_e, k, dataUrl) => library.setThumb(k, dataUrl));
  // Settings > Backup (export and import of everything, as one zip file)
  registerBackupIpc({
    ipcMain,
    dialog,
    BrowserWindow,
    getLibrary: () => library,
    libraryDir,
    userDataDir: () => app.getPath('userData'),
    backupsDir: () => path.join(app.getPath('documents'), 'Spellforge', 'Backups'),
    log,
  });

  // window.prompt() replacement: answer asynchronously, the page stays blocked like a real prompt.
  let promptSeq = 0;
  const pendingPrompts = new Map();
  ipcMain.on('dialog:prompt', (e, message, defaultValue) => {
    const id = ++promptSeq;
    const parent = BrowserWindow.fromWebContents(e.sender);
    const win = new BrowserWindow({
      parent,
      modal: true,
      width: 460,
      height: 200,
      resizable: false,
      minimizable: false,
      maximizable: false,
      title: 'Spellforge',
      backgroundColor: '#24242c',
      webPreferences: { preload: path.join(__dirname, '..', 'preload', 'preload.js'), contextIsolation: true },
    });
    win.setMenu(null);
    pendingPrompts.set(id, e);
    win.on('closed', () => {
      if (pendingPrompts.has(id)) {
        pendingPrompts.get(id).returnValue = null;
        pendingPrompts.delete(id);
      }
    });
    win.loadFile(path.join(__dirname, '..', 'setup', 'prompt.html'), { query: { id: String(id), message, value: defaultValue ?? '' } });
  });
  ipcMain.on('dialog:prompt-answer', (e, id, value) => {
    const pending = pendingPrompts.get(Number(id));
    if (pending) {
      pending.returnValue = value;
      pendingPrompts.delete(Number(id));
    }
    BrowserWindow.fromWebContents(e.sender)?.close();
  });

  // Auto-save and crash recovery
  const writeAutosave = (json) => {
    fs.mkdirSync(path.dirname(autosaveFile()), { recursive: true });
    let name = '';
    try {
      name = JSON.parse(json)?.text?.title?.text || '';
    } catch {}
    writeAtomic(autosaveFile(), JSON.stringify({ savedAt: new Date().toISOString(), name, json }));
    return true;
  };
  ipcMain.handle('autosave:write', (_e, json) => writeAutosave(json));
  // Used while the window closes, when an async message might not arrive in time.
  ipcMain.on('autosave:write-sync', (e, json) => {
    try {
      e.returnValue = writeAutosave(json);
    } catch (err) {
      log(`autosave failed: ${err.message}`);
      e.returnValue = false;
    }
  });
  ipcMain.handle('autosave:recovery', () => {
    try {
      const rec = startupRecovery;
      startupRecovery = null; // offer once per session
      if (!rec) return null;
      // The editor reopens the card you were last working on; say so differently after a crash.
      const cleanExit = previousCleanExit;
      return { ...rec, afterCrash: !(cleanExit && new Date(cleanExit) >= new Date(rec.savedAt)) };
    } catch {
      return null;
    }
  });
  ipcMain.handle('autosave:clear', () => fs.rmSync(autosaveFile(), { force: true }));

  // Card files and exports
  ipcMain.handle('file:save-card', async (e, { name, card, path: existing }) => {
    let target = existing;
    if (!target) {
      const res = await dialog.showSaveDialog(BrowserWindow.fromWebContents(e.sender), {
        defaultPath: path.join(libraryDir(), '..', `${safeName(name)}.sfcard`),
        filters: [{ name: 'Spellforge card', extensions: ['sfcard'] }],
      });
      if (res.canceled) return null;
      target = res.filePath;
    }
    const dir = ccDir();
    const payload = { format: 'spellforge-card', version: 1, savedAt: new Date().toISOString(), engine: { name: 'cardconjurer', ref: (dir && cc.readSourceInfo(dir)?.ref) || null }, card };
    writeAtomic(target, JSON.stringify(payload, null, 2));
    return { path: target };
  });
  ipcMain.handle('file:open-card', async (e) => {
    const res = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      filters: [{ name: 'Card files', extensions: ['sfcard', 'json', 'cardconjurer'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const data = JSON.parse(fs.readFileSync(res.filePaths[0], 'utf8'));
    const card = data?.format === 'spellforge-card' ? data.card : Array.isArray(data) ? data[0]?.data : data;
    return { path: res.filePaths[0], card };
  });
  ipcMain.handle('file:save-png', async (e, { name, dataUrl, bytes, type }) => {
    const jpeg = type === 'image/jpeg';
    const res = await dialog.showSaveDialog(BrowserWindow.fromWebContents(e.sender), {
      defaultPath: path.join(readConfig().lastExportDir || exportsDir(), `${safeName(name)}.${jpeg ? 'jpg' : 'png'}`),
      filters: [jpeg ? { name: 'JPEG image', extensions: ['jpg', 'jpeg'] } : { name: 'PNG image', extensions: ['png'] }],
    });
    if (res.canceled) return null;
    await fs.promises.writeFile(res.filePath, bytes ? Buffer.from(bytes) : Buffer.from(dataUrl.split(',')[1], 'base64'));
    writeConfig({ lastExportDir: path.dirname(res.filePath) });
    return { path: res.filePath };
  });
  // Our top bar's menu button: show the application menu as a drop-down under it.
  ipcMain.on('app:menu', (e, x, y) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    Menu.getApplicationMenu()?.popup({ window: win, x: Math.round(x), y: Math.round(y) });
  });
  ipcMain.handle('tts:save-object', (_e, payload) => {
    const r = require('./tts-object').writeSavedObject(app.getPath('documents'), payload);
    return r;
  });
  ipcMain.handle('shell:show-item', (_e, p) => shell.showItemInFolder(String(p)));
  ipcMain.handle('app:info', () => ({ version: app.getVersion(), ccDir: ccDir(), libraryDir: libraryDir(), source: ccDir() && cc.readSourceInfo(ccDir()) }));

  // Setup page
  ipcMain.handle('setup:download', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    await runDownload(win, cc.PINNED_REF);
    win.loadURL(`${protocolMod.ORIGIN}/creator/`);
    return true;
  });
  ipcMain.handle('setup:choose-folder', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (await chooseFolder(win)) {
      win.loadURL(`${protocolMod.ORIGIN}/creator/`);
      return true;
    }
    return false;
  });
}

function exportsDir() {
  const dir = path.join(app.getPath('pictures'), 'Spellforge');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function safeName(s) {
  return String(s || 'card').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '').trim().slice(0, 100) || 'card';
}

// One copy of the editor at a time, so two windows never write the same library files.
const cliMode = args.selftest || args.render || args.bench;
if (!cliMode && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
}

app.whenReady().then(async () => {
  // Dark menus, context menus and system dialogs, to match the app (Windows follows this).
  // (Windows only: on Linux under a bare X server it can stall start-up.)
  if (process.platform === 'win32') nativeTheme.themeSource = 'dark';
  if (!cliMode && !app.hasSingleInstanceLock()) return;
  protocolMod.handle(ccDir, APP_ROOT, () => path.join(app.getPath('userData'), 'extras'));
  protocolMod.installOfflineRedirects(session.defaultSession);
  library = new Library(libraryDir());
  registerIpc();

  if (args.selftest) {
    const code = await runSelfTest({ ccDir, origin: protocolMod.ORIGIN, preload: path.join(__dirname, '..', 'preload', 'preload.js'), libraryDir: libraryDir() });
    app.exit(code);
    return;
  }
  if (args.bench) {
    const code = await runBench({ ccDir, origin: protocolMod.ORIGIN, preload: path.join(__dirname, '..', 'preload', 'preload.js') }).catch((err) => {
      console.error(err);
      return 1;
    });
    app.exit(code);
    return;
  }
  if (args.render) {
    const code = await runRender(args, { ccDir, origin: protocolMod.ORIGIN, preload: path.join(__dirname, '..', 'preload', 'preload.js') });
    app.exit(code);
    return;
  }

  // The new Spellforge app (Tauri): open it if it is installed, else fetch it in the background.
  const mover = createMover({ app, dialog, userData: app.getPath('userData'), log });
  if (await mover.atLaunch().catch(() => false)) return;
  app.on('will-quit', () => mover.onQuit());

  previousCleanExit = readConfig().lastCleanExit ?? null;
  try {
    startupRecovery = JSON.parse(fs.readFileSync(autosaveFile(), 'utf8'));
  } catch {
    startupRecovery = null;
  }
  writeConfig({ lastCleanExit: null });
  // Where this app keeps things, for the new Spellforge's desktop backup command.
  // Only for the library the app normally uses (configured or default), never a one-off --library folder.
  require('./browser-backup').writePaths(app, libraryDir(), log, { fromCommandLine: !!args.libraryDir });
  buildMenu();
  createMainWindow();
  // Once the new app is installed, this older app no longer updates itself (it stays as the fallback).
  if (!mover.movedAlready()) updater.init(() => mainWindow);
  mover.start(() => mainWindow);
});

app.on('before-quit', () => {
  if (!args.render) writeConfig({ lastCleanExit: new Date().toISOString() });
});
app.on('window-all-closed', () => app.quit());

'use strict';
/**
 * Spellforge desktop shell (Electron main process).
 *
 *   npm start                                   open the app
 *   npm run render -- card.json --out card.png  render without UI (automation)
 */
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, Menu, ipcMain, dialog, shell, session } = require('electron');
const protocolMod = require('./protocol');
const cc = require('./cc-manager');
const { Library, writeAtomic } = require('./library');
const { parseArgs, runRender, runSelfTest } = require('./render-cli');
const updater = require('./updater');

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

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1500,
    height: 950,
    minWidth: 900,
    minHeight: 600,
    title: 'Spellforge',
    backgroundColor: '#1b1e27',
    webPreferences: { preload: path.join(__dirname, '..', 'preload', 'preload.js'), contextIsolation: true, sandbox: false },
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // Card Conjurer opens some links (tutorial, Scryfall) in new tabs: send web links to the real browser.
    if (/^https?:/.test(url)) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });
  if (ccDir()) mainWindow.loadURL(`${protocolMod.ORIGIN}/creator/`);
  else mainWindow.loadFile(path.join(__dirname, '..', 'setup', 'setup.html'));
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
      const img = await mainWindow.webContents.capturePage();
      fs.writeFileSync(path.resolve(args.screenshot), img.toPNG());
      app.quit();
    });
  }
}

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
        { type: 'separator' },
        { label: 'Open Library Folder', click: () => shell.openPath(libraryDir()) },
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
        { label: 'Check for Spellforge Updates…', click: () => updater.checkNow(() => mainWindow) },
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
  ipcMain.handle('autosave:write', (_e, json) => {
    fs.mkdirSync(path.dirname(autosaveFile()), { recursive: true });
    let name = '';
    try {
      name = JSON.parse(json)?.text?.title?.text || '';
    } catch {}
    writeAtomic(autosaveFile(), JSON.stringify({ savedAt: new Date().toISOString(), name, json }));
    return true;
  });
  ipcMain.handle('autosave:recovery', () => {
    try {
      const rec = startupRecovery;
      startupRecovery = null; // offer once per session
      if (!rec) return null;
      const cleanExit = previousCleanExit;
      // Only offer recovery after a crash or forced close.
      if (cleanExit && new Date(cleanExit) >= new Date(rec.savedAt)) return null;
      return rec;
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
  ipcMain.handle('file:save-png', async (e, { name, dataUrl }) => {
    const res = await dialog.showSaveDialog(BrowserWindow.fromWebContents(e.sender), {
      defaultPath: path.join(app.getPath('pictures'), `${safeName(name)}.png`),
      filters: [{ name: 'PNG image', extensions: ['png'] }],
    });
    if (res.canceled) return null;
    fs.writeFileSync(res.filePath, Buffer.from(dataUrl.split(',')[1], 'base64'));
    return { path: res.filePath };
  });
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

function safeName(s) {
  return String(s || 'card').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '').trim().slice(0, 100) || 'card';
}

app.whenReady().then(async () => {
  protocolMod.handle(ccDir, APP_ROOT);
  protocolMod.installOfflineRedirects(session.defaultSession);
  library = new Library(libraryDir());
  registerIpc();

  if (args.selftest) {
    const code = await runSelfTest({ ccDir, origin: protocolMod.ORIGIN, preload: path.join(__dirname, '..', 'preload', 'preload.js'), libraryDir: libraryDir() });
    app.exit(code);
    return;
  }
  if (args.render) {
    const code = await runRender(args, { ccDir, origin: protocolMod.ORIGIN, preload: path.join(__dirname, '..', 'preload', 'preload.js') });
    app.exit(code);
    return;
  }

  previousCleanExit = readConfig().lastCleanExit ?? null;
  try {
    startupRecovery = JSON.parse(fs.readFileSync(autosaveFile(), 'utf8'));
  } catch {
    startupRecovery = null;
  }
  writeConfig({ lastCleanExit: null });
  buildMenu();
  createMainWindow();
  updater.init(() => mainWindow);
});

app.on('before-quit', () => {
  if (!args.render) writeConfig({ lastCleanExit: new Date().toISOString() });
});
app.on('window-all-closed', () => app.quit());

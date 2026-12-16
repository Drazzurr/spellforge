'use strict';
/**
 * App auto-update (Windows installer builds only).
 *
 * Builds are published by GitHub Actions as releases of Drazzurr/spellforge. If the repo
 * is public, no key is needed. If it is private, reading releases needs a read-only token,
 * which CI writes into src/main/update-config.json at build time from the
 * SPELLFORGE_UPDATE_TOKEN secret (the file is git-ignored). Running from source: off.
 *
 * Behaviour: check on launch and every 6 hours, download in the background,
 * offer "Restart now"; otherwise the update installs when the app is closed.
 */
const fs = require('node:fs');
const path = require('node:path');
const { app, dialog } = require('electron');

let updater = null;
let enabled = false;
let manualCheck = false;

function readToken() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'update-config.json'), 'utf8')).token || null;
  } catch {
    return null;
  }
}

function init(getWindow) {
  const token = readToken();
  // Portable builds can't update themselves; only the installed app does.
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_DIR) return;
  ({ autoUpdater: updater } = require('electron-updater'));
  updater.setFeedURL(token ? { provider: 'github', owner: 'Drazzurr', repo: 'spellforge', private: true, token } : { provider: 'github', owner: 'Drazzurr', repo: 'spellforge' });
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  enabled = true;

  updater.on('update-downloaded', async (info) => {
    manualCheck = false;
    const { response } = await dialog.showMessageBox(getWindow(), {
      type: 'info',
      buttons: ['Restart now', 'Later'],
      defaultId: 0,
      cancelId: 1,
      message: `Spellforge ${info.version} is ready`,
      detail: 'Save your card first if you changed it, then restart to finish updating. If you choose Later, the update installs when you close Spellforge.',
    });
    if (response === 0) setImmediate(() => updater.quitAndInstall(false, true));
  });
  updater.on('update-not-available', () => {
    if (manualCheck) dialog.showMessageBox(getWindow(), { type: 'info', message: `You have the latest Spellforge (${app.getVersion()}).` });
    manualCheck = false;
  });
  updater.on('error', (err) => {
    if (manualCheck) dialog.showMessageBox(getWindow(), { type: 'warning', message: 'Couldn\'t check for updates.', detail: String(err?.message || err) });
    manualCheck = false;
  });

  const check = () => updater.checkForUpdates().catch(() => {});
  setTimeout(check, 5000);
  setInterval(check, 6 * 60 * 60 * 1000);
}

function checkNow(getWindow) {
  if (!enabled) {
    dialog.showMessageBox(getWindow(), {
      type: 'info',
      message: 'Automatic updates aren\'t available in this copy.',
      detail: app.isPackaged ? 'Only the installed app (Spellforge-Setup) updates itself. The portable version has to be downloaded again.' : 'Updates are off when running from source.',
    });
    return;
  }
  manualCheck = true;
  updater.checkForUpdates().catch(() => {});
}

module.exports = { init, checkNow };

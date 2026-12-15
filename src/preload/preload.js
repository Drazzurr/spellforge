'use strict';
/**
 * Exposes a small, explicit host API to Card Conjurer's page (and our setup page).
 * Storage calls are synchronous on purpose: Card Conjurer reads localStorage
 * synchronously, and our shim must answer the same way.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('spellforgeHost', {
  // --- file-backed card library (sync, used by the localStorage shim) ---
  libraryKeys: () => ipcRenderer.sendSync('library:keys'),
  libraryHas: (key) => ipcRenderer.sendSync('library:has', key),
  libraryGet: (key) => ipcRenderer.sendSync('library:get', key),
  librarySet: (key, value) => ipcRenderer.sendSync('library:set', key, value),
  libraryRemove: (key) => ipcRenderer.sendSync('library:remove', key),
  /** [{ key, createdAt, updatedAt, thumb }] for the library gallery. */
  libraryList: () => ipcRenderer.invoke('library:list'),
  librarySetThumb: (key, dataUrl) => ipcRenderer.invoke('library:set-thumb', key, dataUrl),
  // --- Settings > Backup (export reads the library; import only adds) ---
  backupLibraryOpen: () => ipcRenderer.invoke('backup:library-open'),
  backupLibraryRows: (id, store, start, count) => ipcRenderer.invoke('backup:library-rows', id, store, start, count),
  backupLibraryClose: (id) => ipcRenderer.invoke('backup:library-close', id),
  backupSaveBegin: (name) => ipcRenderer.invoke('backup:save-begin', name),
  backupSaveChunk: (id, bytes) => ipcRenderer.invoke('backup:save-chunk', id, bytes),
  backupSaveEnd: (id) => ipcRenderer.invoke('backup:save-end', id),
  backupSaveAbort: (id) => ipcRenderer.invoke('backup:save-abort', id),
  backupVersionCount: (key) => ipcRenderer.invoke('backup:version-count', key),
  backupAddVersion: (key, json, savedAt) => ipcRenderer.invoke('backup:add-version', key, json, savedAt),
  backupAddDeleted: (key, json, deletedAt) => ipcRenderer.invoke('backup:add-deleted', key, json, deletedAt),
  /** Electron has no window.prompt(); this shows a real dialog and blocks like prompt() does. */
  promptSync: (message, defaultValue) => ipcRenderer.sendSync('dialog:prompt', message, defaultValue),

  // --- async ---
  autosave: (json) => ipcRenderer.invoke('autosave:write', json),
  autosaveSync: (json) => ipcRenderer.sendSync('autosave:write-sync', json),
  getRecovery: () => ipcRenderer.invoke('autosave:recovery'),
  clearRecovery: () => ipcRenderer.invoke('autosave:clear'),
  saveCardFile: (payload) => ipcRenderer.invoke('file:save-card', payload),
  openCardFile: () => ipcRenderer.invoke('file:open-card'),
  savePng: (payload) => ipcRenderer.invoke('file:save-png', payload),
  ttsSaveObject: (payload) => ipcRenderer.invoke('tts:save-object', payload),
  showItemInFolder: (p) => ipcRenderer.invoke('shell:show-item', p),
  info: () => ipcRenderer.invoke('app:info'),
  /** Opens the File/Edit/View menu at a point in the window (our top bar's menu button). */
  showAppMenu: (x, y) => ipcRenderer.send('app:menu', x, y),

  // --- setup page ---
  setupDownload: () => ipcRenderer.invoke('setup:download'),
  setupChooseFolder: () => ipcRenderer.invoke('setup:choose-folder'),
  onSetupProgress: (fn) => ipcRenderer.on('setup:progress', (_e, p) => fn(p)),

  /** Menu commands from the main process (save, export, undo...). */
  onCommand: (fn) => ipcRenderer.on('command', (_e, name, arg) => fn(name, arg)),
  /** Prompt dialog page: send the answer back. */
  promptAnswer: (id, value) => ipcRenderer.send('dialog:prompt-answer', id, value),
});

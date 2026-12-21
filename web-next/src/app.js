/*
 * Spellforge TEST version launcher (web-next), derived from web/src/app.js: mounts the studio
 * dashboard (src/ui/dash.js) with an adapter for the phone. It sits on the same site as the live
 * app but keeps to its own storage:
 *  - saved cards in IndexedDB 'spellforge-next' (next-store.js), shared with the editor page;
 *  - localStorage keys under 'sfn:' (sfn-env.js);
 *  - its service worker registered for its own folder only (sw.js);
 *  - on every launch the migration copies what the live app has on this device into
 *    'spellforge-next' (it only reads the live app's storage). It runs in a hidden page,
 *    __spellforge/migrate/runner.html, because it must see the live storage as it is.
 */
(() => {
  const $ = (s) => document.querySelector(s);
  const core = window.SpellforgeCore;
  const fmtBytes = core.fmtBytes;

  // ---------------------------------------------------------------- service worker
  let swReady = null;
  if ('serviceWorker' in navigator) {
    // Its own folder only: the live app's worker (one folder up) is never touched.
    // updateViaCache 'none': the browser checks sw.js (and the scripts it imports) past the HTTP
    // cache, so an update reaches people who come back.
    swReady = navigator.serviceWorker.register('sw.js', { scope: './', updateViaCache: 'none' }).then(() => navigator.serviceWorker.ready);
    // Look for an app update whenever Spellforge comes back to the screen, not only when the
    // phone happens to reload it (a resumed app could otherwise keep showing an old version).
    let lastCheck = 0;
    const checkUpdate = () => {
      if (Date.now() - lastCheck < 60000) return;
      lastCheck = Date.now();
      navigator.serviceWorker.getRegistration('./').then((r) => r?.update()).catch(() => {});
    };
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && checkUpdate());
    swReady.then(checkUpdate, () => {});
  }
  /**
   * Is this page controlled by this version's own worker? On a first visit the live app's worker
   * (one folder up, whose scope covers this folder too) may control it until this one takes over.
   */
  const OWN_SW = new URL('sw.js', location.href).href;
  const ownControl = () => navigator.serviceWorker?.controller?.scriptURL === OWN_SW;
  /** The editor only works once this version's service worker controls this page. */
  async function controlled() {
    if (!swReady) return false;
    await swReady;
    if (ownControl()) return true;
    await new Promise((r) => {
      const t = setTimeout(r, 3000);
      navigator.serviceWorker.addEventListener('controllerchange', () => ownControl() && (clearTimeout(t), r()));
    });
    return ownControl();
  }
  async function goEditor(query = '') {
    const url = `creator/${query}`;
    if (ownControl()) return void (location.href = url);
    dash?.toast('Getting things ready…');
    if (await controlled()) location.href = url;
    else location.reload();
  }

  let msgId = 0;
  const listeners = new Map();
  navigator.serviceWorker?.addEventListener('message', (e) => {
    const fn = listeners.get(e.data?.id);
    if (fn) fn(e.data);
  });
  navigator.serviceWorker?.startMessages?.();
  /**
   * Sends a message to the service worker and waits for its answer. Gives up after
   * `timeout` ms of silence (progress messages count as activity), because a worker that
   * was just replaced by an update, or stopped by the phone, never answers.
   */
  async function ask(msg, onMessage, timeout = 15000) {
    const reg = await swReady;
    const id = ++msgId;
    return new Promise((resolve, reject) => {
      let timer = null;
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          listeners.delete(id);
          reject(new Error('no answer'));
        }, timeout);
      };
      listeners.set(id, (data) => {
        arm();
        if (onMessage) onMessage(data);
        if (data.type !== 'progress') {
          clearTimeout(timer);
          listeners.delete(id);
          resolve(data);
        }
      });
      arm();
      // The newest active worker, not the page's controller, which may be an old version on its way out.
      const target = reg.active || (ownControl() ? navigator.serviceWorker.controller : null);
      if (!target) return reject(new Error('no worker'));
      target.postMessage({ ...msg, id });
    });
  }
  async function askRetry(msg, tries = 3) {
    for (let i = 1; ; i++) {
      try {
        return await ask(msg, null, 5000 * 2 ** (i - 1));
      } catch (err) {
        if (i >= tries) throw err;
        await new Promise((r) => setTimeout(r, 600 * i));
      }
    }
  }

  // ---------------------------------------------------------------- library (spellforge-next)
  const S = window.SpellforgeNextStore;

  async function list() {
    await autoSave().catch((err) => console.warn('[spellforge] auto-save', err));
    return S.list();
  }
  const getJson = (key) => S.getJson(key);
  const putJson = (key, json, opts = {}) => S.putJson(key, json, opts);
  const remove = (key, { rename = false } = {}) => S.remove(key, { rename });
  const copyThumb = async (from, to, dataUrl) => S.setThumb(to, dataUrl);
  /** The editor's auto-saved card, if it isn't the same as a saved card. */
  async function unsaved() {
    const rec = await S.stateGet('autosave').catch(() => null);
    if (!rec || !rec.json) return null;
    // Same as its library entry apart from collection membership (changed from Home) = saved.
    const strip = (json) => {
      try {
        const c = JSON.parse(json);
        delete c.sfSet;
        if (c.sfDFC?.other) delete c.sfDFC.other.sfSet;
        return JSON.stringify(c);
      } catch {
        return json;
      }
    };
    let own = null;
    try {
      own = JSON.parse(rec.json).sfKey || null;
    } catch {}
    if (own) {
      const c = await getJson(own).catch(() => null);
      if (c != null && (c === rec.json || strip(c) === strip(rec.json))) return null;
    } else {
      // Only cards of exactly the same length can be the same card: read just those.
      const rows = await S.list().catch(() => []);
      const maybe = rows.filter((r) => !r.size || r.size === rec.json.length).map((r) => r.key);
      for (const k of maybe) if ((await getJson(k).catch(() => null)) === rec.json) return null;
    }
    return { name: rec.name || '' };
  }

  /**
   * Saves the editor's last auto-saved card to the library, as it is, if the library doesn't
   * have it yet (the editor normally does this itself on its way out; this catches the times
   * the phone closed it before its writes landed). Returns the library key, or null.
   */
  let autoSaving = null;
  /** Library writes the editor couldn't finish as it closed (kept as 'sfn:sf-pending-writes' by its host). */
  async function replayJournal() {
    let ops = null;
    try {
      ops = JSON.parse(localStorage.getItem('sf-pending-writes') || 'null');
    } catch {}
    if (!Array.isArray(ops)) return;
    for (const o of ops) {
      try {
        if (o.t === 'set' && typeof o.json === 'string') {
          const old = await S.getCard(o.key);
          if (!old || (old.savedAt || 0) <= o.at) await putJson(o.key, o.json, { touch: true });
        } else if (o.t === 'rm') {
          const old = await S.getCard(o.key);
          if (old && (old.savedAt || 0) <= o.at) await remove(o.key);
        } else if (o.t === 'state' && o.value?.key) {
          const old = await S.stateGet(o.value.key);
          if (!old || (old.savedAt || 0) <= (o.value.savedAt || 0)) await S.statePut(o.value);
        }
      } catch (err) {
        console.warn('[spellforge] replay', err);
      }
    }
    localStorage.removeItem('sf-pending-writes');
  }
  function autoSave() {
    return (autoSaving ||= (async () => {
      try {
        await replayJournal();
        const rec = await S.stateGet('autosave').catch(() => null);
        if (!rec || !rec.json || !(await unsaved())) return null;
        const card = JSON.parse(rec.json);
        const keys = new Set(await S.keys());
        const own = card.sfKey && keys.has(card.sfKey) ? card.sfKey : null;
        const t = card.text || {};
        // A card that was never saved and has nothing written on it isn't worth keeping.
        if (!own && !['title', 'rules', 'flavor'].some((k) => String(t[k]?.text || '').trim())) return null;
        const { key } = core.autoSaveTarget(own, t.title?.text, (k) => keys.has(k), { rename: false });
        card.sfKey = key;
        const json = JSON.stringify(card);
        await putJson(key, json, { touch: true });
        await S.statePut({ ...rec, json });
        return key;
      } finally {
        autoSaving = null;
      }
    })());
  }

  // The live app trims old versions (20 per card) and empties its trash after 30 days. The test
  // version keeps everything (nothing copied from the live app is ever dropped here).

  /** Settings › Recently deleted: puts a deleted card back in the library. */
  async function restoreDeleted() {
    const rows = await S.trashRecent(8).catch(() => []);
    if (!rows.length) return void dash.ask('Nothing deleted recently', [{ id: 'ok', label: 'OK', primary: true }], 'Deleted cards are kept here.');
    const pick = await dash.ask('Restore a deleted card', [...rows.map((r) => ({ id: String(r.id), label: `${r.value.key} · ${core.ago(r.value.deletedAt)}` })), { id: '', label: 'Cancel' }], 'The most recently deleted cards.');
    const row = rows.find((r) => String(r.id) === pick);
    if (!row) return;
    try {
      const keys = new Set(await S.keys());
      const key = keys.has(row.value.key) ? core.freeName(row.value.key, (k) => keys.has(k)) : row.value.key;
      let json = row.value.json;
      if (key !== row.value.key) json = JSON.stringify({ ...JSON.parse(json), sfKey: key }); // same card, saved under a free name
      await S.trashRestore(row.id, key, json);
      dash.toast(`Restored "${key}".`);
      dash.refresh();
    } catch (err) {
      dash.toast(`Couldn't restore: ${err.message || err}`, true);
    }
  }

  /** Sync wrote a newer version of a card: the editor's resume copy follows, so it can't put the old one back. */
  async function syncWrote(key, json) {
    const rec = await S.stateGet('autosave').catch(() => null);
    if (!rec || !rec.json) return;
    let own = null;
    try {
      own = JSON.parse(rec.json).sfKey || null;
    } catch {}
    if (own === key) await S.statePut({ ...rec, json });
  }
  /** Sync is deleting a card (deleted on another device): forget it as the editor's resume card too. */
  async function syncRemoving(key) {
    const rec = await S.stateGet('autosave').catch(() => null);
    if (!rec || !rec.json) return;
    let own = null;
    try {
      own = JSON.parse(rec.json).sfKey || null;
    } catch {}
    if (own === key) await S.stateDelete('autosave');
  }

  // ---------------------------------------------------------------- data from the live app (migration)
  // The migration runs in a hidden page of this app that has the real storage APIs (this page's
  // are namespaced by sfn-env.js). It only reads the live app's storage and writes 'spellforge-next'.
  const MIGRATE_PAGE = '__spellforge/migrate/runner.html';
  /** Settings the live app keeps that this version picks up from the migration's copy (only if it has none yet). */
  const SEED_KEYS = [
    'sf-decks', 'sf-sets', 'sf-favorites', 'sf-favorite-frames', 'sf-exports', 'sf-card-meta', 'sf-dash-prefs', 'sf-deck-frame', 'sf-section', 'sf-lib-sort',
    'autoFrame', 'autoFit', 'autoLoadFrameVersion', 'autoframe-always-nyx', 'defaultCollector', 'enableCollectorInfo', 'enableImportCollectorInfo',
    'enableNewCollectorStyle', 'high-res', 'lockSetSymbolCode', 'lockSetSymbolURL', 'preserveArtPosition', 'set-symbol-source',
  ];
  /**
   * The older app's Sync settings ('sf-sync': { token, owner, name, device, auto }), taken only
   * when every field is there in the shape Sync itself writes and nothing else is. Its record
   * of the last sync ('sf-sync-state') is not taken: anything the copy left out would read as
   * deleted, so Sync starts from a fresh compare here (as the desktop app does), which only adds.
   */
  function syncConfigOk(value) {
    let o;
    try {
      o = JSON.parse(value);
    } catch {
      return false;
    }
    if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
    if (Object.keys(o).some((k) => !['token', 'owner', 'name', 'device', 'auto'].includes(k))) return false;
    const gh = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
    return (
      typeof o.token === 'string' && /^[A-Za-z0-9_]{20,255}$/.test(o.token) &&
      typeof o.owner === 'string' && gh.test(o.owner) &&
      typeof o.name === 'string' && gh.test(o.name) &&
      (o.device === undefined || (typeof o.device === 'string' && o.device.length <= 24 && !/[<>"'`\\]/.test(o.device))) &&
      (o.auto === undefined || typeof o.auto === 'boolean')
    );
  }
  async function seedSettings() {
    // Only settings that pass the import safety check are applied; without the check, none are.
    const G = window.SpellforgeMigrate && window.SpellforgeMigrate.guard;
    if (!G) return 0;
    const rows = (await S.tx(['settings'], 'readonly', (t) => t.objectStore('settings').getAll()).catch(() => [])) || [];
    // Where this page offers Sync (the main app), a device that synced keeps syncing.
    const keys = window.SpellforgeSync ? SEED_KEYS.concat('sf-sync') : SEED_KEYS;
    let n = 0;
    for (const r of rows) {
      if (!r || !keys.includes(r.key) || typeof r.value !== 'string') continue;
      if (r.key === 'sf-sync' && !syncConfigOk(r.value)) continue;
      if (G.checkSetting(r.key, r.value).length) continue;
      try {
        if (localStorage.getItem(r.key) == null) localStorage.setItem(r.key, r.value), n++;
      } catch {}
    }
    return n;
  }
  let runner = null;
  /** The hidden migration page (made once). Resolves to its window once its scripts are in. */
  function migrationPage() {
    return (runner ||= new Promise((resolve, reject) => {
      const f = document.createElement('iframe');
      f.src = MIGRATE_PAGE;
      f.title = 'Copy from the main app';
      f.setAttribute('aria-hidden', 'true');
      f.tabIndex = -1;
      f.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden';
      f.onload = () => (f.contentWindow && f.contentWindow.SpellforgeMigrate ? resolve(f.contentWindow) : reject(new Error('the copy page did not load')));
      f.onerror = () => reject(new Error('the copy page did not load'));
      document.body.appendChild(f);
    }).catch((err) => {
      runner = null;
      throw err;
    }));
  }
  const migration = { last: null };
  window.__sfnMigration = migration; // for the test suite and the Settings rows
  async function runMigration({ force = false } = {}) {
    let report;
    try {
      const w = await migrationPage();
      report = await w.SpellforgeMigrate.start({ targetName: 'spellforge-next', force });
    } catch (err) {
      report = { status: 'failed', error: String((err && err.message) || err) };
    }
    report = JSON.parse(JSON.stringify(report || { status: 'failed' }));
    migration.last = report;
    const st = report.stats || {};
    if (report.status === 'done' || report.status === 'incomplete') {
      if ((st.cards || 0) + (st.updated || 0) + (st.followedDeletes || 0) + (st.renames || 0) + (st.history || 0) > 0) S.markDirty();
      await seedSettings().catch(() => 0);
      dash.refresh();
    } else if (report.status === 'skipped') {
      await seedSettings().catch(() => 0);
    }
    if (report.status === 'no-space') dash.toast("There isn't enough free space on this device to copy your cards from the main app. The main app is unaffected; this version tries again tomorrow.", true);
    else if (report.status === 'waiting') dash.toast(report.reason === 'copy-deleted' ? "This version's copy of your cards was deleted. It is made again tomorrow, or now from Settings." : 'The device ran out of space while copying from the main app, so this version stopped to leave room for it. It tries again tomorrow.', true);
    else if (report.status === 'failed') dash.toast("Your cards couldn't be copied from the main app this time. Nothing in the main app was changed; this version tries again next time.", true);
    else if (report.status === 'incomplete') dash.toast('Some of the main app\'s files could not be read. This version tries them again next time.', true);
    document.dispatchEvent(new CustomEvent('sfn:migrated', { detail: report }));
    return report;
  }
  /** Settings: the migration's own panel (Back up everything, Restore, Copy again, Delete this version's copy). */
  function showDataPanel() {
    const back = document.createElement('div');
    back.className = 'sfn-modal';
    back.innerHTML = '<div class="sfn-modal-box" role="dialog" aria-label="Your cards in this test version"><iframe title="Your cards in this test version"></iframe><button type="button" class="sf-d-btn">Close</button></div>';
    const frame = back.querySelector('iframe');
    frame.src = `${MIGRATE_PAGE}?panel`;
    const close = () => {
      back.remove();
      window.removeEventListener('message', onMsg);
      S.markDirty(); // a restore or a copy may have changed cards
      dash.refresh();
    };
    const onMsg = (e) => {
      if (e.origin !== location.origin || e.source !== frame.contentWindow || !e.data || e.data.type !== 'sfn-panel-height') return;
      frame.style.height = `${Math.min(Math.max(160, Number(e.data.height) || 0), window.innerHeight * 0.8)}px`;
    };
    window.addEventListener('message', onMsg);
    back.querySelector('button').onclick = close;
    back.addEventListener('click', (e) => e.target === back && close());
    document.body.appendChild(back);
  }

  // ---------------------------------------------------------------- Settings > Backup (zip)
  // The same zip the main app's Settings > Backup makes (backup format 2 inside, plus a README),
  // so a backup moves either way between the main app and this version. It is made and read in
  // the migration page, which sees the live app's storage as it is: the zip holds this version's
  // cards and the main app's, and importing only ever adds to this version.
  const zipName = () => {
    const d = new Date();
    return `Spellforge backup ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const ZIP_README = (createdAt) =>
    [
      'Spellforge backup',
      '',
      `Made ${createdAt} in the Spellforge test version (web).`,
      '',
      'To load it: Spellforge > Settings > Backup > Import backup, in the main app or the test version.',
      'Importing only adds. Nothing already in the app is changed or removed.',
      'Your GitHub sync key is left out on purpose.',
      '',
      'Keep this file private: it has your cards and art in it.',
      '',
    ].join('\r\n');
  window.SpellforgeBackupZip = {
    async exportBackup(ctx) {
      ctx.toast('Making the backup…');
      try {
        const w = await migrationPage();
        const M = w.SpellforgeMigrate;
        const createdAt = new Date().toISOString();
        const name = zipName();
        const sink = M.zip.blobSink();
        const z = M.zip.createWriter(sink);
        await z.add(`${name}.sfbackup`, M.backup.backupLines({ legacy: await M.backup.liveLegacy(), targetName: 'spellforge-next', app: 'spellforge-next-web', createdAt }));
        await z.add('README.txt', ZIP_README(createdAt));
        await z.finish();
        const blob = sink.blob();
        // Read it back before handing it over: the zip opens and the backup inside ends whole.
        const b = await M.backup.openBackup(blob);
        let summary = null;
        for await (const line of b.source.lines()) if (line.startsWith('{"t":"end"')) summary = JSON.parse(line).summary;
        if (!summary) throw new Error('the saved file did not read back whole');
        let where = 'It is in your Downloads.';
        if (typeof window.showSaveFilePicker === 'function') {
          try {
            const handle = await window.showSaveFilePicker({ suggestedName: `${name}.zip`, types: [{ description: 'Spellforge backup', accept: { 'application/zip': ['.zip'] } }] });
            const out = await handle.createWritable();
            await out.write(blob);
            await out.close();
            where = `Saved as ${handle.name}.`;
          } catch (err) {
            if (err && err.name === 'AbortError') return null;
            saveBlob(blob, `${name}.zip`);
          }
        } else saveBlob(blob, `${name}.zip`);
        await ctx.ask('Backup saved', [{ id: 'ok', label: 'OK', primary: true }], `${summary.cards} cards, ${summary.versions} older versions, ${summary.deleted} deleted cards, ${summary.templates} templates, ${summary.frames} frames and ${summary.fonts} fonts, plus collections, decks and settings. ${where} Keep it somewhere safe. To bring it back: Settings > Backup > Import backup, here or in the main app.`);
        return summary;
      } catch (err) {
        ctx.toast(`Couldn't make the backup: ${err.message || err}`, true);
        return null;
      }
    },
    async importBackup(ctx, file) {
      const go = await ctx.ask('Import this backup?', [{ id: '', label: 'Cancel' }, { id: 'go', label: 'Import', primary: true }], 'Importing only adds: cards and other things already in this test version stay as they are. Where a card here differs from the one in the backup, the backup\'s is kept as an older version.');
      if (go !== 'go') return null;
      ctx.toast('Importing the backup…');
      try {
        const w = await migrationPage();
        // The migration page tells a file from text by its own File type, so the picked file is
        // handed over as one of that page's Files (a File from this page would be read as text).
        const own = new w.File([file], file.name || 'backup.zip', { type: file.type || '' });
        const res = await w.SpellforgeMigrate.restoreFile(own, { targetName: 'spellforge-next' });
        if (res.report && res.report.status !== 'done') throw new Error('the import did not finish. Nothing you already had was changed.');
        const now = await w.SpellforgeMigrate.lastRun('spellforge-next').catch(() => null);
        S.markDirty();
        await seedSettings().catch(() => 0);
        dash.refresh();
        const added = (res.merged ? res.merged.added : 0) + ((res.report && res.report.stats && res.report.stats.cards) || 0);
        const held = ((res.merged && res.merged.held) || 0) + ((res.report && res.report.stats && res.report.stats.quarantined) || 0);
        const heldNote = typeof w.SpellforgeMigrate.heldText === 'function' ? w.SpellforgeMigrate.heldText(held) : '';
        await ctx.ask('Backup imported', [{ id: 'ok', label: 'OK', primary: true }], `${added ? `${added} items added.` : 'Everything in it was already here.'} This version now has ${now ? now.counts.cards : 'all its'} cards; nothing you already had was replaced.${heldNote}`);
        return { cards: (res.report && res.report.stats && res.report.stats.cards) || 0, added, merged: res.merged };
      } catch (err) {
        await ctx.ask("Couldn't import that backup", [{ id: 'ok', label: 'OK', primary: true }], String(err.message || err));
        return null;
      }
    },
    pickAndImport(ctx) {
      return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.zip,.sfbackup,application/zip,application/x-ndjson,application/json';
        input.onchange = () => resolve(input.files && input.files[0] ? window.SpellforgeBackupZip.importBackup(ctx, input.files[0]) : null);
        input.click();
      });
    },
  };
  function saveBlob(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  // ---------------------------------------------------------------- files
  function pickFiles() {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.sfcard,.json,application/json';
      input.multiple = true;
      input.onchange = async () => {
        const out = [];
        for (const f of input.files) {
          try {
            const doc = JSON.parse(await f.text());
            const card = doc && doc.format === 'spellforge-card' ? doc.card : doc;
            if (!core.isCardObject(card)) throw new Error('not a Spellforge or Card Conjurer card file');
            out.push({ card, name: f.name.replace(/\.[^.]+$/, '') });
          } catch (err) {
            out.push({ error: `${f.name}: ${err.message}` });
          }
        }
        resolve(out);
      };
      input.click();
    });
  }
  const safeName = (s) => String(s || 'card').replace(/[<>:"/\\|?*\x00-\x1f{}]+/g, '').trim().slice(0, 100) || 'card';
  function saveCardFile(name, card) {
    const doc = { format: 'spellforge-card', version: 1, savedAt: new Date().toISOString(), engine: { name: 'cardconjurer' }, card };
    const filename = `${safeName(name)}.sfcard`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }));
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => (URL.revokeObjectURL(a.href), a.remove()), 4000);
    return Promise.resolve({ path: filename });
  }

  // ---------------------------------------------------------------- offline packs
  const CORE = ['creator/', 'css/', 'js/', 'fonts/', 'img/manaSymbols/', 'img/watermarks/', 'img/setSymbols/'];
  const isRootImg = (p) => /^img\/[^/]+$/.test(p);
  const PACKS = [
    { id: 'core', name: 'Essentials', note: 'App code, fonts, mana and set symbols', test: (p) => CORE.some((c) => p.startsWith(c)) || isRootImg(p) },
    { id: 'm15', name: 'Modern frames', note: 'The standard frames most cards use', test: (p) => p.startsWith('img/frames/m15/') },
    { id: 'all', name: 'Everything', note: 'Every frame style (includes the two above)', test: () => true },
  ];
  const off = { index: null, cached: new Set(), busy: false, cancelled: false, progress: null, error: null, subs: new Set() };
  const MISSING_KEY = 'sf-cc-missing'; // files Card Conjurer itself no longer has (404)
  let missing = new Set();
  try {
    missing = new Set(JSON.parse(localStorage.getItem(MISSING_KEY) || '[]'));
  } catch {}
  const saveMissing = () => {
    try {
      localStorage.setItem(MISSING_KEY, JSON.stringify([...missing]));
    } catch {}
  };
  const notify = () => off.subs.forEach((fn) => fn());
  async function loadIndex() {
    if (!off.index) {
      const res = await fetch('cc-index.json');
      if (!res.ok) throw new Error(`file list: HTTP ${res.status}`);
      off.index = (await res.json()).files;
    }
    return off.index;
  }
  async function refreshCached() {
    if (!swReady) throw new Error('Downloads need a browser with service worker support.');
    await loadIndex();
    off.cached = new Set((await askRetry({ type: 'cached' })).paths || []);
  }
  function packInfo(pack) {
    const list = off.index.filter(([p]) => pack.test(p));
    const total = list.reduce((n, [, s]) => n + s, 0);
    const ok = (p) => off.cached.has(p) || missing.has(p);
    const have = list.filter(([p]) => ok(p));
    const haveBytes = have.reduce((n, [, s]) => n + s, 0);
    const gone = list.filter(([p]) => missing.has(p) && !off.cached.has(p)).length;
    return { list, total, have: have.length, haveBytes, gone, complete: have.length === list.length };
  }
  const BATCH = 60;
  async function download(pack, h) {
    if (off.busy) return;
    const { list, total } = packInfo(pack);
    const todo = list.filter(([p]) => !off.cached.has(p) && !missing.has(p));
    const need = todo.reduce((n, [, s]) => n + s, 0);
    const est = await navigator.storage?.estimate?.().catch(() => null);
    if (est && est.quota && est.quota - est.usage < need * 1.1) {
      const go = await h.ask(`${pack.name} needs about ${fmtBytes(need)} more, but the phone reports only ${fmtBytes(est.quota - est.usage)} free for Spellforge.`, [{ id: 'y', label: 'Try anyway' }, { id: 'n', label: 'Cancel', primary: true }]);
      if (go !== 'y') return;
    } else if (need > 300e6) {
      const go = await h.ask(`Download ${pack.name}?`, [{ id: 'y', label: `Download ${fmtBytes(need)}`, primary: true }, { id: 'n', label: 'Not now' }], 'Best on Wi-Fi. You can keep using the app while it downloads, and resume later if it stops.');
      if (go !== 'y') return;
    }
    navigator.storage?.persist?.().catch(() => {});
    off.busy = true;
    off.cancelled = false;
    off.error = null;
    let got = total - need;
    const failed = [];
    const newlyMissing = [];
    off.progress = { name: pack.name, got, total, failed: 0 };
    notify();
    const show = (extra = 0) => {
      off.progress = { name: pack.name, got: got + extra, total, failed: failed.length };
      notify();
    };
    const run = async (files) => {
      for (let i = 0; i < files.length && !off.cancelled; i += BATCH) {
        const batch = files.slice(i, i + BATCH);
        let r;
        try {
          r = await ask({ type: 'prefetch', files: batch }, (m) => m.type === 'progress' && show(m.bytes), 60000);
        } catch {
          failed.push(...batch);
          show();
          continue;
        }
        got += r.bytes || 0;
        const byPath = new Map(batch.map((f) => [f[0], f]));
        for (const p of r.missing || []) newlyMissing.push(p);
        for (const p of r.failed || []) failed.push(byPath.get(p));
        show();
      }
    };
    await run(todo);
    if (failed.length && !off.cancelled) {
      const retry = failed.splice(0);
      await new Promise((r) => setTimeout(r, 1500));
      await run(retry);
    }
    for (const p of newlyMissing) missing.add(p);
    if (newlyMissing.length) saveMissing();
    off.busy = false;
    off.progress = null;
    await refreshCached().catch(() => {});
    if (failed.length && !off.cancelled) {
      const est2 = await navigator.storage?.estimate?.().catch(() => null);
      const full = est2 && est2.quota && est2.quota - est2.usage < 50e6;
      off.error = full ? `The phone ran out of space for Spellforge: ${failed.length} files were not saved. Free up some space, then tap Resume.` : `${failed.length} files could not be downloaded (connection trouble). Tap Resume to try them again.`;
    }
    notify();
  }

  /** Draws the Offline assets screen and keeps it up to date while it is shown. */
  function renderOffline(body, h) {
    const { svg } = h;
    const el = (tag, attrs, ...kids) => {
      const e = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs || {})) {
        if (k === 'class') e.className = v;
        else if (k === 'text') e.textContent = v;
        else if (k === 'html') e.innerHTML = v;
        else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
        else e.setAttribute(k, v);
      }
      e.append(...kids.filter(Boolean));
      return e;
    };
    const packsBox = el('div', { class: 'sf-d-offline' });
    const progBox = el('div');
    const storageBox = el('div', { class: 'sf-d-group' });
    const intro = el('p', { class: 'sf-d-muted sf-d-pad', text: 'Card Conjurer files download the first time something needs them and stay on this phone. Download a pack ahead of time so frames are ready without a connection. Packs overlap: Everything includes the other two.' });
    const clearBtn = el('button', { type: 'button', class: 'sf-d-btn sf-d-danger-btn', html: `${svg('trash')}<span>Remove downloaded Card Conjurer files</span>` });
    body.append(intro, progBox, packsBox, storageBox, clearBtn);
    clearBtn.onclick = async () => {
      const pick = await h.ask('Remove all downloaded Card Conjurer files?', [{ id: 'y', label: 'Remove files', danger: true, primary: true }, { id: 'n', label: 'Cancel' }], 'Your saved cards, templates, collections, imported art and My frames are kept (they are stored separately). Frames download again when you use them; until then, cards using them need a connection.');
      if (pick !== 'y') return;
      try {
        await ask({ type: 'clear-cc' });
        missing = new Set();
        saveMissing();
        await refreshCached();
        h.toast('Downloaded Card Conjurer files removed. Your cards are untouched.');
      } catch {
        h.toast('Could not remove the files. Try again.', true);
      }
      draw();
    };
    const draw = async () => {
      if (!body.isConnected) return void off.subs.delete(draw);
      progBox.textContent = '';
      if (off.progress) {
        const p = off.progress;
        const pct = Math.min(100, (p.got / p.total) * 100);
        const bar = el('div', { class: 'sf-d-bar' }, el('span'));
        bar.firstChild.style.width = `${pct}%`;
        const stop = el('button', { type: 'button', class: 'sf-d-btn sf-d-btn-sm', text: off.cancelled ? 'Stopping…' : 'Pause' });
        stop.disabled = off.cancelled;
        stop.onclick = () => ((off.cancelled = true), draw());
        progBox.append(el('div', { class: 'sf-d-progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(pct)), 'aria-label': `${p.name} download` }, bar, el('div', { class: 'sf-d-progress-row' }, el('span', { text: `${p.name}: ${fmtBytes(p.got)} of ${fmtBytes(p.total)} (${Math.floor(pct)}%)${p.failed ? ` · ${p.failed} failed, retrying` : ''}` }), stop)));
      }
      if (off.error) progBox.append(el('div', { class: 'sf-d-note', role: 'alert', html: `${svg('warn')}` }, el('span', { text: off.error })));
      packsBox.textContent = '';
      if (!off.index) packsBox.append(el('p', { class: 'sf-d-muted', text: 'Checking what is on this phone…' }));
      else {
        for (const pack of PACKS) {
          const i = packInfo(pack);
          let meta = `${pack.note} · ${fmtBytes(i.total)}`;
          if (i.have && !i.complete) meta += ` · ${Math.min(99, Math.floor((i.haveBytes / i.total) * 100))}% downloaded`;
          if (i.complete && i.gone) meta += ` · ${i.gone} file${i.gone === 1 ? '' : 's'} no longer offered by Card Conjurer`;
          const right = i.complete
            ? el('span', { class: 'sf-d-pack-done', html: `${svg('check')}Downloaded` })
            : el('button', { type: 'button', class: 'sf-d-btn sf-d-btn-sm sf-d-btn-primary', text: i.have ? 'Resume' : 'Download', onclick: () => download(pack, h) });
          if (!i.complete && off.busy) right.disabled = true;
          packsBox.append(el('div', { class: 'sf-d-pack' }, el('div', { class: 'sf-d-pack-t' }, el('b', { text: pack.name }), el('small', { text: meta })), right));
        }
      }
      const est = await navigator.storage?.estimate?.().catch(() => null);
      const persisted = await navigator.storage?.persisted?.().catch(() => null);
      storageBox.textContent = '';
      if (est) {
        const meter = el('div', { class: 'sf-d-meter' }, el('span'));
        meter.firstChild.style.width = `${Math.min(100, ((est.usage || 0) / (est.quota || 1)) * 100)}%`;
        storageBox.append(el('h2', { class: 'sf-d-group-h', text: 'Storage' }), el('div', { class: 'sf-d-group-b sf-d-about' }, el('p', { text: `Spellforge uses ${fmtBytes(est.usage || 0)} on this phone, with up to ${fmtBytes(Math.max(0, (est.quota || 0) - (est.usage || 0)))} more available to it.` }), meter, el('p', { class: 'sf-d-muted', text: persisted ? 'Storage is marked as persistent, so the browser keeps it when space runs low.' : 'Installing Spellforge to your home screen helps the phone keep these files.' })));
      }
    };
    off.subs.add(draw);
    draw();
    if (!off.busy)
      refreshCached().then(draw, (err) => {
        packsBox.textContent = '';
        const retry = el('button', { type: 'button', class: 'sf-d-btn sf-d-btn-sm', text: 'Try again', onclick: () => refreshCached().then(draw, () => {}) });
        packsBox.append(el('div', { class: 'sf-d-note' }, el('span', { text: `Could not check the downloads on this phone. ${err.message === 'no answer' ? '' : err.message}` }), retry));
      });
  }
  /** Which built-in frames are already on the phone (for the Frame library badges). */
  async function framesStatus() {
    await refreshCached();
    const presets = await getPresets();
    const out = {};
    for (const p of presets) {
      const srcs = [...(p.card?.frames || []), ...(p.card?.sfDFC?.other?.frames || [])].map((f) => String(f.src || '').replace(/^\//, '')).filter(Boolean);
      out[p.id] = srcs.length && srcs.every((s) => off.cached.has(s)) ? 'ready' : 'remote';
    }
    return { presets: out, note: navigator.onLine ? '' : "You're offline: frames marked \"Downloads when used\" need a connection the first time." };
  }

  let presetsP = null;
  const getPresets = () => (presetsP ||= fetch('__spellforge/presets.json').then((r) => r.json()).then((d) => d.presets));

  // ---------------------------------------------------------------- install
  const standalone = matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || navigator.standalone;
  let deferredInstall = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstall = e;
  });
  function installNotice() {
    if (standalone || localStorage.getItem('sf-install-dismissed')) return null;
    const n = document.createElement('div');
    n.className = 'sf-d-notice';
    n.innerHTML = `${window.SpellforgeDash.icon('phone')}<span><b>Install Spellforge</b> for full screen and offline use</span>`;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sf-d-btn sf-d-btn-sm';
    b.textContent = deferredInstall ? 'Install' : 'How';
    b.onclick = async () => {
      if (deferredInstall) {
        deferredInstall.prompt();
        await deferredInstall.userChoice;
        deferredInstall = null;
        n.remove();
      } else dash.ask('Add to home screen', [{ id: 'ok', label: 'OK', primary: true }], 'In Chrome, tap ⋮ then "Add to Home screen" (or "Install app").');
    };
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'sf-d-icon';
    x.setAttribute('aria-label', 'Dismiss');
    x.innerHTML = window.SpellforgeDash.icon('close');
    x.onclick = () => (localStorage.setItem('sf-install-dismissed', '1'), n.remove());
    n.append(b, x);
    return n;
  }

  // ---------------------------------------------------------------- adapter
  const qs = (o) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(o)) if (v === true) p.set(k, '');
    else if (v) p.set(k, v);
    const s = p.toString().replace(/=(&|$)/g, '$1');
    return s ? `?${s}` : '';
  };
  const adapter = {
    platform: 'web',
    history: true,
    list,
    getJson,
    putJson,
    remove,
    copyThumb,
    unsaved,
    autoSave,
    syncWrote,
    syncRemoving,
    resume: () => goEditor(''),
    open: async (key, { cmd, needsThumb } = {}) => {
      // The editor shows the card's library picture while it draws the real card.
      try {
        const dataUrl = await Promise.race([S.getThumb(key), new Promise((r) => setTimeout(r, 150))]);
        if (dataUrl) sessionStorage.setItem('sf-open-thumb', JSON.stringify({ key, dataUrl }));
        else sessionStorage.removeItem('sf-open-thumb');
      } catch {}
      return goEditor(qs({ open: key, thumb: !!needsThumb, cmd }));
    },
    start: ({ kind, id, set }) => goEditor(qs({ blank: kind === 'blank', preset: kind === 'preset' && id, template: kind === 'template' && id, frame: kind === 'frame' && id, set })),
    editor: (cmd) => goEditor(qs({ cmd })),
    numberSet: (id) => goEditor(qs({ numberSet: id })),
    decks: () => {
      try {
        const d = JSON.parse(localStorage.getItem('sf-decks') || '[]');
        return Array.isArray(d) ? d : [];
      } catch {
        return [];
      }
    },
    openDeck: (id) => goEditor(qs({ cmd: 'library', deck: id })),
    deckExport: (id, mode) => goEditor(qs({ cmd: mode === 'print' ? 'print-sheets' : 'tts-deck', deck: id })),
    importFiles: pickFiles,
    saveCardFile,
    presets: getPresets,
    asset: (src) => String(src).replace(/^\//, ''),
    offline: { render: renderOffline, framesStatus },
    installNotice,
    async about() {
      const pong = await ask({ type: 'ping' }, null, 3000).catch(() => null);
      return { ownEngine: true, version: pong?.version ? `(test version, build ${pong.version})` : '(test version)' };
    },
    settingsRows() {
      const rows = [];
      if (!standalone) rows.push({ icon: 'phone', label: 'Install on this phone', sub: 'Opens full screen, without the address bar', action: () => (deferredInstall ? deferredInstall.prompt() : dash.ask('Add to home screen', [{ id: 'ok', label: 'OK', primary: true }], 'In Chrome, tap ⋮ then "Add to Home screen" (or "Install app").')) });
      rows.push({ icon: 'trash', label: 'Recently deleted', sub: 'Restore a card deleted in this test version', action: () => restoreDeleted() });
      rows.push({ icon: 'storage', label: 'Your cards from the main app', sub: 'What was copied, Copy again, Restore a backup, Delete this version\'s copy', action: () => showDataPanel() });
      rows.push({ icon: 'info', label: 'This is the test version', sub: 'It copies your cards from the main Spellforge app on this device and never changes them there. Sync is off here.' });
      return rows;
    },
  };

  const dash = window.SpellforgeDash.mount($('#app'), adapter);
  document.body.classList.remove('loading');
  // Coming back from the editor (Back button, or the page restored from memory): fresh data.
  window.addEventListener('pageshow', (e) => e.persisted && dash.refresh());
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && dash.refresh());
  navigator.serviceWorker?.addEventListener('controllerchange', () => !off.busy && off.index && refreshCached().then(notify, () => {}));
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  // Copy what the live app has on this device (a rerun only picks up what changed there since).
  setTimeout(() => runMigration().catch((err) => console.warn('[spellforge] copy from the main app', err)), 300);
})();

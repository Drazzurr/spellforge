/*
 * Spellforge migration, browser hook-up for the test version (and later the promoted app).
 *
 *   await SpellforgeMigrate.start({ targetName, converter, onProgress })
 *     Asks the browser to keep storage, copies everything from the old app's storage on this
 *     site into `targetName` (old storage is only read), verifies it, and returns the report.
 *     Runs at most once at a time per page; safe to call on every launch (a rerun only picks
 *     up what changed in the old app since).
 *
 *   SpellforgeMigrate.panel(el, opts)
 *     Fills `el` with the Settings rows: what was moved, Back up everything, Restore a backup.
 *
 * Needs codec.js, guard.js, legacy-web.js, migrate.js and backup.js loaded first. Nothing here writes
 * to the old app's databases or localStorage keys.
 */
(function (root) {
  'use strict';
  const NS = root.SpellforgeMigrate;
  if (!NS || !NS.guard || !NS.migrate || !NS.backup) throw new Error('load codec.js, guard.js, legacy-web.js, migrate.js and backup.js before autorun.js');
  const DEFAULT_TARGET = 'spellforge-next';
  let running = null;

  const FULL_RUN_EVERY = 24 * 3600e3;
  /** After the disk was too full, wait this long before trying again (not every launch). */
  const HOLD_AFTER_FULL = 24 * 3600e3;
  /** The test version's own localStorage key for that wait (its own prefix, never an old-app key). */
  const HOLD_KEY = 'sfn:migrate-hold';
  const MB = 1024 * 1024;

  /**
   * Is there room to copy without squeezing the old app? On the same site both apps share one
   * storage allowance, and when it runs out the old app's own saves fail. So the copy only starts
   * when, after it, usage would still be under 80% of the allowance with at least as much again
   * (and at least 250 MB) left over. A first copy needs about as much as the site uses now (the
   * old app's data); a later one only what changed, counted here as a tenth.
   */
  async function roomCheck(firstCopy) {
    const s = root.navigator && root.navigator.storage;
    if (!s || typeof s.estimate !== 'function') return { ok: true, unknown: true };
    let est;
    try {
      est = await s.estimate();
    } catch {
      return { ok: true, unknown: true };
    }
    const usage = est.usage || 0;
    const quota = est.quota || 0;
    if (!quota) return { ok: true, unknown: true };
    const needed = firstCopy ? usage : Math.max(50 * MB, usage / 10);
    const spare = Math.max(250 * MB, needed);
    return { ok: usage + needed + spare <= quota * 0.8, usage, quota, needed, spare };
  }

  const readHold = () => {
    try {
      const h = JSON.parse(root.localStorage.getItem(HOLD_KEY) || 'null');
      return h && h.until > Date.now() ? h : null;
    } catch {
      return null;
    }
  };
  const writeHold = (h) => {
    try {
      if (h) root.localStorage.setItem(HOLD_KEY, JSON.stringify(h));
      else root.localStorage.removeItem(HOLD_KEY);
    } catch {}
  };

  /**
   * options.force: read everything even if nothing seems to have changed.
   * Skips the full read (status 'skipped') when the old storage's fingerprint matches the last
   * successful run's and that run was less than a day ago and used the same converter.
   */
  async function start({ targetName = DEFAULT_TARGET, converter = root.SpellforgeEngine && root.SpellforgeEngine.converter, onProgress, force = false } = {}) {
    if (running) return running;
    NS.migrate.checkTargetName(targetName);
    running = (async () => {
      const kept = await NS.backup.keepStorage().catch(() => false);
      let source = null;
      let target = null;
      try {
        const hold = readHold();
        if (hold && !force) {
          const report = { status: 'waiting', reason: hold.reason, until: hold.until, storageKept: kept };
          dispatch('spellforge:migrated', report);
          return report;
        }
        target = await NS.migrate.idbTarget({}, targetName);
        // A first copy: no run has finished into this storage yet (opening it above made it empty at most).
        const firstCopy = !(await target.get('meta', 'run'));
        const room = await roomCheck(firstCopy);
        if (!room.ok) {
          writeHold({ until: Date.now() + HOLD_AFTER_FULL, reason: 'not-enough-space' });
          const report = { status: 'no-space', usage: room.usage, quota: room.quota, needed: room.needed, storageKept: kept };
          dispatch('spellforge:migrated', report);
          return report;
        }
        const sig = await NS.legacyWeb.signature().catch(() => null);
        const conv = converter ? `${converter.id}@${converter.version}` : 'none';
        const quick = await target.get('meta', 'quick').catch(() => null);
        if (!force && sig && quick && quick.sig === sig && quick.converter === conv && Date.now() - quick.at < FULL_RUN_EVERY) {
          const report = { status: 'skipped', reason: 'nothing changed in the main app since the last copy', lastFullRunAt: quick.at, storageKept: kept };
          dispatch('spellforge:migrated', report);
          return report;
        }
        source = await NS.legacyWeb.open();
        const report = await NS.migrate.run({ source, target, converter, onProgress, label: 'start' });
        // The fingerprint was taken before reading, so a change made during the run is picked up next time.
        if (report.status === 'done' && sig) await target.put('meta', { key: 'quick', sig, converter: conv, at: Date.now() });
        // Disk full: stop retrying on every launch; try again in a day (or from Settings).
        if (report.reason === 'storage-full') writeHold({ until: Date.now() + HOLD_AFTER_FULL, reason: 'storage-full' });
        else writeHold(null);
        report.storageKept = kept;
        dispatch('spellforge:migrated', report);
        return report;
      } catch (err) {
        // The old data is untouched; the app keeps reading it until a run succeeds.
        if (NS.migrate.isQuota(err)) writeHold({ until: Date.now() + HOLD_AFTER_FULL, reason: 'storage-full' });
        const report = { status: 'failed', error: String((err && err.message) || err), reason: NS.migrate.isQuota(err) ? 'storage-full' : undefined, storageKept: kept };
        dispatch('spellforge:migrated', report);
        return report;
      } finally {
        if (source) source.close();
        if (target) target.close();
        running = null;
      }
    })();
    return running;
  }

  function dispatch(type, detail) {
    try {
      root.dispatchEvent(new CustomEvent(type, { detail }));
    } catch {}
  }

  /** The last run's report and what the new storage holds now ({ run, counts }), or null. */
  async function lastRun(targetName = DEFAULT_TARGET) {
    const T = await NS.migrate.idbTarget({}, targetName);
    try {
      // The newest of a launch run and a restore from a backup file.
      const runs = [await T.get('meta', 'run'), await T.get('meta', 'run:backup')].filter(Boolean);
      const run = runs.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))[0] || null;
      if (!run) return null;
      const counts = {};
      for (const s of ['cards', 'history', 'trash', 'quarantine']) counts[s] = (await T.keys(s)).length;
      return { run, counts };
    } finally {
      T.close();
    }
  }

  /**
   * Deletes this version's copy (only the new app's own storage; the old app's data is never
   * touched), to give the space back. The copy is made again on a later launch if there's room.
   */
  async function deleteCopy(targetName = DEFAULT_TARGET) {
    NS.migrate.checkTargetName(targetName);
    await new Promise((resolve, reject) => {
      const r = root.indexedDB.deleteDatabase(targetName);
      r.onsuccess = () => resolve();
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(new Error('Close the other Spellforge test tabs first, then try again.'));
    });
    writeHold({ until: Date.now() + HOLD_AFTER_FULL, reason: 'copy-deleted' });
    dispatch('spellforge:migrated', { status: 'waiting', reason: 'copy-deleted', until: Date.now() + HOLD_AFTER_FULL });
  }

  async function backupNow(targetName = DEFAULT_TARGET) {
    const b = await NS.backup.createBackup({ targetName });
    NS.backup.download(b.blob, b.filename);
    return b.summary;
  }

  async function restoreFile(file, { targetName = DEFAULT_TARGET, converter } = {}) {
    // A File is read a line at a time; anything else with text() is read whole.
    const input = typeof Blob !== 'undefined' && file instanceof Blob ? file : await file.text();
    return NS.backup.restoreBackup(input, { targetName, converter: converter || (root.SpellforgeEngine && root.SpellforgeEngine.converter) });
  }

  const say = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  /** The sentence about items the safety check kept aside (they are saved, but never opened). */
  const heldText = (n) => (n > 0 ? ` ${n === 1 ? '1 item was' : `${n} items were`} kept aside because ${n === 1 ? 'it' : 'they'} didn't pass the safety check (for example code hidden in a card). ${n === 1 ? 'It is' : 'They are'} saved, but never opened.` : '');
  const size = (b) => (b >= 1024 * MB ? `${(b / 1024 / MB).toFixed(1)} GB` : `${Math.round(b / MB)} MB`);
  function describe(last, latest) {
    if (latest && latest.status === 'no-space') return `There isn't enough free space on this device to copy your cards into this version (this site uses ${size(latest.usage)} of ${size(latest.quota)}). Nothing was copied and the main app is unaffected. It will try again tomorrow.`;
    if (latest && latest.status === 'waiting') return latest.reason === 'copy-deleted' ? "This version's copy was deleted. It will be made again tomorrow, or now with Copy again." : 'The device ran out of space while copying, so this version stopped to leave room for the main app. It will try again tomorrow.';
    if (!last) return 'Your cards have not been copied to this version yet.';
    const { run, counts } = last;
    if (run.status === 'done') return `This version has ${counts.cards} cards, ${counts.history} older versions and ${counts.trash} deleted cards from the main app. Everything was checked and matches.${heldText(counts.quarantine || 0)}`;
    if (run.status === 'incomplete') return `This version has ${counts.cards} cards from the main app, but ${run.unreadable ? run.unreadable.length : 'some'} files could not be read. It will try them again next time.`;
    if (run.reason === 'storage-full') return 'The device ran out of space while copying, so this version stopped to leave room for the main app. It will try again tomorrow.';
    return 'Copying your cards did not finish. Nothing was changed in the main app, and this version will try again next time it opens.';
  }

  /** Settings rows. opts: { targetName, converter } */
  function panel(el, opts = {}) {
    const targetName = opts.targetName || DEFAULT_TARGET;
    el.innerHTML = `
      <div class="sf-migrate">
        <p class="sf-migrate-status">Checking…</p>
        <button type="button" data-act="backup">Back up everything</button>
        <label class="sf-migrate-restore"><span>Restore from a backup</span><input type="file" accept=".sfbackup,.zip,application/json,application/x-ndjson,application/zip" hidden></label>
        <button type="button" data-act="copy">Copy again</button>
        <button type="button" data-act="delete">Delete this version's copy</button>
        <p class="sf-migrate-note" aria-live="polite"></p>
      </div>`;
    const status = el.querySelector('.sf-migrate-status');
    const note = el.querySelector('.sf-migrate-note');
    let latest = null;
    const refresh = () => lastRun(targetName).then((r) => (status.textContent = describe(r, latest))).catch(() => (status.textContent = describe(null, latest)));
    refresh();
    root.addEventListener('spellforge:migrated', (e) => {
      latest = e && e.detail && ['no-space', 'waiting'].includes(e.detail.status) ? e.detail : null;
      refresh();
    });
    el.querySelector('[data-act="copy"]').addEventListener('click', async () => {
      note.textContent = 'Copying…';
      const r = await start({ targetName, converter: opts.converter, force: true }).catch((err) => ({ status: 'failed', error: String(err.message || err) }));
      note.textContent = r.status === 'done' ? 'Copied and checked.' : r.status === 'no-space' ? "There isn't enough free space to copy right now." : 'The copy did not finish. Nothing in the main app was changed.';
    });
    el.querySelector('[data-act="delete"]').addEventListener('click', async () => {
      const ok = typeof root.confirm !== 'function' || root.confirm("Delete this test version's copy of your cards? Your cards in the main app are not touched, and anything you made only in this test version is lost unless you back it up first.");
      if (!ok) return;
      note.textContent = 'Deleting…';
      try {
        await deleteCopy(targetName);
        note.textContent = "This version's copy was deleted. The main app's cards are untouched.";
      } catch (err) {
        note.textContent = String(err.message || err);
      }
    });
    el.querySelector('[data-act="backup"]').addEventListener('click', async () => {
      note.textContent = 'Making the backup…';
      try {
        const s = await backupNow(targetName);
        note.textContent = `Backup saved: ${s.cards} cards, ${s.versions} older versions, ${s.deleted} deleted cards, ${s.templates} templates, ${s.frames} frames, ${s.fonts} fonts. Your GitHub sync key is left out on purpose.`;
      } catch (err) {
        note.innerHTML = `The backup could not be made: ${say(err.message || err)}`;
      }
    });
    el.querySelector('input[type=file]').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      note.textContent = 'Restoring…';
      try {
        const res = await restoreFile(file, { targetName, converter: opts.converter });
        const ok = !res.report || res.report.status === 'done';
        const now = await lastRun(targetName).catch(() => null);
        const held = ((res.merged && res.merged.held) || 0) + ((res.report && res.report.stats && res.report.stats.quarantined) || 0);
        note.textContent = ok ? `Restored. This version now has ${now ? now.counts.cards : 'all the'} cards; nothing you already had was replaced.${heldText(held)}` : 'The restore did not finish. Nothing you already had was changed.';
        refresh();
      } catch (err) {
        note.textContent = String(err.message || err);
      }
    });
  }

  NS.start = start;
  NS.lastRun = lastRun;
  NS.backupNow = backupNow;
  NS.restoreFile = restoreFile;
  NS.deleteCopy = deleteCopy;
  NS.roomCheck = roomCheck;
  NS.panel = panel;
  NS.describe = describe;
  NS.heldText = heldText;
  NS.DEFAULT_TARGET = DEFAULT_TARGET;
})(typeof window !== 'undefined' ? window : globalThis);

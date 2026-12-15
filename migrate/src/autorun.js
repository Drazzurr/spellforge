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
 * Needs codec.js, legacy-web.js, migrate.js and backup.js loaded first. Nothing here writes
 * to the old app's databases or localStorage keys.
 */
(function (root) {
  'use strict';
  const NS = root.SpellforgeMigrate;
  if (!NS || !NS.migrate || !NS.backup) throw new Error('load codec.js, legacy-web.js, migrate.js and backup.js before autorun.js');
  const DEFAULT_TARGET = 'spellforge-next';
  let running = null;

  const FULL_RUN_EVERY = 24 * 3600e3;

  /**
   * options.force: read everything even if nothing seems to have changed.
   * Skips the full read (status 'skipped') when the old storage's fingerprint matches the last
   * successful run's and that run was less than a day ago and used the same converter.
   */
  async function start({ targetName = DEFAULT_TARGET, converter = root.SpellforgeEngine && root.SpellforgeEngine.converter, onProgress, force = false } = {}) {
    if (running) return running;
    running = (async () => {
      const kept = await NS.backup.keepStorage().catch(() => false);
      let source = null;
      let target = null;
      try {
        target = await NS.migrate.idbTarget({}, targetName);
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
        report.storageKept = kept;
        dispatch('spellforge:migrated', report);
        return report;
      } catch (err) {
        // The old data is untouched; the app keeps reading it until a run succeeds.
        const report = { status: 'failed', error: String((err && err.message) || err), storageKept: kept };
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
      for (const s of ['cards', 'history', 'trash']) counts[s] = (await T.keys(s)).length;
      return { run, counts };
    } finally {
      T.close();
    }
  }

  async function backupNow(targetName = DEFAULT_TARGET) {
    const b = await NS.backup.createBackup({ targetName });
    NS.backup.download(b.blob, b.filename);
    return b.summary;
  }

  async function restoreFile(file, { targetName = DEFAULT_TARGET, converter } = {}) {
    const text = await file.text();
    return NS.backup.restoreBackup(text, { targetName, converter: converter || (root.SpellforgeEngine && root.SpellforgeEngine.converter) });
  }

  const say = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  function describe(last) {
    if (!last) return 'Your cards have not been copied to this version yet.';
    const { run, counts } = last;
    if (run.status === 'done') return `This version has ${counts.cards} cards, ${counts.history} older versions and ${counts.trash} deleted cards from the main app. Everything was checked and matches.`;
    return 'Copying your cards did not finish. Nothing was changed in the main app, and this version will try again next time it opens.';
  }

  /** Settings rows. opts: { targetName, converter } */
  function panel(el, opts = {}) {
    const targetName = opts.targetName || DEFAULT_TARGET;
    el.innerHTML = `
      <div class="sf-migrate">
        <p class="sf-migrate-status">Checking…</p>
        <button type="button" data-act="backup">Back up everything</button>
        <label class="sf-migrate-restore"><span>Restore from a backup</span><input type="file" accept=".sfbackup,application/json" hidden></label>
        <p class="sf-migrate-note" aria-live="polite"></p>
      </div>`;
    const status = el.querySelector('.sf-migrate-status');
    const note = el.querySelector('.sf-migrate-note');
    const refresh = () => lastRun(targetName).then((r) => (status.textContent = describe(r))).catch(() => (status.textContent = describe(null)));
    refresh();
    root.addEventListener('spellforge:migrated', refresh);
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
        note.textContent = ok ? `Restored. This version now has ${now ? now.counts.cards : 'all the'} cards; nothing you already had was replaced.` : 'The restore did not finish. Nothing you already had was changed.';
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
  NS.panel = panel;
  NS.describe = describe;
  NS.DEFAULT_TARGET = DEFAULT_TARGET;
})(typeof window !== 'undefined' ? window : globalThis);

/*
 * Spellforge: Settings > Backup. "Export backup" saves everything in one zip file; "Import
 * backup" brings a backup zip back in. Works in the phone web app and the Windows app, and
 * the new Spellforge reads the same files.
 *
 * What a backup holds: every saved card (art included), earlier versions, recently deleted
 * cards, the editor's unsaved card, templates, My frames styles, My fonts, decks,
 * collections, favorites and settings. The GitHub key from Settings > Sync is left out.
 *
 * The zip holds "Spellforge backup <date>.sfbackup" (the backup file format the new
 * Spellforge uses, one record per line, see sfm-backup.js) and a README. Either the zip or
 * the .sfbackup file inside it can be imported.
 *
 * Export only reads. Import only adds: nothing already on the device is changed or removed.
 *   - A card that is already here (same content) is skipped.
 *   - A card whose name is taken by a different card is added as "Name (2)".
 *   - Earlier versions and deleted cards are added, without duplicates, as long as the card
 *     has room in the app's own limit (20 versions per card on the phone, 50 on the PC), so
 *     the app's clean-up never removes versions that were already here because of an import.
 *   - Templates and frame styles with the same id but different content are added as copies
 *     "(from backup)"; fonts get any styles they were missing.
 *   - Decks and collections that are missing are added; a deck that differs is added as a copy.
 *     Favorites are added. A setting is only filled in when it isn't set here.
 * Importing the same backup twice adds nothing the second time.
 */
(() => {
  if (window.SpellforgeBackupZip) return;
  const M = () => window.SpellforgeMigrate;
  const studio = () => window.SpellforgeStudio;
  const core = () => window.SpellforgeCore;
  const host = () => window.spellforgeHost || {};

  /** Versions per card each app keeps (web: tidyStorage in app.js; PC: Library.set). */
  const KEEP_VERSIONS = { web: 20, desktop: 50 };
  /** Settings that belong to this device only, or are rebuilt by the app: never imported. */
  const SKIP_SETTINGS = new Set(['sf-exports', 'sf-card-meta', 'sf-sync', 'sf-sync-state', 'sf-sync-api', 'sf-cc-missing', 'sf-tidy-at', 'sf-install-dismissed', 'sf-desktop-config', 'sf-pending-writes', 'sf-decks', 'sf-sets', 'sf-favorites', 'sf-favorite-frames', 'cardKeys']);
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const idbReq = (r) => new Promise((resolve, reject) => ((r.onsuccess = () => resolve(r.result)), (r.onerror = () => reject(r.error))));
  const tick = () => new Promise((r) => setTimeout(r, 0));

  // ------------------------------------------------------------------ the page's real localStorage
  /**
   * On the PC, window.localStorage in the editor page is Spellforge's wrapper (card keys are
   * answered from the library folder). The real one is read from a hidden blank frame on the
   * same site, as the migration's own backup does.
   */
  function realLocalStorage(platform) {
    if (platform === 'web') return { ls: window.localStorage, done() {} };
    let frame = null;
    try {
      frame = document.createElement('iframe');
      frame.hidden = true;
      document.body.append(frame);
      const ls = frame.contentWindow && frame.contentWindow.localStorage;
      if (ls) return { ls, done: () => frame.remove() };
    } catch {}
    try {
      frame?.remove();
    } catch {}
    return { ls: window.localStorage, done() {}, wrapped: true };
  }

  // ------------------------------------------------------------------ export
  /** The PC library (Documents\Spellforge\Library and the auto-save) as backup rows, read by the app's main process. */
  async function desktopLegacy(onProgress) {
    const H = host();
    const page = realLocalStorage('desktop');
    let pageLegacy;
    try {
      pageLegacy = await M().backup.liveLegacy({ localStorage: page.ls });
    } finally {
      page.done();
    }
    if (page.wrapped) pageLegacy.ls.errors = [...(pageLegacy.ls.errors || []), { where: 'localStorage', message: 'The real localStorage could not be reached; settings were read through the editor wrapper.' }];
    const lib = await H.backupLibraryOpen();
    const enc = M().codec.encode;
    // Files that couldn't be read when their batch was (after the backup's first line was written).
    const lateProblems = [];
    const fromMain = (store) =>
      (async function* () {
        for (let i = 0; ; ) {
          // { rows, next, problems }: the main process reads each batch's files when asked.
          const got = await H.backupLibraryRows(lib.id, store, i, 40);
          const rows = Array.isArray(got) ? got : (got && got.rows) || [];
          if (got && got.problems) lateProblems.push(...got.problems);
          const next = got && !Array.isArray(got) && got.next > i ? got.next : i + rows.length;
          if (next === i) return;
          i = next;
          for (const r of rows) yield { key: r.key, value: r.value, k: await enc(r.key), v: await enc(r.value) };
          onProgress?.();
        }
      })();
    // The editor page's own 'spellforge' database isn't used on the PC; if it holds anything it is kept too.
    const pageLib = pageLegacy.dbs.find((d) => d.name === 'spellforge');
    const stores = ['cards', 'history', 'trash', 'state'].map((s) => {
      const pageStore = pageLib && pageLib.stores.find((x) => x.name === s);
      const libRows = fromMain(s);
      return {
        name: s,
        keyPath: lib.stores[s]?.keyPath ?? null,
        autoIncrement: !!lib.stores[s]?.autoIncrement,
        rows: (async function* () {
          yield* libRows;
          if (!pageStore) return;
          for await (const r of pageStore.rows) {
            if (s === 'cards' || s === 'state') yield r;
            else {
              const key = `desktop-browser:${s}/${typeof r.key === 'object' ? JSON.stringify(r.key) : r.key}`;
              yield { ...r, key, k: key };
            }
          }
        })(),
      };
    });
    const ls = pageLegacy.ls;
    ls.values = { ...(lib.localStorage || {}), ...ls.values };
    if (lib.problems && lib.problems.length) ls.problems = lib.problems;
    if (lib.unreadable && lib.unreadable.length) ls.unreadable = lib.unreadable;
    if (lib.transientCards && lib.transientCards.length) ls.transientCards = lib.transientCards;
    return {
      ls,
      lateProblems,
      dbs: [{ name: 'spellforge', version: 1, stores }, ...pageLegacy.dbs.filter((d) => d.name !== 'spellforge')],
      close() {
        pageLegacy.close();
        H.backupLibraryClose(lib.id).catch?.(() => {});
      },
    };
  }

  const README = (createdAt, platform) =>
    [
      'Spellforge backup',
      '=================',
      '',
      `Made ${createdAt} by the Spellforge ${platform === 'web' ? 'web app' : 'Windows app'}.`,
      '',
      'It holds every saved card (with its art), earlier versions, recently deleted cards,',
      'templates, My frames styles, My fonts, decks, collections, favorites and settings.',
      'Your GitHub key from Settings > Sync is not in it.',
      '',
      'To bring it back: open Spellforge (the web app or the Windows app, old or new version),',
      'go to Settings > Backup > Import backup and pick this zip file (or the .sfbackup file inside it).',
      'Importing only adds: nothing already in Spellforge is changed or removed, and',
      'importing the same backup twice adds nothing the second time.',
      '',
      'Keep this file private: it has your cards and art in it.',
      '',
    ].join('\r\n');

  /** Where the zip goes: { sink, name, done() -> { where, path, blob? } } or null if cancelled. */
  async function pickDestination(platform, filename) {
    const Z = M().zip;
    if (platform !== 'web' && host().backupSaveBegin) {
      const t = await host().backupSaveBegin(filename);
      if (!t) return null;
      let pending = [];
      let size = 0;
      const flush = async () => {
        if (!pending.length) return;
        const out = new Uint8Array(size);
        let p = 0;
        for (const c of pending) out.set(c, p), (p += c.length);
        pending = [];
        size = 0;
        await host().backupSaveChunk(t.id, out);
      };
      return {
        name: t.path.split(/[\\/]/).pop(),
        sink: {
          async write(c) {
            pending.push(c);
            size += c.length;
            if (size >= 4 * 1024 * 1024) await flush();
          },
          close: flush,
        },
        abort: () => host().backupSaveAbort(t.id),
        // The main process renames the finished file into place and reads it back to check it.
        done: async () => {
          const r = await host().backupSaveEnd(t.id);
          return { where: 'file', path: r.path, check: 'main', summary: r.summary };
        },
      };
    }
    if (typeof window.showSaveFilePicker === 'function') {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: filename, types: [{ description: 'Spellforge backup', accept: { 'application/zip': ['.zip'] } }] });
        const writable = await handle.createWritable();
        return { name: handle.name, sink: Z.writableSink(writable), abort: () => writable.abort().catch(() => {}), done: async () => ({ where: 'phone', path: handle.name, blob: await handle.getFile() }) };
      } catch (err) {
        if (err && err.name === 'AbortError') return null;
        // Not allowed here (e.g. too long after the tap): download it instead.
      }
    }
    const sink = Z.blobSink();
    return {
      name: filename,
      sink,
      abort() {},
      done: async () => {
        const blob = sink.blob();
        return { where: platform === 'web' ? 'phone' : 'download', path: filename, blob, download: true };
      },
    };
  }

  /** Reads a finished backup zip back: every line there, the last one the end line, check numbers right. */
  async function verify(blob) {
    const b = await M().backup.openBackup(blob);
    let lines = 0;
    let end = null;
    for await (const line of b.source.lines()) {
      lines++;
      if (line.startsWith('{"t":"end"')) end = JSON.parse(line);
    }
    if (!end || end.lines !== lines) throw new Error('The saved file did not read back correctly. Try again, and keep the old backup until a new one works.');
    return end.summary;
  }

  function progressBox(ctx, title) {
    const text = ctx.h('p', { class: 'sf-d-ask-detail', text: 'Starting…' });
    const box = ctx.h('div', { class: 'sf-d-ask' }, ctx.h('p', { class: 'sf-d-ask-text', text: title }), text, ctx.h('p', { class: 'sf-d-ask-detail', text: 'Keep Spellforge open until this finishes.' }));
    const o = ctx.overlay(box, { label: title, kind: 'dialog' });
    let last = 0;
    return {
      set(t, force = false) {
        const now = Date.now();
        if (!force && now - last < 150) return;
        last = now;
        text.textContent = t;
      },
      close: () => o.close(),
    };
  }

  const describe = (s) => {
    const parts = [plural(s.cards || 0, 'card')];
    if (s.versions) parts.push(plural(s.versions, 'earlier version'));
    if (s.deleted) parts.push(`${s.deleted} recently deleted`);
    if (s.templates) parts.push(plural(s.templates, 'template'));
    if (s.frames) parts.push(plural(s.frames, 'frame style'));
    if (s.fonts) parts.push(plural(s.fonts, 'font'));
    return parts.join(', ');
  };

  async function exportBackup(ctx) {
    const platform = ctx.A.platform === 'web' ? 'web' : 'desktop';
    const createdAt = new Date().toISOString();
    const filename = `Spellforge backup ${today()}.zip`;
    const dest = await pickDestination(platform, filename);
    if (!dest) return null;
    const ui = progressBox(ctx, 'Making your backup');
    let rows = 0;
    try {
      // The card in the editor is saved to the library first, so it is in the backup as it is now.
      await Promise.resolve(ctx.A.autoSave?.()).catch(() => {});
      await M().backup.keepStorage?.().catch?.(() => {});
      const legacy = platform === 'web' ? await M().backup.liveLegacy() : await desktopLegacy();
      const app = platform === 'web' ? 'spellforge-web' : 'spellforge-desktop-electron';
      const lines = (async function* () {
        for await (const line of M().backup.backupLines({ legacy, app, createdAt })) {
          if (line.startsWith('{"t":"r"')) {
            rows++;
            ui.set(`Saving… ${rows} items so far`);
          }
          yield line;
        }
      })();
      const w = M().zip.createWriter(dest.sink);
      const inside = `Spellforge backup ${today()}.sfbackup`;
      try {
        await w.add(inside, lines);
        await w.add('README.txt', README(createdAt, platform));
        await w.finish();
      } catch (err) {
        await Promise.resolve(dest.abort()).catch(() => {});
        throw err;
      }
      ui.set('Checking the saved file…', true);
      const res = await dest.done();
      const summary = res.check === 'main' ? res.summary : await verify(res.blob);
      if (res.download) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(res.blob);
        a.download = filename;
        document.body.append(a);
        a.click();
        a.remove();
        // Give the browser time to start the download before the file's address is let go.
        setTimeout(() => URL.revokeObjectURL(a.href), 60000)?.unref?.();
      }
      studio()?.logExport?.({ name: dest.name, format: 'Backup (.zip)', count: summary?.cards || 0, bytes: res.blob ? res.blob.size : undefined, where: res.where, path: res.path });
      ui.close();
      const late = legacy.lateProblems && legacy.lateProblems.length ? ` ${plural(legacy.lateProblems.length, 'file')} could not be read and ${legacy.lateProblems.length === 1 ? 'is' : 'are'} not in it: ${legacy.lateProblems.slice(0, 3).join(' ')}` : '';
      const where = res.download ? 'It is in your Downloads.' : res.where === 'file' ? `Saved as ${res.path}.` : `Saved as ${dest.name}.`;
      await ctx.ask('Backup saved', [{ id: 'ok', label: 'OK', primary: true }], `${summary ? describe(summary) : 'Everything'}, plus collections, decks and settings. ${where} Keep it somewhere safe, like a USB stick or cloud drive. To bring it back: Settings > Backup > Import backup.${late}`);
      return summary;
    } catch (err) {
      ui.close();
      ctx.toast(`Couldn't make the backup: ${err.message || err}`, true);
      return null;
    }
  }

  // ------------------------------------------------------------------ import: this device's storage
  /** Where cards, versions and deleted cards go on this device. */
  function webTarget() {
    let dbp = null;
    const db = () =>
      (dbp ||= new Promise((resolve, reject) => {
        const r = indexedDB.open('spellforge', 1);
        r.onupgradeneeded = () => {
          const d = r.result;
          for (const s of ['cards', 'history', 'trash', 'state']) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, s === 'history' || s === 'trash' ? { autoIncrement: true } : { keyPath: 'key' });
        };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      }));
    const run = async (stores, mode, fn) => {
      const d = await db();
      return new Promise((resolve, reject) => {
        const t = d.transaction(stores, mode);
        const out = fn(t);
        t.oncomplete = () => resolve(out && 'result' in out ? out.result : out);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      });
    };
    /** Visits every record of a store a batch at a time: fn(value). */
    async function each(store, fn) {
      let after = null;
      for (;;) {
        const batch = await run([store], 'readonly', (t) => t.objectStore(store).getAll(after == null ? undefined : IDBKeyRange.lowerBound(after, true), 25));
        const keys = await run([store], 'readonly', (t) => t.objectStore(store).getAllKeys(after == null ? undefined : IDBKeyRange.lowerBound(after, true), 25));
        if (!keys.length) return;
        for (const v of batch) await fn(v);
        if (keys.length < 25) return;
        after = keys[keys.length - 1];
      }
    }
    return {
      platform: 'web',
      keep: KEEP_VERSIONS.web,
      async cards(fn) {
        await each('cards', (c) => fn(c.key, c.json));
      },
      async versions(fn) {
        await each('history', (h) => h && fn(h.key, h.json));
      },
      async deleted(fn) {
        await each('trash', (t) => t && fn(t.key, t.json));
      },
      addCard: (key, json, rec = {}) => run(['cards'], 'readwrite', (t) => t.objectStore('cards').add({ key, json, savedAt: rec.savedAt || Date.now(), createdAt: rec.createdAt || rec.savedAt || Date.now() })),
      async addVersion(key, json, savedAt) {
        await run(['history'], 'readwrite', (t) => t.objectStore('history').add({ key, json, savedAt: savedAt || 0 }));
        return true;
      },
      // The phone empties deleted cards after 30 days, counted from the import so they get the full 30 days.
      async addDeleted(key, json, deletedAt) {
        await run(['trash'], 'readwrite', (t) => t.objectStore('trash').add({ key, json, deletedAt: Date.now(), originalDeletedAt: deletedAt || null }));
        return true;
      },
      hasThumb: async (key) => !!(await run(['state'], 'readonly', (t) => t.objectStore('state').get(`thumb:${key}`))),
      setThumb: (key, dataUrl) => run(['state'], 'readwrite', (t) => t.objectStore('state').put({ key: `thumb:${key}`, dataUrl })),
      finish() {},
    };
  }

  function desktopTarget() {
    const H = host();
    return {
      platform: 'desktop',
      keep: KEEP_VERSIONS.desktop,
      async cards(fn) {
        for (const key of H.libraryKeys() || []) {
          const json = H.libraryGet(key);
          if (json != null) await fn(key, json);
          await tick();
        }
      },
      // Versions and deleted cards on the PC are files; the main process compares contents itself.
      versions: async () => {},
      deleted: async () => {},
      versionCount: (key) => H.backupVersionCount(key),
      async addCard(key, json) {
        if (H.libraryHas(key)) throw new Error(`"${key}" is already taken`);
        H.librarySet(key, json);
      },
      addVersion: async (key, json, savedAt) => (await H.backupAddVersion(key, json, savedAt || 0)) === 'added',
      addDeleted: async (key, json, deletedAt) => (await H.backupAddDeleted(key, json, deletedAt || 0)) === 'added',
      hasThumb: async () => false, // only new cards get pictures, and they have none yet
      setThumb: (key, dataUrl) => H.librarySetThumb?.(key, dataUrl),
      finish() {
        // The editor's storage wrapper re-reads the library's list of cards.
        try {
          window.localStorage.getItem('cardKeys');
        } catch {}
        window.loadAvailableCards?.();
      },
    };
  }

  // ------------------------------------------------------------------ import: reading the backup
  /** A card's content for comparing copies: its text without the library name saved inside it. */
  function cardPrint(json) {
    const fp = M().codec.fingerprint;
    try {
      const c = JSON.parse(json);
      if (c && typeof c === 'object') {
        delete c.sfKey;
        return fp(JSON.stringify(c));
      }
    } catch {}
    return fp(String(json));
  }
  const looksLikeCard = (s) => M().codec.looksLikeCard(s);
  const withKey = (json, key) => {
    try {
      const c = JSON.parse(json);
      if (c && typeof c === 'object' && !Array.isArray(c)) return JSON.stringify({ ...c, sfKey: key });
    } catch {}
    return json;
  };
  /** The old app's card text of a new-app record (the new app writes legacyJson when its copy was edited). */
  const legacyText = (rec) => (rec && typeof rec.legacyJson === 'string' ? rec.legacyJson : rec && typeof rec.raw === 'string' ? rec.raw : null);

  /**
   * Every record of a backup, one at a time: fn({ kind, ... }). Kinds: card, version, deleted,
   * thumb, autosave, frame, font, template, setting. `skipVersions` leaves versions out (pass 1).
   */
  async function readRecords(b, fn, { versionsOnly = false } = {}) {
    const { decode } = M().codec;
    let line = 0;
    let ended = false;
    let summary = null;
    for await (const text of b.source.lines()) {
      line++;
      if (text.startsWith('{"t":"end"')) {
        ended = true;
        summary = JSON.parse(text).summary;
        continue;
      }
      const isR = text.startsWith('{"t":"r"');
      const isN = text.startsWith('{"t":"n"');
      if (!isR && !isN) continue;
      if (versionsOnly && !/^\{"t":"[rn]","(db":"spellforge","s":"(history|state)"|s":"history")/.test(text)) continue;
      const o = JSON.parse(text);
      if (isN) {
        const v = decode(o.v);
        if (!v) continue;
        const raw = legacyText(v);
        if (o.s === 'cards' && raw) await fn({ kind: 'card', key: v.key, json: raw, savedAt: v.savedAt, createdAt: v.createdAt, line });
        else if (o.s === 'history' && raw) await fn({ kind: 'version', key: v.key, json: raw, savedAt: v.savedAt || 0, line });
        else if (o.s === 'trash' && raw) await fn({ kind: 'deleted', key: v.key, json: raw, deletedAt: v.deletedAt || 0, line });
        else if (o.s === 'frames' && v.rawRecord) await fn({ kind: 'frame', rec: v.rawRecord, enc: o.v.rawRecord });
        else if (o.s === 'fonts' && v.rawRecord) await fn({ kind: 'font', rec: v.rawRecord });
        else if (o.s === 'templates' && v.rawRecord) await fn({ kind: 'template', rec: v.rawRecord, enc: o.v.rawRecord });
        else if (o.s === 'settings' && typeof v.value === 'string') await fn({ kind: 'setting', key: v.key, value: v.value });
        else if (o.s === 'state' && v.rawRecord && typeof v.key === 'string' && v.key.startsWith('thumb:')) await fn({ kind: 'thumb', key: v.key.slice(6), dataUrl: v.rawRecord.dataUrl });
        continue;
      }
      if (o.ref) continue; // its text is in the new-app part, which was read already
      const v = decode(o.v);
      const k = decode(o.k);
      if (o.db === 'spellforge') {
        if (o.s === 'cards' && v && typeof v.json === 'string') await fn({ kind: 'card', key: v.key ?? k, json: v.json, savedAt: v.savedAt, createdAt: v.createdAt, line });
        else if (o.s === 'history' && v && typeof v.json === 'string') await fn({ kind: 'version', key: v.key, json: v.json, savedAt: v.savedAt || 0, line });
        else if (o.s === 'trash' && v && typeof v.json === 'string') await fn({ kind: 'deleted', key: v.key, json: v.json, deletedAt: v.deletedAt || 0, line });
        else if (o.s === 'state' && typeof k === 'string') {
          // After the speed update, versions are 'hist:' rows in this store.
          if (k.startsWith('hist:') && v && typeof v.json === 'string') await fn({ kind: 'version', key: v.key ?? k.slice(5).split('\u0000')[0], json: v.json, savedAt: v.savedAt || 0, line });
          else if (k.startsWith('thumb:') && v && typeof v.dataUrl === 'string') await fn({ kind: 'thumb', key: k.slice(6), dataUrl: v.dataUrl });
          else if (k === 'autosave' && v && typeof v.json === 'string') await fn({ kind: 'autosave', name: v.name || '', json: v.json, savedAt: v.savedAt || 0 });
        }
      } else if (o.db === 'spellforge-frames' && o.s === 'styles' && v && v.id != null) await fn({ kind: 'frame', rec: v, enc: o.v });
      else if (o.db === 'spellforge-fonts' && o.s === 'fonts' && v && v.id != null) await fn({ kind: 'font', rec: v });
      else if (o.db === 'spellforge-studio' && o.s === 'templates' && v && v.id != null) await fn({ kind: 'template', rec: v, enc: o.v });
    }
    if (!ended) throw new Error('This backup file is cut short (it may not have finished downloading or copying). Nothing was imported from its unfinished part; make the backup again to be sure.');
    return summary;
  }

  // ------------------------------------------------------------------ import: frames, fonts, templates
  function openStore(dbName, store) {
    let dbp = null;
    const db = () =>
      (dbp ||= new Promise((resolve, reject) => {
        const r = indexedDB.open(dbName, 1);
        r.onupgradeneeded = () => {
          if (!r.result.objectStoreNames.contains(store)) r.result.createObjectStore(store, { keyPath: 'id' });
        };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      }));
    const st = async (mode) => (await db()).transaction(store, mode).objectStore(store);
    return {
      get: async (id) => idbReq((await st('readonly')).get(id)),
      add: async (rec) => idbReq((await st('readwrite')).add(rec)),
      put: async (rec) => idbReq((await st('readwrite')).put(rec)),
      async close() {
        if (dbp) (await dbp).close();
      },
    };
  }
  const newId = (prefix) => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const sameEncoded = async (a, encB) => JSON.stringify(await M().codec.encode(a)) === JSON.stringify(encB);

  // ------------------------------------------------------------------ import
  /**
   * The reasons a record read from a backup may not be used (empty when it may). Uses the same
   * safety check as the move to the new app (sfm-guard.js); a check that throws counts as a no.
   */
  async function problems(r) {
    const G = M().guard;
    try {
      switch (r.kind) {
        case 'card':
          return await G.checkRecord('cards', { key: r.key, raw: r.json });
        case 'version':
          return await G.checkRecord('history', { key: r.key, raw: r.json });
        case 'deleted':
          return await G.checkRecord('trash', { key: r.key, raw: r.json });
        case 'autosave':
          return G.checkCardText(r.json, 'unsaved card');
        case 'setting':
          return G.checkSetting(r.key, r.value);
        case 'frame':
          return await G.checkRecord('frames', { id: r.rec && r.rec.id, rawRecord: r.rec });
        case 'font':
          return await G.checkRecord('fonts', { id: r.rec && r.rec.id, rawRecord: r.rec });
        case 'template':
          return await G.checkRecord('templates', { id: r.rec && r.rec.id, rawRecord: r.rec });
        case 'thumb':
          return typeof r.key === 'string' ? await G.checkRecord('state', { key: `thumb:${r.key}`, rawRecord: { dataUrl: r.dataUrl } }) : [{ code: 'bad-shape' }];
        default:
          return [{ code: 'unknown' }];
      }
    } catch {
      return [{ code: 'check-failed' }];
    }
  }

  async function importBackup(ctx, file) {
    const platform = ctx.A.platform === 'web' ? 'web' : 'desktop';
    let b;
    try {
      b = await M().backup.openBackup(file);
      if (b.version === 1) b = await upgradeV1(b);
    } catch (err) {
      await ctx.ask("Couldn't open that file", [{ id: 'ok', label: 'OK', primary: true }], err.message || String(err));
      return null;
    }
    // Every card, picture, font, setting and leftover save in the file is checked before it is
    // written. What fails is left out (it stays in the backup file) and counted in the report.
    const G = M().guard;
    if (!G) {
      await ctx.ask("Couldn't import that backup", [{ id: 'ok', label: 'OK', primary: true }], 'This copy of Spellforge is missing its safety check for backups, so nothing was imported.');
      return null;
    }
    const made = b.createdAt ? new Date(b.createdAt).toLocaleString() : 'an unknown date';
    const from = /web/.test(b.app || '') ? 'the web app' : /desktop|electron/.test(b.app || '') ? 'the Windows app' : 'Spellforge';
    const go = await ctx.ask('Import this backup?', [{ id: '', label: 'Cancel' }, { id: 'go', label: 'Import', primary: true }], `Made ${made} in ${from}. Importing only adds: cards and other things already here stay as they are. A card whose name is taken here comes in as "Name (2)".`);
    if (go !== 'go') return null;

    const ui = progressBox(ctx, 'Importing your backup');
    const T = platform === 'web' ? webTarget() : desktopTarget();
    const S = studio();
    const counts = { held: 0, cards: 0, renamed: 0, sameCards: 0, versions: 0, versionsSkipped: 0, deleted: 0, templates: 0, frames: 0, fonts: 0, decks: 0, sets: 0, favorites: 0, settings: 0 };
    const frames = openStore('spellforge-frames', 'styles');
    const fonts = openStore('spellforge-fonts', 'fonts');
    const changed = new Set();
    try {
      await M().backup.keepStorage?.().catch?.(() => {});
      // What is here now: card names and contents (one pass, a card at a time).
      ui.set('Looking at the cards on this device…', true);
      const keys = new Set();
      const byPrint = new Map(); // card content -> its name here
      await T.cards((key, json) => {
        keys.add(key);
        byPrint.set(cardPrint(json), key);
      });
      const renames = new Map(); // name in the backup -> name here
      const added = new Set(); // names of cards this import added
      const has = (k) => keys.has(k);

      async function takeCard(key, json, rec = {}) {
        if (typeof key !== 'string' || !key || typeof json !== 'string' || !looksLikeCard(json)) return null;
        if (!rec.checked && (await problems({ kind: 'card', key, json })).length) {
          counts.held++;
          return null;
        }
        const p = cardPrint(json);
        const here = byPrint.get(p);
        if (here != null) {
          if (!renames.has(key)) renames.set(key, here);
          counts.sameCards++;
          return here;
        }
        let name = key;
        if (has(name) || /^__spellforge/.test(name)) {
          name = core().freeName(key, has);
          counts.renamed++;
        }
        const text = name === key ? json : withKey(json, name);
        await T.addCard(name, text, rec);
        keys.add(name);
        added.add(name);
        byPrint.set(p, name);
        if (!renames.has(key)) renames.set(key, name);
        counts.cards++;
        return name;
      }

      // Pass 1: everything but earlier versions. Versions are chosen once every card is known.
      const versionCands = new Map(); // name here -> [{ savedAt, print, line }]
      const extras = []; // the unsaved card and leftover saves, taken after the library's own cards
      const thumbs = [];
      const settings = [];
      const deletedCands = [];
      let n = 0;
      await readRecords(b, async (r) => {
        if (++n % 20 === 0) {
          ui.set(`Reading… ${plural(counts.cards, 'card')} added so far`);
          await tick();
        }
        if ((await problems(r)).length) {
          counts.held++;
          return;
        }
        if (r.kind === 'card') await takeCard(r.key, r.json, { ...r, checked: true });
        else if (r.kind === 'version') {
          // Filed under the card's name in the backup; mapped to the name here after pass 1.
          const list = versionCands.get(r.key) || [];
          list.push({ savedAt: r.savedAt, print: cardPrint(r.json), line: r.line });
          versionCands.set(r.key, list);
        } else if (r.kind === 'deleted') deletedCands.push({ key: r.key, json: r.json, deletedAt: r.deletedAt, print: cardPrint(r.json) });
        else if (r.kind === 'thumb') thumbs.push(r);
        else if (r.kind === 'autosave') extras.push({ key: `${String(r.name || '').replace(/\{[^}]*\}/g, '').trim() || 'Unsaved card'} (unsaved, from backup)`, json: r.json, savedAt: r.savedAt, autosave: true });
        else if (r.kind === 'setting') settings.push([r.key, r.value]);
        else if (r.kind === 'frame') {
          const have = await frames.get(r.rec.id);
          if (!have) {
            await frames.add(r.rec);
            counts.frames++;
            changed.add('frames');
          } else if (!(await sameEncoded(have, r.enc))) {
            const copy = { ...r.rec, id: newId('s'), name: `${r.rec.name || 'Frame style'} (from backup)` };
            if (!(await alreadyCopied(frames, r.rec, have))) {
              await frames.add(copy);
              counts.frames++;
              changed.add('frames');
            }
          }
        } else if (r.kind === 'font') {
          const have = await fonts.get(r.rec.id);
          if (!have) {
            await fonts.add(r.rec);
            counts.fonts++;
            changed.add('fonts');
          } else if (Array.isArray(have.faces) && Array.isArray(r.rec.faces)) {
            const missing = r.rec.faces.filter((f) => f && !have.faces.some((x) => x.weight === f.weight && !!x.italic === !!f.italic));
            if (missing.length) {
              await fonts.put({ ...have, faces: [...have.faces, ...missing].sort((a, c) => a.italic - c.italic || a.weight - c.weight) });
              counts.fonts++;
              changed.add('fonts');
            }
          }
        } else if (r.kind === 'template' && S) {
          const have = await S.getTemplate(r.rec.id);
          if (!have) {
            await S.putTemplateRecord(r.rec);
            counts.templates++;
          } else if (!(await sameEncoded(have, r.enc))) {
            const list = (await S.listTemplates()) || [];
            const copyName = `${r.rec.name || 'Template'} (from backup)`;
            const twins = await Promise.all(list.filter((t) => t.name === copyName).map((t) => S.getTemplate(t.id)));
            const body = JSON.stringify(await M().codec.encode(r.rec.card ?? null));
            let dup = false;
            for (const t of twins) if (t && JSON.stringify(await M().codec.encode(t.card ?? null)) === body) dup = true;
            if (!dup) {
              await S.putTemplateRecord({ ...r.rec, id: newId('t'), name: copyName });
              counts.templates++;
            }
          }
        }
      });

      // Settings, decks and collections (localStorage values of the old app; 'settings' of the new one).
      const values = {};
      for (const [k, v] of Object.entries((b.ls && b.ls.values) || {})) {
        // Unfinished saves are whole cards: each is checked on its own below, so one bad one
        // doesn't keep the others out.
        if (k !== 'sf-pending-writes' && G.checkSetting(k, v).length) counts.held++;
        else values[k] = v;
      }
      for (const [k, v] of settings) if (!(k in values)) values[k] = v;
      // Leftover saves: card writes the editor hadn't finished, and Card Conjurer saves outside the library.
      try {
        const ops = JSON.parse(values['sf-pending-writes'] || 'null');
        if (Array.isArray(ops)) for (const o of ops) if (o && o.t === 'set' && typeof o.json === 'string') extras.push({ key: o.key, json: o.json, savedAt: o.at });
      } catch {}
      for (const [k, json] of Object.entries((b.ls && b.ls.looseCards) || {})) extras.push({ key: k, json });
      for (const x of extras) {
        if ((await problems({ kind: 'autosave', key: x.key, json: x.json })).length) {
          counts.held++;
          continue;
        }
        if (x.autosave) {
          const t = (() => {
            try {
              return JSON.parse(x.json).text || {};
            } catch {
              return {};
            }
          })();
          if (!['title', 'rules', 'flavor'].some((k) => String(t[k]?.text || '').trim())) continue; // a blank card
        }
        await takeCard(x.key, x.json, { savedAt: x.savedAt });
      }

      // Pass 2: earlier versions, newest first per card, as many as the card has room for.
      ui.set('Adding earlier versions…', true);
      const localPrints = new Map(); // name here -> Set of version contents here (phone)
      const localCount = new Map();
      await T.versions((key, json) => {
        const s = localPrints.get(key) || new Set();
        s.add(cardPrint(json));
        localPrints.set(key, s);
        localCount.set(key, (localCount.get(key) || 0) + 1);
      });
      const chosen = new Map(); // line -> { name here, name in the backup }
      for (const [bkey, list] of versionCands) {
        // A version whose card isn't in the backup (e.g. the card was renamed later) stays under its own name, as it was.
        const name = renames.get(bkey) ?? bkey;
        const seen = new Set(localPrints.get(name) || []);
        for (const [p, k] of byPrint) if (k === name) seen.add(p); // the card itself is not an earlier version of itself
        let room = T.keep - (T.versionCount ? await T.versionCount(name) : localCount.get(name) || 0);
        list.sort((a, c) => (c.savedAt || 0) - (a.savedAt || 0));
        for (const v of list) {
          if (seen.has(v.print)) continue;
          seen.add(v.print);
          if (room <= 0) {
            counts.versionsSkipped++;
            continue;
          }
          room--;
          chosen.set(v.line, { name, bkey });
        }
      }
      if (chosen.size) {
        let left = chosen.size;
        await readRecords(
          b,
          async (r) => {
            if (r.kind !== 'version' || !chosen.has(r.line)) return;
            const c = chosen.get(r.line);
            if (await T.addVersion(c.name, c.name === c.bkey ? r.json : withKey(r.json, c.name), r.savedAt)) counts.versions++;
            if (--left % 10 === 0) {
              ui.set(`Adding earlier versions… ${left} to go`);
              await tick();
            }
          },
          { versionsOnly: true },
        );
      }

      // Recently deleted cards: added unless the same card is here already (as a card or a deleted card).
      ui.set('Adding recently deleted cards…', true);
      const deletedHere = new Set();
      await T.deleted((key, json) => deletedHere.add(cardPrint(json)));
      for (const d of deletedCands) {
        if (byPrint.has(d.print) || deletedHere.has(d.print)) continue;
        deletedHere.add(d.print);
        if (await T.addDeleted(d.key, d.json, d.deletedAt)) counts.deleted++;
      }

      // Pictures for the cards this import added.
      for (const t of thumbs) {
        const name = renames.get(t.key);
        if (!name || !added.has(name) || typeof t.dataUrl !== 'string') continue;
        if (!(await T.hasThumb(name))) await Promise.resolve(T.setThumb(name, t.dataUrl)).catch(() => {});
      }

      // Collections (sets), decks, favorites, other settings.
      const parse = (k, fb) => {
        try {
          const v = JSON.parse(values[k]);
          return v == null ? fb : v;
        } catch {
          return fb;
        }
      };
      const mapKey = (k) => renames.get(k) ?? (keys.has(k) ? k : null);
      if (S) {
        const known = new Set(S.sets().map((s) => s.id));
        for (const s of parse('sf-sets', [])) {
          if (!s || !s.id || known.has(s.id)) continue;
          S.putSet(s);
          known.add(s.id);
          counts.sets++;
        }
        const favs = S.favorites();
        for (const k of parse('sf-favorites', [])) {
          const m = mapKey(k);
          if (m && !favs.has(m)) {
            S.setFavorite(m, true);
            favs.add(m);
            counts.favorites++;
          }
        }
        const ffavs = S.frameFavorites();
        for (const id of parse('sf-favorite-frames', []))
          if (id != null && !ffavs.has(id)) {
            S.setFrameFavorite(id, true);
            ffavs.add(id);
          }
      }
      const decksHere = (() => {
        try {
          const d = JSON.parse(window.localStorage.getItem('sf-decks') || '[]');
          return Array.isArray(d) ? d : [];
        } catch {
          return [];
        }
      })();
      const deckBody = (d) => JSON.stringify((d.cards || []).map((c) => [c.key, c.count]));
      let decksChanged = false;
      for (const d of parse('sf-decks', [])) {
        if (!d || !d.id) continue;
        const mapped = { ...d, cards: (Array.isArray(d.cards) ? d.cards : []).map((c) => ({ ...c, key: mapKey(c.key) ?? c.key })) };
        const same = decksHere.find((x) => x.id === d.id);
        if (same && (deckBody(same) === deckBody(mapped) || deckBody(same) === deckBody(d))) continue;
        if (!same) decksHere.push(mapped);
        else {
          const copyName = `${d.name || 'Deck'} (from backup)`;
          if (decksHere.some((x) => x.name === copyName && deckBody(x) === deckBody(mapped))) continue;
          decksHere.push({ ...mapped, id: `${d.id}-${Math.random().toString(36).slice(2, 7)}`, name: copyName });
        }
        decksChanged = true;
        counts.decks++;
      }
      if (decksChanged) {
        window.localStorage.setItem('sf-decks', JSON.stringify(decksHere));
        changed.add('decks');
      }
      for (const [k, v] of Object.entries(values)) {
        if (SKIP_SETTINGS.has(k) || typeof v !== 'string' || k.startsWith('sfn:')) continue;
        if (!M().legacyWeb.LS_KEYS.includes(k) && !k.startsWith('sf-')) continue;
        let here = null;
        try {
          here = window.localStorage.getItem(k);
        } catch {}
        if (here != null) continue;
        try {
          window.localStorage.setItem(k, v);
          counts.settings++;
        } catch {}
      }

      T.finish();
      for (const what of changed) document.dispatchEvent(new CustomEvent('spellforge:studio-changed', { detail: { what } }));
      document.dispatchEvent(new CustomEvent('spellforge:sets-changed'));
      ui.close();
      await ctx.refresh?.();
      await ctx.ask('Backup imported', [{ id: 'ok', label: 'OK', primary: true }], report(counts));
      return counts;
    } catch (err) {
      ui.close();
      T.finish();
      await ctx.refresh?.();
      const done = counts.cards || counts.versions || counts.templates || counts.frames || counts.fonts;
      await ctx.ask("The import didn't finish", [{ id: 'ok', label: 'OK', primary: true }], `${err.message || err}${done ? ` What was added before this stays (${report(counts)}) Importing the same file again only adds what is still missing.` : ''}`);
      return null;
    } finally {
      await frames.close().catch(() => {});
      await fonts.close().catch(() => {});
    }
  }

  /** True when a copy "(from backup)" of this frame style was added by an earlier import. */
  async function alreadyCopied(frames, rec) {
    // Frame styles are few; compare against each copy's content (without id and name).
    const strip = async (x) => {
      const { id, name, ...rest } = x || {};
      return JSON.stringify(await M().codec.encode(rest));
    };
    const want = await strip(rec);
    const all = await new Promise((resolve) => {
      const r = indexedDB.open('spellforge-frames', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('styles', { keyPath: 'id' });
      r.onsuccess = () => {
        const d = r.result;
        const q = d.transaction('styles', 'readonly').objectStore('styles').getAll();
        q.onsuccess = () => (d.close(), resolve(q.result || []));
        q.onerror = () => (d.close(), resolve([]));
      };
      r.onerror = () => resolve([]);
    });
    for (const x of all) if (String(x.name || '').endsWith('(from backup)') && (await strip(x)) === want) return true;
    return false;
  }

  function report(c) {
    const added = [];
    if (c.cards) added.push(`${plural(c.cards, 'card')}${c.renamed ? ` (${c.renamed} with a new name because the name was taken)` : ''}`);
    if (c.versions) added.push(plural(c.versions, 'earlier version'));
    if (c.deleted) added.push(`${c.deleted} recently deleted`);
    if (c.templates) added.push(plural(c.templates, 'template'));
    if (c.frames) added.push(plural(c.frames, 'frame style'));
    if (c.fonts) added.push(plural(c.fonts, 'font'));
    if (c.sets) added.push(plural(c.sets, 'collection'));
    if (c.decks) added.push(plural(c.decks, 'deck'));
    if (c.favorites) added.push(plural(c.favorites, 'favorite'));
    if (c.settings) added.push(plural(c.settings, 'setting'));
    let s = added.length ? `Added ${added.join(', ')}.` : 'Everything in this backup was already here, so nothing was added.';
    if (c.sameCards) s += ` ${plural(c.sameCards, 'card')} ${c.sameCards === 1 ? 'was' : 'were'} already here.`;
    if (c.held) s += ` ${plural(c.held, 'item')} in the backup ${c.held === 1 ? 'was' : 'were'} left out because ${c.held === 1 ? 'it' : 'they'} didn't pass the safety check (the backup file still has ${c.held === 1 ? 'it' : 'them'}).`;
    if (c.versionsSkipped) s += ` ${plural(c.versionsSkipped, 'older version')} ${c.versionsSkipped === 1 ? 'was' : 'were'} left out because ${c.versionsSkipped === 1 ? 'its card has' : 'their cards have'} as many earlier versions as Spellforge keeps.`;
    return `${s} Nothing that was already here was changed or removed.`;
  }

  /** A version 1 file (one JSON document) read as version 2 lines, so one importer handles both. */
  async function upgradeV1(b) {
    const doc = b.doc;
    const snap = doc.legacy || { idb: {}, localStorage: {}, looseCards: {} };
    const lines = [JSON.stringify({ format: 'spellforge-backup', version: 2, layout: 'lines', createdAt: doc.createdAt, app: doc.app })];
    const ls = { t: 'ls', values: snap.localStorage || {}, looseCards: snap.looseCards || {} };
    lines.push(JSON.stringify(ls));
    for (const [s, rows] of Object.entries((doc.next && doc.next.stores) || {})) for (const v of rows) lines.push(JSON.stringify({ t: 'n', s, v }));
    for (const [db, entry] of Object.entries(snap.idb || {})) for (const [s, st] of Object.entries(entry.stores || {})) for (const r of st.rows || []) lines.push(JSON.stringify({ t: 'r', db, s, k: r.key, v: r.value }));
    lines.push(JSON.stringify({ t: 'end', summary: doc.summary || null, lines: lines.length + 1 }));
    return { version: 2, createdAt: doc.createdAt, app: doc.app, ls, source: { async *lines() { yield* lines; } } };
  }

  /** Opens the file picker, then imports the chosen file. */
  function pickAndImport(ctx) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.zip,.sfbackup,application/zip';
      input.style.display = 'none';
      input.onchange = async () => {
        const f = input.files && input.files[0];
        input.remove();
        resolve(f ? await importBackup(ctx, f) : null);
      };
      input.addEventListener('cancel', () => (input.remove(), resolve(null)));
      document.body.append(input);
      input.click();
    });
  }

  window.SpellforgeBackupZip = { exportBackup, importBackup, pickAndImport, verify, report, KEEP_VERSIONS };
})();

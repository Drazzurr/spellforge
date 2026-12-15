'use strict';
/*
 * Tests for the review's findings on PR #45 (B1, B2, S1-S6, S12). Each test uses the live
 * app's own storage code to make the changes between runs, like a person using both apps.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { fresh, dumpAll, sleep } = require('./helpers/env');
const { seedLibrary, openEditor, cardFrom, presets } = require('./helpers/seed');

const TARGET = 'spellforge-next';

async function migrateOnce(M, opts = {}) {
  const source = await M.legacyWeb.open();
  const target = await M.migrate.idbTarget({}, TARGET);
  try {
    return await M.migrate.run({ source, target, ...opts });
  } finally {
    source.close();
    target.close();
  }
}
async function withTarget(M, fn) {
  const T = await M.migrate.idbTarget({}, TARGET);
  try {
    return await fn(T);
  } finally {
    T.close();
  }
}
const cardJson = (title, extra) => JSON.stringify(cardFrom(presets[0], title, { sfKey: title, ...extra }));

// ---------------------------------------------------------------- S12
test('S12: the migration refuses to write into any of the old app\'s databases', async () => {
  const M = fresh();
  for (const name of ['spellforge', 'spellforge-frames', 'spellforge-fonts', 'spellforge-studio', 'anything-else']) {
    await assert.rejects(M.migrate.idbTarget({}, name), /not a storage the migration may write to/);
  }
  for (const name of M.migrate.ALLOWED_TARGETS) assert.equal(M.migrate.checkTargetName(name), name);
  await assert.rejects(M.backup.restoreBackup('{}', { targetName: 'spellforge' }), /./);
});

// ---------------------------------------------------------------- S1
test('S1: a card deleted in the new app stays deleted on later runs', async () => {
  const M = fresh();
  const { names } = await seedLibrary();
  await migrateOnce(M);
  await withTarget(M, (T) => T.del('cards', names[2]));
  const r = await migrateOnce(M, { now: Date.now() + 1000 });
  assert.equal(r.status, 'done');
  assert.ok(r.stats.keptDeleted >= 1);
  await withTarget(M, async (T) => assert.equal(await T.get('cards', names[2]), undefined, 'not brought back'));
});

test('S1: deleted in the new app, then changed in the old app: the change is kept in the trash, not brought back', async () => {
  const M = fresh();
  const { names } = await seedLibrary();
  await migrateOnce(M);
  await withTarget(M, (T) => T.del('cards', names[2]));
  const host = await openEditor();
  host.librarySet(names[2], cardJson(names[2], { infoNote: 'changed later in the old app' }));
  await host.flush();
  await migrateOnce(M, { now: Date.now() + 1000 });
  await withTarget(M, async (T) => {
    assert.equal(await T.get('cards', names[2]), undefined);
    const trash = await T.all('trash');
    assert.ok(trash.some((t) => t.key === names[2] && t.raw.includes('changed later in the old app')), 'the newer text is kept');
  });
});

// ---------------------------------------------------------------- S2
test('S2: restoring a backup never replaces or deletes anything already there', async () => {
  let M = fresh();
  const { names } = await seedLibrary();
  await migrateOnce(M);
  const { blob } = await M.backup.createBackup({ targetName: TARGET });
  const text = await blob.text();

  // Another browser: same names, different work, a card made only there, a template edited there.
  M = fresh();
  const host = await openEditor();
  host.librarySet(names[0], cardJson(names[0], { infoNote: 'other device' }));
  host.librarySet('Only Here', cardJson('Only Here'));
  await host.flush();
  await migrateOnce(M);
  await withTarget(M, async (T) => {
    const c = await T.get('cards', 'Only Here');
    await T.put('cards', { ...c, raw: cardJson('Only Here', { infoNote: 'edited in the new app' }), editedAt: Date.now() + 5000 });
  });
  const before = await withTarget(M, async (T) => ({ a: (await T.get('cards', names[0])).raw, b: (await T.get('cards', 'Only Here')).raw }));

  const res = await M.backup.restoreBackup(text, { targetName: TARGET });
  assert.equal(res.report.status, 'done', JSON.stringify(res.report.verify && res.report.verify.missing));
  await withTarget(M, async (T) => {
    assert.equal((await T.get('cards', names[0])).raw, before.a, 'current card kept');
    assert.equal((await T.get('cards', 'Only Here')).raw, before.b, 'a card the backup does not have is kept');
    const hist = await T.all('history');
    assert.ok(hist.some((h) => h.key === names[0] && !h.raw.includes('other device')), "the backup's copy is a version");
    for (const n of names) assert.ok(await T.get('cards', n), `${n} restored`);
  });
});

test('S2: a card deleted in the new app comes back from a backup (the restore was asked for)', async () => {
  let M = fresh();
  const { names } = await seedLibrary();
  const { blob } = await M.backup.createBackup();
  const text = await blob.text();
  await migrateOnce(M);
  await withTarget(M, (T) => T.del('cards', names[1]));
  await M.backup.restoreBackup(text, { targetName: TARGET });
  await withTarget(M, async (T) => assert.ok(await T.get('cards', names[1])));
});

// ---------------------------------------------------------------- S3
test('S3: running again does not add duplicate versions, also after the speed update changes the layout', async () => {
  const M = fresh();
  const { names } = await seedLibrary({ layout: 'before-speed' });
  await migrateOnce(M);
  const count = () => withTarget(M, async (T) => (await T.keys('history')).length);
  const first = await count();
  await migrateOnce(M, { now: Date.now() + 1000 });
  assert.equal(await count(), first, 'second run adds nothing');
  // After the speed update, new versions go to 'hist:' rows while the older ones stay in 'history';
  // the same texts must not count twice.
  const host = await openEditor('speed');
  await sleep(3);
  host.librarySet(names[0], cardJson(names[0], { infoNote: 'after the speed update' }));
  await host.flush();
  const histRows = await new Promise((res) => {
    const r = indexedDB.open('spellforge');
    r.onsuccess = () => {
      const q = r.result.transaction('state').objectStore('state').getAllKeys();
      q.onsuccess = () => (r.result.close(), res(q.result.filter((k) => String(k).startsWith('hist:'))));
    };
  });
  assert.ok(histRows.length > 0, 'the speed layout moved versions into hist: rows (the case under test)');
  await migrateOnce(M, { now: Date.now() + 2000 });
  const after = await withTarget(M, (T) => T.all('history'));
  const texts = new Set(after.map((h) => `${h.key}\u0000${h.raw}`));
  assert.equal(texts.size, after.length, 'every version text is stored once');
  assert.equal(after.length, first + 1, 'exactly the one new version was added');
  await migrateOnce(M, { now: Date.now() + 3000 });
  assert.equal(await count(), first + 1, 'and a further run adds nothing');
});

// ---------------------------------------------------------------- S4
test('S4: a template edited in the new app keeps the edit; the old app\'s change is kept beside it', async () => {
  const M = fresh();
  await seedLibrary();
  await migrateOnce(M);
  const id = await withTarget(M, async (T) => {
    const [t] = await T.all('templates');
    await T.put('templates', { ...t, name: 'Renamed in new app', editedAt: Date.now() + 5000 });
    return t.id;
  });
  globalThis.SpellforgeStudio.saveTemplate && (await (async () => {
    const all = await new Promise((res) => {
      const r = indexedDB.open('spellforge-studio');
      r.onsuccess = () => {
        const q = r.result.transaction('templates').objectStore('templates').getAll();
        q.onsuccess = () => (r.result.close(), res(q.result));
      };
    });
    const t = all.find((x) => String(x.id) === id);
    await new Promise((res) => {
      const r = indexedDB.open('spellforge-studio');
      r.onsuccess = () => {
        const tx = r.result.transaction('templates', 'readwrite');
        tx.objectStore('templates').put({ ...t, name: 'Changed in old app' });
        tx.oncomplete = () => (r.result.close(), res());
      };
    });
  })());
  await migrateOnce(M, { now: Date.now() + 1000 });
  await withTarget(M, async (T) => {
    assert.equal((await T.get('templates', id)).name, 'Renamed in new app');
    const sup = await T.all('superseded');
    assert.ok(sup.some((s) => s.store === 'templates' && s.itemId === id && s.record.rawRecord.name === 'Changed in old app'));
  });
  // And a third run does not file it again.
  const before = await withTarget(M, async (T) => (await T.keys('superseded')).length);
  await migrateOnce(M, { now: Date.now() + 2000 });
  assert.equal(await withTarget(M, async (T) => (await T.keys('superseded')).length), before);
});

// ---------------------------------------------------------------- S5
test('S5: a card edited and then deleted in the old app between runs follows into the trash; its text is kept', async () => {
  const M = fresh();
  const { names } = await seedLibrary();
  await migrateOnce(M);
  const host = await openEditor();
  await sleep(3);
  host.librarySet(names[3], cardJson(names[3], { infoNote: 'last edit' }));
  await host.flush();
  await sleep(3);
  host.libraryRemove(names[3]);
  await host.flush();
  const r = await migrateOnce(M, { now: Date.now() + 1000 });
  assert.ok(r.stats.followedDeletes >= 1);
  await withTarget(M, async (T) => {
    assert.equal(await T.get('cards', names[3]), undefined);
    assert.ok((await T.all('trash')).some((t) => t.key === names[3] && t.raw.includes('last edit')));
    assert.ok((await T.all('history')).some((h) => h.key === names[3]), 'the copy that was current is kept as a version');
  });
  // Put back in the new app: a later run leaves it.
  await withTarget(M, async (T) => T.put('cards', { key: names[3], raw: cardJson(names[3], { infoNote: 'restored' }), editedAt: Date.now() + 9000, migratedAt: 0, source: {} }));
  await migrateOnce(M, { now: Date.now() + 2000 });
  await withTarget(M, async (T) => assert.ok(await T.get('cards', names[3])));
});

test('S5: a card renamed in the old app is not left under both names', async () => {
  const M = fresh();
  const { names } = await seedLibrary();
  await migrateOnce(M);
  const host = await openEditor();
  const text = await withTarget(M, async (T) => (await T.get('cards', names[4])).raw);
  if (typeof host.libraryRename === 'function') host.libraryRename(names[4], 'Renamed Card');
  else {
    // The old app renames by saving under the new name and removing the old one without a trash copy.
    host.librarySet('Renamed Card', text);
    await host.flush();
    const db = await new Promise((res) => {
      const r = indexedDB.open('spellforge');
      r.onsuccess = () => res(r.result);
    });
    await new Promise((res) => {
      const tx = db.transaction('cards', 'readwrite');
      tx.objectStore('cards').delete(names[4]);
      tx.oncomplete = res;
    });
    db.close();
  }
  if (host.flush) await host.flush();
  const r = await migrateOnce(M, { now: Date.now() + 1000 });
  assert.equal(r.status, 'done');
  await withTarget(M, async (T) => {
    assert.ok(await T.get('cards', 'Renamed Card'));
    assert.equal(await T.get('cards', names[4]), undefined, 'old name gone');
    assert.ok((await T.all('history')).some((h) => h.key === names[4] && h.raw === text), 'its text is kept as a version');
  });
});

// ---------------------------------------------------------------- S6
test("S6: the test version's own settings (sfn:) are never read as old-app settings", async () => {
  const M = fresh();
  await seedLibrary();
  localStorage.setItem(`${M.legacyWeb.NEW_APP_LS_PREFIX}theme`, 'dark');
  localStorage.setItem('sfn:migrate-hold', '{"until":0}');
  await migrateOnce(M);
  await withTarget(M, async (T) => {
    const keys = await T.keys('settings');
    assert.ok(!keys.some((k) => String(k).startsWith('sfn:')));
  });
});

// ---------------------------------------------------------------- B1
test('B1: the copy stops at the first "storage full" error and leaves the old app alone', async () => {
  const M = fresh();
  await seedLibrary();
  const before = await dumpAll();
  const real = await M.migrate.idbTarget({}, TARGET);
  let writes = 0;
  const full = () => Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
  const target = {
    ...real,
    put: async (s, r) => (s === 'meta' ? real.put(s, r) : ++writes > 3 ? Promise.reject(full()) : real.put(s, r)),
    putMany: async (w) => (++writes > 3 ? Promise.reject(full()) : real.putMany(w)),
  };
  const source = await M.legacyWeb.open();
  const r = await M.migrate.run({ source, target });
  source.close();
  real.close();
  assert.equal(r.status, 'failed');
  assert.equal(r.reason, 'storage-full');
  assert.ok(writes <= 5, `stopped quickly (${writes} writes tried)`);
  assert.equal(await dumpAll(), before, 'old data untouched');
});

test('B1: no copy starts when the device is short of space, and it waits a day before trying again', async () => {
  const M = fresh();
  await seedLibrary();
  const GB = 1024 ** 3;
  const saved = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', { value: { storage: { estimate: async () => ({ usage: 2 * GB, quota: 4 * GB }), persist: async () => true, persisted: async () => true } }, configurable: true, writable: true });
  try {
    const r = await M.start({ targetName: TARGET });
    assert.equal(r.status, 'no-space');
    assert.match(M.describe(null, r), /isn't enough free space/);
    await withTarget(M, async (T) => assert.equal((await T.keys('cards')).length, 0, 'nothing copied'));
    const hold = JSON.parse(localStorage.getItem('sfn:migrate-hold'));
    assert.ok(hold.until > Date.now() + 23 * 3600e3);
    // Plenty of room now, but it still waits until tomorrow (unless asked from Settings).
    globalThis.navigator.storage.estimate = async () => ({ usage: 0.1 * GB, quota: 50 * GB });
    assert.equal((await M.start({ targetName: TARGET })).status, 'waiting');
    assert.equal((await M.start({ targetName: TARGET, force: true })).status, 'done');
    assert.equal(localStorage.getItem('sfn:migrate-hold'), null, 'a finished copy clears the wait');
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: saved, configurable: true, writable: true });
  }
});

test('B1: "Delete this version\'s copy" removes only the test version\'s storage', async () => {
  const M = fresh();
  await seedLibrary();
  await migrateOnce(M);
  const before = await dumpAll();
  await assert.rejects(M.deleteCopy('spellforge'), /not a storage the migration may write to/);
  await M.deleteCopy(TARGET);
  assert.ok(!(await indexedDB.databases()).some((d) => d.name === TARGET));
  const after = JSON.parse(await dumpAll());
  delete after.localStorage['sfn:migrate-hold'];
  const b = JSON.parse(before);
  assert.deepEqual(after, b, 'old app untouched');
});

// ---------------------------------------------------------------- B2
test('B2: big card texts are written once in a backup and come back whole', async () => {
  let M = fresh();
  const { names } = await seedLibrary();
  await migrateOnce(M);
  const { blob } = await M.backup.createBackup({ targetName: TARGET });
  const text = await blob.text();
  const lines = text.trimEnd().split('\n').map((l) => JSON.parse(l));
  const refs = lines.filter((l) => l.t === 'r' && l.ref);
  assert.ok(refs.length > 0, 'old-app rows point at the text in the new-app part');
  assert.ok(refs.every((l) => l.v.json === null));
  const old = await withTarget(M, async (T) => Object.fromEntries((await T.all('cards')).map((c) => [c.key, c.raw])));
  M = fresh();
  const res = await M.backup.restoreBackup(new Blob([text]), { targetName: TARGET });
  assert.equal(res.report.status, 'done', JSON.stringify(res.report.verify && res.report.verify.missing));
  await withTarget(M, async (T) => {
    for (const n of names) assert.equal((await T.get('cards', n)).raw, old[n]);
  });
});

test('B2: a backup file that was cut short is refused before anything of the old part is restored', async () => {
  let M = fresh();
  await seedLibrary();
  const text = await (await M.backup.createBackup()).blob.text();
  const cut = text.slice(0, Math.floor(text.length * 0.6));
  M = fresh();
  await assert.rejects(M.backup.restoreBackup(cut, { targetName: TARGET }), /cut short/);
  await withTarget(M, async (T) => assert.equal((await T.keys('cards')).length, 0));
});

test('B2: a version 1 backup (one JSON document) still restores', async () => {
  let M = fresh();
  await seedLibrary();
  const snap = await M.legacyWeb.snapshot();
  const v1 = JSON.stringify({ format: 'spellforge-backup', version: 1, createdAt: new Date().toISOString(), app: { name: 'old' }, summary: null, legacy: await M.codec.encode(snap), next: null });
  M = fresh();
  const res = await M.backup.restoreBackup(new Blob([v1]), { targetName: TARGET });
  assert.equal(res.report.status, 'done', JSON.stringify(res.report.verify && res.report.verify.missing));
  await withTarget(M, async (T) => assert.ok((await T.keys('cards')).length >= 8));
});

test('B2: the restore reads the file a line at a time', async () => {
  let M = fresh();
  await seedLibrary();
  const text = await (await M.backup.createBackup()).blob.text();
  M = fresh();
  let longest = 0;
  const src = {
    async *lines() {
      for (const l of text.split('\n')) {
        if (!l) continue;
        longest = Math.max(longest, l.length);
        yield l;
      }
    },
  };
  const res = await M.backup.restoreBackup(src, { targetName: TARGET });
  assert.equal(res.report.status, 'done');
  assert.ok(longest < text.length / 2, 'no line holds the whole backup');
});

// ---------------------------------------------------------------- zip backups from the current app
async function zipOf(M, files) {
  const sink = M.zip.blobSink();
  const w = M.zip.createWriter(sink);
  for (const [name, data] of files) await w.add(name, data);
  await w.finish();
  return sink.blob();
}

test('a zip from the current app (Settings > Backup) restores like the .sfbackup inside it', async () => {
  let M = fresh();
  const { names } = await seedLibrary();
  const text = await (await M.backup.createBackup({ app: 'spellforge-web' })).blob.text();
  const zip = await zipOf(M, [['README.txt', 'Spellforge backup'], ['Spellforge backup 2026-12-15.sfbackup', text]]);
  M = fresh();
  const res = await M.backup.restoreBackup(zip, { targetName: TARGET });
  assert.equal(res.report.status, 'done', JSON.stringify(res.report.verify && res.report.verify.missing));
  await withTarget(M, async (T) => {
    for (const n of names) assert.ok(await T.get('cards', n), n);
  });
  // Through the Settings restore too (a File is a Blob).
  M = fresh();
  const r2 = await M.restoreFile(zip, { targetName: TARGET });
  assert.equal(r2.report.status, 'done');
});

test('a zip without a backup in it, or a damaged one, is refused with a clear message', async () => {
  let M = fresh();
  await seedLibrary();
  const text = await (await M.backup.createBackup()).blob.text();
  const empty = await zipOf(M, [['notes.txt', 'nothing here']]);
  M = fresh();
  await assert.rejects(M.backup.restoreBackup(empty, { targetName: TARGET }), /no Spellforge backup/);
  const good = new Uint8Array(await (await zipOf(M, [['b.sfbackup', text]])).arrayBuffer());
  await assert.rejects(M.backup.restoreBackup(new Blob([good.slice(0, good.length - 40)]), { targetName: TARGET }), /damaged|cut short/);
});

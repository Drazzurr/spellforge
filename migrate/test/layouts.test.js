'use strict';
/*
 * The speed update (claude/speed) changes where the web app keeps old versions: from the
 * 'history' store to 'hist:<name>\0<time>' rows in the state store, plus 'meta:<name>'
 * summaries. Its daily tidy moves old versions across. Friends have the old layout; Jacob's
 * devices may have the new one, or a mix if a tidy was cut short. All three must migrate
 * with nothing lost and no version counted twice.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { fresh, dumpDb, sleep } = require('./helpers/env');
const { seedLibrary, openEditor, cardFrom, presets } = require('./helpers/seed');

const TARGET = 'spellforge-next';

async function migrateNow(M) {
  const source = await M.legacyWeb.open();
  const target = await M.migrate.idbTarget({}, TARGET);
  try {
    return { report: await M.migrate.run({ source, target }), target };
  } finally {
    source.close();
  }
}

/** Does exactly what the speed update's tidyStorage does to some old versions. */
function tidyMove(limit) {
  return new Promise((res, rej) => {
    const r = indexedDB.open('spellforge');
    r.onsuccess = () => {
      const db = r.result;
      const t = db.transaction(['history', 'state'], 'readwrite');
      const h = t.objectStore('history');
      const keysReq = h.getAllKeys(null, limit);
      const valsReq = h.getAll(null, limit);
      valsReq.onsuccess = () => {
        for (const v of valsReq.result) t.objectStore('state').put({ key: `hist:${v.key}\u0000${String(v.savedAt || 0).padStart(15, '0')}`, card: v.key, json: v.json, savedAt: v.savedAt });
        for (const k of keysReq.result) h.delete(k);
      };
      t.oncomplete = () => (db.close(), res());
      t.onerror = () => rej(t.error);
    };
  });
}

const versionsOf = (rows, key) => rows.filter((h) => h.key === key).map((h) => h.raw).sort();

test('speed update layout: versions in the state store are migrated as versions, summaries left out', async () => {
  const M = fresh();
  await seedLibrary({ layout: 'speed' });
  const old = await dumpDb('spellforge');
  const histRows = old.stores.state.filter(([k]) => String(k).startsWith('hist:'));
  assert.equal(histRows.length, 2, 'the speed update keeps old versions in the state store');
  assert.ok(old.stores.state.some(([k]) => String(k).startsWith('meta:')));
  const { report, target } = await migrateNow(M);
  assert.equal(report.status, 'done', JSON.stringify(report.verify.missing));
  const hist = await target.all('history');
  assert.deepEqual(versionsOf(hist, 'Shadow Monarch'), histRows.map(([, v]) => v.json).sort());
  const state = await target.all('state');
  assert.ok(!state.some((s) => s.key.startsWith('hist:') || s.key.startsWith('meta:')), 'no copies of versions or summaries in state');
  assert.ok(report.stats.derived > 0);
  target.close();
});

test('migrating before and after the live tidy moves versions gives each version once', async () => {
  const M = fresh();
  // Friends' layout, more versions than one tidy step moves.
  await seedLibrary();
  const host = await openEditor();
  for (let i = 4; i < 12; i++) {
    host.librarySet('Igris, Blood-Red Commander', JSON.stringify(cardFrom(presets[1], 'Igris, Blood-Red Commander', { infoNote: `edit ${i}` })));
    await host.flush();
    await sleep(2); // the speed update names versions by the millisecond
  }
  const before = (await dumpDb('spellforge')).stores.history.length;
  const first = await migrateNow(M);
  assert.equal(first.report.status, 'done');
  first.target.close();
  // The app (after the speed update) starts tidying and is closed half-way.
  await tidyMove(5);
  const mixed = await dumpDb('spellforge');
  assert.equal(mixed.stores.history.length, before - 5);
  assert.equal(mixed.stores.state.filter(([k]) => String(k).startsWith('hist:')).length, 5);
  const second = await migrateNow(M);
  assert.equal(second.report.status, 'done', JSON.stringify(second.report.verify.missing));
  // Finished tidy.
  await tidyMove(100);
  const third = await migrateNow(M);
  assert.equal(third.report.status, 'done', JSON.stringify(third.report.verify.missing));
  const hist = await third.target.all('history');
  assert.equal(hist.length, before, 'every version once, wherever the old app kept it');
  third.target.close();
});

test('a library that starts mixed (tidy cut short) migrates in one go', async () => {
  const M = fresh();
  await seedLibrary();
  const host = await openEditor();
  for (let i = 4; i < 10; i++) {
    host.librarySet('Test Card 2', JSON.stringify(cardFrom(presets[2], 'Test Card 2', { infoNote: `edit ${i}` })));
    await host.flush();
    await sleep(2); // the speed update names versions by the millisecond
  }
  const total = (await dumpDb('spellforge')).stores.history.length;
  await tidyMove(3);
  const { report, target } = await migrateNow(M);
  assert.equal(report.status, 'done', JSON.stringify(report.verify.missing));
  assert.equal((await target.all('history')).length, total);
  target.close();
});

test('the status page counts older versions in either layout', async () => {
  let M = fresh();
  await seedLibrary({ layout: 'speed' });
  let inv = await M.legacyWeb.inventory();
  assert.equal(inv.databases.spellforge.stores.history.count + inv.databases.spellforge.versionsInState, 2);
  M = fresh();
  await seedLibrary();
  inv = await M.legacyWeb.inventory();
  assert.equal(inv.databases.spellforge.stores.history.count + inv.databases.spellforge.versionsInState, 2);
});

test('speed layout: an edit to a card with a full version list still counts as a change', async () => {
  const M = fresh();
  await seedLibrary({ layout: 'speed' });
  const host = await openEditor('speed');
  for (let i = 0; i < 22; i++) {
    host.librarySet('Test Card 2', JSON.stringify(cardFrom(presets[2], 'Test Card 2', { infoNote: `e${i}` })));
    await host.flush();
    await sleep(2);
  }
  assert.equal((await M.start()).status, 'done');
  host.librarySet('Test Card 2', JSON.stringify(cardFrom(presets[2], 'Test Card 2', { infoNote: 'one more' })));
  await host.flush();
  const r = await M.start();
  assert.equal(r.status, 'done');
  assert.equal(r.stats.updated, 1);
});

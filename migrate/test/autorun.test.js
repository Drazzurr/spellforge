'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fresh, dumpAll } = require('./helpers/env');
const { seedLibrary } = require('./helpers/seed');

test('start(): copies everything on first launch, then only what changed; old data untouched', async () => {
  const M = fresh();
  await seedLibrary();
  const before = await dumpAll();
  const [a, b] = await Promise.all([M.start(), M.start()]);
  assert.equal(a, b, 'two calls at once share one run');
  assert.equal(a.status, 'done', JSON.stringify(a.verify && a.verify.missing));
  const again = await M.start({ force: true });
  assert.equal(again.status, 'done');
  assert.equal(again.stats.cards, 0, 'nothing new the second time');
  assert.deepEqual(await dumpAll(), before);
  const last = await M.lastRun();
  assert.equal(last.counts.cards, 8);
  assert.match(M.describe(last), /8 cards, 2 older versions and 1 deleted cards/);
});

test('start(): a broken site storage is reported, not thrown, and the old data is left alone', async () => {
  const M = fresh();
  await seedLibrary();
  const before = await dumpAll();
  M.legacyWeb.open = async () => {
    throw new Error('storage unavailable');
  };
  const report = await M.start();
  assert.equal(report.status, 'failed');
  assert.deepEqual(await dumpAll(), before);
});

test('backup and restore through the Settings helpers', async () => {
  let M = fresh();
  await seedLibrary();
  await M.start();
  const b = await M.backup.createBackup({ targetName: M.DEFAULT_TARGET });
  const text = await b.blob.text();
  M = fresh();
  const res = await M.restoreFile({ text: async () => text });
  assert.equal(res.report.status, 'done');
  const last = await M.lastRun();
  assert.equal(last.counts.cards, 8);
});

test('start(): a launch with nothing changed skips the full read; any save makes it read again', async () => {
  const M = fresh();
  await seedLibrary();
  assert.equal((await M.start()).status, 'done');
  assert.equal((await M.start()).status, 'skipped');
  const { openEditor, cardFrom, presets } = require('./helpers/seed');
  const host = await openEditor();
  host.librarySet('Shadow Monarch', JSON.stringify(cardFrom(presets[0], 'Shadow Monarch', { infoNote: 'later edit' })));
  await host.flush();
  const r = await M.start();
  assert.equal(r.status, 'done');
  assert.equal(r.stats.updated, 1);
  localStorage.setItem('sf-decks', '[]');
  assert.equal((await M.start()).status, 'done', 'a settings change is picked up too');
  assert.equal((await M.start({ force: true })).status, 'done', 'force always reads');
});

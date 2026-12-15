'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fresh, dumpDb, dumpAll } = require('./helpers/env');
const { seedLibrary } = require('./helpers/seed');

const TARGET = 'spellforge-next';

async function makeBackupText(M, targetName = null) {
  const { blob, filename, summary } = await M.backup.createBackup({ targetName, app: { name: 'test' } });
  return { text: await blob.text(), filename, summary };
}

test('a backup holds everything and leaves out the Sync key', async () => {
  const M = fresh();
  await seedLibrary();
  const before = await dumpAll();
  const { text, filename, summary } = await makeBackupText(M);
  assert.equal(await dumpAll(), before, 'making a backup changes nothing');
  assert.match(filename, /^Spellforge backup \d{4}-\d\d-\d\d\.sfbackup$/);
  assert.ok(!text.includes('ghp_SECRETSECRET'), 'GitHub key must not be in the backup');
  assert.ok(!text.includes('not ours'), "other apps' data must not be in the backup");
  const lines = text.trimEnd().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines[0].format, 'spellforge-backup');
  assert.equal(lines[0].version, 2);
  assert.equal(lines.at(-1).t, 'end', 'the last line marks a complete file');
  assert.deepEqual(
    { cards: summary.cards, versions: summary.versions, deleted: summary.deleted, templates: summary.templates, frames: summary.frames, fonts: summary.fonts },
    { cards: 8, versions: 2, deleted: 1, templates: 1, frames: 1, fonts: 1 },
  );
});

test('restoring on a new device brings back every card, byte for byte', async () => {
  let M = fresh();
  await seedLibrary();
  const old = await dumpDb('spellforge');
  const looseCard = localStorage.getItem('Old Loose Card');
  const { text } = await makeBackupText(M);

  M = fresh(); // an empty browser on another computer
  const res = await M.backup.restoreBackup(text, { targetName: TARGET });
  assert.equal(res.report.status, 'done', JSON.stringify(res.report.verify.missing));
  const T = await M.migrate.idbTarget({}, TARGET);
  for (const [, c] of old.stores.cards) assert.equal((await T.get('cards', c.key)).raw, c.json);
  assert.equal((await T.get('cards', 'Old Loose Card')).raw, looseCard);
  assert.equal((await T.all('history')).length, 2);
  assert.equal((await T.all('trash')).length, 1);
  assert.equal((await T.all('frames')).length, 1);
  assert.equal((await T.all('fonts')).length, 1);
  assert.equal((await T.all('templates')).length, 1);
  assert.match((await T.get('settings', 'sf-sync')).value, /tokenRemovedForBackup/);
  // Restoring into an empty browser creates only the new app's database.
  assert.deepEqual((await indexedDB.databases()).map((d) => d.name), [TARGET]);
  T.close();
});

test('restoring twice adds nothing', async () => {
  let M = fresh();
  await seedLibrary();
  const { text } = await makeBackupText(M);
  M = fresh();
  await M.backup.restoreBackup(text, { targetName: TARGET });
  const T = await M.migrate.idbTarget({}, TARGET);
  const count = async () => (await Promise.all(['cards', 'history', 'trash', 'templates', 'frames', 'fonts', 'settings', 'state'].map((s) => T.all(s)))).map((a) => a.length);
  const first = await count();
  await M.backup.restoreBackup(text, { targetName: TARGET });
  assert.deepEqual(await count(), first);
  T.close();
});

test('restoring never overwrites a different card that is already there', async () => {
  let M = fresh();
  const { names } = await seedLibrary();
  await M.migrate.run({ source: await M.legacyWeb.open(), target: await M.migrate.idbTarget({}, TARGET) });
  const { text } = await makeBackupText(M, TARGET);
  M = fresh();
  const T = await M.migrate.idbTarget({}, TARGET);
  await T.put('cards', { key: names[0], raw: '{"mine":"newer work"}', editedAt: Date.now(), migratedAt: 0, source: {} });
  await M.backup.restoreBackup(text, { targetName: TARGET });
  assert.equal((await T.get('cards', names[0])).raw, '{"mine":"newer work"}');
  const hist = await T.all('history');
  assert.ok(hist.some((h) => h.key === names[0] && h.raw.includes('Shadow Monarch')), "the backup's copy is kept as a version");
  T.close();
});

test('a file that is not a backup is refused with a clear message', async () => {
  const M = fresh();
  await assert.rejects(M.backup.restoreBackup('{"hello":1}', { targetName: TARGET }), /not a Spellforge backup/);
  await assert.rejects(M.backup.restoreBackup(JSON.stringify({ format: 'spellforge-backup', version: 99 }), { targetName: TARGET }), /newer Spellforge/);
});

test('binary values survive the backup encoding', async () => {
  const M = fresh();
  const { encode, decode } = M.codec;
  const bytes = new Uint8Array([0, 1, 2, 250, 255]);
  const v = { a: bytes.buffer.slice(0), b: bytes, c: new Date(5), d: new Blob([bytes], { type: 'font/ttf' }), e: 'plain', $sf: 'tricky' };
  const back = decode(JSON.parse(JSON.stringify(await encode(v))));
  assert.deepEqual(new Uint8Array(back.a), bytes);
  assert.deepEqual(back.b, bytes);
  assert.equal(back.c.getTime(), 5);
  assert.deepEqual(new Uint8Array(await back.d.arrayBuffer()), bytes);
  assert.equal(back.d.type, 'font/ttf');
  assert.equal(back.e, 'plain');
  assert.equal(back.$sf, 'tricky');
});

test('a backup made after copying restores with every item once (no duplicate versions)', async () => {
  let M = fresh();
  await seedLibrary();
  const src = await M.legacyWeb.open();
  const A = await M.migrate.idbTarget({}, TARGET);
  await M.migrate.run({ source: src, target: A });
  src.close();
  const counts = {};
  for (const s of Object.keys(M.migrate.TARGET_STORES)) if (s !== 'meta') counts[s] = (await A.keys(s)).length;
  A.close();
  const { text } = await makeBackupText(M, TARGET);
  M = fresh();
  const res = await M.backup.restoreBackup(text, { targetName: TARGET });
  assert.equal(res.report.status, 'done');
  const B = await M.migrate.idbTarget({}, TARGET);
  for (const s of Object.keys(counts)) assert.equal((await B.keys(s)).length, counts[s], `${s} restored once each`);
  B.close();
});

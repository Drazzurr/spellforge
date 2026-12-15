'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fresh, dumpAll, dumpDb, loadLive, sleep } = require('./helpers/env');
const { seedLibrary, openEditor, cardFrom, presets } = require('./helpers/seed');

const TARGET = 'spellforge-next';

async function migrateNow(M, opts = {}) {
  const source = await M.legacyWeb.open();
  const target = await M.migrate.idbTarget({}, TARGET);
  try {
    return { report: await M.migrate.run({ source, target, ...opts }), target, source };
  } finally {
    source.close();
  }
}

test('every item from the live app is in the new storage, text identical', async () => {
  const M = fresh();
  await seedLibrary();
  const { report, target } = await migrateNow(M);
  assert.equal(report.status, 'done', JSON.stringify(report.stats.errors));
  assert.equal(report.verify.ok, true, JSON.stringify(report.verify.missing));
  const old = await dumpDb('spellforge');
  const oldCards = old.stores.cards.map(([, v]) => v);
  const newCards = await target.all('cards');
  // Every old card, plus the card that only Card Conjurer had in localStorage.
  assert.equal(newCards.length, oldCards.length + 1);
  for (const c of oldCards) assert.equal(newCards.find((n) => n.key === c.key).raw, c.json);
  assert.ok(newCards.find((n) => n.key === 'Old Loose Card'));
  // History: every old version, text identical.
  const hist = await target.all('history');
  for (const [pk, v] of old.stores.history) assert.equal(hist.find((h) => h.source.pk === pk && h.source.store === "history").raw, v.json);
  assert.equal(old.stores.history.length, 2);
  // Trash, auto-save, preview, templates, frames, fonts, decks, collections, settings.
  const trash = await target.all('trash');
  assert.equal(trash.length, 1);
  assert.equal(trash[0].key, 'Doomed Card');
  assert.ok(await target.get('state', 'autosave'));
  assert.ok((await target.all('state')).some((s) => s.key.startsWith('thumb:')));
  assert.equal((await target.all('templates')).length, 1);
  assert.equal((await target.all('frames'))[0].rawRecord.name, 'Shadow Showcase');
  assert.equal((await target.all('fonts'))[0].rawRecord.name, 'Cinzel');
  assert.equal((await target.get('settings', 'sf-decks')).value, localStorage.getItem('sf-decks'));
  assert.equal((await target.get('settings', 'sf-sets')).value, localStorage.getItem('sf-sets'));
  assert.equal((await target.get('settings', 'sf-favorites')).value, localStorage.getItem('sf-favorites'));
  assert.equal((await target.get('settings', 'autoFrame')).value, 'M15Regular-1');
  // Another app's key on the same site is not read.
  assert.equal(await target.get('settings', 'ledger-character-1'), undefined);
  target.close();
});

test('the old storage is not changed at all', async () => {
  const M = fresh();
  await seedLibrary();
  const before = await dumpAll();
  const { target } = await migrateNow(M);
  target.close();
  const { target: t2 } = await migrateNow(M); // and again
  t2.close();
  assert.equal(await dumpAll(), before);
});

test('missing old databases are not created by reading them', async () => {
  const M = fresh();
  const { report, target } = await migrateNow(M);
  target.close();
  assert.equal(report.status, 'done');
  const names = (await indexedDB.databases()).map((d) => d.name).sort();
  assert.deepEqual(names, [TARGET]);
});

test('running twice adds nothing and changes nothing', async () => {
  const M = fresh();
  await seedLibrary();
  const a = await migrateNow(M);
  const first = JSON.stringify(await Promise.all(['cards', 'history', 'trash', 'templates', 'frames', 'fonts', 'settings', 'state'].map((s) => a.target.all(s))));
  a.target.close();
  const b = await migrateNow(M);
  const second = JSON.stringify(await Promise.all(['cards', 'history', 'trash', 'templates', 'frames', 'fonts', 'settings', 'state'].map((s) => b.target.all(s))));
  assert.equal(b.report.status, 'done');
  assert.equal(b.report.stats.cards, 0);
  assert.equal(b.report.runs, 2);
  // migratedAt on non-card records is refreshed only when content changes, so compare without it.
  const strip = (s) => s.replace(/"migratedAt":\d+/g, '');
  assert.equal(strip(second), strip(first));
  b.target.close();
});

test('cards changed in the old app after migrating are picked up, earlier copy kept', async () => {
  const M = fresh();
  const { names } = await seedLibrary();
  const a = await migrateNow(M);
  const before = (await a.target.get('cards', names[1])).raw;
  a.target.close();
  const host = await openEditor();
  host.librarySet(names[1], JSON.stringify(cardFrom(presets[1], names[1], { infoNote: 'changed later in the old app' })));
  host.librarySet('Brand New Card', JSON.stringify(cardFrom(presets[2], 'Brand New Card')));
  await host.flush();
  const b = await migrateNow(M);
  assert.equal(b.report.status, 'done', JSON.stringify(b.report.verify.missing));
  assert.match((await b.target.get('cards', names[1])).raw, /changed later in the old app/);
  assert.ok(await b.target.get('cards', 'Brand New Card'));
  const hist = await b.target.all('history');
  assert.ok(hist.some((h) => h.key === names[1] && h.raw === before), 'the earlier copy is kept as a version');
  b.target.close();
});

test('a card edited in the new app is never overwritten by the old app', async () => {
  const M = fresh();
  const { names } = await seedLibrary();
  const a = await migrateNow(M);
  const rec = await a.target.get('cards', names[2]);
  await a.target.put('cards', { ...rec, raw: '{"edited":"in new app"}', editedAt: Date.now() + 5 });
  a.target.close();
  const host = await openEditor();
  host.librarySet(names[2], JSON.stringify(cardFrom(presets[2], names[2], { infoNote: 'old app edit' })));
  await host.flush();
  const b = await migrateNow(M);
  assert.equal((await b.target.get('cards', names[2])).raw, '{"edited":"in new app"}');
  assert.ok((await b.target.all('history')).some((h) => h.key === names[2] && /old app edit/.test(h.raw)));
  assert.equal(b.report.stats.conflicts, 1);
  assert.equal(b.report.verify.ok, true);
  b.target.close();
});

test('a save the old editor had not finished (journal) is the current card', async () => {
  const M = fresh();
  const { names } = await seedLibrary();
  const newer = JSON.stringify(cardFrom(presets[0], names[0], { infoNote: 'saved as the phone closed' }));
  localStorage.setItem('sf-pending-writes', JSON.stringify([{ t: 'set', key: names[0], json: newer, at: Date.now() + 1000 }, { t: 'set', key: 'Only In Journal', json: newer.replace(names[0], 'Only In Journal'), at: Date.now() }]));
  const { report, target } = await migrateNow(M);
  assert.equal(report.status, 'done', JSON.stringify(report.verify.missing));
  assert.equal((await target.get('cards', names[0])).raw, newer);
  assert.ok(await target.get('cards', 'Only In Journal'));
  // The copy that had landed in the database is kept as a version.
  const old = (await dumpDb('spellforge')).stores.cards.find(([k]) => k === names[0])[1].json;
  assert.ok((await target.all('history')).some((h) => h.raw === old));
  target.close();
});

test('a converter turns cards into the new format and keeps the original text', async () => {
  const M = fresh();
  await seedLibrary();
  const converter = { id: 'spellforge-card', version: 1, convertCard: (c) => ({ v: 1, name: c.text.title.text, frames: c.frames.length }) };
  const { report, target } = await migrateNow(M, { converter });
  assert.equal(report.status, 'done');
  const cards = await target.all('cards');
  assert.ok(cards.every((c) => c.status === 'converted' && c.card.v === 1 && typeof c.raw === 'string'));
  const t = (await target.all('templates'))[0];
  assert.equal(t.status, 'converted');
  target.close();
});

test('a converter that fails on a card keeps that card raw and the run still succeeds', async () => {
  const M = fresh();
  const { names } = await seedLibrary();
  const converter = {
    id: 'spellforge-card',
    version: 1,
    convertCard: (c) => {
      if (c.text.title.text === names[1]) throw new Error('unsupported frame');
      return { v: 1 };
    },
  };
  const { report, target } = await migrateNow(M, { converter });
  assert.equal(report.status, 'done');
  const bad = await target.get('cards', names[1]);
  assert.equal(bad.status, 'raw');
  assert.match(bad.error, /unsupported frame/);
  assert.ok(bad.raw.length > 100);
  // A newer converter fixes it later, original text still kept.
  const fixed = await M.migrate.reconvert({ target, converter: { id: 'spellforge-card', version: 2, convertCard: () => ({ v: 2 }) } });
  assert.ok(fixed.converted >= 1);
  assert.equal((await target.get('cards', names[1])).status, 'converted');
  assert.equal((await target.get('cards', names[1])).raw, bad.raw);
  target.close();
});

test('an interrupted run resumes and finishes with nothing missing', async () => {
  const M = fresh();
  await seedLibrary({ cards: 12 });
  const source = await M.legacyWeb.open();
  const target = await M.migrate.idbTarget({}, TARGET);
  // Interrupt the first run partway through the cards.
  let writes = 0;
  const cut = () => {
    if (++writes > 5) throw new Error('tab closed');
  };
  const flaky = {
    ...target,
    put: async (s, r) => (s === 'cards' && cut(), target.put(s, r)),
    putMany: async (w) => (w.some(([s]) => s === 'cards') && cut(), target.putMany(w)),
  };
  const first = await M.migrate.run({ source, target: flaky });
  assert.equal(first.status, 'failed');
  source.close();
  const again = await migrateNow(M);
  assert.equal(again.report.status, 'done', JSON.stringify(again.report.verify.missing));
  assert.equal(again.report.verify.ok, true);
  again.target.close();
  target.close();
});

test('library view falls back to the old storage for anything not migrated', async () => {
  const M = fresh();
  const { names } = await seedLibrary();
  const source = await M.legacyWeb.open();
  const target = await M.migrate.idbTarget({}, TARGET); // nothing migrated yet
  const view = M.migrate.libraryView({ source, target });
  const list = await view.list();
  assert.ok(names.every((n) => list.some((c) => c.key === n && c.from === 'old')));
  assert.ok(list.some((c) => c.key === 'Old Loose Card'));
  assert.equal((await view.get(names[0])).from, 'old');
  source.close();
  target.close();
});

test('studio-store and host code are the live versions (guards the seeding)', async () => {
  fresh();
  loadLive('src/ui/studio-store.js');
  assert.equal(typeof globalThis.SpellforgeStudio.saveTemplate, 'function');
  await sleep(0);
});

test('a card deleted in the old app after copying moves to the new trash too (unless edited in the new app)', async () => {
  const M = fresh();
  await seedLibrary();
  const a = await migrateNow(M);
  assert.equal(a.report.status, 'done');
  // Edit one card in the new app, then delete it and another card in the old app.
  const kept = await a.target.get('cards', 'Test Card 3');
  await a.target.put('cards', { ...kept, raw: '{"edited":"in new app"}', editedAt: Date.now() + 5 });
  a.target.close();
  const host = await openEditor();
  host.libraryRemove('Test Card 2');
  host.libraryRemove('Test Card 3');
  await host.flush();
  const b = await migrateNow(M);
  assert.equal(b.report.status, 'done', JSON.stringify(b.report.verify.missing));
  assert.equal(await b.target.get('cards', 'Test Card 2'), undefined, 'deleted in the old app: not current any more');
  assert.ok((await b.target.all('trash')).some((t) => t.key === 'Test Card 2'), '...but kept in the trash');
  assert.equal((await b.target.get('cards', 'Test Card 3')).raw, '{"edited":"in new app"}', 'edited in the new app: stays');
  assert.equal(b.report.stats.followedDeletes, 1);
  b.target.close();
});

test('a card missing from the old storage is never removed without a matching deleted copy', async () => {
  let M = fresh();
  await seedLibrary();
  const b = await M.backup.createBackup({ targetName: TARGET });
  const text = await b.blob.text();
  // New device: restore, then a launch run with no old app data at all.
  M = fresh();
  await M.backup.restoreBackup(text, { targetName: TARGET });
  const { report, target } = await migrateNow(M);
  assert.equal(report.status, 'done');
  assert.equal((await target.all('cards')).length, 8);
  target.close();
});

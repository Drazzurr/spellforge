'use strict';
/*
 * Import safety: nothing that could run as code or break the new app gets in from the old one.
 * Every hostile item below must be kept aside (quarantine: saved whole, never listed or loaded)
 * with a plain reason, while every ordinary card still comes across byte for byte.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { fresh, dumpAll } = require('./helpers/env');
const { seedLibrary, openEditor, cardFrom, presets, PNG, putRaw } = require('./helpers/seed');

const TARGET = 'spellforge-next';
const FAKE_PNG = 'data:image/png;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64');

async function migrateNow(M) {
  const source = await M.legacyWeb.open();
  const target = await M.migrate.idbTarget({}, TARGET);
  try {
    return { report: await M.migrate.run({ source, target }), target };
  } finally {
    source.close();
  }
}

/** Hostile cards: each would be a real card if not for the one thing named. */
function hostileCards() {
  const base = (name, extra) => JSON.stringify(cardFrom(presets[0], name, { sfKey: name, ...extra }));
  const withText = (name, text) => {
    const c = cardFrom(presets[0], name, { sfKey: name });
    c.text = { ...(c.text || {}), rules: { ...((c.text && c.text.rules) || {}), text } };
    return JSON.stringify(c);
  };
  return {
    'Script Title': withText('Script Title', 'Flying <script>fetch("//x")</script>'),
    'Image Handler': withText('Image Handler', '<img src=x onerror=alert(1)>'),
    'Script Address': base('Script Address', { artSource: 'javascript:alert(1)' }),
    'Hidden Address': base('Hidden Address', { artSource: 'java&#x09;script&#58;alert(1)' }),
    'Web Page Art': base('Web Page Art', { artSource: 'data:text/html;base64,' + Buffer.from('<h1>x</h1>').toString('base64') }),
    'Svg Script': base('Svg Script', { artSource: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') }),
    'Fake Picture': base('Fake Picture', { artSource: FAKE_PNG }),
    'Huge Card': base('Huge Card', { width: 1e9 }),
    'Proto Card': base('Proto Card').replace('{', '{"__proto__":{"polluted":true},'),
  };
}

test('ordinary cards and presets pass the safety check', () => {
  const M = fresh();
  for (const p of presets) assert.deepEqual(M.guard.checkCardText(JSON.stringify(cardFrom(p, 'Fine Card'))), [], p.name || 'preset');
  const dfc = cardFrom(presets[1], 'Front');
  dfc.sfDFC = { other: cardFrom(presets[2], 'Back') };
  assert.deepEqual(M.guard.checkCardText(JSON.stringify(dfc)), []);
  // Card text that mentions code as words is fine; only markup that could run is not.
  const c = cardFrom(presets[0], 'Wordy');
  c.text = { rules: { text: 'Whenever a {T} script-like spell is cast, x < 3 and y > 2.' } };
  assert.deepEqual(M.guard.checkCardText(JSON.stringify(c)), []);
});

test('every kind of hostile card is refused, with a plain reason', () => {
  const M = fresh();
  for (const [name, text] of Object.entries(hostileCards())) {
    const reasons = M.guard.checkCardText(text);
    assert.ok(reasons.length, `${name} should fail`);
    assert.ok(M.guard.describe(reasons).length > 10, `${name} has a plain reason`);
  }
  assert.ok(M.guard.checkCardText('not json at all').length);
  assert.ok(M.guard.checkCardText('[1,2,3]').length);
  let deep = '1';
  for (let i = 0; i < 100; i++) deep = `{"a":${deep}}`;
  assert.ok(M.guard.checkCardText(JSON.stringify({ ...cardFrom(presets[0], 'Deep'), x: JSON.parse(deep) })).length);
});

test('pictures and fonts are checked by what the file really is', () => {
  const M = fresh();
  const head = (d) => Buffer.from(d.split(',')[1], 'base64');
  assert.equal(M.guard.pictureKind(head(PNG)), 'png');
  assert.equal(M.guard.pictureKind(Buffer.from('<html>')), null);
  assert.equal(M.guard.fontKind(Buffer.from([0, 1, 0, 0])), 'ttf');
  assert.equal(M.guard.fontKind(Buffer.from('OTTO')), 'otf');
  assert.equal(M.guard.fontKind(Buffer.from('<svg')), null);
});

test('settings: known ones are checked, ones that hold code are refused', () => {
  const M = fresh();
  const G = M.guard;
  assert.deepEqual(G.checkSetting('sf-decks', JSON.stringify([{ id: 'd1', name: 'Shadow Army', cards: [] }])), []);
  assert.deepEqual(G.checkSetting('autoFrame', 'M15Regular-1'), []);
  assert.ok(G.checkSetting('sf-decks', JSON.stringify([{ id: 'd1', name: '<img src=x onerror=alert(1)>' }])).length);
  assert.ok(G.checkSetting('sf-decks', '{not json').length);
  assert.ok(G.checkSetting('lockSetSymbolURL', 'javascript:alert(1)').length);
  assert.deepEqual(G.checkSetting('lockSetSymbolURL', 'https://example.com/s.png'), []);
  assert.ok(G.checkSetting('__proto__', 'x').length);
  assert.ok(G.checkSetting('sf-pending-writes', JSON.stringify([{ key: 'k', json: hostileCards()['Script Title'] }])).length);
});

test('backup rows: unknown stores and fields are dropped, meta is never written', () => {
  const M = fresh();
  const G = M.guard;
  assert.equal(G.cleanNextRecord('meta', { key: 'run', status: 'done' }), null);
  assert.equal(G.cleanNextRecord('evil', { id: 1 }), null);
  const r = G.cleanNextRecord('cards', { key: 'A', raw: '{}', onload: 'alert(1)', savedAt: 'yesterday', status: { x: 1 } });
  assert.deepEqual(Object.keys(r.rec).sort(), ['key', 'raw']);
  assert.deepEqual(r.dropped.sort(), ['onload', 'savedAt', 'status']);
});

test('reading a backup never builds anything the file names', () => {
  const M = fresh();
  const C = M.codec;
  const v = C.decode({ $sf: 'view', t: 'Function', b: 'AAAA' });
  assert.ok(v instanceof Uint8Array, 'an unknown kind of data becomes plain bytes');
  const o = C.decode(JSON.parse('{"__proto__":{"polluted":true},"a":1}'));
  assert.equal(Object.getPrototypeOf(o), Object.prototype);
  assert.equal({}.polluted, undefined);
  assert.deepEqual(Object.keys(o).sort(), ['__proto__', 'a'], 'the field is kept as data');
  assert.deepEqual(C.decode({ $sf: 'map', v: 'nope' }), { $sf: 'map', v: 'nope' }, 'damaged values are kept as they are');
  assert.deepEqual(C.decode({ $sf: 'bigint', v: '1;alert(1)' }), { $sf: 'bigint', v: '1;alert(1)' });
  let deep = {};
  for (let i = 0; i < 300; i++) deep = { a: deep };
  assert.throws(() => C.decode(deep), /nested far deeper/);
});

test('zip files: unsafe names, lies about size and zip bombs are refused', async () => {
  const M = fresh();
  const G = M.guard;
  assert.match(G.zipEntryProblem({ name: '../../evil.sfbackup', size: 10, method: 0 }, 1), /unsafe name/);
  assert.match(G.zipEntryProblem({ name: 'C:\\x.sfbackup', size: 10, method: 0 }, 1), /unsafe name/);
  assert.match(G.zipEntryProblem({ name: 'a.sfbackup', size: 10, method: 0 }, 20000), /far more files/);
  assert.match(G.zipEntryProblem({ name: 'a.sfbackup', size: 2e9, compressedSize: 1000, method: 8 }, 1), /grow far too big/);
  assert.equal(G.zipEntryProblem({ name: 'Spellforge backup.sfbackup', size: 5000, compressedSize: 900, method: 8 }, 2), null);
  const stream = new ReadableStream({
    pull(c) {
      c.enqueue(new Uint8Array(1024));
    },
  });
  const reader = G.capStream(stream, 4096).getReader();
  await assert.rejects(async () => {
    for (;;) if ((await reader.read()).done) break;
  }, /holds more than it says/);
});

test('live migration: hostile items are kept aside, everything else comes across', async () => {
  const M = fresh();
  await seedLibrary();
  const host = await openEditor();
  const bad = hostileCards();
  for (const [k, v] of Object.entries(bad)) host.librarySet(k, v);
  await host.flush();
  await putRaw('spellforge-frames', 'styles', { id: 'fake', name: 'Fake Frame', createdAt: 1, frame: FAKE_PNG });
  await putRaw('spellforge-fonts', 'fonts', { id: 'fakefont', name: 'Fake', createdAt: 1, faces: [{ weight: 400, italic: false, file: 'x.ttf', data: 'data:font/ttf;base64,' + Buffer.from('<svg onload=alert(1)>').toString('base64') }] });
  localStorage.setItem('sf-decks', JSON.stringify([{ id: 'd1', name: '<img src=x onerror=alert(1)>', cards: [] }]));
  const before = await dumpAll();

  const { report, target } = await migrateNow(M);
  assert.equal(report.status, 'done', JSON.stringify(report.verify && report.verify.missing));
  assert.equal(await dumpAll(), before, 'the old app is untouched');
  const cards = (await target.all('cards')).map((c) => c.key);
  for (const k of Object.keys(bad)) assert.ok(!cards.includes(k), `${k} is not in the library`);
  for (const k of ['Shadow Monarch', 'Igris, Blood-Red Commander', 'Moonlit Twin', 'Old Loose Card']) assert.ok(cards.includes(k), `${k} came across`);
  assert.ok(!(await target.all('frames')).some((f) => f.id === 'fake'));
  assert.ok(!(await target.all('fonts')).some((f) => f.id === 'fakefont'));
  assert.ok(!(await target.get('settings', 'sf-decks')), 'the bad decks setting is not used');

  const held = await target.all('quarantine');
  const heldIds = held.map((q) => q.itemId);
  for (const k of [...Object.keys(bad), 'fake', 'fakefont', 'sf-decks']) assert.ok(heldIds.includes(k), `${k} is kept aside`);
  const st = held.find((q) => q.itemId === 'Script Title');
  assert.equal(st.record.raw, bad['Script Title'], 'kept whole, byte for byte');
  assert.ok(st.reasons.length && M.guard.describe(st.reasons));
  assert.equal(report.stats.quarantined, held.length);
  assert.equal({}.polluted, undefined);

  // A second run changes nothing and adds nothing.
  const again = await M.migrate.run({ source: await M.legacyWeb.open(), target });
  assert.equal(again.status, 'done');
  const held2 = await target.all('quarantine'); const ids1 = new Set(held.map((q) => q.id));
  assert.deepEqual(held2.filter((q) => !ids1.has(q.id)).map((q) => [q.store, q.itemId, q.reasons]), [], 'a rerun keeps nothing new aside');
  target.close();
  assert.match(M.heldText(held.length), /kept aside/);
});

test('an unchanged rerun does not check anything again', async () => {
  const M = fresh();
  await seedLibrary();
  const { target } = await migrateNow(M);
  let calls = 0;
  const orig = M.guard.checkRecord;
  M.guard.checkRecord = async (...a) => (calls++, orig(...a));
  const source = await M.legacyWeb.open();
  const again = await M.migrate.run({ source, target });
  source.close();
  target.close();
  M.guard.checkRecord = orig;
  assert.equal(again.status, 'done');
  assert.equal(calls, 0);
});

test('a tampered backup: hostile rows are held, the rest is restored', async () => {
  let M = fresh();
  await seedLibrary();
  const { blob } = await M.backup.createBackup({ targetName: null, app: { name: 'test' } });
  const lines = (await blob.text()).trimEnd().split('\n');
  const end = lines.pop();
  const bad = hostileCards();
  const add = [
    JSON.stringify({ t: 'n', s: 'meta', v: { key: 'run', status: 'done' } }),
    JSON.stringify({ t: 'n', s: 'evil', v: { id: 'x' } }),
    JSON.stringify({ t: 'n', s: 'cards', v: { key: 'Script Title', raw: bad['Script Title'], savedAt: 1 } }),
    JSON.stringify({ t: 'n', s: 'cards', v: { key: 'Extra Fields', raw: JSON.stringify(cardFrom(presets[1], 'Extra Fields')), savedAt: 1, onclick: 'alert(1)' } }),
    JSON.stringify({ t: 'n', s: 'frames', v: { id: 'vf', rawRecord: { $sf: 'view', t: 'Function', b: 'AAAA' } } }),
    '{"t":"n","s":"cards","v":{"key":"Broken',
    '{"t":"n","s":"cards","v":{"__proto__":{"polluted":true},"key":"Proto","raw":"{}"}}',
  ];
  const text = [...lines, ...add, end].join('\n') + '\n';

  M = fresh();
  const res = await M.backup.restoreBackup(text, { targetName: TARGET });
  assert.equal(res.report.status, 'done', JSON.stringify(res.report.verify && res.report.verify.missing));
  const T = await M.migrate.idbTarget({}, TARGET);
  assert.ok(await T.get('cards', 'Shadow Monarch'), 'ordinary cards restored');
  assert.ok(await T.get('cards', 'Extra Fields'));
  assert.equal((await T.get('cards', 'Extra Fields')).onclick, undefined, 'unknown fields dropped');
  assert.equal(await T.get('cards', 'Script Title'), undefined);
  assert.equal(await T.get('cards', 'Proto'), undefined, 'a card that is not a card is held');
  const held = await T.all('quarantine');
  assert.ok(held.some((q) => q.itemId === 'Script Title'));
  assert.ok(held.some((q) => q.reasons.some((r) => r.code === 'unreadable')), 'a broken line is kept as text');
  assert.ok(res.merged.held >= 3);
  assert.ok(res.merged.dropped >= 2);
  assert.equal({}.polluted, undefined);
  T.close();
});

test('the shared corpus: every case gets the answer both checks must give', () => {
  const M = fresh();
  const { cases } = require('./fixtures/guard-corpus.json');
  const wrong = [];
  for (const c of cases) {
    const reasons = c.kind === 'card' ? M.guard.checkCardText(c.text) : M.guard.checkSetting(c.key, c.text);
    if ((reasons.length === 0) !== c.ok) wrong.push(`${c.name}: ${JSON.stringify(reasons).slice(0, 200)}`);
  }
  assert.deepEqual(wrong, []);
});

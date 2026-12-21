'use strict';
const test = require('node:test');
const assert = require('node:assert');
const core = require('../src/ui/studio-core.js');

const card = (title, type, mana, rarity, set) => JSON.stringify({ frames: [], text: { title: { text: title }, type: { text: type }, mana: { text: mana } }, infoRarity: rarity, ...(set ? { sfSet: { id: set, name: 'S' } } : {}) });

test('cardMeta reads only what the card says', () => {
  const m = core.cardMeta(card('Beru', 'Creature — Ant', '{2}{B}{G}', 'm', 'set-1'));
  assert.deepStrictEqual(m, { title: 'Beru', type: 'Creature — Ant', rarity: 'M', colors: ['B', 'G'], set: 'set-1', twoSided: false, mana: '{2}{b}{g}', mv: 4 });
  assert.strictEqual(core.colorGroup(m), 'M');
  assert.strictEqual(core.mainType(m), 'Creature');
  assert.deepStrictEqual(core.cardMeta('not json').colors, []);
  assert.strictEqual(core.cardMeta(card('X', 'Land', '', 'x')).rarity, '');
});

test('freeName, sort and filter', () => {
  const has = (k) => ['A', 'A (2)'].includes(k);
  assert.strictEqual(core.freeName('A', has), 'A (3)');
  assert.strictEqual(core.freeName('A (2)', has), 'A (3)');
  const rows = [
    { key: 'b', updatedAt: 3, createdAt: 1, meta: core.cardMeta(card('b', 'Instant', '{U}', 'c')) },
    { key: 'a', updatedAt: 1, createdAt: 5, meta: core.cardMeta(card('a', 'Creature — Elf', '{G}', 'r', 's1')), set: 's1' },
  ];
  assert.deepStrictEqual(core.sortRows(rows, 'recent').map((r) => r.key), ['b', 'a']);
  assert.deepStrictEqual(core.sortRows(rows, 'name').map((r) => r.key), ['a', 'b']);
  assert.deepStrictEqual(core.sortRows(rows, 'created').map((r) => r.key), ['a', 'b']);
  assert.deepStrictEqual(core.filterRows(rows, { q: 'elf' }).map((r) => r.key), ['a']);
  assert.deepStrictEqual(core.filterRows(rows, { color: 'U' }).map((r) => r.key), ['b']);
  assert.deepStrictEqual(core.filterRows(rows, { set: 's1' }).map((r) => r.key), ['a']);
  assert.deepStrictEqual(core.filterRows(rows, { set: 'none', knownSets: new Set(['s1']) }).map((r) => r.key), ['b']);
  assert.deepStrictEqual(core.filterRows(rows, { favOnly: true, favorites: new Set(['b']) }).map((r) => r.key), ['b']);
  const s = core.searchAll('elf', { rows, sets: [{ id: 's1', name: 'Woods' }], templates: [{ id: 'p', name: 'Elf token' }] });
  assert.strictEqual(s.cards.length, 1);
  assert.strictEqual(s.templates.length, 1);
  assert.deepStrictEqual(core.stats(rows, [{ id: 's1' }], new Set(['a', 'gone'])), { cards: 2, collections: 1, favorites: 1 });
});

test('card edits never touch the source object', () => {
  const src = { frames: [], text: { title: { text: 'Old' } }, sfKey: 'Old', sfDFC: { other: { text: {} } } };
  const r = core.renameCard(src, 'New');
  assert.strictEqual(r.text.title.text, 'New');
  assert.strictEqual(src.text.title.text, 'Old');
  const w = core.withSet(src, { id: 'x', name: 'X', code: 'XX' });
  assert.strictEqual(w.sfDFC.other.sfSet.id, 'x');
  assert.strictEqual(src.sfSet, undefined);
  assert.strictEqual(core.withSet(w, null).sfSet, undefined);
  assert.strictEqual(core.fromTemplate({ ...src }).sfKey, undefined);
  assert.strictEqual(core.addExport([], { name: 'a' }).length, 1);
});

test('autoSaveTarget never asks and never overwrites another card', () => {
  const lib = ['Beru', 'Ashborn', 'Ashborn (2)', 'Igris'];
  const has = (k) => lib.includes(k);
  // New cards: their name, or the next free "Name (n)".
  assert.deepStrictEqual(core.autoSaveTarget(null, 'Tusk', has), { key: 'Tusk' });
  assert.deepStrictEqual(core.autoSaveTarget(null, 'Beru', has), { key: 'Beru (2)' });
  assert.deepStrictEqual(core.autoSaveTarget(null, '', has), { key: 'Untitled card' });
  assert.deepStrictEqual(core.autoSaveTarget(null, 'unnamed', has), { key: 'Untitled card' });
  assert.deepStrictEqual(core.autoSaveTarget(null, '{i}Tusk{/i}', has), { key: 'Tusk' });
  // A card whose library entry is gone saves as new.
  assert.deepStrictEqual(core.autoSaveTarget('Gone', 'Gone', has), { key: 'Gone' });
  // Saved cards update their own entry.
  assert.deepStrictEqual(core.autoSaveTarget('Beru', 'Beru', has), { key: 'Beru' });
  assert.deepStrictEqual(core.autoSaveTarget('Ashborn (2)', 'Ashborn', has), { key: 'Ashborn (2)' });
  // Renamed: follow the name when it's free, otherwise keep the old entry.
  assert.deepStrictEqual(core.autoSaveTarget('Beru', 'Beru, Apex Horror', has), { key: 'Beru, Apex Horror', renameFrom: 'Beru' });
  assert.deepStrictEqual(core.autoSaveTarget('Beru', 'Igris', has), { key: 'Beru' });
  assert.deepStrictEqual(core.autoSaveTarget('Beru', 'Beru, Apex Horror', has, { rename: false }), { key: 'Beru' });
});

test('mana symbols and mana value', () => {
  assert.deepStrictEqual(core.manaSymbols('{2}{W}{W/U}{2/w}{wp}{X}{untap}{purplew}{T}'), ['2', 'w', 'wu', '2w', 'wp', 'x']);
  assert.strictEqual(core.manaValue('{2}{W}{W/U}{2/w}{wp}{X}'), 7);
  assert.strictEqual(core.manaValue(''), 0);
  assert.strictEqual(core.manaValue('{10}{g}'), 11);
  assert.deepStrictEqual(core.symbolColors('2w'), ['W']);
  assert.deepStrictEqual(core.symbolColors('wup'), ['W', 'U']);
  assert.deepStrictEqual(core.symbolColors('c'), []);
  // {untap} in a cost is not blue (the old colour reader thought so).
  assert.deepStrictEqual(core.cardMeta(card('Q', 'Artifact', '{3}{untap}', 'c')).colors, []);
});

test('deck stats: counts, curve, colours, types', () => {
  const metas = {
    Elf: core.cardMeta(card('Elf', 'Creature — Elf', '{G}', 'c')),
    Bolt: core.cardMeta(card('Bolt', 'Instant', '{R}', 'u')),
    Charm: core.cardMeta(card('Charm', 'Instant', '{R}{G}', 'u')),
    Dragon: core.cardMeta(card('Dragon', 'Legendary Creature — Dragon', '{7}{R}{R}', 'm')),
    Forest: core.cardMeta(card('Forest', 'Basic Land — Forest', '', 'c')),
    Rock: core.cardMeta(card('Rock', 'Artifact', '{2}', 'r')),
  };
  const deck = [
    { key: 'Dragon', count: 1, board: 'commander' },
    { key: 'Elf', count: 4 },
    { key: 'Bolt', count: 4, board: 'main' },
    { key: 'Charm', count: 2 },
    { key: 'Rock', count: 1 },
    { key: 'Forest', count: 10 },
    { key: 'Gone', count: 2 },
    { key: 'Bolt', count: 3, board: 'side' },
    { key: 'Elf', count: 1, board: 'maybe' },
  ];
  const s = core.deckStats(deck, (k) => metas[k] || null);
  assert.strictEqual(s.main, 24);
  assert.strictEqual(s.commander, 1);
  assert.strictEqual(s.side, 3);
  assert.strictEqual(s.maybe, 1);
  assert.strictEqual(s.missing, 2);
  assert.strictEqual(s.lands, 10);
  assert.deepStrictEqual(s.curve.map((b) => b.permanents + b.spells), [0, 8, 3, 0, 0, 0, 0, 1]);
  assert.deepStrictEqual(s.curve[1], { permanents: 4, spells: 4 });
  assert.deepStrictEqual(s.pips, { W: 0, U: 0, B: 0, R: 8, G: 6, C: 0 });
  assert.deepStrictEqual(s.colorGroups, { W: 0, U: 0, B: 0, R: 5, G: 4, M: 2, C: 1 });
  assert.deepStrictEqual(s.types, { Creature: 5, Instant: 6, Artifact: 1, Land: 10 });
  assert.deepStrictEqual(s.colors, ['R', 'G']);
  assert.strictEqual(s.avgMv, (9 + 4 + 4 + 4 + 2) / 12);
  assert.strictEqual(s.medianMv, 1);
  assert.strictEqual(core.boardOf({}), 'main');
});

test('split and room cards count both halves; adventures only the main cost', () => {
  const two = (version, m1, m2) => JSON.stringify({ version, text: { title: { text: 'X' }, type: { text: 'Instant' }, mana: { text: m1 }, mana2: { text: m2 } } });
  assert.strictEqual(core.cardMeta(two('split', '{1}{R}', '{2}{U}')).mv, 5);
  assert.deepStrictEqual(core.cardMeta(two('split', '{1}{R}', '{2}{U}')).colors, ['U', 'R']);
  assert.strictEqual(core.cardMeta(two('room', '{1}{B}', '{3}{B}')).mv, 6);
  assert.strictEqual(core.cardMeta(two('adventure', '{2}{G}', '{1}{W}')).mv, 3);
  assert.deepStrictEqual(core.cardMeta(two('adventure', '{2}{G}', '{1}{W}')).colors, ['G']);
  assert.strictEqual(core.cardMeta(two('prototype', '{7}', '{2}{R}')).mv, 7);
});

const test = require('node:test');
const assert = require('node:assert');
const { parse, kindOf } = require('../src/ui/decks.js');

test('parses Arena, Moxfield, MTGO and plain lines', () => {
  const d = parse(`Deck
4 Lightning Bolt
1 Sol Ring (CMR) 263
2x Llanowar Elves
1 Delver of Secrets (MID) 47 *F*
Fire // Ice
// a comment

Sideboard
SB: 2 Duress
2 Lightning Bolt`);
  assert.deepStrictEqual(d.map((e) => [e.count, e.name, e.set, e.number]), [
    [6, 'Lightning Bolt', '', ''],
    [1, 'Sol Ring', 'cmr', '263'],
    [2, 'Llanowar Elves', '', ''],
    [1, 'Delver of Secrets', 'mid', '47'],
    [1, 'Fire // Ice', '', ''],
    [2, 'Duress', '', ''],
  ]);
});

test('picks the right base for special layouts', () => {
  assert.strictEqual(kindOf({ layout: 'normal', type_line: 'Instant' }), 'creature');
  assert.strictEqual(kindOf({ layout: 'normal', type_line: 'Legendary Planeswalker — Chandra' }), 'planeswalker');
  assert.strictEqual(kindOf({ layout: 'transform', card_faces: [{ type_line: 'Creature — Human Wizard' }] }), 'dfc');
  assert.strictEqual(kindOf({ layout: 'transform', card_faces: [{ type_line: 'Battle — Siege' }] }), 'battle');
  assert.strictEqual(kindOf({ layout: 'saga', type_line: 'Enchantment — Saga' }), 'saga');
  assert.strictEqual(kindOf({ layout: 'split', type_line: 'Instant // Instant', keywords: ['Aftermath'] }), 'aftermath');
});

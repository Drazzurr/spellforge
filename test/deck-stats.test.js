const test = require('node:test');
const assert = require('node:assert');
const core = require('../src/ui/studio-core.js');
const ds = require('../src/ui/deck-stats.js');

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('hypergeometric: at least k hits', () => {
  // 1 ace in a 4-card deck, draw 2: 1/2
  close(ds.atLeast(4, 1, 2, 1), 0.5);
  // impossible and certain cases
  assert.strictEqual(ds.atLeast(60, 0, 7, 1), 0);
  assert.strictEqual(ds.atLeast(60, 24, 7, 0), 1);
  assert.strictEqual(ds.atLeast(60, 24, 2, 3), 0);
  close(ds.atLeast(10, 10, 3, 3), 1);
  // known value: 24 lands in 60, 2+ lands in 7 cards = 0.85734 (exact, checked with Python comb)
  close(ds.atLeast(60, 24, 7, 2), 0.857344, 1e-5);
});

test('on-curve chance follows turn number, play vs draw', () => {
  assert.strictEqual(ds.onCurveChance(60, 24, 0), 1);
  assert.strictEqual(ds.onCurveChance(60, 0, 2), 0);
  close(ds.onCurveChance(60, 24, 1), ds.atLeast(60, 24, 7, 1));
  close(ds.onCurveChance(60, 24, 3), ds.atLeast(60, 24, 9, 3));
  assert.ok(ds.onCurveChance(60, 24, 3, { onDraw: true }) > ds.onCurveChance(60, 24, 3));
  assert.ok(ds.onCurveChance(100, 37, 4) > 0.5 && ds.onCurveChance(100, 37, 4) < 1);
});

test('donut slices cover the circle and skip empty colours', () => {
  const sl = ds.donut({ W: 3, U: 0, B: 1, R: 0, G: 4, C: 0 });
  assert.deepStrictEqual(sl.map((s) => s.key), ['W', 'B', 'G']);
  close(sl[0].start, 0);
  close(sl[2].end, 1);
  close(sl[1].start, sl[0].end);
  assert.deepStrictEqual(ds.donut({ W: 0 }), []);
});

test('percentages add up to 100', () => {
  const p = ds.percents({ W: 1, U: 1, B: 1 });
  assert.strictEqual(p.W + p.U + p.B, 100);
  assert.deepStrictEqual(ds.percents({ W: 0, U: 0 }), { W: 0, U: 0 });
  assert.deepStrictEqual(ds.percents({ W: 3, G: 1 }), { W: 75, G: 25 });
});

test('number format', () => {
  assert.strictEqual(ds.num(2), '2');
  assert.strictEqual(ds.num(2.25), '2.3');
  assert.strictEqual(ds.num(0), '0');
});

test('stats from card objects go through core.deckStats', () => {
  const cards = [
    { key: 'Bolt', count: 4, manaCost: '{r}', type: 'Instant' },
    { key: 'Elf', count: 4, manaCost: '{g}', type: 'Creature — Elf Druid' },
    { key: 'Charm', count: 2, manaCost: '{r}{g}{w}', type: 'Instant' },
    { key: 'Golem', count: 1, manaCost: '{7}', type: 'Artifact Creature — Golem' },
    { key: 'Mountain', count: 10, manaCost: '', type: 'Basic Land — Mountain' },
    { key: 'Duress', count: 2, manaCost: '{b}', type: 'Sorcery', board: 'side' },
    { key: 'Boss', count: 1, manaCost: '{2}{r}{g}', type: 'Legendary Creature — Dragon', board: 'commander' },
  ];
  const s = ds.statsFor(cards, core);
  assert.strictEqual(s.main, 22);
  assert.strictEqual(s.side, 2);
  assert.strictEqual(s.lands, 10);
  assert.deepStrictEqual(s.curve[1], { permanents: 4, spells: 4 });
  assert.deepStrictEqual(s.curve[3], { permanents: 0, spells: 2 });
  assert.deepStrictEqual(s.curve[4], { permanents: 1, spells: 0 });
  assert.deepStrictEqual(s.curve[7], { permanents: 1, spells: 0 });
  assert.strictEqual(s.pips.R, 4 + 2 + 1);
  assert.strictEqual(s.pips.B, 0);
  assert.strictEqual(s.cardsByColor.C, 1);
  assert.strictEqual(s.types.Land, 10);
});

test('land colours: rules text first, then basic land types', () => {
  assert.deepStrictEqual(ds.landColors({ type: 'Basic Land — Forest' }, core), ['G']);
  assert.deepStrictEqual(ds.landColors({ type: 'Land — Swamp Forest' }, core), ['B', 'G']);
  assert.deepStrictEqual(ds.landColors({ type: 'Land', rules: '{t}: Add {c}.\n{t}, Pay 1 life: Add {r} or {g}.' }, core), ['R', 'G', 'C']);
  assert.deepStrictEqual(ds.landColors({ type: 'Land', rules: '{T}: Add one mana of any color in your commander\'s color identity.' }, core), ['W', 'U', 'B', 'R', 'G']);
  assert.deepStrictEqual(ds.landColors({ type: 'Land', rules: 'Sacrifice this: search your library.' }, core), []);
});

test('curve by colour and land mana skip the sideboard', () => {
  const x = ds.extras([
    { key: 'a', count: 2, manaCost: '{1}{r}', type: 'Creature' },
    { key: 'b', count: 1, manaCost: '{r}{g}', type: 'Instant' },
    { key: 'c', count: 1, manaCost: '{2}', type: 'Artifact' },
    { key: 'd', count: 1, manaCost: '{9}{g}', type: 'Creature' },
    { key: 'e', count: 4, manaCost: '', type: 'Basic Land — Mountain' },
    { key: 'f', count: 3, manaCost: '{b}{b}', type: 'Sorcery', board: 'side' },
    { key: 'g', count: 2, manaCost: '', type: 'Basic Land — Swamp', board: 'maybe' },
  ], core);
  assert.deepStrictEqual(x.curveColors[2], { W: 0, U: 0, B: 0, R: 2, G: 0, M: 1, C: 1 });
  assert.strictEqual(x.curveColors[7].G, 1);
  assert.deepStrictEqual(x.landMana, { W: 0, U: 0, B: 0, R: 4, G: 0, C: 0 });
});

test('"any color" lands count only for the deck\'s colours', () => {
  const x = ds.extras([
    { key: 'a', count: 1, manaCost: '{w}{b}', type: 'Creature' },
    { key: 't', count: 1, type: 'Land', rules: '{T}: Add one mana of any color in your commander\'s color identity.' },
  ], core);
  assert.deepStrictEqual(x.landMana, { W: 1, U: 0, B: 1, R: 0, G: 0, C: 0 });
});

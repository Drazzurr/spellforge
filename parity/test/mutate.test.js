'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { mutations, KINDS, visible } = require('../lib/mutate');
const fixtures = require('../lib/fixtures');

test('mutations change visible text only, never {codes}', () => {
  const t = '{i}Flying{/i}, vigilance{lns}{flavor}Long ago.';
  assert.ok(!visible(t).some((p) => '{}'.includes(t[p])));
  const letter = KINDS.letter.apply(t);
  assert.notEqual(letter, t);
  assert.equal(letter.replace(/[^{}]/g, ''), t.replace(/[^{}]/g, ''));
  assert.match(letter, /\{flavor\}/);
  assert.equal(KINDS.comma.apply(t), '{i}Flying{/i} vigilance{lns}{flavor}Long ago.');
  assert.equal(KINDS.comma.apply('{fontsize,3}No commas'), null);
  assert.equal(KINDS.pt.apply('3/3'), '3/4');
  assert.equal(KINDS.pt.apply('*/9'), '*/8');
  assert.equal(KINDS.title.apply('Grove Ranger'), 'Grove Rangeo');
});

test('every fixture with text gets distinct changed copies, originals untouched', () => {
  const list = fixtures.load().fixtures.filter((f) => f.card);
  const before = JSON.stringify(list.map((f) => f.card));
  const m = mutations(list, { per: 10 });
  assert.equal(JSON.stringify(list.map((f) => f.card)), before);
  assert.ok(m.length >= 30);
  const keys = new Set(m.map((f) => `${f.key}~${f.mutation.kind}`));
  assert.equal(keys.size, m.length);
  for (const f of m) {
    const face = f.side === 'back' ? f.card.sfDFC.other : f.card;
    assert.equal(face.text[f.mutation.field].text, f.mutation.to);
    assert.notEqual(f.mutation.from, f.mutation.to);
  }
});

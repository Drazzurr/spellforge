const test = require('node:test');
const assert = require('node:assert');
const { toggle, reminderFor } = require('../src/ui/reminders.js');

test('single and combined keywords', () => {
  assert.match(reminderFor('Flying'), /^This creature can't be blocked except/);
  assert.strictEqual(reminderFor('Flying, vigilance'), "This creature can't be blocked except by creatures with flying or reach. Attacking doesn't cause this creature to tap.");
  assert.strictEqual(reminderFor('Flying, draw a card'), '');
});

test('costs and numbers', () => {
  assert.match(reminderFor('Ward {2}'), /pays \{2\}\.$/);
  assert.match(reminderFor('Ward 3'), /pays \{3\}\.$/);
  assert.strictEqual(reminderFor('Kicker {1}{R}'), 'You may pay an additional {1}{R} as you cast this spell.');
  assert.match(reminderFor('Toxic 2'), /two poison counters\.$/);
  assert.match(reminderFor('Toxic 1'), /one poison counter\.$/);
  assert.match(reminderFor('Islandwalk'), /controls an Island\.$/);
});

test('toggle adds, then removes, and leaves other text alone', () => {
  const src = 'Flying\nWhen this enters, draw a card.{flavor}Flying high.';
  const on = toggle(src);
  assert.strictEqual(on.count, 1);
  assert.ok(on.added);
  assert.strictEqual(on.text, "Flying {i}(This creature can't be blocked except by creatures with flying or reach.){/i}\nWhen this enters, draw a card.{flavor}Flying high.");
  const off = toggle(on.text);
  assert.strictEqual(off.added, false);
  assert.strictEqual(off.text, src);
  const ward = toggle('Ward {2}').text;
  assert.strictEqual(toggle(ward).text, 'Ward {2}');
  assert.strictEqual(toggle('Draw a card.').count, 0);
});

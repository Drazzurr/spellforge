import test from 'node:test';
import assert from 'node:assert/strict';
import { withPtBaseline, lowerDefaultPT, ptBoxNeedsBaseline } from '../pt-baseline.js';

const pt = (o = {}) => ({ name: 'Power/Toughness', text: '2/2', x: 0.7928, y: 0.902, width: 0.1367, height: 0.0372, size: 0.0372, font: 'belerenbsc', oneLine: true, align: 'center', ...o });

test('a saved card without the mark is drawn with its default P/T box lowered, as the old app opened it', () => {
  const card = { text: { title: { text: 'A' }, pt: pt(), pt2: pt({ y: 0.6791, rotation: 180 }) } };
  const v = withPtBaseline(card);
  assert.notEqual(v, card);
  assert.equal(v.text.pt.y, 0.905);
  assert.equal(v.text.pt.sfPtBaseline, 1);
  assert.equal(v.text.pt2.y, 0.6761); // upside down: lowered means a smaller y
  assert.equal(v.text.title, card.text.title);
  assert.equal(card.text.pt.y, 0.902, 'the given card is not changed');
  assert.equal(card.text.pt.sfPtBaseline, undefined);
});

test('marked, hand-set and non-standard P/T boxes are left where they are', () => {
  const marked = { text: { pt: pt({ y: 0.905, sfPtBaseline: 1 }) } };
  assert.equal(withPtBaseline(marked), marked);
  const hand = { text: { pt: pt({ y: 0.90213 }) } };
  assert.equal(withPtBaseline(hand).text.pt.y, 0.90213);
  assert.equal(withPtBaseline(hand).text.pt.sfPtBaseline, 1);
  assert.equal(ptBoxNeedsBaseline('pt', pt({ width: 0.3 })), false); // battle / split style wide box
  assert.equal(ptBoxNeedsBaseline('pt', pt({ font: 'mplantin' })), false);
  assert.equal(ptBoxNeedsBaseline('pt', pt({ rotation: 90 })), false);
  assert.equal(ptBoxNeedsBaseline('rules', pt()), false);
});

test('lowerDefaultPT changes the card in place, once', () => {
  const card = { text: { pt: pt() } };
  lowerDefaultPT(card);
  lowerDefaultPT(card);
  assert.equal(card.text.pt.y, 0.905);
  assert.equal(card.text.pt.sfPtBaseline, 1);
});

// Unit tests for engine/layouts (pure layout maths + hook smoke tests with a recording canvas stub).
// Run: node --test engine/test/layouts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';

import { getLayout, layoutText, impliedManaSymbols, LAYOUT_SCRIPTS } from '../layouts/index.js';
import { onloadName, numberField, textField, rangeField, colorField, heightRoundTrip, geometry } from '../layouts/common.js';
import { planeswalkerState } from '../layouts/planeswalker.js';
import { sagaState, romanNumeral, wordCountHeights } from '../layouts/saga.js';
import { classState } from '../layouts/class.js';
import { dungeonState, parsePlan } from '../layouts/dungeon.js';
import { stationState, manaColors } from '../layouts/station.js';
import { qrState } from '../layouts/qrcode.js';
import { encodeQR, dataCodewords, formatBits, alignmentPositions, rsRemainder } from '../layouts/qr-encode.js';

// ---------------------------------------------------------------------------------------------
// Stubs
// ---------------------------------------------------------------------------------------------

function fakeCanvas(w, h) {
  const calls = [];
  const ctx = new Proxy({ calls }, {
    get(t, k) {
      if (k in t) return t[k];
      return (...args) => { calls.push([k, ...args]); };
    },
    set(t, k, v) { calls.push(['set', k, v]); t[k] = v; return true; },
  });
  return { width: w, height: h, getContext: () => ctx, calls };
}

function fakeEnv(card, { missing = [] } = {}) {
  const g = geometry(card);
  const loaded = [];
  const fonts = [];
  return {
    card, W: g.W, H: g.H, x: g.x, y: g.y, w: g.w, h: g.h,
    warnings: [], warn(m) { this.warnings.push(m); },
    loaded, fonts,
    assets: {
      image: async (p) => { loaded.push(p); return missing.includes(p) ? null : { width: 100, height: 100, naturalWidth: 100, src: p }; },
      ensureFont: async (f) => { fonts.push(f); },
      makeCanvas: (w, h) => fakeCanvas(w, h),
    },
  };
}

const base = (extra, over = {}) => Object.assign({ width: 2010, height: 2814, marginX: 0, marginY: 0, frames: [] }, extra, over);

function pwCard(over = {}) {
  return base({
    version: 'planeswalkerRegular',
    onload: '/js/frames/versionPlaneswalker.js',
    planeswalker: { abilities: ['+1', '−2', '−7', '0'], abilityAdjust: [0, 0, 0, 0], count: 3, x: 0.1167, width: 0.8094, orig_ability_textbox_x: 0.18, orig_ability_textbox_width: 0.7467 },
    text: {
      title: { name: 'Title', text: 'Kaela', x: 0.0867, y: 0.0372, width: 0.8267, height: 0.0548 },
      type: { name: 'Type', text: 'Legendary Planeswalker', x: 0.0867, y: 0.5625, width: 0.8267, height: 0.0548 },
      ability0: { name: 'Ability 1', text: 'a', x: 0.18, y: 0.6239, width: 0.7467, height: 0.0974, size: 0.0353 },
      ability1: { name: 'Ability 2', text: 'b', x: 0.18, y: 0.7213, width: 0.7467, height: 0.0974, size: 0.0353 },
      ability2: { name: 'Ability 3', text: 'c', x: 0.18, y: 0.8187000000000001, width: 0.7467, height: 0.0974, size: 0.0353 },
      ability3: { name: 'Ability 4', text: '', x: 0.18, y: 0.9161000000000001, width: 0.7467, height: 0, size: 0.0353 },
      loyalty: { name: 'Loyalty', text: '4', x: 0.806, y: 0.902, width: 0.14, height: 0.0372 },
    },
  }, over);
}

function sagaCard(over = {}) {
  return base({
    version: 'sagaRegular',
    onload: '/js/frames/versionSaga.js',
    saga: { abilities: ['1', '1', '1', '0'], count: 3, x: 0.1, width: 0.3947 },
    text: {
      type: { name: 'Type', text: 'Enchantment — Saga', x: 0.0854, y: 0.8481, width: 0.8292, height: 0.0543 },
      ability0: { text: 'Create a 2/2 green Wolf creature token.', x: 0.1334, y: 0.2896, width: 0.35, height: 0.1699 },
      ability1: { text: 'Put a +1/+1 counter on each creature you control.', x: 0.1334, y: 0.4595, width: 0.35, height: 0.1944 },
      ability2: { text: 'Creatures you control gain trample until end of turn. (reminder words here)', x: 0.1334, y: 0.6539, width: 0.35, height: 0.1944 },
      ability3: { text: '', x: 0.1334, y: 0.8483, width: 0.35, height: 0 },
      reminder: { text: '{i}(As this Saga enters...)', x: 0.0867, y: 0.1129, width: 0.404, height: 0.1772 },
    },
  }, over);
}

function classCard(over = {}) {
  return base({
    version: 'class',
    onload: '/js/frames/versionClass.js',
    class: { x: 0.5014, width: 0.422 },
    text: {
      type: { text: 'Enchantment — Class', x: 0.0854, y: 0.8481, width: 0.8292, height: 0.0543 },
      level0c: { text: 'l0', x: 0.5093, y: 0.1129, width: 0.404, height: 0.2097 },
      level1a: { text: '{2}:', x: 0.5093, y: 0.3346, width: 0.3967, height: 0.0277 },
      level1b: { text: 'Level 2', x: 0.5093, y: 0.3346, width: 0.3967, height: 0.0281 },
      level1c: { text: 'l1', x: 0.5093, y: 0.3707, width: 0.404, height: 0.209 },
      level2a: { text: '{3}:', x: 0.5093, y: 0.5917, width: 0.3967, height: 0.0277 },
      level2b: { text: 'Level 3', x: 0.5093, y: 0.5917, width: 0.3967, height: 0.0281 },
      level2c: { text: 'l2', x: 0.5093, y: 0.6278, width: 0.404, height: 0.209 },
      level3a: { text: '{4}:', x: 0.5093, y: 2, width: 0.3967, height: 0.0277 },
      level3b: { text: 'Level 4', x: 0.5093, y: 2, width: 0.3967, height: 0.0281 },
      level3c: { text: 'l3', x: 0.5093, y: 2, width: 0.404, height: 0 },
    },
  }, over);
}

function stationCard(over = {}) {
  return base({
    version: 'stationRegular',
    onload: '/js/frames/versionStation.js',
    text: {
      mana: { text: '{2}{R}', y: 0.0613, width: 0.9292, height: 0.0338 },
      title: { text: 'Ship', x: 0.0854, y: 0.0522, width: 0.8292, height: 0.0543 },
      ability0: { text: 'Station', x: 0.087, y: 0.6308, width: 0.8259, height: 0.0995 },
      ability1: { text: 'first', x: 0.087, y: 0.7, width: 0.7467, height: 0.0972 },
      ability2: { text: 'second', x: 0.18, y: 0.83, width: 0.7467, height: 0.0972 },
      pt: { text: '3/4', x: 0.7928, y: 2, width: 0.1367, height: 0.0372 },
    },
  }, over);
}

// ---------------------------------------------------------------------------------------------
// common
// ---------------------------------------------------------------------------------------------

test('onloadName reads any path form', () => {
  assert.equal(onloadName({ onload: '/js/frames/versionSaga.js' }), 'Saga');
  assert.equal(onloadName({ onload: 'cc://app/js/frames/versionPlaneswalker.js' }), 'Planeswalker');
  assert.equal(onloadName({ onload: 'https://h/base/js/frames/versionQRCode.js?v=2' }), 'QRCode');
  assert.equal(onloadName({ onload: null }), '');
  assert.equal(onloadName({}), '');
});

test('form field round trips', () => {
  assert.equal(numberField(274), '274');
  assert.equal(numberField(NaN), '');
  assert.equal(numberField(undefined), '');
  assert.equal(numberField('abc'), '');
  assert.equal(numberField(-40), '-40');
  assert.equal(textField(undefined), 'undefined');
  assert.equal(textField(null), '');
  assert.equal(textField(1), '1');
  assert.equal(rangeField(0.33, 0, 1, 0.05), 0.35);
  assert.equal(rangeField(0.2, 0, 1, 0.05), 0.2);
  assert.equal(rangeField(0.325, 0, 1, 0.05), 0.35); // ties go up
  assert.equal(rangeField('x', 0, 1, 0.05), 0.5);
  assert.equal(rangeField(3, 0, 1, 0.05), 1);
  assert.equal(colorField('#AABBCC'), '#aabbcc');
  assert.equal(colorField('red'), '#000000');
  assert.equal(heightRoundTrip(0.0974, 2814), 0.0974);
  assert.equal(heightRoundTrip(0.1, 2814), 0.0999); // 281.4 -> 281 px -> 0.099858 -> 0.0999
  assert.ok(Number.isNaN(heightRoundTrip(undefined, 2814)));
});

// ---------------------------------------------------------------------------------------------
// planeswalker
// ---------------------------------------------------------------------------------------------

test('planeswalker: boxes restacked, rows and badges placed', () => {
  const card = pwCard();
  const s = planeswalkerState(card, 'load');
  const g = geometry(card);
  assert.equal(s.count, 3);
  assert.equal(s.boxes.ability0.y, 0.6239);
  assert.equal(s.boxes.ability1.y, 0.6239 + 0.0974);
  assert.equal(s.boxes.ability3.height, 0);
  // rows: first extended upward 0.1, last extended downward 0.5
  assert.equal(s.pre.rows.length, 3);
  assert.deepEqual(s.pre.rows[0], { x: g.x(0.1167), y: g.y(0.6239) - g.h(0.1), w: g.w(0.8094), h: g.h(0.0974) + g.h(0.1), t: g.h(0.0048), light: true });
  assert.equal(s.pre.rows[1].light, false);
  assert.equal(s.pre.rows[2].h, g.h(0.0974) + g.h(0.5));
  assert.equal(s.pre.mask, '/img/frames/planeswalker/text.svg');
  assert.equal(s.pre.lightColor, 'white');
  // '+1' -> plus; '−2' uses U+2212, which the old engine does not treat as minus -> neutral badge
  assert.deepEqual(s.post.badges.map((b) => b.kind), ['plus', 'neutral', 'neutral']);
  const c0 = g.y(0.6639);
  assert.deepEqual(s.post.badges[0].img, [g.x(0.0294), c0 - g.h(0.0258), g.w(0.14), g.h(0.0724)]);
  assert.equal(s.post.badges[0].textY, c0 + g.h(0.0172));
  assert.equal(s.post.font, g.h(0.0286) + 'px belerenbsc');
  assert.ok(s.drawPre && s.drawPost);
});

test('planeswalker: empty cost widens its box; orig remembered from first empty one', () => {
  const card = pwCard({ planeswalker: { abilities: ['', '+1', '0', '-7'], abilityAdjust: [0, 0, 0, 0], count: 3 } });
  card.text.ability3.height = 0.05;
  const s = planeswalkerState(card);
  assert.ok(Math.abs(s.boxes.ability0.x - (0.18 - 0.044)) < 1e-12);
  assert.ok(Math.abs(s.boxes.ability0.width - (0.7467 + 0.044)) < 1e-12);
  assert.equal(s.boxes.ability1.x, 0.18);
  assert.equal(s.count, 4);
  assert.deepEqual(s.post.badges.map((b) => b.kind), ['plus', 'neutral', 'minus']);
  assert.equal(s.post.badges.length, 3); // ability0 has no cost -> no badge
});

test('planeswalker variants', () => {
  const tall = planeswalkerState(pwCard({ version: 'planeswalkerTall' }));
  assert.equal(tall.pre.mask, '/img/frames/planeswalker/tall/planeswalkerTallMaskRules.png');
  const g = geometry(pwCard());
  assert.equal(tall.post.badges[0].textY, g.y(0.5986) + g.h(0.0172));
  assert.equal(planeswalkerState(pwCard({ version: 'planeswalkerTransformFront' })).pre.mask, '/img/frames/planeswalker/transform/textFront.svg');
  const sdcc = planeswalkerState(pwCard({ version: 'planeswalkerSDCC15' }));
  assert.equal(sdcc.pre.rows.length, 0);
  assert.equal(sdcc.post.images.plus, '/img/frames/planeswalker/sdcc15/planeswalkerPlus.svg');
  const seventh = planeswalkerState(pwCard({ version: 'planeswalkerSeventh' }));
  assert.equal(seventh.pre.rows.length, 0);
  assert.equal(seventh.post.badges[0].textY, g.y(0.6639 + -40 / 2814) + g.h(0.0172));
  // inversion only honoured in 'saved' mode
  const inv = pwCard();
  inv.planeswalker.invert = true;
  assert.equal(planeswalkerState(inv, 'load').pre.lightColor, 'white');
  const saved = planeswalkerState(inv, 'saved');
  assert.equal(saved.pre.lightColor, 'black');
  assert.equal(saved.pre.darkColor, '#5b5b5b');
  assert.equal(saved.pre.lightToDark, '/img/frames/planeswalker/abilityLineOddDarkened.png');
  // missing ability box -> the old engine stops: nothing drawn, text untouched
  const broken = pwCard();
  delete broken.text.ability3;
  assert.equal(planeswalkerState(broken), null);
  const lay = getLayout(broken);
  assert.equal(lay.preFrame, undefined);
  assert.equal(lay.skipText, undefined);
});

test('planeswalker: pre-frame gated case-sensitively, post-frame case-insensitively', () => {
  const s = planeswalkerState(pwCard({ version: 'PlaneswalkerCustom' }));
  assert.equal(s.drawPre, false);
  assert.equal(s.drawPost, true);
});

test('planeswalker hooks draw through the assets/canvas stubs and cache their layers', async () => {
  const card = pwCard();
  const lay = getLayout(card);
  assert.equal(lay.name, 'Planeswalker');
  assert.equal(lay.skipText, undefined); // saved boxes already match the restack
  const env = fakeEnv(card);
  const target = fakeCanvas(env.W, env.H);
  await lay.preFrame(target.getContext('2d'), env);
  await lay.afterFrames(target.getContext('2d'), env);
  assert.ok(env.loaded.includes('/img/frames/planeswalker/text.svg'));
  assert.ok(env.loaded.includes('/img/frames/planeswalker/planeswalkerPlus.png'));
  assert.ok(env.fonts.includes('belerenbsc'));
  assert.equal(target.calls.filter((c) => c[0] === 'drawImage').length, 2);
  const n = env.loaded.length;
  await getLayout(card).preFrame(target.getContext('2d'), env);
  assert.equal(env.loaded.length, n, 'second render reuses the cached layer');
});

test('getLayout: moved boxes are skipped and redrawn via drawTextBox', async () => {
  const card = pwCard();
  card.text.ability1.y = 0.5; // out of step with the restack
  const drawn = [];
  const lay = getLayout(card, { drawTextBox: async (ctx, c, box) => { drawn.push([box.name, box.y, c.text.ability1.y]); } });
  assert.deepEqual([...lay.skipText], ['ability1']); // restack starts from ability0, so only ability1 moved
  assert.equal(lay.text.ability1.y, 0.6239 + 0.0974);
  assert.equal(card.text.ability1.y, 0.5, 'card not mutated');
  await lay.afterText({}, fakeEnv(card));
  assert.deepEqual(drawn.map((d) => d[0]), ['Ability 2']);
  assert.equal(drawn[0][2], 0.6239 + 0.0974);
  assert.equal(layoutText(card).ability1.y, 0.6239 + 0.0974);
});

// ---------------------------------------------------------------------------------------------
// saga
// ---------------------------------------------------------------------------------------------

test('roman numerals', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 9, 14].map(romanNumeral), ['I', 'II', 'III', 'IV', 'V', 'VI', 'IX', 'XIV']);
  assert.equal(romanNumeral(NaN), '');
  assert.equal(romanNumeral(0), 0);
});

test('saga: load mode shares heights by word count (reminder text not counted)', () => {
  const card = sagaCard();
  const h = wordCountHeights(card, card.saga);
  const max = 0.8481 - 0.2896;
  const counted = [card.text.ability0.text, card.text.ability1.text, card.text.ability2.text]
    .map((t) => t.replace(/\([^)]*\)/g, '').trim().split(/\s+/).length);
  assert.deepEqual(counted, [7, 9, 9]);
  const total = 25;
  const min = max * 0.15;
  const avail = max - min * 3;
  assert.ok(Math.abs(h[0] - (min + (7 / total) * avail)) < 1e-12);
  assert.equal(h[3], 0);
  const s = sagaState(card, 'load');
  const g = geometry(card);
  assert.equal(s.boxes.ability0.height, heightRoundTrip(h[0], g.height));
  assert.equal(s.boxes.ability1.y, 0.2896 + s.boxes.ability0.height);
  assert.equal(s.count, 3);
  // saved mode keeps the saved heights
  const saved = sagaState(card, 'saved');
  assert.equal(saved.boxes.ability0.height, 0.1699);
  assert.ok(s.draw);
});

test('saga: chapter marks, dividers, numbering across abilities', () => {
  const card = sagaCard({ saga: { abilities: ['2', '1', '1', '0'], count: 3 } });
  const s = sagaState(card, 'saved');
  const labels = s.ops.filter((o) => o.label !== undefined).map((o) => o.label);
  assert.deepEqual(labels, ['I', 'II', 'III', 'IV']);
  assert.equal(s.ops.filter((o) => o.divider).length, 3);
  // order: divider, its marks, next divider...
  assert.ok(s.ops[0].divider && !s.ops[1].divider && !s.ops[2].divider && s.ops[3].divider);
  const g = geometry(card);
  assert.equal(s.ops[0].divider[0], g.x(0.1));
  assert.equal(s.font, 'normal normal 550 ' + g.h(0.0324) + 'px plantinsemibold');
  // two marks centred on the box: offsets -step and +step
  const step = g.h(0.0358);
  assert.equal(s.ops[2].img[1] - s.ops[1].img[1], 2 * step);
  // old saga placement
  assert.equal(sagaState(sagaCard({ version: 'oldSaga' }), 'saved').ops[0].divider[0], g.x(0.1114));
});

test('saga: missing count keeps saved heights (old engine loop quirk)', () => {
  const card = sagaCard({ saga: { abilities: ['1', '1', '1', '0'] } });
  const s = sagaState(card, 'load');
  assert.equal(s.boxes.ability0.height, 0.1699);
});

// ---------------------------------------------------------------------------------------------
// class
// ---------------------------------------------------------------------------------------------

test('class: levels restacked, last level stretched, headers placed', () => {
  const card = classCard();
  const s = classState(card);
  const g = geometry(card);
  assert.equal(s.shown, 2);
  const h0 = heightRoundTrip(0.2097, 2814);
  const l1y = 0.1129 + (h0 + 0.0481);
  assert.equal(s.boxes.level1c.y, l1y);
  assert.ok(Math.abs(s.boxes.level1a.y - (l1y - 0.0361)) < 1e-12);
  const h1 = heightRoundTrip(0.209, 2814);
  const l2y = l1y + (h1 + 0.0481);
  assert.equal(s.boxes.level2c.y, l2y);
  assert.equal(s.boxes.level2c.height, 0.8368 - l2y);
  assert.equal(s.boxes.level3c.y, 2);
  assert.equal(s.headers.length, 2);
  assert.deepEqual(s.headers[0], [g.x(0.5014), g.y(l1y) - g.h(0.0481), g.w(0.422), g.h(0.0481)]);
  assert.equal(s.header, '/img/frames/class/header.png');
  assert.ok(s.draw);
  const gold = classState(classCard({ version: 'classStoneCutterDeluxe' }));
  assert.equal(gold.header, '/img/frames/custom/stoneCutter/stoneCutterDeluxe/class/headerGold.png');
  assert.equal(gold.headers[0][0], g.x(0.524));
  assert.equal(classState(classCard({ version: 'classicshifted' })).draw, false);
});

// ---------------------------------------------------------------------------------------------
// dungeon
// ---------------------------------------------------------------------------------------------

test('dungeon: load mode builds the built-in plan and replaces the text boxes', async () => {
  const card = base({ version: 'dungeon', onload: '/js/frames/versionDungeon.js', text: { title: { text: 'Lost Mine', x: 0, y: 0, width: 1, height: 0.1 }, dungeonRoom2: { text: 'Goblin Lair', x: 0.5 }, rules: { text: 'gone' } } });
  const s = dungeonState(card, 'load');
  assert.equal(s.rooms.length, 9);
  assert.deepEqual(s.rooms[0], [0, 0, 15, 1, 3, 11]);
  assert.equal(Object.keys(s.text).length, 10);
  assert.equal(s.text.title.text, 'Lost Mine');
  assert.equal(s.text.title.x, 0.0854);
  assert.equal(s.text.dungeonRoom2.text, 'Goblin Lair');
  assert.equal(s.text.dungeonRoom1.text, 'Room 1   {fontmplantin}{fontsize-8}Effect.'); // 2-high room: no line break
  assert.equal(s.text.dungeonRoom3.text, 'Room 3{lns}{fontmplantin}{fontsize-8}Effect.');
  const doors = parsePlan('0,0,16,2,3,11\n0,2,8,4,1.5,5.5\n8,2,8,4,0.5,4.5\n0,6,5,5,1.5\n5,6,6,5,0.5,3.5\n11,6,5,5,1.5\n0,11,8,4,3\n8,11,8,4,3\n0,15,16,4,7').reduce((n, r) => n + r.length - 4, 0);
  assert.equal(s.doors.length, doors + 1);
  assert.equal(s.doors.filter((d) => d.arrow).length, doors - 1); // bottom room and entrance have none
  const lay = getLayout(card);
  assert.deepEqual([...lay.skipText].sort(), ['dungeonRoom2', 'rules', 'title']);
  const drawn = [];
  const lay2 = getLayout(card, { drawTextBox: async (c, k, box) => drawn.push(box.name) });
  await lay2.afterText({}, fakeEnv(card));
  assert.equal(drawn.length, 10);
  assert.equal(drawn[0], 'Title');
  // saved mode: rooms rebuilt from the saved room boxes; built-in plan recognised (doors kept)
  const savedCard = base({ version: 'dungeon', onload: '/js/frames/versionDungeon.js', text: s.text });
  const back = dungeonState(savedCard, 'saved');
  assert.equal(back.text, null);
  assert.deepEqual(back.rooms, s.rooms);
  const env = fakeEnv(card);
  const target = fakeCanvas(env.W, env.H);
  await lay.afterWatermark(target.getContext('2d'), env);
  assert.ok(env.loaded.includes('/img/frames/dungeon/walls/textures/b.png'));
});

// ---------------------------------------------------------------------------------------------
// station
// ---------------------------------------------------------------------------------------------

test('station: squares, second-square height, text boxes', () => {
  const card = stationCard();
  const s = stationState(card, 'load');
  const g = geometry(card);
  const st = s.station;
  assert.equal(st.squares[1].y, 76);
  const sq2y = g.y(0.7) + 76 + 300 - g.y(0.83);
  assert.equal(st.squares[2].y, sq2y);
  const max = g.H - g.h(163 / 2100) - (g.y(0.83) + sq2y);
  assert.equal(st.squares[2].height, Math.max(50, max));
  assert.equal(st.squares[2].opacity, 0.2 + 0.2); // red: +0.20
  assert.deepEqual(s.squares[0], { x: g.x(0.18) - 214, y: g.y(0.7) + 76, w: 1714, h: 300, color: '#e6ecf2', alpha: 0.2 });
  assert.equal(s.boxes.ability1.x, 0.18 + (0 + 85 - 214) / 2010);
  assert.equal(s.boxes.ability1.y, 0.7 + (76 + 15) / 2814);
  assert.equal(s.boxes.ability2.width, ((1714 * 0.9) / 2010) * 0.865); // P/T present
  assert.equal(s.elements.length, 1); // no badge values; P/T plate only
  assert.equal(s.elements[0].label, '3/4');
  assert.equal(s.images.badge, '/img/frames/station/badges/a.png');
  assert.equal(stationState(card, 'saved').images.pt, '/img/frames/station/pt/r.png');
  assert.deepEqual(manaColors('{2}{R}{r}{G}'), ['r', 'g']);
});

test('station: badges need a digit; disabled first square', () => {
  const card = stationCard();
  card.station = { badgeValues: ['', '5+', 'x'], squares: { 1: { width: 1714, height: 300, x: 0, y: 76, enabled: true, color: '#0075be', opacity: 0.33 }, 2: { width: 1714, height: 250, x: 0, y: 0, enabled: true, color: '#0075be', opacity: 0.4 } }, ptSettings: { fontSize: 0.032, width: 306, height: 148, x: 0, y: 0 }, disableFirstAbility: true, colorModes: { 1: 'blue', 2: 'blue' }, badgeColorMode: 'blue' };
  const s = stationState(card, 'saved');
  assert.equal(s.squares.length, 1); // first square disabled
  assert.equal(s.station.squares[1].opacity, 0.35); // slider step
  assert.equal(s.elements.filter((e) => e.kind === 'badge').length, 1);
  assert.equal(s.elements[0].label, '5+');
  assert.equal(s.boxes.ability1.x, 0.087);
  assert.equal(s.boxes.ability1.width, 0.825);
  assert.equal(s.images.badge, '/img/frames/station/badges/u.png');
  // merged default badge settings when missing: x falls back to -81
  const g = geometry(card);
  assert.equal(s.elements[0].img[0], g.x(0.18) + (0 - 214) - 81);
});

test('station hook draws squares then badges', async () => {
  const card = stationCard();
  const lay = getLayout(card);
  assert.ok(lay.afterFrames);
  assert.deepEqual([...lay.skipText], ['ability1', 'ability2']);
  const env = fakeEnv(card);
  const target = fakeCanvas(env.W, env.H);
  await lay.afterFrames(target.getContext('2d'), env);
  assert.equal(target.calls.filter((c) => c[0] === 'drawImage').length, 2);
  assert.ok(env.loaded.includes('/img/frames/station/pt/a.png'));
});

// ---------------------------------------------------------------------------------------------
// QR code
// ---------------------------------------------------------------------------------------------

test('qr: nothing in load mode or with the placeholder; drawn in saved mode', async () => {
  const card = base({ version: 'customQRCodeDeckCover', onload: '/js/frames/versionQRCode.js', qrCode: { x: 0.36, y: 0.73, size: 0.2, fgColor: '#fff', fgAlpha: 1, bgColor: '#000', bgAlpha: 0, padding: 0, url: 'https://example.com/deck' }, text: {} });
  assert.equal(getLayout(card).afterFrames, undefined);
  assert.equal(qrState(Object.assign({}, card, { qrCode: Object.assign({}, card.qrCode, { url: 'https://cardconjurer.com/' }) }), 'saved'), null);
  const s = qrState(card, 'saved');
  const g = geometry(card);
  assert.equal(s.size, g.h(0.2));
  assert.equal(s.x, g.w(0.36));
  const lay = getLayout(card, { mode: 'saved' });
  const env = fakeEnv(card);
  const target = fakeCanvas(env.W, env.H);
  await lay.afterFrames(target.getContext('2d'), env);
  assert.equal(target.calls.filter((c) => c[0] === 'drawImage').length, 1);
});

test('qr encoder: capacities, format bits, alignment, RS', () => {
  assert.equal(dataCodewords(1, 'L'), 19);
  assert.equal(dataCodewords(1, 'H'), 9);
  assert.equal(dataCodewords(5, 'Q'), 62);
  assert.equal(dataCodewords(10, 'M'), 216);
  assert.equal(dataCodewords(40, 'L'), 2956);
  assert.equal(dataCodewords(40, 'H'), 1276);
  assert.equal(formatBits('L', 0), 0b111011111000100);
  assert.equal(formatBits('M', 0), 0b101010000010010);
  assert.deepEqual(alignmentPositions(2), [6, 18]);
  assert.deepEqual(alignmentPositions(7), [6, 22, 38]);
  assert.deepEqual(alignmentPositions(32), [6, 34, 60, 86, 112, 138]);
  // 'HELLO WORLD' 1-M data codewords -> known EC codewords (ISO 18004 annex example)
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual(rsRemainder(data, 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  const q = encodeQR('https://cardconjurer.com/');
  assert.equal(q.version, 2);
  assert.equal(q.size, 25);
  assert.equal(q.modules[0], 1); // finder corner
  assert.equal(q.modules[(q.size - 8) * q.size + 8], 1); // dark module
});

const QR_LIB = '/opt/node22/lib/node_modules/npm/node_modules/qrcode-terminal/vendor/QRCode/';
test('qr encoder matches an independent implementation for every mask', { skip: !existsSync(QR_LIB + 'index.js') }, () => {
  const require = createRequire(import.meta.url);
  const QRCode = require(QR_LIB + 'index.js');
  const ECL = require(QR_LIB + 'QRErrorCorrectLevel.js');
  const texts = ['https://example.com/decks/12345', 'a'.repeat(150), 'b'.repeat(700)];
  for (const level of ['L', 'M', 'Q', 'H']) {
    for (const t of texts) {
      for (let mask = 0; mask < 8; mask++) {
        const mine = encodeQR(t, level, { mask });
        const other = new QRCode(mine.version, ECL[level]);
        other.addData(t);
        other.makeImpl(false, mask);
        for (let y = 0; y < mine.size; y++) {
          for (let x = 0; x < mine.size; x++) {
            assert.equal(mine.modules[y * mine.size + x], other.modules[y][x] ? 1 : 0, `${level} ${t.length} mask ${mask} at ${x},${y}`);
          }
        }
      }
    }
  }
});

// ---------------------------------------------------------------------------------------------
// misc
// ---------------------------------------------------------------------------------------------

test('layouts that need nothing extra, and cards without a layout script', () => {
  for (const onload of ['/js/frames/versionMysticalArchiveJP.js', '/js/frames/versionNeoBasics.js', '/js/frames/versionPlaneswalkerBoxTopper.js', null]) {
    const lay = getLayout(base({ version: 'x', onload, text: {} }));
    assert.equal(lay.preFrame || lay.afterFrames || lay.afterWatermark || lay.afterText, undefined);
  }
  assert.deepEqual(impliedManaSymbols({ onload: '/js/frames/versionNeoBasics.js' }), ['/js/frames/manaSymbolsMysticalArchiveJP.js']);
  assert.deepEqual(impliedManaSymbols({ onload: '/js/frames/versionSaga.js' }), []);
  assert.ok(LAYOUT_SCRIPTS.Station);
  // a planeswalker-version card without the script gets nothing
  const noScript = pwCard({ onload: null });
  assert.equal(getLayout(noScript).preFrame, undefined);
});

test('dungeon: card.dungeon.sfPlan / sfColor drive the walls in both modes (defaults otherwise)', async () => {
  const { DEFAULT_PLAN, roomBoxes, planRooms, wallColor } = await import('../layouts/dungeon.js');
  const { fillStationDefaults } = await import('../layouts/station.js');
  assert.equal(typeof fillStationDefaults, 'function');
  assert.equal(typeof roomBoxes, 'function');
  const plan = '0,0,16,8,4\n0,8,16,9';
  const rooms = planRooms(plan);
  assert.equal(rooms.length, 2);
  const card = base({ version: 'dungeon', onload: '/js/frames/versionDungeon.js', dungeon: { sfPlan: plan, sfColor: 'g' }, text: { title: { text: 'Pit' }, dungeonRoom1: { text: 'Kept', x: 0.1, y: 0.2, width: 0.3, height: 0.1 } } });
  const load = dungeonState(card, 'load');
  assert.deepEqual(load.rooms, rooms);
  assert.equal(load.texture, 'G');
  assert.deepEqual(Object.keys(load.text).sort(), ['dungeonRoom1', 'dungeonRoom2', 'title']);
  assert.equal(load.text.dungeonRoom1.text, 'Kept');
  const saved = dungeonState(card, 'saved');
  assert.deepEqual(saved.rooms, rooms);
  assert.equal(saved.text, null, 'saved mode keeps the saved boxes');
  assert.equal(saved.doors.length, 2, 'one doorway from the plan plus the entrance');
  // no plan / a broken plan / an unknown colour: the built-in plan and black walls
  const plain = base({ version: 'dungeon', onload: '/js/frames/versionDungeon.js', dungeon: { sfPlan: '1,2,x', sfColor: 'purple' }, text: {} });
  const d = dungeonState(plain, 'load');
  assert.deepEqual(d.rooms, parsePlan(DEFAULT_PLAN));
  assert.equal(d.texture, 'B');
  assert.equal(wallColor({}), 'B');
  assert.equal(planRooms(''), null);
});

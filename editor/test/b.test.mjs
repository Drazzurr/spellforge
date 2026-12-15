// Unit tests of EDITOR-B's pure helpers (node --test editor/test/b.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  ADD_BUTTONS, doubleClickTarget, moveItem, indexAtY, legacyAutoFrameOff, effectiveAutoFrame,
  autoFrameSignature, autoFrameTrigger, layerLabel, layerThumbs, maskOptions, selectedPreviewText,
  frameListSignature, packSearchIndex, versionEnabled, assignCard, autoFrameMenu, removeFrame, addFrame,
} from '../tab-frame.js';
import {
  PARTS, ensureOgBounds, layerEditorValues, applyLayerField, removeMaskByName, textboxEditorValues, imageUrlFor, num,
} from '../popups.js';
import { normalizeRarity, setSymbolUrl, zoomPercent, setSymbolInputs } from '../tab-setsymbol.js';
import { loreOptions, watermarkSourceFor, watermarkInputs, LORE_WATERMARKS } from '../tab-watermark.js';
import {
  toggleStarDotText, toggleStarDotCard, collectorDefaults, applyCollectorDefaults, serialDefaults, INFO_FIELDS,
} from '../tab-collector.js';
import {
  LAYOUT_TABS, layoutKeyFor, planeswalkerDefaults, ensurePlaneswalker, sagaDefaults, sagaInputs, STRETCH, stretchChange,
  stretchValues, applyStretch, ensureStation, stationAutoColors, setSquareMode, stationInputs, applyStationField,
  resetStation, DUNGEON_PLAN, dungeonRooms, applyDungeonPlan, qrDefaults, applyQrUrl, qrInputValue,
} from '../tab-layouts.js';
import { maskRect } from '../../engine/frames.js';
import { applyPlaneswalkerInputs, planeswalkerInputs } from '../../engine/catalog/layout-data.js';
import { inheritStretch } from '../../engine/catalog/catalog.js';
import { PLACEHOLDER_URL } from '../../engine/layouts/qrcode.js';
import { createStore } from '../state.js';

const card = (extra = {}) => ({ width: 2010, height: 2814, marginX: 0, marginY: 0, frames: [], text: {}, ...extra });

// ------------------------------------------------------------------------------- frame tab

test('layer reorder moves one item and clamps the target', () => {
  assert.deepEqual(moveItem(['a', 'b', 'c', 'd'], 0, 2), ['b', 'c', 'a', 'd']);
  assert.deepEqual(moveItem(['a', 'b', 'c', 'd'], 3, 0), ['d', 'a', 'b', 'c']);
  assert.deepEqual(moveItem(['a', 'b', 'c'], 1, 9), ['a', 'c', 'b']);
  assert.deepEqual(moveItem(['a', 'b'], 5, 0), ['a', 'b']);
  const l = ['x', 'y'];
  assert.equal(moveItem(l, 0, 1), l, 'in place');
});

test('row under the pointer', () => {
  const rows = [{ top: 0, bottom: 50 }, { top: 56, bottom: 106 }, { top: 112, bottom: 162 }];
  assert.equal(indexAtY(rows, -10), 0);
  assert.equal(indexAtY(rows, 10), 0);
  assert.equal(indexAtY(rows, 60), 1);
  assert.equal(indexAtY(rows, 53), 2, 'in a gap: the row past it (last fallback)');
  assert.equal(indexAtY(rows, 500), 2);
  assert.equal(indexAtY([], 5), -1);
});

test('double click modifiers pick the Add button', () => {
  assert.equal(doubleClickTarget({}), 'addToFull');
  assert.equal(doubleClickTarget({ shiftKey: true }), 'addToRightHalf');
  assert.equal(doubleClickTarget({ ctrlKey: true }), 'addToLeftHalf');
  assert.equal(doubleClickTarget({ altKey: true }), 'addToMiddleThird');
  assert.deepEqual(ADD_BUTTONS.map((b) => b[0]), ['addToFull', 'addToRightHalf', 'addToLeftHalf', 'addToMiddleThird', 'addToTopHalf', 'addToBottomHalf']);
  assert.equal(ADD_BUTTONS[1][2][0].src, '/img/frames/maskRightHalf.png');
});

test('auto-frame: legacy special cards are off, a card style wins', () => {
  assert.equal(legacyAutoFrameOff(card({ version: 'transformFront' })), true);
  assert.equal(legacyAutoFrameOff(card({ version: 'm15Regular', frames: [{ src: '/img/frames/m15/ciPips/w.png' }] })), true);
  assert.equal(legacyAutoFrameOff(card({ version: 'm15Regular', sfDFC: true })), true);
  assert.equal(legacyAutoFrameOff(card({ version: 'm15Regular' })), false);
  assert.equal(effectiveAutoFrame(card({ version: 'saga' }), 'M15Regular-1'), 'false');
  assert.equal(effectiveAutoFrame(card({ version: 'saga', sfAutoFrame: 'M15Regular-1' }), 'false'), 'M15Regular-1');
  assert.equal(effectiveAutoFrame(card({ version: 'm15Regular' }), 'Seventh'), 'Seventh');
  assert.equal(effectiveAutoFrame(card(), null), 'false');
});

test('auto-frame trigger: rebuild only when what it reads changes, with a real style', () => {
  const c = card({ text: { mana: { text: '{W}' }, type: { text: 'Creature — Cat' }, pt: { text: '2/2' } } });
  const first = autoFrameTrigger(null, c, 'M15Regular-1', true);
  assert.equal(first.rebuild, false, 'first look never rebuilds');
  assert.equal(autoFrameTrigger(first.sig, c, 'M15Regular-1', true).rebuild, false, 'nothing changed');
  c.text.mana.text = '{U}';
  const t = autoFrameTrigger(first.sig, c, 'M15Regular-1', true);
  assert.equal(t.rebuild, true, 'colour change');
  c.text.type.text = 'Enchantment Creature — Cat';
  assert.equal(autoFrameTrigger(t.sig, c, 'false', true).rebuild, false, 'auto-frame off');
  const s1 = autoFrameSignature(c, 'M15Regular-1', true);
  assert.notEqual(s1, autoFrameSignature(c, 'M15Regular-1', false), 'Nyx option is part of it');
  assert.equal(autoFrameTrigger(s1, c, 'M15Regular-1', false).rebuild, true);
  c.text.rules = { text: 'Flying' };
  assert.equal(autoFrameTrigger(autoFrameSignature(c, 'M15Regular-1', true), c, 'M15Regular-1', true).rebuild, false, 'rules text is not read');
});

test('auto-frame menu: Disabled first, headings disabled, 21 styles', () => {
  const m = autoFrameMenu();
  assert.deepEqual(m[0], ['false', 'Disabled']);
  assert.equal(m.filter((o) => o[0] !== null && o[0] !== 'false').length, 21);
  assert.deepEqual(m.filter((o) => o[0] === null).map((o) => o[1]), ['Showcase frames', 'Alternative Layouts', 'Redone frames', 'Custom frames']);
});

test('layer list labels, thumbnails, signature', () => {
  const l = { name: 'White Frame', src: '/img/frames/m15/regular/m15FrameW.png', masks: [{ src: '/img/frames/m15/regular/m15MaskPinline.png', name: 'Pinline' }] };
  assert.equal(layerLabel(l), 'White Frame, Pinline');
  assert.deepEqual(layerThumbs(l), { frame: '/img/frames/m15/regular/m15FrameWThumb.png', mask: '/img/frames/m15/regular/m15MaskPinlineThumb.png' });
  assert.equal(layerThumbs({ name: 'u', src: 'data:image/png;base64,AA', masks: [] }).frame, 'data:image/png;base64,AA');
  assert.equal(layerThumbs({ src: '/x.png', masks: [{ src: '/img/frames/maskRightHalf.png', name: 'Right Half' }] }).mask, '/img/black.png');
  assert.equal(layerThumbs({ src: '/x.png', noThumb: true }).frame, '/x.png');
  const a = frameListSignature([l]);
  assert.equal(a, frameListSignature([JSON.parse(JSON.stringify(l))]));
  assert.notEqual(a, frameListSignature([{ ...l, masks: [] }]));
});

test('mask picker options and the selected line', () => {
  const f = { name: 'Frame', masks: [{ src: '/a/maskA.png', name: 'A' }, { src: '/a/maskB.svg', name: 'B' }] };
  assert.deepEqual(maskOptions(f).map((o) => [o.name, o.maskIndex]), [['No Mask', 0], ['A', 1], ['B', 2]]);
  assert.equal(maskOptions(f)[2].thumb, '/a/maskBThumb.png');
  const nd = { ...f, noDefaultMask: true };
  assert.deepEqual(maskOptions(nd).map((o) => [o.name, o.maskIndex]), [['A', 0], ['B', 1]]);
  assert.equal(selectedPreviewText(f, 0), '(Selected: Frame, No Mask)');
  assert.equal(selectedPreviewText(nd, 1), '(Selected: Frame, B)');
});

test('assignCard keeps the card object and the kept fields', () => {
  const frames = [{ name: 'x' }];
  const t = { a: 1, gone: 2, frames };
  const r = assignCard(t, { a: 3, b: 4, frames: [] }, ['frames']);
  assert.equal(r, t);
  assert.deepEqual(t, { a: 3, b: 4, frames });
});

test('a hand edit turns auto-frame off for that card, in the same update', () => {
  const store = createStore({ storage: null, document: null, setTimeout: () => 0, clearTimeout: () => {} });
  store.replace(card({ sfAutoFrame: 'M15Regular-1', frames: [{ name: 'a' }, { name: 'b' }] }), { history: false });
  let calls = 0;
  store.on('change', () => calls++);
  removeFrame(store, 1);
  assert.equal(calls, 1);
  assert.equal(store.card.sfAutoFrame, 'false');
  assert.equal(store.settings.autoFrame, 'false');
  store.replace(card({ sfAutoFrame: 'M15Regular-1', sfFrameStyle: 'mine', frames: [{ name: 'a' }] }), { history: false });
  removeFrame(store, 0);
  assert.equal(store.card.sfAutoFrame, 'M15Regular-1', 'My Frames styles keep their setting');
});

test('frame edits are hand edits (source edit, parts.frames); re-listing layers is not', () => {
  const store = createStore({ storage: null, document: null, setTimeout: () => 0, clearTimeout: () => {} });
  store.replace(card({ frames: [{ name: 'a' }, { name: 'b' }] }), { history: false });
  const seen = [];
  store.on('change', (i) => seen.push(i));
  removeFrame(store, 0);
  assert.deepEqual(store.card.frames.map((f) => f.name), ['b']);
  assert.equal(seen[0].source, 'edit');
  assert.equal(seen[0].parts.frames, true);
  assert.equal(seen[0].parts.all, false);
  removeFrame(store, 7);
  assert.equal(seen.length, 1, 'out of range: no change');
  addFrame(store, [], true); // a card restoring its layers: nothing added
  assert.equal(store.card.frames.length, 1);
});

test('versionEnabled', () => {
  assert.equal(versionEnabled(null), false);
  assert.equal(versionEnabled({ versionButton: false, version: { kind: 'recorded' } }), false);
  assert.equal(versionEnabled({ versionButton: true, version: { kind: 'none' } }), false);
  assert.equal(versionEnabled({ versionButton: true, version: { kind: 'recorded' } }), true);
});

// ------------------------------------------------------------------------- frame image editor

test('frame image editor: fields, ogBounds and the mask rectangle', () => {
  const c = card();
  const layer = { name: 'Frame', src: '/f.png', masks: [{ name: 'Pinline', src: '/m.png' }] };
  assert.equal(ensureOgBounds(layer), true);
  assert.deepEqual(layer.bounds, {});
  assert.deepEqual(layer.ogBounds, {});
  assert.equal(ensureOgBounds(layer), false);
  const v0 = layerEditorValues(layer, c);
  assert.deepEqual([v0.x, v0.y, v0.width, v0.height, v0.opacity], [0, 0, 2010, 2814, 100]);
  assert.equal(applyLayerField(layer, 'x', '201', c), true);
  assert.equal(applyLayerField(layer, 'width', '1005', c), true);
  assert.equal(applyLayerField(layer, 'height', 'abc', c), false);
  assert.equal(layer.bounds.x, 0.1);
  assert.equal(layer.bounds.width, 0.5);
  // ogBounds stays what it was when the layer was first edited: its masks move and scale with it
  const r = maskRect(layer, { width: 2010, height: 2814, marginX: 0, marginY: 0 });
  assert.deepEqual([Math.round(r.x), Math.round(r.w), Math.round(r.h)], [201, 1005, 2814]);
  assert.deepEqual(layer.ogBounds, {}, 'original bounds untouched by edits');
  // opacity 0 stays 0, clamps, HSL rounds and clamps
  applyLayerField(layer, 'opacity', '0', c);
  assert.equal(layerEditorValues(layer, c).opacity, 0);
  applyLayerField(layer, 'opacity', '150', c);
  assert.equal(layer.opacity, 100);
  applyLayerField(layer, 'hslHue', '200.4', c);
  assert.equal(layer.hslHue, 180);
  assert.equal(removeMaskByName(layer, 'Pinline'), true);
  assert.equal(removeMaskByName(layer, 'Pinline'), false);
  assert.deepEqual(layer.masks, []);
});

test('textbox editor values and parts', () => {
  assert.deepEqual(textboxEditorValues({ x: 0.1, y: 0.5, width: 0.8, height: 0.1 }, card()), { x: 201, y: 1407, width: 1608, height: 281 });
  assert.equal(PARTS.corners.frames, undefined, 'corners are not a hand edit of the layers');
  assert.equal(PARTS.setSymbol.art, true);
  assert.equal(num(''), null);
  assert.equal(num('3.5'), 3.5);
});

test('image addresses: local art, proxy, data', () => {
  assert.equal(imageUrlFor('my/pic.png'), '/local_art/my/pic.png');
  assert.equal(imageUrlFor('data:image/png;base64,AA'), 'data:image/png;base64,AA');
  assert.equal(imageUrlFor('https://x.test/a.png', { noProxy: true }), 'https://x.test/a.png');
  assert.equal(imageUrlFor('https://x.test/a.png', { noProxy: false }), 'https://corsproxy.io/?url=https%3A%2F%2Fx.test%2Fa.png');
  assert.equal(imageUrlFor('  '), '');
});

// -------------------------------------------------------------------- set symbol, watermark

test('set symbol addresses', () => {
  assert.equal(normalizeRarity('Uncommon'), 'u');
  assert.equal(normalizeRarity('mythic'), 'm');
  assert.equal(normalizeRarity(''), 'c');
  assert.equal(setSymbolUrl('', ''), '/img/setSymbols/official/cmd-c.svg');
  assert.equal(setSymbolUrl('TSB', 'rare'), '/img/setSymbols/official/tsp-r.svg');
  assert.equal(setSymbolUrl('a22', 'm'), '/img/setSymbols/custom/a22-m.png');
  assert.equal(setSymbolUrl('cc', 'c'), '/img/setSymbols/custom/cc-c.svg');
  assert.match(setSymbolUrl('dmu', 'r', 'gatherer'), /^https:\/\/gatherer\.wizards\.com\/.*set=dmu&size=large&rarity=r$/);
  assert.equal(setSymbolUrl('dmu', 'r', 'hexproof', { noProxy: true }), 'https://api.hexproof.io/symbols/set/dmu/r');
  assert.equal(zoomPercent(0.123456), '12.346');
  const v = setSymbolInputs(card({ setSymbolX: 0.5, setSymbolY: 0.25, setSymbolZoom: 0.5, setSymbolBounds: { outlineWidth: 10 / 2814, outlineColor: '#ff0000' } }));
  assert.deepEqual(v, { x: 1005, y: 704, zoom: '50', outline: 10, outlineColor: '#ff0000' });
});

test('watermark lists and fields', () => {
  const opts = loreOptions();
  assert.deepEqual(opts[0], [null, 'None']);
  assert.equal(opts.filter((o) => o[0] === null).length, LORE_WATERMARKS.length + 1);
  assert.ok(opts.every((o) => o[0] === null || /^\/img\/watermarks\/.+\.svg$/.test(o[0])));
  assert.equal(watermarkSourceFor('DMU'), 'https://cdn.jsdelivr.net/npm/keyrune/svg/dmu.svg');
  assert.equal(watermarkSourceFor('/img/x.svg'), '/img/x.svg');
  assert.deepEqual(watermarkInputs(card({ watermarkX: 0.1, watermarkY: 0.1, watermarkZoom: 2, watermarkOpacity: 0 })), { x: 201, y: 281, zoom: '200', opacity: '0' });
  assert.equal(watermarkInputs(card()).opacity, '40');
});

// ------------------------------------------------------------------------------- collector

test('collector: star / dot, defaults, serial placement', () => {
  assert.equal(toggleStarDotText('0001 R*'), '0001 R • ');
  assert.equal(toggleStarDotText('0001 R • EN'), '0001 R*EN');
  const c = card({ bottomInfo: { top: { text: '{elemidinfo-number} • {elemidinfo-rarity}' }, wotc: { text: 'NOT FOR SALE' } } });
  toggleStarDotCard(c);
  assert.equal(c.bottomInfo.top.text, '{elemidinfo-number}*{elemidinfo-rarity}');
  assert.deepEqual(collectorDefaults(null, 2026), { infoNumber: '2026', infoRarity: 'P', infoSet: 'MTG', infoLanguage: 'EN', infoNote: '', infoYear: '2026', starDot: false });
  const saved = { number: '7', rarity: 'M', setCode: 'ABC', lang: 'DE', note: 'hi', starDot: true };
  const d = applyCollectorDefaults(card({ bottomInfo: { a: { text: 'x • y' } } }), saved, 2026);
  assert.deepEqual([d.infoNumber, d.infoRarity, d.infoSet, d.infoLanguage, d.infoNote, d.bottomInfo.a.text], ['7', 'M', 'ABC', 'DE', 'hi', 'x*y']);
  assert.deepEqual(serialDefaults(card()), { serialX: 172, serialY: 1383, serialScale: 1 });
  assert.deepEqual(serialDefaults(card({ marginX: 0.1, marginY: 0.1 })), { serialX: 373, serialY: 1664, serialScale: 1 });
  assert.equal(Object.keys(INFO_FIELDS).length, 7);
});

// ---------------------------------------------------------------------------------- layouts

test('layout tab per version script', () => {
  assert.equal(layoutKeyFor({ onload: '/js/frames/versionSaga.js' }), 'saga');
  assert.equal(layoutKeyFor({ onload: '/js/frames/versionMysticalArchiveJPHorizontal.js' }), 'mysticalArchiveHorizontal');
  assert.equal(layoutKeyFor({ onload: '/js/frames/versionQRCode.js' }), 'qrCode');
  assert.equal(layoutKeyFor({ onload: '' }), null);
  assert.equal(layoutKeyFor({}), null);
  assert.equal(Object.keys(LAYOUT_TABS).length, 9);
});

test('planeswalker inputs round trip', () => {
  assert.deepEqual(planeswalkerDefaults('planeswalkerCompleated').abilities, ['+1', '0', '-7', '']);
  const c = card({ version: 'planeswalker', text: {} });
  for (let i = 0; i < 4; i++) c.text[`ability${i}`] = { text: '', x: 0.18, y: 0.6, width: 0.7, height: 0.1 };
  ensurePlaneswalker(c);
  applyPlaneswalkerInputs(c, { heights: ['281', '281', '0', '0'], costs: ['+1', '', '0', ''], shifts: [0, 14, 0, 0] });
  assert.equal(c.planeswalker.count, 2);
  assert.equal(c.text.ability1.y, c.text.ability0.y + c.text.ability0.height);
  const back = planeswalkerInputs(c);
  assert.deepEqual(back.heights, [281, 281, 0, 0]);
  assert.deepEqual(back.costs, ['+1', '', '0', '']);
  assert.deepEqual(back.shifts, [0, 14, 0, 0]);
});

test('saga inputs and defaults', () => {
  assert.equal(sagaDefaults('oldSaga').x, 0.1114);
  const c = card({ version: 'saga', text: { ability0: { y: 0.2, height: 0.1 }, ability1: { y: 0.3, height: 0.2 } } });
  const v = sagaInputs(c);
  assert.deepEqual(v.map((r) => r.height), [281, 563, 0, 0]);
  assert.deepEqual(v.map((r) => r.chapters), [1, 1, 1, 0]);
});

test('frame stretching (Mystical Archive, Kamigawa basics)', () => {
  const stretch = () => [{ change: [0, 0] }, { change: [0, 0] }, { change: [0, 0] }, { change: [0, 0] }];
  const c = card({ frames: [{ src: '/img/frames/neo/basics/w.png', stretch: stretch() }, { src: '/img/frames/other.png' }], text: { title: { height: 0.1 } } });
  assert.deepEqual(stretchValues(c, 'neoBasics'), [330]);
  assert.equal(applyStretch(c, 'neoBasics', 0, '540'), true);
  assert.deepEqual(c.frames[0].stretch.map((s) => s.change), Array(4).fill([0, 0.1]));
  assert.ok(Math.abs(c.text.title.height - (0.1 + 500 / 2100)) < 1e-12);
  assert.deepEqual(stretchValues(c, 'neoBasics'), [540]);
  assert.equal(applyStretch(card(), 'neoBasics', 0, '540'), false, 'no stretch frame: nothing');
  const ma = card({ frames: [{ src: '/img/frames/mysticalArchive/Archive/jp/w.png', stretch: stretch() }], text: { title: {}, type: {} } });
  applyStretch(ma, 'mysticalArchive', 1, '556');
  assert.deepEqual(ma.frames[0].stretch[1].change, [0.1, 0]);
  assert.deepEqual(ma.frames[0].stretch[0].change, [0, 0]);
  assert.ok(Math.abs(ma.text.type.width - (0.1 + 430 / 1500)) < 1e-12);
  assert.deepEqual(stretchValues(ma, 'mysticalArchive'), [270, 556]);
  assert.deepEqual(stretchChange(STRETCH.mysticalArchiveHorizontal.inputs[0], 420), [0.1, 0]);
  // Card Conjurer sizes the horizontal bars' text boxes before it looks for frames
  const h = card({ frames: [], text: { title: { width: 0.2 }, type: {} } });
  assert.equal(applyStretch(h, 'mysticalArchiveHorizontal', 0, '420'), true);
  assert.ok(Math.abs(h.text.title.width - (0.1 + 270 / 1500)) < 1e-12);
});

test('a frame added from a pack comes in with the stretch its folder already has on the card', () => {
  const st = (d) => [{ name: 'a', targets: [1], change: [0, d] }, { name: 'b', targets: [2], change: [0, d] }];
  const c = card({ frames: [{ src: '/img/frames/neo/basics/w.svg', stretch: st(0.1) }] });
  const added = [{ src: '/img/frames/neo/basics/u.svg', stretch: st(0) }, { src: '/img/frames/other/x.png' }];
  inheritStretch(c, added);
  assert.deepEqual(added[0].stretch.map((e) => e.change), [[0, 0.1], [0, 0.1]]);
  assert.equal(added[0].stretch[0].name, 'a');
  assert.notEqual(added[0].stretch[0].change, c.frames[0].stretch[0].change, 'copied, not shared');
  const other = [{ src: '/img/frames/mysticalArchive/jp/w.svg', stretch: st(0) }];
  inheritStretch(c, other);
  assert.deepEqual(other[0].stretch[0].change, [0, 0], 'another folder: unchanged');
});

test('station: auto colours, square modes, fields, reset', () => {
  const c = card({ version: 'stationRegular', text: { mana: { text: '{2}{U}' } } });
  ensureStation(c);
  assert.equal(c.station.colorModes[1], 'auto');
  assert.equal(stationAutoColors(c), true);
  assert.equal(c.station.squares[1].color, '#0075be');
  assert.ok(Math.abs(c.station.squares[2].opacity - 0.4) < 1e-9, 'second square: first opacity plus the colour offset');
  assert.equal(stationAutoColors(c), false, 'nothing left to change');
  c.text.mana.text = '{W}{B}';
  stationAutoColors(c);
  assert.equal(c.station.squares[1].color, '#bc932e');
  setSquareMode(c, 'black');
  assert.equal(c.station.squares[1].color, '#272624');
  assert.equal(c.station.squares[1].opacity, 0.2);
  assert.ok(Math.abs(c.station.squares[2].opacity - 0.35) < 1e-9);
  setSquareMode(c, 'custom');
  applyStationField(c, 'color', '#123456');
  assert.equal(c.station.squares[2].color, '#123456');
  applyStationField(c, 'x', '10');
  applyStationField(c, 'y', '-20');
  applyStationField(c, 'badge1', '5');
  const v = stationInputs(c);
  assert.deepEqual([v.x, v.y, v.badge1, v.squareMode, v.color], [10, -20, '5', 'custom', '#123456']);
  applyStationField(c, 'disable', true);
  resetStation(c);
  assert.equal(c.station.badgeValues[1], '5', 'badges kept');
  assert.equal(c.station.disableFirstAbility, true, 'disable kept');
  assert.equal(c.station.colorModes[1], 'auto');
  assert.equal(stationInputs(card()).width, 1714, 'a card without station shows the defaults');
});

test('dungeon plan: rooms, kept words, saved plan and colour', () => {
  assert.equal(dungeonRooms(''), null);
  assert.equal(dungeonRooms('0,0,16'), null, 'half-typed line');
  assert.equal(dungeonRooms(DUNGEON_PLAN).length, 9);
  const c = card({ version: 'dungeon', text: { dungeonRoom1: { text: 'Kept' }, other: { text: 'gone' } } });
  assert.equal(applyDungeonPlan(c, '0,0,16,4\n0,4,16,6,3', 'R'), true);
  assert.deepEqual(Object.keys(c.text), ['title', 'dungeonRoom1', 'dungeonRoom2']);
  assert.equal(c.text.dungeonRoom1.text, 'Kept');
  assert.match(c.text.dungeonRoom2.text, /^Room 2/);
  assert.equal(c.dungeon.sfPlan, '0,0,16,4\n0,4,16,6,3');
  assert.equal(c.dungeon.sfColor, 'R');
  assert.equal(applyDungeonPlan(c, 'x', 'R'), false);
});

test('QR code address is stored on the card', () => {
  const c = card();
  assert.equal(qrInputValue(c), '');
  applyQrUrl(c, ' https://example.test/deck ');
  assert.deepEqual({ ...c.qrCode, url: undefined }, { ...qrDefaults(), url: undefined });
  assert.equal(c.qrCode.url, 'https://example.test/deck');
  assert.equal(qrInputValue(c), 'https://example.test/deck');
  applyQrUrl(c, '');
  assert.equal(c.qrCode.url, PLACEHOLDER_URL);
  assert.equal(qrInputValue(c), '');
});

// ------------------------------------------------------------------- catalog (when available)

const CC = '/home/claude/joshbirnholz/cardconjurer';
test('pack search covers every pack once', { skip: !fs.existsSync(CC) && 'Card Conjurer checkout not found' }, async () => {
  const { buildCatalogFromDir } = await import('../../engine/catalog/node.js');
  const cat = await buildCatalogFromDir(CC);
  const idx = packSearchIndex(cat);
  const ids = idx.map((e) => e.packId);
  assert.equal(new Set(ids).size, ids.length, 'no pack twice');
  assert.ok(idx.length > 300);
  for (const e of idx) assert.ok(cat.packs[e.packId]);
  const names = idx.map((e) => e.label);
  assert.equal(new Set(names).size, names.length, 'labels tell repeated names apart');
});

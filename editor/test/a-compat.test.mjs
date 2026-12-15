// Unit tests of EDITOR-A's compatibility layer and tab helpers (node --test editor/test/).
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  cardName, toggleTag, ADDED_TEXTBOXES, addTextboxTo, cardFileEntries, numberedKey, importOptionLabel, scryfallSearchURL,
  printedCollectorNumber, saveReplacer, serializeCard, prepareOpenedCard, needsCompacting, ART_KEEP_CHARS, installCompat,
} from '../compat.js';
import { sizeToApply, settleSize, pickerSignature } from '../tab-text.js';
import { artFieldValues, artChoices, artChoiceLabel, dragStep } from '../tab-art.js';
import { createStore } from '../state.js';

const card = (extra = {}) => ({
  width: 2010,
  height: 2814,
  marginX: 0,
  marginY: 0,
  frames: [],
  text: { title: { name: 'Title', text: 'Grizzly {i}Bears{/i}' }, rules: { name: 'Rules Text', text: '' } },
  ...extra,
});

// ------------------------------------------------------------------------------- names and tags

test('cardName: title with codes removed, nickname added, unnamed fallback', () => {
  assert.equal(cardName(card()), 'Grizzly Bears');
  assert.equal(cardName(card({ text: { title: { text: 'Sol' }, nickname: { text: 'Ring' } } })), 'Sol (Ring)');
  assert.equal(cardName({ text: {} }), 'unnamed');
  assert.equal(cardName(null), 'unnamed');
  assert.equal(cardName(card({ text: { title: { text: '' } } })), 'unnamed');
});

test('toggleTag wraps a selection and takes the tags off again', () => {
  const a = toggleTag('make it bold', 8, 12, 'bold');
  assert.equal(a.value, 'make it {bold}bold{/bold}');
  assert.equal(a.value.slice(a.start, a.end), '{bold}bold{/bold}');
  const b = toggleTag(a.value, a.start, a.end, 'bold');
  assert.equal(b.value, 'make it bold');
  // selection inside the tags
  const inner = toggleTag('x {i}y{/i} z', 5, 6, 'i');
  assert.equal(inner.value, 'x y z');
  // empty selection: an empty pair to type into
  assert.equal(toggleTag('ab', 1, 1, 'i').value, 'a{i}{/i}b');
});

// ------------------------------------------------------------------------------- added text boxes

test('addTextbox: P/T and date stamp are added once, empty, P/T lowered to the printed baseline', () => {
  const c = card();
  assert.equal(addTextboxTo(c, 'Power/Toughness'), 'pt');
  assert.equal(c.text.pt.text, '');
  assert.ok(c.text.pt.y > ADDED_TEXTBOXES['Power/Toughness'].box.y, 'lowered');
  assert.equal(c.text.pt.sfPtBaseline, 1);
  assert.equal(addTextboxTo(c, 'Power/Toughness'), null, 'not twice');
  assert.equal(addTextboxTo(c, 'DateStamp'), 'dateStamp');
  assert.equal(c.text.dateStamp.name, 'Date Stamp');
  assert.equal(addTextboxTo(c, 'Nope'), null);
});

test('addTextbox: a nickname takes the title bar, the name moves above it', () => {
  const c = card();
  const before = c.text.title;
  assert.equal(addTextboxTo(c, 'Nickname'), 'nickname');
  assert.equal(c.text.nickname, before, 'the big title box is now the nickname');
  assert.equal(c.text.nickname.name, 'Nickname');
  assert.equal(c.text.title.text, 'Grizzly {i}Bears{/i}', 'the name is kept in the small box');
  assert.equal(c.text.title.name, 'Title');
  assert.equal(c.text.title.oneLine, true);
  assert.equal(addTextboxTo({ text: {} }, 'Nickname'), null, 'needs a title');
});

// ------------------------------------------------------------------------------- saved-cards files

test('cardFileEntries reads every entry of a Card Conjurer file (objects and strings)', () => {
  const a = card();
  const b = card({ text: { title: { text: 'Other' } } });
  const file = JSON.stringify([{ key: 'A', data: a }, { key: 'B', data: JSON.stringify(b) }, { key: 'junk', data: 'not json' }, null, 5]);
  const out = cardFileEntries(file);
  assert.deepEqual(out.map((e) => e.key), ['A', 'B']);
  assert.deepEqual(out[1].data, b);
});

test('cardFileEntries reads a .sfcard envelope, a bare card and a list of bare cards', () => {
  const c = card({ sfKey: 'Bear (2)' });
  assert.deepEqual(cardFileEntries({ format: 'spellforge-card', card: c }), [{ key: 'Bear (2)', data: c }]);
  assert.deepEqual(cardFileEntries(card()).map((e) => e.key), ['Grizzly Bears']);
  assert.deepEqual(cardFileEntries([card()]).map((e) => e.key), ['Grizzly Bears']);
  assert.deepEqual(cardFileEntries({ hello: 1 }), []);
  assert.throws(() => cardFileEntries('{not json'));
});

test('cardFileEntries keeps unknown fields', () => {
  const c = card({ sfDFC: { other: { text: {} } }, futureField: [1, 2], sfFonts: { title: { f: 'x', n: 'X' } } });
  const [e] = cardFileEntries(JSON.stringify([{ key: 'k', data: c }]));
  assert.deepEqual(e.data, c);
});

test('numberedKey finds the first free "Name (n)"', () => {
  assert.equal(numberedKey('Bear', []), 'Bear');
  assert.equal(numberedKey('Bear', ['Bear']), 'Bear (1)');
  assert.equal(numberedKey('Bear', ['Bear', 'Bear (1)', 'Bear (2)']), 'Bear (3)');
  assert.equal(numberedKey('Bear', (k) => k === 'Bear'), 'Bear (1)');
});

// ------------------------------------------------------------------------------- Scryfall

test('import list labels: type line, or set and number for all prints; flavor and printed names', () => {
  const e = { name: 'Lightning Bolt', type_line: 'Instant', set: 'm10', collector_number: '146' };
  assert.equal(importOptionLabel(e, false), 'Lightning Bolt (Instant)');
  assert.equal(importOptionLabel(e, true), 'Lightning Bolt (M10 #146)');
  assert.equal(importOptionLabel({ ...e, flavor_name: 'Zap' }, false), 'Lightning Bolt (Zap) (Instant)');
  assert.equal(importOptionLabel({ ...e, printed_name: 'Blitz' }, false), 'Blitz (Lightning Bolt) (Instant)');
});

test('Scryfall search address: exact name with spaces as _, language, optional unique', () => {
  const u = scryfallSearchURL('Lightning Bolt', 'de');
  assert.ok(u.startsWith('https://api.scryfall.com/cards/search?'));
  assert.ok(u.includes('q=name%3DLightning_Bolt%20lang%3Dde'));
  assert.ok(!u.includes('unique='));
  assert.ok(scryfallSearchURL('X', 'en', 'prints').includes('&unique=prints'));
  assert.ok(scryfallSearchURL("Urza's Saga").includes("Urza's_Saga") || scryfallSearchURL("Urza's Saga").includes('Urza%27s_Saga'));
});

test('printed collector number: padded, with the set size when it fits, 4 digits in the new style', () => {
  assert.equal(printedCollectorNumber('7', 250, false), '007/250');
  assert.equal(printedCollectorNumber('300', 250, false), '300');
  assert.equal(printedCollectorNumber('7', null, false), '7');
  assert.equal(printedCollectorNumber('7', 250, true), '0007');
});

// ------------------------------------------------------------------------------- saving and opening

test('saving writes built-in pictures as /img paths and drops decoded images', () => {
  const c = card({
    setSymbolSource: 'cc://app/img/setSymbols/official/m10-c.svg',
    watermarkSource: 'https://drazzurr.github.io/img/watermarks/x.svg',
    artSource: 'https://cards.scryfall.io/art_crop/front/a/b.jpg',
    frames: [{ src: '/img/frames/m15/regular/m15FrameW.png', image: { naturalWidth: 1, src: 'x' } }],
  });
  const out = JSON.parse(serializeCard(c));
  assert.equal(out.setSymbolSource, '/img/setSymbols/official/m10-c.svg');
  assert.equal(out.watermarkSource, '/img/watermarks/x.svg');
  assert.equal(out.artSource, 'https://cards.scryfall.io/art_crop/front/a/b.jpg', 'other sites untouched');
  assert.equal(out.frames[0].image, undefined);
  const big = 'data:image/png;base64,' + 'Q'.repeat(9000);
  assert.equal(saveReplacer('artSource', big), big, 'uploaded pictures untouched');
});

test('opening a card: missing parts filled, unknown fields kept, engine stamped', () => {
  const c = prepareOpenedCard({ version: 'm15Regular', sfMine: 1 });
  assert.deepEqual(c.text, {});
  assert.deepEqual(c.frames, []);
  assert.equal(c.sfMine, 1);
  assert.equal(c.sfEngine.name, 'spellforge');
});

test('opening an old card with a watermark and no left colour shows it White, as the old editor did', () => {
  const old = prepareOpenedCard(card({ watermarkLeft: 'none', watermarkSource: '/img/watermarks/x.svg' }));
  assert.equal(old.watermarkLeft, '#b79d58');
  const none = prepareOpenedCard(card({ watermarkLeft: 'none', watermarkSource: '/img/blank.png' }));
  assert.equal(none.watermarkLeft, 'none', 'no watermark picture: unchanged');
  const ours = prepareOpenedCard(card({ watermarkLeft: 'none', watermarkSource: '/img/watermarks/x.svg', sfEngine: { name: 'spellforge' } }));
  assert.equal(ours.watermarkLeft, 'none', 'saved by the new editor: as saved');
});

test('opening a card lowers its default P/T box once, as the old app did on every card it opened', () => {
  const box = { text: '2/2', x: 0.7928, y: 0.902, width: 0.1367, height: 0.0372, size: 0.0372, font: 'belerenbsc', oneLine: true, align: 'center' };
  const c = prepareOpenedCard({ version: 'm15Regular', text: { pt: { ...box } } });
  assert.equal(c.text.pt.y, 0.905);
  assert.equal(c.text.pt.sfPtBaseline, 1);
  assert.equal(prepareOpenedCard(c).text.pt.y, 0.905, 'opened again: not lowered twice');
});

test('art compaction applies to big uploads and pasted blobs only', () => {
  assert.equal(needsCompacting('blob:https://x/1'), true);
  assert.equal(needsCompacting('data:image/png;base64,' + 'A'.repeat(ART_KEEP_CHARS)), true);
  assert.equal(needsCompacting('data:image/png;base64,AAAA'), false);
  assert.equal(needsCompacting('data:image/svg+xml;base64,' + 'A'.repeat(ART_KEEP_CHARS)), false);
  assert.equal(needsCompacting('/img/blank.png'), false);
  assert.equal(needsCompacting(null), false);
});

// ------------------------------------------------------------------------------- text size feedback

test('font size: one step down from shrunk text counts from the drawn size; typed numbers stay', () => {
  assert.equal(sizeToApply({ before: 0, want: -1, shrink: 6, typed: false }), -7);
  assert.equal(sizeToApply({ before: 0, want: -1, shrink: 6, typed: true }), -1);
  assert.equal(sizeToApply({ before: 0, want: -1, shrink: 0, typed: false }), -1);
  assert.equal(sizeToApply({ before: 0, want: 1, shrink: 6, typed: false }), 1, 'going up is as asked');
});

test('font size: a size the box cannot show settles on the drawn one and says why', () => {
  assert.deepEqual(settleSize({ size: 4, shrink: 6, up: true, typed: false }), { size: '0', note: true });
  assert.deepEqual(settleSize({ size: 10, shrink: 3, up: true, typed: false }), { size: '7', note: true });
  assert.deepEqual(settleSize({ size: 4, shrink: 6, up: true, typed: true }), { size: null, note: true });
  assert.deepEqual(settleSize({ size: 4, shrink: 0, up: true, typed: false }), { size: null, note: false });
  assert.deepEqual(settleSize({ size: -2, shrink: 2, up: false, typed: false }), { size: null, note: false });
});

test('box picker signature changes only with the boxes', () => {
  const a = pickerSignature(card().text);
  const c = card();
  c.text.title.text = 'changed';
  assert.equal(pickerSignature(c.text), a);
  c.text.pt = { name: 'Power/Toughness', text: '' };
  assert.notEqual(pickerSignature(c.text), a);
});

// ------------------------------------------------------------------------------- art tab

test('art fields show pixels, percent and degrees', () => {
  assert.deepEqual(artFieldValues(card({ artX: 0.1, artY: -0.05, artZoom: 1.2345, artRotate: '15' })), { x: '201', y: '-141', zoom: '123.45', rotate: '15' });
  assert.deepEqual(artFieldValues(card({ artX: 0, artY: 0, artZoom: 1 })), { x: '0', y: '0', zoom: '100', rotate: '0' });
});

test('mouse drag: moves, Shift scales, Ctrl rotates (art only)', () => {
  const f = { x: '10', y: '20', zoom: '100', rotate: '0' };
  assert.deepEqual(dragStep(f, { dx: 5, dy: -3 }), { ...f, x: '15', y: '17' });
  const z = dragStep(f, { dx: 0, dy: -100, shift: true });
  assert.ok(parseFloat(z.zoom) > 100 && z.x === '10');
  assert.equal(dragStep(f, { dx: 0, dy: 50, ctrl: true, canRotate: true }).rotate, '5');
  assert.equal(dragStep(f, { dx: 0, dy: 50, ctrl: true, canRotate: false }).rotate, '0', 'set symbol: no rotation');
  assert.ok(parseFloat(dragStep({ ...f, zoom: '0.1' }, { dx: 0, dy: 5000, shift: true }).zoom) >= 0.1);
});

test('art choices: printed cards with an art crop and an artist', () => {
  const list = [
    { object: 'card', name: 'A', set: 'm10', artist: 'X', image_uris: { art_crop: 'a.jpg' } },
    { object: 'card', name: 'B', set: 'm10', artist: '', image_uris: { art_crop: 'b.jpg' } },
    { object: 'card', name: 'C', set: 'm10', artist: 'Y' },
  ];
  assert.deepEqual(artChoices(list).map((c) => c.name), ['A']);
  assert.equal(artChoiceLabel(list[0]), 'A (M10 - X)');
});

// ------------------------------------------------------------------------------- the legacy globals (stub window)

function stubWindow({ prompt = null, confirm = false } = {}) {
  const els = new Map();
  const mkEl = (tag) => ({
    tag,
    children: [],
    value: '',
    textContent: '',
    dataset: {},
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    appendChild(c) {
      this.children.push(c);
      return c;
    },
    append(...c) {
      this.children.push(...c);
    },
    remove() {},
    addEventListener() {},
    setAttribute() {},
    click() {},
  });
  const events = [];
  const doc = {
    querySelector: (s) => els.get(s) || null,
    querySelectorAll: () => [],
    createElement: mkEl,
    body: mkEl('body'),
    addEventListener() {},
    dispatchEvent: (e) => events.push(e.type),
    activeElement: null,
  };
  const m = new Map();
  const localStorage = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
  const toasts = [];
  const win = {
    document: doc,
    location: { search: '' },
    localStorage,
    prompt: () => prompt,
    confirm: () => confirm,
    spellforge: { toast: (t) => toasts.push(t) },
  };
  els.set('#load-card-options', mkEl('select'));
  return { win, doc, els, m, events, toasts };
}
function installStub(o = {}) {
  const s = stubWindow(o);
  const store = createStore({ storage: null, document: null });
  const engine = { assets: { image: async () => null, peekImage: () => null }, renderPNG: async () => null, layoutText: async () => null };
  const canvas = { getContext: () => ({}), width: 2010, height: 2814 };
  const api = installCompat({ store, engine, cardCanvas: canvas, previewCanvas: canvas, tabs: {}, modules: {} }, s.win);
  return { ...s, store, api };
}

test('window.card is the store\'s card, both ways; selectedTextIndex maps to the selected key', () => {
  const { win, store } = installStub();
  const c = card();
  win.card = c;
  assert.equal(store.card, c);
  assert.equal(win.card, c);
  win.selectedTextIndex = 1;
  assert.equal(store.selectedText, 'rules');
  assert.equal(win.selectedTextIndex, 1);
  assert.equal(win.getCardName(), 'Grizzly Bears');
});

test('saveCard / loadCard / deleteCard work on the library outside Spellforge', () => {
  const { win, store, m, els } = installStub({ prompt: 'My Bear', confirm: false });
  delete win.spellforge;
  store.replace(card({ futureField: 7 }));
  assert.equal(win.saveCard(), 'My Bear');
  assert.deepEqual(JSON.parse(m.get('sfn:cardKeys')), ['My Bear']);
  assert.ok([...m.keys()].every((k) => k.startsWith('sfn:')), 'only sfn: keys are written');
  assert.equal(win.saveCard(), 'My Bear (1)', 'taken name, not overwritten: numbered');
  store.replace(card({ text: { title: { text: 'Other' } } }));
  win.loadCard('My Bear');
  assert.equal(store.card.futureField, 7, 'unknown fields come back');
  assert.equal(store.card.text.title.text, 'Grizzly {i}Bears{/i}');
  els.get('#load-card-options').value = 'My Bear';
  win.deleteCard();
  assert.deepEqual(JSON.parse(m.get('sfn:cardKeys')), ['My Bear (1)']);
  assert.equal(m.has('sfn:card:My Bear'), false);
  assert.ok([...m.keys()].every((k) => k.startsWith('sfn:')), 'only sfn: keys are written');
});

test('inside Spellforge the library is the host\'s: through its storage shim, or its own calls', () => {
  // with the shim (window.localStorage is not a real Storage): card keys go through it, as before
  const a = installStub({ prompt: 'Shim Bear', confirm: false });
  delete a.win.spellforge;
  a.win.spellforgeHost = { libraryKeys: () => [], libraryGet: () => null, librarySet() {}, libraryRemove() {} };
  a.store.replace(card());
  assert.equal(a.win.saveCard(), 'Shim Bear');
  assert.ok(a.m.has('Shim Bear'), 'the shim receives the card');
  // without the shim (real Storage): the host's library calls, nothing in localStorage
  const b = installStub({ prompt: 'Host Bear', confirm: false });
  delete b.win.spellforge;
  const lib = new Map();
  b.win.spellforgeHost = { libraryKeys: () => [...lib.keys()], libraryGet: (k) => lib.get(k) ?? null, librarySet: (k, v) => lib.set(k, v), libraryRemove: (k) => lib.delete(k) };
  class FakeStorage {}
  b.win.Storage = FakeStorage;
  Object.setPrototypeOf(b.win.localStorage, FakeStorage.prototype);
  b.store.replace(card({ futureField: 3 }));
  assert.equal(b.win.saveCard(), 'Host Bear');
  assert.equal(b.m.size, 0, 'nothing written to localStorage');
  assert.equal(JSON.parse(lib.get('Host Bear')).futureField, 3);
  b.store.replace(card());
  b.win.loadCard('Host Bear');
  assert.equal(b.store.card.futureField, 3);
});

test('saveCard hands the open card to Spellforge\'s own Save when it is there', () => {
  const { win } = installStub();
  let cmd = null;
  win.spellforge.command = (c) => (cmd = c);
  win.saveCard();
  assert.equal(cmd, 'save');
});

test('uploadSavedCards imports every entry of a file', async () => {
  const { win, m, events } = installStub();
  delete win.spellforge;
  const file = JSON.stringify([{ key: 'One', data: card() }, { key: 'Two', data: JSON.stringify(card({ x: 1 })) }]);
  assert.equal(await win.uploadSavedCards(file), 2);
  assert.deepEqual(JSON.parse(m.get('sfn:cardKeys')), ['One', 'Two']);
  assert.equal(JSON.parse(m.get('sfn:card:Two')).x, 1);
  assert.ok(events.includes('spellforge:library-changed'));
});

test('addTextbox and loadTextOptions keep text and the selected box', () => {
  const { win, store } = installStub();
  store.replace(card());
  store.selectedText = 'rules';
  assert.equal(win.addTextbox('Power/Toughness'), 'pt');
  assert.equal(store.selectedText, 'rules', 'selection kept');
  // a frame version's text boxes: text carries over by key, a dropped box's text comes back later
  win.loadTextOptions({ title: { name: 'Title', text: '' }, rules: { name: 'Rules', text: '' } });
  assert.equal(store.card.text.title.text, 'Grizzly {i}Bears{/i}');
  assert.equal(store.card.text.pt, undefined);
  store.card.text.title.fontSize = '-3';
  win.loadTextOptions({ title: { name: 'Title', text: '' }, pt: { name: 'Power/Toughness', text: '' } });
  assert.equal(store.card.text.title.fontSize, '-3', 'a hand-set size is carried too');
  assert.equal(store.card.text.pt.text, '', 'the P/T box comes back with what it had');
});

test('window.art reports blank art as loaded', async () => {
  const { win, store } = installStub();
  store.replace(card({ artSource: '/img/blank.png' }));
  assert.equal(win.art.complete, true);
  assert.equal(win.art.width, 0);
  const loaded = await new Promise((r) => {
    win.art.addEventListener('load', () => r(true));
    store.replace(card({ artSource: '' }));
    setTimeout(() => r(false), 50);
  });
  assert.equal(loaded, true);
});

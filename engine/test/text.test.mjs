// Unit tests for the text engine: code parser, preprocessing, symbol lookup, fields, and the
// fitting loop with a stub measureText. Run: node --test engine/test/text.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  prepareRawText,
  splitWords,
  tokenize,
  classifyCode,
  codeOf,
  isCodeToken,
  inlineCardName,
} from '../text/preprocess.js';
import {
  builtInSymbols,
  parseSymbolScript,
  canonicalSetPath,
  registerSymbolSet,
  symbolTable,
  prepareSymbols,
  isSymbolCode,
  pickSymbol,
  getSymbol,
  symbolAssetPath,
} from '../symbols.js';
import { fieldValues, numberFieldValue } from '../text/fields.js';
import { conditionalColor, fitBox, newShared, runAttempt } from '../text/typeset.js';
import { setCanvasFactory, symbolTint, whole } from '../text/canvas.js';
import { layoutTextBox, textBetweenFrames, boxUsesRoll, drawAllText, clearTextCache, cardScaler } from '../text/index.js';
import { serialBoxes, collectorBoxes, drawBottomInfo } from '../bottom-info.js';
import { carvedDepth } from '../text/engrave.js';

// ------------------------------------------------------------------------- stub canvas
// Every character is 0.5 em wide (plus letterSpacing); drawing calls are recorded.
function stubContext(canvas) {
  const calls = [];
  const ctx = {
    canvas,
    calls,
    font: '10px sans-serif',
    letterSpacing: '0px',
    fillStyle: '#000',
    strokeStyle: '#000',
    shadowColor: 'black',
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    shadowBlur: 0,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    imageSmoothingEnabled: true,
    measureText(t) {
      const px = parseFloat((/(\d+(?:\.\d+)?)px/.exec(this.font) || [0, 10])[1]);
      const ls = parseFloat(this.letterSpacing) || 0;
      const n = [...String(t)].length;
      return { width: n * px * 0.5 + n * ls, actualBoundingBoxAscent: px * 0.7, actualBoundingBoxDescent: px * 0.2 };
    },
  };
  for (const name of [
    'fillText', 'strokeText', 'drawImage', 'clearRect', 'fillRect', 'save', 'restore', 'translate', 'rotate', 'scale',
    'beginPath', 'arc', 'fill', 'stroke', 'moveTo', 'lineTo', 'closePath', 'setTransform', 'resetTransform',
  ]) {
    ctx[name] = (...args) => calls.push([name, ...args]);
  }
  ctx.getImageData = (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(0, w * h * 4)), width: w, height: h });
  ctx.putImageData = () => {};
  return ctx;
}
function stubCanvas(w, h) {
  const canvas = { width: w, height: h };
  let ctx = null;
  canvas.getContext = () => (ctx ||= stubContext(canvas));
  return canvas;
}
setCanvasFactory(stubCanvas);

const baseCard = (text, extra = {}) => ({
  width: 2010,
  height: 2814,
  marginX: 0,
  marginY: 0,
  version: 'm15',
  showsFlavorBar: true,
  frames: [],
  text,
  ...extra,
});

// ------------------------------------------------------------------------- code parser
test('classifyCode follows the substring order', () => {
  const cases = {
    line: 'line',
    lns: 'lns',
    linenospace: 'lns',
    bullet: 'bullet',
    bar: 'bar',
    i: 'italic',
    '/i': '/italic',
    bold: 'bold',
    left: 'alignleft',
    left20: 'moveleft',
    center: 'aligncenter',
    right: 'alignright',
    right5: 'moveright',
    'justify-center': 'justifycenter',
    'ruby:漢字:かんじ': 'ruby',
    'conditionalcolor:black:white': 'conditionalcolor',
    'fontcolor#ff0000': 'fontcolor',
    'fontsize-10': 'fontsize',
    fontbelerenb: 'font',
    outlinecolorred: 'outlinecolor',
    outline5: 'outline',
    upinline10: 'upinline',
    up30: 'up',
    up: 'other', // a bare {up} is not a move (it can be a symbol)
    down12: 'down',
    shadow3: 'shadow',
    planechase: 'planechase',
    indent: 'indent',
    '/indent': '/indent',
    'elemidinfo-number': 'elemid',
    savex: 'savex',
    loadx2: 'loadx2',
    'ptshift0,10': 'ptshift',
    'rollcolor#000': 'rollcolor',
    roll1: 'roll',
    'permashift5,5': 'permashift',
    arcradius100: 'arcradius',
    arcstart10: 'arcstart',
    rotate90: 'rotate',
    manacolordefault: 'manacolordefault',
    manacolorwhite: 'manacolor',
    fixtextalign: 'fixtextalign',
    kerning3: 'kerning',
    w: 'other',
    '2/u': 'other',
  };
  for (const [code, kind] of Object.entries(cases)) assert.equal(classifyCode(code), kind, code);
  // The word right after {roll} goes through the font branch whatever it is.
  assert.equal(classifyCode('w', true), 'font');
  // A colour named inside fontcolor is still fontcolor (not 'right', not 'left').
  assert.equal(classifyCode('fontcolorbright'), 'fontcolor');
  // 'lineCap' wins over 'line…' substrings that are not exact.
  assert.equal(classifyCode('linecapsquare'), 'linecap');
});

test('codeOf and isCodeToken', () => {
  assert.equal(codeOf('{FontColor#FFF}'), 'fontcolor#fff');
  assert.equal(codeOf('{w}'), 'w');
  assert.equal(isCodeToken('{w}', false, false), true);
  assert.equal(isCodeToken('word', false, false), false);
  assert.equal(isCodeToken('2', true, false), true); // mana cost boxes treat every word as a code
  assert.equal(isCodeToken('x', false, true), true); // word after {roll}
});

// ------------------------------------------------------------------------- word splitting
test('splitWords separates codes, spaces and words', () => {
  assert.deepEqual(splitWords('Flying{line}Draw a card.'), ['Flying', '{line}', 'Draw', ' ', 'a', ' ', 'card.']);
  assert.deepEqual(splitWords('{2}{w}{w}'), ['{2}', '{w}', '{w}']);
  assert.deepEqual(splitWords('a  b'), ['a', ' ', ' ', 'b']);
  assert.deepEqual(splitWords('x{i}y{/i}z'), ['x', '{i}', 'y', '{/i}', 'z']);
});

test('tokenize: newline, {-}, divider, flavor and the closing empty word', () => {
  const box = {};
  assert.deepEqual(tokenize('a\nb', box, 80, 28), ['a', '{line}', 'b', '']);
  assert.deepEqual(tokenize('a{-}b', box, 80, 28), ['a—b', '']);
  assert.deepEqual(tokenize('{divider}', box, 80, 28), ['{/indent}', '{lns}', '{bar}', '{lns}', '{fixtextalign}', '']);
  assert.deepEqual(tokenize('rules{flavor}fl', box, 80, 28), ['rules', '{/indent}', '{lns}', '{bar}', '{lns}', '{fixtextalign}', '{i}', 'fl', '']);
  assert.deepEqual(tokenize('rules{oldflavor}fl', box, 80, 28), ['rules', '{/indent}', '{lns}', '{lns}', '{up30}', '{i}', 'fl', '']);
  // a box that starts with flavour is all italic, no bar
  assert.deepEqual(tokenize(' {flavor}fl', box, 80, 28), [' ', '{i}', 'fl', '']);
});

test('tokenize: mana cost drops spaces; CJK splits per character', () => {
  assert.deepEqual(tokenize('{2} {w}', { manaCost: true }, 80, 28), ['{2}', '{w}', '']);
  assert.deepEqual(tokenize('漢字 abc', {}, 80, 28), ['漢', '字', ' ', 'abc', '']);
});

test('tokenize: vertical text puts each character on its own line', () => {
  const t = tokenize('ab c', { vertical: true }, 80, 28);
  assert.deepEqual(t, ['a', '{lns}', 'b', '{lns}', '{down28}', 'c', '{lns}', '']);
  const m = tokenize('{w}{u}', { vertical: true, manaCost: true }, 80, 28);
  assert.deepEqual(m, ['{w}', '{lns}', '{u}', '{lns}', '']);
});

// ------------------------------------------------------------------------- preprocessing
test('card name: ~ and {cardname} use the nickname when there is one, codes removed', () => {
  const card = baseCard({ title: { text: 'Grizzly {i}Bears' }, rules: { text: '' } });
  assert.equal(inlineCardName(card), 'Grizzly Bears');
  assert.equal(prepareRawText({ text: 'When ~ dies, {CardName} returns.' }, card), 'When Grizzly Bears dies, Grizzly Bears returns.');
  card.text.nickname = { text: 'Bears' };
  assert.equal(prepareRawText({ text: '~ attacks' }, card), 'Bears attacks');
  assert.equal(inlineCardName(baseCard({})), 'unnamed');
});

test('/// becomes flavour, // a line break, " - " an em dash', () => {
  const card = baseCard({});
  assert.equal(prepareRawText({ text: 'A///B' }, card), 'A{flavor}B');
  assert.equal(prepareRawText({ text: 'A//B' }, card), 'A{lns}B');
  assert.equal(prepareRawText({ text: 'Landfall - Draw' }, card), 'Landfall — Draw');
});

test('flavour style follows the version and showsFlavorBar', () => {
  assert.equal(prepareRawText({ text: 'A{flavor}B' }, baseCard({}, { showsFlavorBar: false })), 'A{oldflavor}B');
  assert.equal(prepareRawText({ text: 'A{flavor}B' }, baseCard({}, { showsFlavorBar: undefined })), 'A{oldflavor}B');
  assert.equal(prepareRawText({ text: 'A{flavor}B' }, baseCard({})), 'A{flavor}B');
  assert.equal(
    prepareRawText({ text: 'A{flavor}B' }, baseCard({}, { version: 'pokemon' })),
    'A{oldflavor}{fontsize-20}{fontgillsansbolditalic}B',
  );
  assert.equal(prepareRawText({ text: 'A{flavor}bc' }, baseCard({}, { version: 'dossier' })), 'A{/indent}{lns}{bar}{lns}{fixtextalign}BC');
});

test('reminder text options apply to rules boxes only', () => {
  const card = baseCard({});
  const rules = { name: 'Rules', text: 'Flying {i}(This flies.){/i}{flavor}(kept)' };
  assert.equal(prepareRawText(rules, card, { hideReminderText: true }), 'Flying{flavor}(kept)');
  const plain = { name: 'Rules', text: 'Ward (pay 2)' };
  assert.equal(prepareRawText(plain, card, { italicizeReminderText: true }), 'Ward {i}(pay 2){/i}');
  const title = { name: 'Title', text: 'Name (x)' };
  assert.equal(prepareRawText(title, card, { italicizeReminderText: true }), 'Name (x)');
  // unnamed boxes are left alone
  assert.equal(prepareRawText({ text: 'a (b)' }, card, { italicizeReminderText: true }), 'a (b)');
});

test('allCaps, copyright box and empty artist line', () => {
  const card = baseCard({});
  assert.equal(prepareRawText({ text: 'abc', allCaps: true }, card), 'ABC');
  assert.equal(prepareRawText({ name: 'wizards', text: 'x' }, card, { copyright: '© Me' }), '© Me');
  assert.equal(prepareRawText({ name: 'wizards', text: 'x' }, card, { copyright: 'none' }), '');
  assert.equal(prepareRawText({ name: 'wizards', text: 'x' }, card, { copyright: '' }), 'x');
  const art = 'Art: ￮{savex2}{elemidinfo-artist}!';
  assert.equal(prepareRawText({ text: art }, card, { fields: { 'info-artist': '' } }), 'Art: !');
  assert.equal(prepareRawText({ text: art }, card, { fields: { 'info-artist': 'Jo' } }), art);
  assert.equal(prepareRawText({ text: undefined }, card), '');
});

// ------------------------------------------------------------------------- symbols
test('built-in symbol table: sizes, matchColor and paths', () => {
  const t = builtInSymbols();
  assert.equal(t.get('w').path, '/img/manaSymbols/w.svg');
  assert.equal(t.get('bar').path, '/img/manaSymbols/bar.png');
  assert.equal(t.get('wu').width, 1.2);
  assert.equal(t.get('e').matchColor, true);
  assert.equal(t.get('brush').width, 2.85);
  assert.equal(t.get('+3').matchColor, true);
  assert.equal(t.get('+3').width, 1.6);
  assert.equal(t.get('planeswalker').height, 1.2);
  assert.equal(t.get('20').width, 1);
  assert.equal(symbolAssetPath('future/fw.png'), '/img/manaSymbols/future/fw.png');
});

test('symbol lookup: reversed pairs, slashes, prefix and white brush', () => {
  const t = builtInSymbols();
  assert.equal(isSymbolCode(t, 'uw'), true);
  assert.equal(pickSymbol(t, 'uw', '', 'black').name, 'wu');
  assert.equal(pickSymbol(t, 'w/u', '', 'black').name, 'wu');
  assert.equal(pickSymbol(t, 'u/w', '', 'black').name, 'wu');
  assert.equal(pickSymbol(t, 'brush', '', 'white').name, 'whitebrush');
  assert.equal(pickSymbol(t, 'brush', '', 'black').name, 'brush');
  assert.equal(pickSymbol(t, 'nothing', '', 'black'), undefined);
  assert.equal(isSymbolCode(t, 'flying'), false);
  const withSet = new Map(t);
  withSet.set('oldw', { name: 'oldw' });
  assert.equal(pickSymbol(withSet, 'w', 'old', 'black').name, 'oldw');
  assert.equal(pickSymbol(withSet, 'u', 'old', 'black').name, 'u');
  const g = getSymbol('{W/U}', {});
  assert.deepEqual(g, { name: 'wu', path: '/img/manaSymbols/wu.svg', width: 1.2, height: 1.2, matchColor: false });
  assert.equal(getSymbol('{zz}', {}), null);
});

const SAMPLE_SET = `// test set
if (!card.manaSymbols.includes('/js/frames/manaSymbolsTest.js')) {
	card.manaSymbols.push('/js/frames/manaSymbolsTest.js');
}
if (!mana.get("tw")) {
	loadManaSymbols(['test/tw', 'test/tu.png', /* comment */ ['test/tb', 'x', 2]]);
	loadManaSymbols(true, ["test/te"], [1.5, 0.9]);
	loadManaSymbols(window.something, ['test/bad']);
}`;

test('symbol data scripts are read as data, never run', () => {
  const p = parseSymbolScript(SAMPLE_SET);
  assert.equal(p.guard, 'tw');
  assert.equal(p.calls.length, 2); // the call with a non-literal argument is ignored
  assert.deepEqual(p.calls[0], [['test/tw', 'test/tu.png', ['test/tb', 'x', 2]]]);
  assert.deepEqual(p.calls[1], [true, ['test/te'], [1.5, 0.9]]);
});

test('alternate sets join the card table, with guards and case-insensitive paths', async () => {
  assert.equal(canonicalSetPath('cc://app/js/frames/manasymbolsold.js'), '/js/frames/manaSymbolsOld.js');
  assert.equal(canonicalSetPath('https://x.y/js/frames/manaSymbolsFuture.js?v=2'), '/js/frames/manaSymbolsFuture.js');
  assert.equal(canonicalSetPath('/js/frames/packM15.js'), null);
  registerSymbolSet('/js/frames/manaSymbolsTest.js', SAMPLE_SET);
  const card = { manaSymbols: ['/js/frames/manaSymbolsTest.js'] };
  const t = symbolTable(card);
  assert.equal(t.get('tw').path, '/img/manaSymbols/test/tw.svg');
  assert.equal(t.get('tu').path, '/img/manaSymbols/test/tu.png');
  assert.equal(t.get('te').matchColor, true);
  assert.equal(t.get('te').width, 1.5);
  assert.equal(t.get('tb').backs, 2);
  assert.equal(t.get('back0x').path, '/img/manaSymbols/test/back0x.svg');
  assert.equal(t.get('back1x').name, 'back1x');
  assert.equal(builtInSymbols().has('tw'), false); // the shared built-in table is not changed
  // second set with the same guard is skipped
  registerSymbolSet('/js/frames/manaSymbolsTest2.js', `if (!mana.get('tw')) { loadManaSymbols(['other/zz']); }`);
  const t2 = symbolTable({ manaSymbols: ['/js/frames/manaSymbolsTest.js', '/js/frames/manaSymbolsTest2.js'] });
  assert.equal(t2.has('zz'), false);
  // loading through assets.text
  let asked = null;
  const assets = { text: async (p) => ((asked = p), `if (!mana.get('q1')) { loadManaSymbols(['q/q1']); }`) };
  const t3 = await prepareSymbols({ manaSymbols: ['/js/frames/manaSymbolsQ.js'] }, assets, () => {});
  assert.equal(asked, '/js/frames/manaSymbolsQ.js');
  assert.equal(t3.get('q1').path, '/img/manaSymbols/q/q1.svg');
});

// ------------------------------------------------------------------------- fields
test('fieldValues and number inputs', () => {
  assert.equal(numberFieldValue('12'), '12');
  assert.equal(numberFieldValue('1.5'), '1.5');
  assert.equal(numberFieldValue('abc'), '');
  assert.equal(numberFieldValue(7), '7');
  assert.equal(numberFieldValue(undefined), '');
  const f = fieldValues({ infoNumber: '007', infoArtist: 'Jo', infoYear: 2024 });
  assert.equal(f['info-number'], '007');
  assert.equal(f['info-rarity'], '');
  assert.equal(f['info-year'], '2024');
  assert.equal(f['art-artist'], 'Jo');
  assert.equal(fieldValues({})['info-year'], String(new Date().getFullYear()));
});

// ------------------------------------------------------------------------- small helpers
test('conditionalColor matches frame layers and masks', () => {
  const frames = [{ name: 'White Frame', masks: [{ name: 'Pinline' }] }, { name: 'Blue Frame', masks: [] }];
  assert.equal(conditionalColor(frames, 'White_Frame', 'red', 'black').color, 'red');
  assert.equal(conditionalColor(frames, 'Green_Frame', 'red', 'black').color, 'black');
});

test('canvas helpers', () => {
  assert.equal(whole(10.9), 10);
  assert.equal(whole(-3), 0);
  assert.equal(whole('x'), 0);
  assert.equal(symbolTint('white'), '#fcfeff');
  assert.equal(symbolTint('nope'), 'nope');
  assert.ok(Math.abs(carvedDepth('40px mplantin') - 2.2) < 1e-9);
  assert.equal(cardScaler({ width: 2010, height: 2814 }).x(0.5), 1005);
});

// ------------------------------------------------------------------------- fitting loop
function job(text, boxExtra = {}, cardExtra = {}) {
  const box = { name: 'Rules', text, x: 0, y: 0, width: 0.1, height: 0.02, size: 0.01, ...boxExtra };
  const card = baseCard({ rules: box }, cardExtra);
  const sc = cardScaler(card);
  const raw = prepareRawText(box, card, { fields: fieldValues(card) });
  const startSize = sc.h(box.size);
  return {
    card,
    box,
    name: box.name,
    sc,
    tokens: tokenize(raw, box, startSize, sc.h(0.01)),
    table: builtInSymbols(),
    fields: fieldValues(card),
    frames: [],
    hasPTLayer: false,
    version: 'm15',
    x: sc.x(box.x),
    y: sc.y(box.y),
    width: sc.w(box.width),
    height: sc.h(box.height),
    startSize,
    oneLine: box.oneLine || false,
    manaCost: box.manaCost || false,
    manaSpacing: 0,
    engraved: false,
    safari: false,
    seed: raw,
  };
}
const measureIo = () => ({ draw: false, pen: stubContext({ width: 1, height: 1 }), need: new Set(), fonts: new Set() });

test('fitBox keeps the start size when the text fits', () => {
  const j = job('short'); // 28 px text, box 201 x 56 px
  const fit = fitBox(j, newShared(), measureIo());
  assert.equal(fit.start, 28);
  assert.equal(fit.result.lines, 1);
});

test('fitBox shrinks one pixel at a time until the text fits the height', () => {
  const words = Array.from({ length: 30 }, () => 'word').join(' ');
  const j = job(words);
  const fit = fitBox(j, newShared(), measureIo());
  assert.ok(fit.start < 28, 'shrank');
  // the size before it would not have fitted
  const again = runAttempt(j, fit.start + 1, newShared(), [], measureIo());
  assert.equal(again.retry, true);
});

test('oneLine boxes shrink until the line is wide enough', () => {
  const j = job('a long title that will not fit', { oneLine: true });
  const fit = fitBox(j, newShared(), measureIo());
  // stub width = chars * size / 2; 30 chars must fit in 201 px
  assert.ok(fit.start <= Math.floor((201 * 2) / 30) + 1);
  assert.ok(fit.start < 28);
});

// ------------------------------------------------------------------------- public calls
test('layoutTextBox reports fit and size', async () => {
  clearTextCache();
  const box = { name: 'Rules', text: 'short', x: 0, y: 0, width: 0.1, height: 0.02, size: 0.01 };
  const card = baseCard({ rules: box });
  const r = await layoutTextBox(card, box, {});
  assert.equal(r.fits, true);
  assert.equal(r.fontSizeUsed, 28);
  assert.equal(r.shrink, 0);
  box.text = Array.from({ length: 30 }, () => 'word').join(' ');
  const r2 = await layoutTextBox(card, box, {});
  assert.equal(r2.fits, false);
  assert.ok(r2.shrink > 0);
});

test('textBetweenFrames finds {roll} codes', () => {
  assert.equal(textBetweenFrames(baseCard({ rules: { text: '{roll1}1-9 | x' } })), true);
  assert.equal(textBetweenFrames(baseCard({ rules: { text: 'roll the dice' } })), false);
  assert.equal(boxUsesRoll(baseCard({}), { text: '{rollcolor#fff}' }), false);
});

test('drawAllText draws every box and reuses unchanged boxes', async () => {
  clearTextCache();
  const card = baseCard({
    title: { name: 'Title', text: 'Bears', x: 0.1, y: 0.05, width: 0.5, height: 0.04, size: 0.04, oneLine: true },
    rules: { name: 'Rules', text: 'Trample{flavor}Big.', x: 0.1, y: 0.6, width: 0.8, height: 0.2, size: 0.036 },
    mana: { name: 'Mana Cost', text: '{2}{g}', x: 0.1, y: 0.05, width: 0.8, height: 0.04, size: 0.04, manaCost: true, align: 'right' },
  });
  const assets = { image: async () => ({ width: 10, height: 10 }), ensureFont: async () => {} };
  const target = stubContext({ width: 2010, height: 2814 });
  const res = await drawAllText(target, card, { assets });
  assert.deepEqual(Object.keys(res), ['title', 'rules', 'mana']);
  assert.ok(target.calls.filter((c) => c[0] === 'drawImage').length >= 3);
  const target2 = stubContext({ width: 2010, height: 2814 });
  const res2 = await drawAllText(target2, card, { assets });
  assert.deepEqual(res2, res);
  assert.equal(target2.calls.filter((c) => c[0] === 'drawImage').length, target.calls.filter((c) => c[0] === 'drawImage').length);
});

// ------------------------------------------------------------------------- collector line / serial
test('collector boxes skip Card Conjurer placeholders', () => {
  const card = {
    bottomInfo: {
      top: { text: 'NOT FOR SALE' },
      wizards: { text: '™ & © Wizards of the Coast' },
      midLeft: { text: '{elemidinfo-set}' },
      bottomLeft: { text: 'CardConjurer.com' },
    },
  };
  assert.deepEqual(collectorBoxes(card, {}).map((b) => b.key), ['midLeft']);
  assert.deepEqual(collectorBoxes(card, { options: { collectorInfo: false } }), []);
});

test('drawBottomInfo composites with translate / rotate / zoom', async () => {
  const card = baseCard({}, {
    infoSet: 'SET',
    bottomInfo: { midLeft: { text: '{elemidinfo-set}', x: 0.1, y: 0.9, width: 0.5, height: 0.02, size: 0.02, color: 'white' } },
    bottomInfoTranslate: { x: 5, y: 6 },
    bottomInfoRotate: 90,
    bottomInfoZoom: 0.5,
  });
  const ctx = stubContext({ width: 2010, height: 2814 });
  await drawBottomInfo(ctx, card, {});
  const names = ctx.calls.map((c) => c[0]);
  assert.deepEqual(names.slice(0, 2), ['save', 'rotate']);
  assert.deepEqual(ctx.calls[2], ['translate', 5, 6]);
  const draw = ctx.calls[3];
  assert.equal(draw[0], 'drawImage');
  assert.deepEqual(draw.slice(2), [0, 0, 1005, 1407]);
});

test('serial plate boxes', () => {
  assert.equal(serialBoxes({}), null);
  const s = serialBoxes({ serialNumber: '3', serialTotal: '10' });
  assert.equal(s.x, 172);
  assert.equal(s.y, 1383);
  assert.equal(s.number.text, '{kerning3}3');
  assert.equal(s.total.text, '{kerning3}10');
  assert.equal(s.number.x, (172 + 30) / 2010);
  assert.equal(s.total.x, (172 + 251) / 2010);
  assert.equal(s.number.oneLine, true);
  const big = serialBoxes({ serialNumber: '3', serialScale: '2', serialX: 'abc' });
  assert.equal(big.scale, 2);
  assert.equal(big.x, 172);
  assert.equal(big.number.width, 380 / 2010);
});

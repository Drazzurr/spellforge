'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Library, looksLikeCard } = require('../src/main/library');
const { injectIntoHtml, wrapFragment, isCreatorPath, fontFaceCss } = require('../src/main/protocol-html');
const { parseArgs } = require('../src/main/args');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sf-'));
const CARD = JSON.stringify({ frames: [], text: { title: { text: 'A' } } });

test('library saves, lists, versions and trashes cards', () => {
  const lib = new Library(tmp());
  lib.set('Lightning Thing', CARD);
  assert.deepStrictEqual(lib.keys(), ['Lightning Thing']);
  assert.strictEqual(lib.get('Lightning Thing'), CARD);
  lib.set('Lightning Thing', CARD.replace('"A"', '"B"'));
  assert.strictEqual(lib.history('Lightning Thing').length, 1);
  lib.remove('Lightning Thing');
  assert.deepStrictEqual(lib.keys(), []);
  assert.strictEqual(fs.readdirSync(path.join(lib.dir, 'trash')).length, 1);
});

test('library survives reopening and keeps names with odd characters apart', () => {
  const dir = tmp();
  const a = new Library(dir);
  a.set('Fire // Ice', CARD);
  a.set('Fire  Ice', CARD);
  const b = new Library(dir);
  assert.deepStrictEqual(b.keys().sort(), ['Fire  Ice', 'Fire // Ice']);
});

test('looksLikeCard tells cards from settings', () => {
  assert.strictEqual(looksLikeCard(CARD), true);
  assert.strictEqual(looksLikeCard('true'), false);
  assert.strictEqual(looksLikeCard('{"a":1,"bbbbbbbbbbbbbbbbbb":2}'), false);
});

test('the creator fragment is wrapped in Spellforge\'s own shell, not the site', () => {
  const html = injectIntoHtml(wrapFragment('<div id="content"></div>'));
  assert.ok(html.indexOf('bridge-early.js') < html.indexOf('<title>'));
  assert.ok(html.indexOf('bridge.js"') > html.indexOf('id="content"'));
  assert.ok(html.includes('/__spellforge/ui.css') && html.includes('/__spellforge/ui.js'));
  assert.ok(!html.includes('globalHTML') && !html.includes('hamburger'));
});

test('only the creator is served; card fonts are extracted from the site stylesheet', () => {
  assert.ok(isCreatorPath('/creator/') && isCreatorPath('/creator') && isCreatorPath('/creator/index.html'));
  assert.ok(!isCreatorPath('/') && !isCreatorPath('/gallery/') && !isCreatorPath('/print/'));
  const css = fontFaceCss('body{color:red}@font-face {\n\tfont-family: belerenb;\n\tsrc: url("../fonts/beleren-b.ttf") format(\'truetype\');\n}.x{}');
  assert.ok(css.startsWith('@font-face') && css.includes('url("/fonts/beleren-b.ttf")') && !css.includes('color:red'));
});

test('command line arguments', () => {
  assert.deepStrictEqual(parseArgs(['--render', 'a.json', '--out', 'o', '--frame', 'UB']), { render: 'a.json', out: 'o', frame: 'UB' });
});

test('library lists cards with dates and keeps preview pictures', () => {
  const lib = new Library(tmp());
  lib.set('A card', CARD);
  assert.strictEqual(lib.list()[0].thumb, null);
  const jpeg = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
  assert.strictEqual(lib.setThumb('A card', jpeg), true);
  assert.strictEqual(lib.setThumb('Missing', jpeg), false);
  const [row] = new Library(lib.dir).list();
  assert.strictEqual(row.key, 'A card');
  assert.strictEqual(row.thumb, jpeg);
  assert.ok(row.updatedAt);
  lib.remove('A card');
  assert.deepStrictEqual(fs.readdirSync(path.join(lib.dir, 'thumbs')), []);
});

test('library list knows which set a card is in', () => {
  const lib = new Library(tmp());
  lib.set('In set', JSON.stringify({ frames: [], text: {}, sfSet: { id: 's1', name: 'My Set', code: 'MYS' } }));
  lib.set('Loose', CARD);
  const rows = Object.fromEntries(lib.list().map((r) => [r.key, r.set]));
  assert.deepStrictEqual(rows, { 'In set': 's1', Loose: null });
  lib.set('In set', CARD);
  assert.strictEqual(lib.list().find((r) => r.key === 'In set').set, null);
});

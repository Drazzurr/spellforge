const test = require('node:test');
const assert = require('node:assert');
const core = require('../src/ui/tts.js');
const { writeSavedObject } = require('../src/main/tts-object.js');
const fs = require('fs');
const os = require('os');
const path = require('path');

const deck = {
  id: 'd1',
  name: 'Shadow Army',
  cards: [
    { key: 'Sung Jinwoo', count: 1, board: 'commander' },
    { key: 'Bolt', count: 3 },
    { key: 'Bolt', count: 1, board: 'main' },
    { key: 'Delver', count: 2 },
    { key: 'Duress', count: 2, board: 'side' },
    { key: 'Maybe card', count: 1, board: 'maybe' },
    { key: 'Zero', count: 0 },
  ],
};

test('piles: commander and main by default, sideboard on request, never the maybeboard', () => {
  const p = core.deckPiles(deck);
  assert.deepStrictEqual(p.map((x) => x.board), ['commander', 'main']);
  assert.deepStrictEqual(p[1].counts, [{ key: 'Bolt', count: 4 }, { key: 'Delver', count: 2 }]);
  assert.strictEqual(p[0].faceUp, true);
  const s = core.deckPiles(deck, { sideboard: true });
  assert.deepStrictEqual(s.map((x) => x.board), ['commander', 'main', 'side']);
  assert.deepStrictEqual(s[2].counts, [{ key: 'Duress', count: 2 }]);
  assert.deepStrictEqual(core.deckPiles({ cards: [] }), []);
});

test('card ids follow TTS sheet numbering (69 per sheet)', () => {
  assert.strictEqual(core.cardId(0), 100);
  assert.strictEqual(core.cardId(68), 168);
  assert.strictEqual(core.cardId(69), 200);
  assert.deepStrictEqual(core.grid(69), { cols: 10, rows: 7 });
});

test('saved object: one object per pile, commander face up, two-sided as states', () => {
  const sheets = [{ url: core.IMG.sheet(1), cols: 3, rows: 2 }];
  const cmd = { name: 'Sung Jinwoo', id: 100 };
  const bolt = { name: 'Bolt', id: 101 };
  const delver = { name: 'Delver of Secrets', id: 102, back: { name: 'Insectile Aberration', id: 103 } };
  const o = core.buildSavedObject({
    name: 'Shadow Army',
    sheets,
    backUrl: core.IMG.back,
    piles: [
      { board: 'commander', name: 'Commander', faceUp: true, x: -3.5, cards: [cmd] },
      { board: 'main', name: 'Deck', faceUp: false, x: 0, cards: [bolt, bolt, delver] },
    ],
  });
  assert.strictEqual(o.ObjectStates.length, 2);
  const [c, d] = o.ObjectStates;
  assert.strictEqual(c.Name, 'Card');
  assert.strictEqual(c.Transform.rotZ, 0);
  assert.strictEqual(c.Transform.posX, -3.5);
  assert.strictEqual(d.Name, 'DeckCustom');
  assert.strictEqual(d.Transform.rotZ, 180);
  assert.strictEqual(d.Nickname, 'Shadow Army - Deck');
  assert.deepStrictEqual(d.DeckIDs, [101, 101, 102]);
  assert.strictEqual(d.ContainedObjects[2].States[2].Nickname, 'Insectile Aberration');
  assert.strictEqual(d.ContainedObjects[2].States[2].CardID, 103);
  assert.strictEqual(d.CustomDeck[1].FaceURL, 'sf-img://sheet/1');
  const guids = new Set([c.GUID, d.GUID, ...d.ContainedObjects.map((x) => x.GUID)]);
  assert.strictEqual(guids.size, 5);
  const f = core.fillImages(o, (what, n) => (what === 'back' ? 'file:///b.jpg' : `file:///s${n}.jpg`));
  assert.strictEqual(f.ObjectStates[1].CustomDeck[1].FaceURL, 'file:///s1.jpg');
  assert.strictEqual(f.ObjectStates[1].ContainedObjects[0].CustomDeck[1].BackURL, 'file:///b.jpg');
  assert.ok(!JSON.stringify(f).includes('sf-img://'));
});

test('a deck alone stays one pile named after the deck', () => {
  const o = core.buildSavedObject({ name: 'Solo', sheets: [{ url: 'x', cols: 2, rows: 2 }], backUrl: 'b', piles: [{ name: 'Deck', x: 0, cards: [{ name: 'A', id: 100 }, { name: 'B', id: 101 }] }] });
  assert.strictEqual(o.ObjectStates.length, 1);
  assert.strictEqual(o.ObjectStates[0].Nickname, 'Solo');
});

test('deck list text', () => {
  const t = core.deckListText([
    { board: 'commander', name: 'Commander', lines: [{ count: 1, name: 'Sung Jinwoo' }] },
    { board: 'main', name: 'Deck', lines: [{ count: 4, name: 'Bolt' }, { count: 2, name: 'Delver of Secrets // Insectile Aberration' }] },
  ]);
  assert.strictEqual(t, 'Commander\r\n1 Sung Jinwoo\r\n\r\nDeck\r\n4 Bolt\r\n2 Delver of Secrets // Insectile Aberration\r\n');
});

test('zip helpers: safe names, public picture paths, installer only copies', () => {
  assert.strictEqual(core.safeName('My: Deck?. '), 'My Deck');
  assert.strictEqual(core.safeName(''), 'Deck');
  assert.strictEqual(core.publicUrl('My Deck', 'sheet 1 x.jpg'), 'file:///C:/Users/Public/Documents/Spellforge TTS/My Deck/sheet 1 x.jpg');
  const bat = core.installBat('My Deck');
  const cmds = bat.split('\r\n').filter((l) => l && !/^(@echo|rem |setlocal|echo |pause|for \/f|if not defined)/.test(l));
  assert.strictEqual(cmds.length, 2);
  assert.ok(cmds.every((l) => l.startsWith('xcopy ')));
  assert.ok(bat.includes('C:\\Users\\Public\\Documents\\Spellforge TTS\\My Deck'));
});

test('Electron host fills a ready-made deck object with the written files', () => {
  const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-tts-deck-'));
  const object = core.buildSavedObject({ name: 'D', sheets: [{ url: core.IMG.sheet(1), cols: 2, rows: 2 }], backUrl: core.IMG.back, piles: [{ name: 'Commander', faceUp: true, x: -3.5, cards: [{ name: 'C', id: 100 }] }, { name: 'Deck', x: 0, cards: [{ name: 'A', id: 101 }, { name: 'A', id: 101 }] }] });
  const r = writeSavedObject(docs, { name: 'D', sheets: [{ bytes: [1], cols: 2, rows: 2 }], back: [2], thumb: null, cards: [], object });
  const j = JSON.parse(fs.readFileSync(r.jsonPath, 'utf8'));
  assert.strictEqual(j.ObjectStates.length, 2);
  const face = j.ObjectStates[1].CustomDeck[1].FaceURL;
  assert.match(face, /^file:\/\/.*sheet 1 .*\.jpg$/);
  // file:///C:/... on Windows, file:///tmp/... elsewhere (spaces are left as they are).
  assert.ok(fs.existsSync(face.replace(/^file:\/\//, '').replace(/^\/([A-Za-z]:)/, '$1')));
  assert.ok(!JSON.stringify(j).includes('sf-img://'));
});

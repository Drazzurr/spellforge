const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildSavedObject, writeSavedObject, fileUrl } = require('../src/main/tts-object.js');

test('file urls', () => {
  assert.strictEqual(fileUrl('C:\\Users\\Jo\\My Games\\a.jpg'), 'file:///C:/Users/Jo/My Games/a.jpg');
  assert.strictEqual(fileUrl('/home/jo/a.jpg'), 'file:///home/jo/a.jpg');
});

test('deck with names and a two-sided card', () => {
  const o = buildSavedObject({
    name: 'Izzet',
    sheets: [{ url: 'file:///s1.jpg', cols: 3, rows: 2 }],
    backUrl: 'file:///b.jpg',
    cards: [{ name: 'Bolt', id: 100 }, { name: 'Bolt', id: 100 }, { name: 'Delver of Secrets', id: 101, back: { name: 'Insectile Aberration', id: 102 } }],
  });
  const d = o.ObjectStates[0];
  assert.strictEqual(d.Name, 'DeckCustom');
  assert.deepStrictEqual(d.DeckIDs, [100, 100, 101]);
  assert.deepStrictEqual(d.ContainedObjects.map((c) => c.Nickname), ['Bolt', 'Bolt', 'Delver of Secrets']);
  assert.strictEqual(d.ContainedObjects[2].States[2].Nickname, 'Insectile Aberration');
  assert.strictEqual(d.ContainedObjects[2].States[2].CardID, 102);
  assert.strictEqual(d.CustomDeck[1].FaceURL, 'file:///s1.jpg');
  assert.strictEqual(d.CustomDeck[1].NumWidth, 3);
});

test('writes pictures and the saved object', () => {
  const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-tts-'));
  const r = writeSavedObject(docs, { name: 'My: Deck', sheets: [{ bytes: [1, 2, 3], cols: 2, rows: 1 }], back: [4], thumb: [5], cards: [{ name: 'A', id: 100 }] });
  assert.ok(r.jsonPath.endsWith(path.join('Saved Objects', 'Spellforge', 'My Deck.json')));
  const j = JSON.parse(fs.readFileSync(r.jsonPath, 'utf8'));
  assert.strictEqual(j.ObjectStates[0].Name, 'Card');
  assert.ok(fs.existsSync(j.ObjectStates[0].CustomDeck[1].FaceURL.replace(/^file:\/\//, '').replace(/^\/([A-Za-z]:)/, '$1')));
  assert.strictEqual(r.ttsFound, false);
});

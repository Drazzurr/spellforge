// Tests for engine/core-wasm.js: the WebAssembly core and its pure-JS fallback give the same
// results as the JS engine. Build the WebAssembly first: rust/build-wasm.sh. Run: node --test engine/test/*.mjs
// (The full differential test over ~750,000 cases is rust/tools/diff-autoframe.mjs.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

import { loadCore, coreIfLoaded, CoreUnavailableError } from '../core-wasm.js';
import * as cardModel from '../card-model.js';
import * as af from '../catalog/auto-frame.js';
import * as sf from '../catalog/scryfall.js';
import * as ld from '../catalog/layout-data.js';
import * as pre from '../text/preprocess.js';

const require = createRequire(import.meta.url);
const wasmFile = new URL('../wasm/spellforge_wasm_bg.wasm', import.meta.url);
const hasWasm = fs.existsSync(wasmFile);
const presets = JSON.parse(fs.readFileSync(new URL('../../src/presets/presets.json', import.meta.url), 'utf8')).presets;
const clone = (v) => JSON.parse(JSON.stringify(v));

const wasmCore = hasWasm ? await loadCore({ wasm: fs.readFileSync(wasmFile) }) : null;
const jsCore = await loadCore({ disable: true, reload: true });

/** Minimal zip reader for the tests: [{ name, data }]. */
function unzip(bytes) {
  const b = Buffer.from(bytes);
  const end = b.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = b.readUInt16LE(end + 10);
  let p = b.readUInt32LE(end + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    assert.equal(b.readUInt32LE(p), 0x02014b50);
    const method = b.readUInt16LE(p + 10);
    const crc = b.readUInt32LE(p + 16);
    const csize = b.readUInt32LE(p + 20);
    const nl = b.readUInt16LE(p + 28);
    const local = b.readUInt32LE(p + 42);
    const name = b.toString('utf8', p + 46, p + 46 + nl);
    p += 46 + nl + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
    const at = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const raw = b.subarray(at, at + csize);
    const data = method === 8 ? zlib.inflateRawSync(raw) : raw;
    assert.equal(zlib.crc32 ? zlib.crc32(data) : crc, crc, `${name} crc`);
    out.push({ name, data: new Uint8Array(data) });
  }
  return out;
}

test('loads the WebAssembly core once', { skip: !hasWasm && 'run rust/build-wasm.sh first' }, async () => {
  assert.equal(wasmCore.wasm, true);
  assert.match(wasmCore.version, /^\d+\.\d+\.\d+$/);
  assert.equal(await loadCore(), jsCore); // later calls get the cached core (the last one loaded)
  assert.equal(coreIfLoaded(), jsCore);
});

test('JS fallback: same functions, Rust-only ones say why they are missing', () => {
  assert.equal(jsCore.wasm, false);
  assert.equal(jsCore.autoFrameCard, af.autoFrameCard);
  assert.throws(() => jsCore.validateCard({}), CoreUnavailableError);
  assert.throws(() => jsCore.checkText('x'), /needs the WebAssembly core/);
});

for (const [label, core] of [['wasm', wasmCore], ['js', jsCore]]) {
  const skip = !core && 'run rust/build-wasm.sh first';

  test(`${label}: card model matches card-model.js`, { skip }, () => {
    for (const p of presets.slice(0, 20)) {
      assert.deepEqual(core.normalizeCard(p.card), cardModel.normalizeCard(p.card));
      const opts = { savedAt: new Date(Date.UTC(2026, 0, 2)) };
      assert.equal(core.envelopeToJSON(p.card, opts, 2), cardModel.envelopeToJSON(p.card, opts, 2));
      assert.deepEqual(core.readEnvelope(cardModel.envelopeToJSON(p.card, opts)), cardModel.readEnvelope(cardModel.envelopeToJSON(p.card, opts)));
    }
    assert.equal(core.toNumber('x'), undefined);
    assert.equal(core.toNumber(' 0.07661691542288557 '), 0.07661691542288557);
    assert.throws(() => core.readEnvelope('{}'), /No card found/);
    assert.throws(() => core.readEnvelope('nope'), /Not a card file \(invalid JSON\)/);
  });

  test(`${label}: library records read as cards`, { skip }, () => {
    const a = presets[0].card;
    const b = presets[1].card;
    const env = cardModel.writeEnvelope(b, { savedAt: '2026-01-01T00:00:00.000Z' });
    const rows = [{ key: 'one', json: JSON.stringify(a), savedAt: 1 }, { key: 'two', json: JSON.stringify(env) }, { key: 'bad', json: '{' }];
    const r = core.readEnvelope(rows);
    assert.deepEqual(r.map((e) => [e.key, e.source]), [['one', 'library'], ['two', 'sfcard-v2']]);
    assert.deepEqual(r[0].card, a);
    const pairs = core.readEnvelope(JSON.stringify([['k', JSON.stringify(a)], { frames: [] }]));
    assert.deepEqual(pairs.map((e) => [e.key, e.source]), [['k', 'library'], [null, 'card']]);
    assert.equal(core.readEnvelope({ key: 'autosave', json: JSON.stringify(a), name: 'x' })[0].key, 'autosave');
    // Desktop autosave (no key), trash rows, sync files.
    const deskFile = JSON.stringify({ savedAt: '2026-01-01T00:00:00.000Z', name: 'X', json: JSON.stringify(a) });
    const desk = core.readEnvelope(deskFile);
    assert.deepEqual([desk[0].key, desk[0].source, desk[0].savedAt], [null, 'library', '2026-01-01T00:00:00.000Z']);
    assert.equal(core.readEnvelope([{ key: 'T', json: '{}', deletedAt: 3 }, { key: 'S', json: '{}', thumb: null }]).length, 2);
    assert.throws(() => core.readEnvelope({ json: '{}' }), /No card found/);
    // Both cores read the same.
    if (wasmCore) for (const v of [rows, deskFile, [{ key: 1, json: JSON.stringify(env) }]]) assert.deepEqual(core.readEnvelope(v), wasmCore.readEnvelope(v));
  });

  test(`${label}: auto-frame matches auto-frame.js and keeps unchanged cards`, { skip }, () => {
    for (const p of presets) {
      for (const style of ['M15Regular-1', 'Borderless', 'UB', 'Etched']) {
        const c = clone(p.card);
        const want = af.autoFrameCard(clone(p.card), style);
        const got = core.autoFrameCard(c, style);
        assert.deepEqual(got, want, `${p.name} ${style}`);
      }
      const same = { ...clone(p.card), sfAutoFrame: 'nope' };
      assert.equal(core.autoFrameCard(same), same);
    }
    assert.deepEqual(core.buildAutoFrame('M15Regular-1', { colors: ['W', 'U'], typeLine: 'Legendary Creature', power: '1/1' }), af.buildAutoFrame('M15Regular-1', { colors: ['W', 'U'], typeLine: 'Legendary Creature', power: '1/1' }));
    assert.deepEqual(core.frameStyleConfig('UB'), af.frameStyleConfig('UB'));
  });

  test(`${label}: layout data changes the card in place, like layout-data.js`, { skip }, () => {
    for (const p of presets.filter((x) => x.card.planeswalker || x.card.saga || (x.card.text && x.card.text.level0c))) {
      const mine = clone(p.card);
      const pwBefore = mine.planeswalker;
      const theirs = clone(p.card);
      assert.equal(core.settleLayoutData(mine), mine);
      ld.settleLayoutData(theirs);
      assert.deepEqual(mine, theirs, p.name);
      if (pwBefore) assert.equal(mine.planeswalker, pwBefore); // nested objects are kept, as in JS
    }
  });

  test(`${label}: Scryfall import without a catalog matches scryfall.js`, { skip }, async () => {
    const bear = { object: 'card', layout: 'normal', lang: 'en', name: 'Test Bear', mana_cost: '{1}{G}', type_line: 'Creature — Bear', oracle_text: 'Trample (Excess damage.)', power: '2', toughness: '2', set: 'tst', rarity: 'common', image_uris: { art_crop: 'https://example.test/a.jpg' } };
    for (const o of [{}, { style: 'M15Regular-1', card: presets[0].card, importCollectorInfo: true }]) {
      assert.deepEqual(await core.cardFromScryfallDetailed(bear, o), await sf.cardFromScryfallDetailed(bear, o));
      assert.deepEqual(await core.cardFromSpec({ name: 'X', rules: '~ taps.' }, o), await sf.cardFromSpec({ name: 'X', rules: '~ taps.' }, o));
    }
    // With a frame catalog the JS import runs (the catalog lives in JS).
    const r = await core.cardFromScryfallDetailed(bear, { style: 'M15Regular-1', catalog: { packs: {} } });
    assert.ok(r.notes.some((n) => /is not in the catalog/.test(n)));
    const list = sf.scryfallFaces(bear);
    assert.deepEqual(core.applyScryfallText(presets[0].card, list, undefined, {}), sf.applyScryfallText(presets[0].card, list, undefined, {}));
    assert.equal(core.romanNumeral(12), 'XII');
    assert.deepEqual(core.parseSagaChapters('I — A.\nII, III — B.'), sf.parseSagaChapters('I — A.\nII, III — B.'));
  });

  test(`${label}: text codes match preprocess.js`, { skip }, () => {
    const card = presets[0].card;
    for (const box of Object.values(card.text)) {
      const raw = pre.prepareRawText(box, card, { italicizeReminderText: true });
      assert.equal(core.prepareRawText(box, card, { italicizeReminderText: true }), raw);
      assert.deepEqual(core.tokenize(raw, box, 30, 28.14), pre.tokenize(raw, box, 30, 28.14));
    }
    assert.equal(core.classifyCode('left20'), 'moveleft');
    assert.equal(core.codeOf('{W/U}'), 'w/u');
  });

  test(`${label}: zip writer`, { skip }, () => {
    const z = new core.ZipWriter();
    const text = new TextEncoder().encode('card '.repeat(1000));
    z.add('cards/a.sfcard', text, 6, Date.UTC(2026, 0, 2));
    z.add('ä.png', new Uint8Array([1, 2, 3]), 0, 0);
    assert.throws(() => z.add('../x', new Uint8Array(0), 0, 0));
    assert.equal(z.count(), 2);
    const files = unzip(z.finish());
    assert.deepEqual(files.map((f) => f.name), ['cards/a.sfcard', 'ä.png']);
    assert.deepEqual(files[0].data, text);
    assert.deepEqual(files[1].data, new Uint8Array([1, 2, 3]));
    assert.equal(core.crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  });
}

test('wasm only: validation, text checks and TTS objects', { skip: !hasWasm && 'run rust/build-wasm.sh first' }, () => {
  const card = clone(presets[0].card);
  card.artSource = 'https://example.test/art.png';
  card.frames[0].src = 'data:image/png;base64,@@@';
  delete card.text;
  const codes = wasmCore.validateCard(card).map((p) => p.code);
  assert.ok(codes.includes('remote-image') && codes.includes('broken-data-url'));
  assert.deepEqual(wasmCore.validateCard(presets[0].card), []);
  const t = wasmCore.checkText('Pay {2}{W/U}: {zz} draw {', { symbols: [] });
  assert.deepEqual(t.problems.map((p) => p.code), ['unclosed-brace', 'unknown-code']);
  assert.deepEqual(wasmCore.manaCostTokens('{2}{q}', ['q']).map((x) => x.symbol), [true, true]);

  // Same saved object as the desktop app's tts-object.js, GUIDs aside.
  const { buildSavedObject } = require('../../src/main/tts-object.js');
  const input = { name: 'Izzet', sheets: [{ url: 'file:///s1.jpg', cols: 3, rows: 2 }, { url: 'file:///s2.jpg', cols: 1, rows: 1 }], backUrl: 'file:///b.jpg', cards: [{ name: 'Bolt', id: 100 }, { name: 'Delver', id: 201, back: { name: 'Aberration', id: 102 } }] };
  const noGuid = (o) => JSON.parse(JSON.stringify(o, (k, v) => (k === 'GUID' ? 'x' : v)));
  assert.deepEqual(noGuid(wasmCore.buildSavedObject(input)), noGuid(buildSavedObject(input)));
  assert.deepEqual(noGuid(wasmCore.buildSavedObject({ ...input, cards: [input.cards[1]] })), noGuid(buildSavedObject({ ...input, cards: [input.cards[1]] })));
  assert.equal(wasmCore.buildSavedObject(input, 7).ObjectStates[0].GUID, wasmCore.buildSavedObject(input, 7).ObjectStates[0].GUID);
  assert.equal(wasmCore.safeName('My: Deck'), 'My Deck');
});

test('unknown numbers keep their exact text through the WebAssembly core', { skip: !hasWasm && 'run rust/build-wasm.sh first' }, () => {
  const card = { frames: [], artX: 0.07661691542288557, big: 12345678901234567890, s: '0.10', n: -0, list: [1, 2.5, '3'] };
  const env = JSON.parse(wasmCore.envelopeToJSON(card, { savedAt: 'x' }));
  assert.deepEqual(env.card, JSON.parse(JSON.stringify(card)));
  assert.deepEqual(Object.keys(env.card), Object.keys(card));
});

test('picture data: URLs do not cross into the WebAssembly core and come back unchanged', { skip: !wasmCore }, () => {
  const art = 'data:image/png;base64,' + 'A'.repeat(5000);
  const back = 'data:image/png;base64,' + 'B'.repeat(5000);
  const card = { version: 'm15Regular', artSource: art, frames: [], text: { type: { text: 'Creature — Elf' }, mana: { text: '{G}' } }, sfDFC: { other: { artSource: back, text: {} } } };
  const n = wasmCore.normalizeCard(card);
  assert.equal(n.artSource, art);
  assert.equal(n.sfDFC.other.artSource, back);
  const settled = { ...card, sfDFC: { other: { ...card.sfDFC.other } } };
  wasmCore.settleLayoutData(settled);
  assert.equal(settled.artSource, art);
  assert.equal(settled.sfDFC.other.artSource, back);
  const framed = wasmCore.autoFrameCard(card, 'M15Regular-1');
  assert.equal(framed.artSource, art);
  assert.deepEqual(framed.frames, jsCore.autoFrameCard(card, 'M15Regular-1').frames);
});

test('getCore answers at once; startCore falls back to the JS core after its timeout', async () => {
  const { getCore, startCore } = await import('../core-wasm.js');
  assert.equal(typeof getCore().autoFrameCard, 'function');
  const c = await startCore({ timeout: 1 });
  assert.equal(typeof c.normalizeCard, 'function');
});

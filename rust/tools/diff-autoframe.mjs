#!/usr/bin/env node
/**
 * Differential test: runs the JS engine functions and the Rust core (the WebAssembly build in
 * engine/wasm/) over the same inputs and requires identical results (JSON text).
 *
 *   rust/build-wasm.sh && node rust/tools/diff-autoframe.mjs [--quick] [--verbose]
 *
 * Covers: buildAutoFrame over styles x colours x type lines x mana costs x P/T x Nyx option x
 * second mana cost; frameProperties; detectColors / autoFrameInputs over generated cards;
 * autoFrameCard over every preset (src/presets/presets.json) x every style x options;
 * normalizeCard, readEnvelope, writeEnvelope, envelopeToJSON, isCardLike, toNumber;
 * settleLayoutData / sizeSagaChapters; the Scryfall import (text helpers, parsers,
 * applyScryfallText over presets x sample cards, cardFromScryfallDetailed and
 * cardFromSpecDetailed without a catalog); text codes (prepareRawText, tokenize, splitWords,
 * classifyCode, codeOf, inlineCardName) over every text box of every preset and import.
 * Exits 1 on any difference.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const engine = (p) => import(path.join(root, 'engine', p));

const quick = process.argv.includes('--quick');
const verbose = process.argv.includes('--verbose');

const cardModel = await engine('card-model.js');
const af = await engine('catalog/auto-frame.js');
const sf = await engine('catalog/scryfall.js');
const ld = await engine('catalog/layout-data.js');
const pre = await engine('text/preprocess.js');
const wasm = await engine('wasm/spellforge_wasm.js');
wasm.initSync({ module: fs.readFileSync(path.join(root, 'engine/wasm/spellforge_wasm_bg.wasm')) });

const presets = JSON.parse(fs.readFileSync(path.join(root, 'src/presets/presets.json'), 'utf8')).presets;
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const UNDEF = { '\u0000undefined': 1 };

// ---------------------------------------------------------------------------- harness
const stats = new Map(); // name -> { cases, diffs }
const failures = [];
let pending = []; // { name, args, js }

function jsText(fn) {
  try {
    const v = fn();
    return v === undefined ? 'undefined' : JSON.stringify(v);
  } catch (e) {
    return `throws: ${e.message}`;
  }
}

/** Queues one comparison: the Rust function `name` on `args` against the JS result. */
function check(name, args, jsFn, label = name) {
  const js = jsText(jsFn);
  pending.push({ name, args, js, label });
  if (pending.length >= 2000) flush();
}

function encodeArgs(args) {
  let n = args.length;
  while (n > 0 && args[n - 1] === undefined) n--;
  return args.slice(0, n).map((a) => (a === undefined ? UNDEF : a));
}

function flush() {
  if (!pending.length) return;
  const batch = pending.map((p) => [p.name, encodeArgs(p.args)]);
  const results = JSON.parse(wasm.invoke('batch', JSON.stringify([batch])));
  results.forEach((r, i) => {
    const p = pending[i];
    let rust;
    if ('error' in r) rust = `throws: ${r.error}`;
    else if (r.undefined) rust = 'undefined';
    else rust = JSON.stringify(r.ok);
    const s = stats.get(p.label) || { cases: 0, diffs: 0 };
    s.cases++;
    const same = rust === p.js || (rust.startsWith('throws: ') && p.js.startsWith('throws: ') && sameError(rust, p.js));
    if (!same) {
      s.diffs++;
      if (failures.length < 40) failures.push({ label: p.label, args: JSON.stringify(p.args).slice(0, 600), js: p.js.slice(0, 900), rust: rust.slice(0, 900) });
    }
    stats.set(p.label, s);
  });
  pending = [];
}

// JSON parse errors word themselves differently in Rust and V8; the prefix must match.
const sameError = (a, b) => a.split(':').slice(0, 2).join(':') === b.split(':').slice(0, 2).join(':');

// ---------------------------------------------------------------------------- auto-frame
const styles = af.autoFrameStyles().map((s) => s.id);
const L = ['W', 'U', 'B', 'R', 'G'];
const colorSets = [[]];
for (const a of L) colorSets.push([a]);
for (const a of L) for (const b of L) if (a !== b) colorSets.push([a, b]);
colorSets.push(['W', 'U', 'B'], ['R', 'G', 'W'], ['U', 'B', 'R', 'G'], ['W', 'U', 'B', 'R', 'G'], ['G', 'G']);
const typeLines = [
  'Creature — Elf Druid', 'Legendary Creature — Human Wizard', 'Enchantment Creature — Nymph', 'Enchantment', 'Legendary Enchantment', 'Enchantment Artifact',
  'Artifact', 'Artifact Creature — Golem', 'Artifact — Vehicle', 'Land', 'Legendary Land', 'Basic Snow Land — Forest', 'Snow Creature — Bear',
  'Instant', 'Legendary Planeswalker — Jace', '',
];
const manaCosts = ['', '{G}', '{2}{W}{U}', '{W/U}{W/U}', '{G/P}', '{2/R}', '{C}', '{X}{B}{B}'];
const powers = [undefined, '2/2'];
const mana2s = ['', '{1}{R}'];

let combos = 0;
const styleList = quick ? styles.slice(0, 4) : styles;
for (const style of styleList)
  for (const colors of colorSets)
    for (const typeLine of typeLines)
      for (const manaCost of manaCosts)
        for (const power of powers)
          for (const alwaysNyx of [true, false])
            for (const manaCost2 of mana2s) {
              const o = { colors, manaCost, typeLine, alwaysNyx, manaCost2 };
              if (power !== undefined) o.power = power;
              check('buildAutoFrame', [style, o], () => af.buildAutoFrame(style, o));
              combos++;
            }
// aliases and odd inputs
for (const style of styles) {
  for (const o of [{}, { colors: ['W'], pt: '1/1' }, { colors: ['U'], toughness: '3' }, { colors: ['G'], power: '' }, { colors: ['B'], power: 0 }, { colors: ['w'] }, { colors: ['W', 'U'], typeLine: 'LEGENDARY CREATURE' }])
    check('buildAutoFrame', [style, o], () => af.buildAutoFrame(style, o), 'buildAutoFrame (odd inputs)');
  check('frameStyleConfig', [style], () => af.frameStyleConfig(style));
}
check('buildAutoFrame', ['nope', {}], () => af.buildAutoFrame('nope', {}), 'buildAutoFrame (odd inputs)');
check('autoFrameStyles', [], () => af.autoFrameStyles());
check('frameStyleConfig', ['false'], () => af.frameStyleConfig('false'));

for (const colors of colorSets)
  for (const manaCost of manaCosts)
    for (const typeLine of typeLines)
      for (const power of [undefined, '1/1'])
        for (const variant of [undefined, 'Borderless', 'Etched', 'Seventh'])
          check('frameProperties', [colors, manaCost, typeLine, power, variant], () => af.frameProperties(colors, manaCost, typeLine, power, variant));

// detectColors / autoFrameInputs over generated cards
const ruleTexts = [
  '', '{T}: Add {G}.', '{T}: Add {W} or {U}.', 'As this enters, choose a color.\n{T}: Add one mana of the chosen color.', '({T}: Add {R} or {G}.)',
  '{T}, Pay 1 life, Sacrifice this: Search your library for a Forest or Plains card, put it onto the battlefield, then shuffle.',
  'Search your library for a basic land card, reveal it, put it into your hand, then shuffle.', '{T}: Add one mana of any color.', 'This land enters the battlefield tapped.\nSearch for a land, put it onto the battlefield tapped.',
  'Flying{flavor}Add {B} said the flavor.', 'Islandwalk', 'When this enters, you may add {u}{u}.', 'Mountain Swamp',
];
const detectCards = [];
for (const type of ['Land', 'Snow Land — Island Swamp', 'Creature — Elf', 'Legendary Land', 'Artifact Land']) for (const rules of ruleTexts) for (const mana of ['', '{1}{G}{G}', '{W/B}']) detectCards.push({ text: { type: { text: type }, rules: { text: rules }, mana: { text: mana }, pt: { text: '2/2' } } });
detectCards.push({}, { text: {} }, { text: { type: { text: 7 } } }, { text: { type: { text: 'Land' }, rules: { text: null } } });
for (const card of detectCards) {
  check('detectColors', [card], () => af.detectColors(card));
  check('autoFrameInputs', [card], () => af.autoFrameInputs(card));
}

// autoFrameCard over every preset x every style x options
for (const p of presets) {
  const cards = [p.card, { ...p.card, sfAutoFrame: p.autoFrame }];
  for (const card of cards) {
    // (null = unchanged: JS hands back the same object.)
    check('autoFrameCardOrNull', [card], () => {
      const c = clone(card);
      const r = af.autoFrameCard(c);
      return r === c ? null : r;
    }, 'autoFrameCard (card style, unchanged = null)');
    for (const style of quick ? styles.slice(0, 3) : styles)
      for (const o of [{}, { alwaysNyx: false }, { spellforge: false }]) {
        const c = clone(card);
        check('autoFrameCard', [card, style, o], () => af.autoFrameCard(c, style, o));
      }
  }
  for (const l of p.card.frames || []) {
    check('isHandLayer', [l], () => af.isHandLayer(l));
    for (const style of styles) check('keptByStyle', [style, l], () => af.keptByStyle(style, l));
  }
}

// ---------------------------------------------------------------------------- card model
const odd = [
  null, 7, 'x', [], {}, { width: '0', height: -5, frames: 'no', text: [], manaSymbols: {}, version: 12, bottomInfo: 'x' },
  { width: '1e3', height: ' 2814 ', artX: '0.07661691542288557', artY: 0.07661691542288557, artZoom: '', marginX: 'abc', unknownField: { b: 1, a: [1, '2'] }, 10: 'ten', 2: 'two' },
  { format: 'spellforge-card', card: { frames: [], width: 100 } }, { width: '1e400' }, { version: null, text: null }, { bottomInfo: null },
];
for (const c of [...odd, ...presets.map((p) => p.card)]) {
  check('normalizeCard', [c], () => cardModel.normalizeCard(c));
  check('isCardLike', [c], () => cardModel.isCardLike(c));
}
for (const v of [0, -1.5, '12', ' 3.5e2 ', '.5', '5.', 'abc', '', null, true, [], '0x10', '1e400', '+4', '-.5e-3', '١٢']) check('toNumber', [v], () => cardModel.toNumber(v));

const savedAt = '2026-12-15T00:00:00.000Z';
const envTexts = [
  JSON.stringify({ format: 'spellforge-card', version: 1, savedAt, engine: { name: 'cardconjurer' }, card: presets[0].card }),
  JSON.stringify({ format: 'spellforge-card', version: '2', card: { frames: [] } }),
  JSON.stringify({ format: 'spellforge-card', version: 3, card: { text: {} } }),
  JSON.stringify(presets.slice(0, 5).map((p, i) => ({ key: p.name, data: i % 2 ? JSON.stringify(p.card) : p.card }))),
  JSON.stringify([{ key: 'bad', data: 'not json' }, { data: { frames: [] } }, { key: 1, data: { format: 'spellforge-card', version: 2, card: { frames: [] } } }, 5, { frames: [] }]),
  JSON.stringify(presets[3].card),
  '﻿' + JSON.stringify({ text: {} }),
  '{"a":1}', '[]', 'nope', '[1,2]', '{"format":"spellforge-card","card":"x"}',
  JSON.stringify({ artSource: 'x' }), JSON.stringify({ version: 'm15', width: 1 }),
];
for (const t of envTexts) {
  check('readEnvelope', [t], () => cardModel.readEnvelope(t));
  let parsed;
  try {
    parsed = JSON.parse(t.replace(/^﻿/, ''));
  } catch {
    continue;
  }
  check('readEnvelope', [parsed], () => cardModel.readEnvelope(parsed), 'readEnvelope (parsed)');
}
for (const p of presets.slice(0, quick ? 5 : 107)) {
  const withImage = clone(p.card);
  if (withImage.frames[0]) withImage.frames[0].image = { width: 1 };
  for (const opts of [{ savedAt }, { savedAt, engineVersion: '9.9' }, { savedAt, engine: { ref: 'abc', name: 'x' } }]) {
    check('writeEnvelope', [p.card, opts], () => cardModel.writeEnvelope(p.card, opts));
    for (const space of [undefined, 2, '\t', 0, 12]) check('envelopeToJSON', [withImage, opts, space], () => cardModel.envelopeToJSON(withImage, opts, space));
  }
}

// ---------------------------------------------------------------------------- layout data
for (const p of presets) {
  for (const scripts of [undefined, ['/js/frames/versionPlaneswalker.js'], ['/js/frames/versionSaga.js'], ['/js/frames/versionClass.js']]) {
    const c = clone(p.card);
    check('settleLayoutData', [p.card, scripts], () => ld.settleLayoutData(c, scripts));
  }
  if (p.card.saga && p.card.text && p.card.text.ability0) {
    const c = clone(p.card);
    check('sizeSagaChapters', [p.card], () => {
      ld.sizeSagaChapters(c);
      return c;
    });
  }
  check('hPx', [p.card, 0.0162], () => ld.hPx(p.card, 0.0162));
  check('classHeader', [p.card.version], () => ld.classHeader(p.card.version));
}

// ---------------------------------------------------------------------------- Scryfall import
const face = (o) => ({ object: 'card_face', ...o });
const samples = [
  { object: 'card', layout: 'normal', lang: 'en', name: 'Mossback Strider', mana_cost: '{2}{G}', type_line: 'Creature — Elk', oracle_text: 'Trample (It can deal excess damage.)\nLandfall — Whenever a land you control enters, it gets +1/+1 until end of turn.', flavor_text: '"Where it walks, *roots* follow."\nSecond line.', power: '3', toughness: '2', set: 'tst', rarity: 'common', collector_number: '12', artist: 'A. Painter', image_uris: { art_crop: 'https://example.test/a.jpg' }, keywords: ['Trample', 'Landfall'] },
  { object: 'card', layout: 'normal', lang: 'en', name: 'Archmage of Tides', mana_cost: '{1}{U}{U}', type_line: 'Legendary Planeswalker — Nera', oracle_text: '+1: Draw a card, then discard a card.\n−3: Return target creature to its owner\'s hand.\n−8: You get an emblem with "Spells you cast cost {1} less."\nThis can be your commander.\nExtra fifth line.', loyalty: '4', set: 'tst', rarity: 'mythic' },
  { object: 'card', layout: 'saga', lang: 'en', name: 'The Long Winter', mana_cost: '{3}{U}', type_line: 'Enchantment — Saga', oracle_text: '(As this Saga enters and after your draw step, add a lore counter.)\nI — Tap all creatures.\nII, III — Creatures don\'t untap.\nIV — Draw two cards.', keywords: ['Read ahead'], set: 'tst', rarity: 'rare' },
  { object: 'card', layout: 'class', lang: 'en', name: 'Tinker Class', mana_cost: '{R}', type_line: 'Enchantment — Class', oracle_text: '(Gain the next level as a sorcery to add its ability.)\nArtifacts cost {1} less.\n{1}{R}: Level 2\nWhenever you cast an artifact, deal 1 damage.\n{3}{R}: Level 3\nArtifacts have haste.', flavor_text: 'Gears.', set: 'tst', rarity: 'uncommon' },
  { object: 'card', layout: 'leveler', lang: 'en', name: 'Squire Ascendant', mana_cost: '{W}', type_line: 'Creature — Human Knight', oracle_text: 'Level up {2} ({2}: Put a level counter on this. Level up only as a sorcery.)\nLEVEL 2-5\n2/3\nFirst strike\nLEVEL 6+\n4/4\nDouble strike', power: '1', toughness: '1', set: 'tst', rarity: 'rare' },
  { object: 'card', layout: 'prototype', lang: 'en', name: 'Clockwork Titan', mana_cost: '{7}', type_line: 'Artifact Creature — Construct', oracle_text: 'Prototype {2}{R} — 3/2 (You may cast this spell with different mana cost, color, and size.)\nHaste', power: '7', toughness: '6', set: 'tst', rarity: 'rare' },
  { object: 'card', layout: 'mutate', lang: 'en', name: 'Dreadmaw Hybrid', mana_cost: '{3}{G}', type_line: 'Creature — Dinosaur', oracle_text: 'Mutate {2}{G} (If you cast this spell for its mutate cost, put it over or under target non-Human creature you own.)\nWhenever this mutates, draw a card.', power: '4', toughness: '4', set: 'tst', rarity: 'uncommon' },
  { object: 'card', layout: 'vanguard', lang: 'en', name: 'Avatar of Tests', type_line: 'Vanguard', oracle_text: 'At the beginning of your upkeep, scry 1.', flavor_text: 'Watching.', hand_modifier: '+1', life_modifier: '-3', set: 'tst', rarity: 'special' },
  { object: 'card', layout: 'transform', lang: 'en', name: 'Lantern Keeper // Lantern Wraith', set: 'tst', rarity: 'uncommon', collector_number: '40', image_uris: { art_crop: 'https://example.test/t.jpg' }, card_faces: [face({ name: 'Lantern Keeper', mana_cost: '{1}{B}', type_line: 'Creature — Human', oracle_text: 'At night, transform this.', power: '2', toughness: '1', flavor_text: 'Light.' }), face({ name: 'Lantern Wraith', mana_cost: '', type_line: 'Creature — Spirit', oracle_text: 'Flying', power: '3', toughness: '3' })] },
  { object: 'card', layout: 'modal_dfc', lang: 'en', name: 'Riverbend Path // Riverbend Ford', set: 'tst', rarity: 'rare', card_faces: [face({ name: 'Riverbend Path', mana_cost: '{1}{U}', type_line: 'Sorcery', oracle_text: 'Draw two cards.' }), face({ name: 'Riverbend Ford', mana_cost: '', type_line: 'Land', oracle_text: 'This enters tapped.\n{T}: Add {U}.' })] },
  { object: 'card', layout: 'adventure', lang: 'en', name: 'Hearth Ogre // Kindle', set: 'tst', rarity: 'rare', card_faces: [face({ name: 'Hearth Ogre', mana_cost: '{2}{R}', type_line: 'Creature — Ogre', oracle_text: 'Menace', power: '4', toughness: '3' }), face({ name: 'Kindle', mana_cost: '{R}', type_line: 'Instant — Adventure', oracle_text: 'Deal 2 damage.', flavor_text: '"Warm."' })] },
  { object: 'card', layout: 'split', lang: 'en', name: 'Rise // Fall', type_line: 'Sorcery // Sorcery', set: 'tst', rarity: 'uncommon', card_faces: [face({ name: 'Rise', mana_cost: '{U}{B}', type_line: 'Sorcery', oracle_text: 'Return a creature.' }), face({ name: 'Fall', mana_cost: '{B}{R}', type_line: 'Sorcery', oracle_text: 'Discard.' })] },
  { object: 'card', layout: 'split', lang: 'en', name: 'North Door // South Door', type_line: 'Enchantment — Room // Enchantment — Room', set: 'tst', rarity: 'uncommon', oracle_text: '(You may cast either half. That door unlocks on the battlefield.)', card_faces: [face({ name: 'North Door', mana_cost: '{1}{W}', type_line: 'Enchantment — Room', oracle_text: 'When you unlock this door, gain 3 life.' }), face({ name: 'South Door', mana_cost: '{3}{W}', type_line: 'Enchantment — Room', oracle_text: 'Creatures get +1/+1.' })] },
  { object: 'card', layout: 'transform', lang: 'en', name: 'Siege of Tests // Test Citadel', set: 'tst', rarity: 'rare', card_faces: [face({ name: 'Siege of Tests', mana_cost: '{2}{R}', type_line: 'Battle — Siege', oracle_text: 'When this enters, deal 2 damage.', defense: '5' }), face({ name: 'Test Citadel', type_line: 'Legendary Artifact', oracle_text: 'Tap: draw.', power: '1', toughness: '1' })] },
  { object: 'card', layout: 'flip', lang: 'en', name: 'Young Monk // Old Master', set: 'tst', rarity: 'rare', card_faces: [face({ name: 'Young Monk', mana_cost: '{W}', type_line: 'Creature — Human Monk', oracle_text: 'Flip it.', power: '1', toughness: '1' }), face({ name: 'Old Master', type_line: 'Legendary Creature — Human Monk', oracle_text: 'Others get +1/+1.', power: '2', toughness: '2' })] },
  { object: 'card', layout: 'normal', lang: 'en', name: 'Orbital Station', mana_cost: '{3}', type_line: 'Artifact — Spacecraft', oracle_text: 'When this enters, scry 2.\nStation (Tap another creature you control: Put charge counters equal to its power on this. Station only as a sorcery.)\nSTATION 5+\n5+ | Flying\nSTATION 9+\n9+ | Double strike', power: '5', toughness: '5', set: 'tst', rarity: 'rare' },
  { object: 'card', layout: 'normal', lang: 'ph', name: 'A-Glorious Thing', printed_name: 'A-Glorious Thing', mana_cost: '{W}', type_line: 'Creature — Cat', oracle_text: 'Choose one —\n• Gain 2 life.\n• Scry 1.\nRoll a d20.\n1—9 | Draw a card.\n10—20 | Draw two cards.', power: '*', toughness: '1+*', set: 'plst', collector_number: 'ABC-123', rarity: 'common' },
  { object: 'card', layout: 'normal', lang: 'en', name: 'Silvana, the Wanted', mana_cost: '{B}{R}', type_line: 'Legendary Creature — Human Rogue', oracle_text: 'Companion — Each creature card in your starting deck has odd mana value. (If this card is your chosen companion, you may put it into your hand from outside the game for {3} any time you could cast a sorcery.)\nCleave {2} [This deals [2] damage.]', power: '2', toughness: '2', set: 'tst', rarity: 'rare', flavor_name: 'Nickname Here' },
  { object: 'card', layout: 'token', lang: 'en', name: 'Spirit', type_line: 'Token Creature — Spirit', oracle_text: 'Flying', power: '1', toughness: '1', colors: ['W'], set: 'ttst' },
  { object: 'card', layout: 'normal', lang: 'de', name: 'Night Owl', printed_name: 'Nachteule', printed_type_line: 'Kreatur — Eule', printed_text: 'Fliegend', oracle_text: 'Flying', mana_cost: '{1}{U}', type_line: 'Creature — Bird', power: '1', toughness: '2', set: 'tst', rarity: 'common' },
  { object: 'card', layout: 'normal', lang: 'en', name: 'Spree Bundle', mana_cost: '{R}', type_line: 'Instant', oracle_text: 'Spree (Choose one or more additional costs.)\n+ {1} — Deal 1 damage.\n+ {2} — Draw.', keywords: ['Spree'], set: 'tst', rarity: 'uncommon' },
  { object: 'card', layout: 'normal', lang: 'en', name: 'Untyped', set: 'tst' },
];

for (const s of ['it\'s "fine"', '\'quoted\' "end"', 'a "b".', '"x")', '']) check('curlyQuotes', [s], () => sf.curlyQuotes(s));
for (const t of ['{2}{W/U}', '{g}{R}', 'none', '', '{G', 'W}']) check('colorsOf', [t], () => sf.colorsOf(t));
for (const n of [1, 4, 9, 14, 24, 1994, 0, -1, 2.5, '3']) check('romanNumeral', [n], () => sf.romanNumeral(n));
for (const [c, r] of [['DOM', 'mythic'], ['pmei', 'rare'], ['a22', 'uncommon'], ['cc', 'common'], [undefined, undefined], ['', 'special'], ['tsb', 'Common']]) check('setSymbolPath', [c, r], () => sf.setSymbolPath(c, r));
for (const t of ['Grizzly Bears {1}{G}\nCreature — Bear\n2/2', 'Bolt {R}\nInstant\nDeal 3.\nMore.', 'Just a name', '', '  \n  ', 'X\nCreature\nText\n*/1+*']) check('scryfallCardFromText', [t], () => sf.scryfallCardFromText(t));
const specs = [
  { name: 'Spec Bear', manaCost: '{1}{G}', typeLine: 'Creature — Bear', rules: 'Trample', flavor: '"Grr."', power: 2, toughness: 2, artist: 'Me', setCode: 'SF', rarity: 'rare', collectorNumber: '7', language: 'EN', art: 'https://example.test/art.png' },
  { name: '', rules: 'Text {W}', loyalty: 3 }, {}, null, { power: 0 }, { toughness: null, power: undefined },
];
for (const s of specs) check('specToScryfall', [s], () => sf.specToScryfall(s));
for (const s of samples) {
  check('scryfallFaces', [s], () => sf.scryfallFaces(s));
  for (const fn of ['parseLeveler', 'parsePrototype', 'parseMutate', 'parseVanguard', 'importRulesText']) check(fn, [s], () => sf[fn](s));
  const t = s.oracle_text || '';
  for (const fn of ['rollText', 'parseSagaChapters', 'sagaReminder', 'parseClassLevels', 'parseStation']) check(fn, [t], () => sf[fn](t));
  if (s.flavor_text) check('importFlavorText', [s.flavor_text], () => sf.importFlavorText(s.flavor_text));
  const list = sf.scryfallFaces(s);
  check('firstImportIndex', [list], () => sf.firstImportIndex(list));
  for (const e of list) check('multiFacedParts', [e, list], () => sf.multiFacedParts(e, list));
  check('multiFacedParts', [s], () => sf.multiFacedParts(s));
}
check('scryfallFaces', [samples], () => sf.scryfallFaces(samples), 'scryfallFaces (list)');
check('newCard', [], () => sf.newCard());

// applyScryfallText: every preset card x every sample (x each entry of multi-faced lists)
let applyCount = 0;
for (const p of presets) {
  for (const s of quick ? samples.slice(0, 6) : samples) {
    const list = sf.scryfallFaces(s);
    const indexes = [undefined, ...list.map((_, i) => i)];
    for (const index of indexes)
      for (const o of [{}, { importCollectorInfo: true, selectedTextIndex: 2 }, { lockSetSymbolCode: true, setSymbolCode: 'xyz' }]) {
        check('applyScryfallText', [p.card, list, index, o], () => sf.applyScryfallText(p.card, list, index, o));
        applyCount++;
      }
  }
}
check('applyScryfallText', [presets[0].card, [], 3], () => sf.applyScryfallText(presets[0].card, [], 3));

// Whole import without a catalog (async in JS).
const asyncChecks = [];
for (const s of samples)
  for (const o of [{}, { style: 'M15Regular-1' }, { style: 'Borderless', importCollectorInfo: true }, { card: presets[7].card }, { card: presets[7].card, style: 'false', alwaysNyx: false }, { style: 'UB', art: 'https://example.test/other.png', lockSetSymbolURL: true }, { index: 1, style: 'Etched' }])
    asyncChecks.push(['cardFromScryfallDetailed', [s, o], () => sf.cardFromScryfallDetailed(s, o)]);
for (const s of specs) for (const o of [{}, { style: 'M15Regular-1', card: presets[0].card }]) asyncChecks.push(['cardFromSpecDetailed', [s, o], () => sf.cardFromSpecDetailed(s, o)]);
for (const [name, args, fn] of asyncChecks) {
  let js;
  try {
    js = JSON.stringify(await fn());
  } catch (e) {
    js = `throws: ${e.message}`;
  }
  check(name, args, () => (js.startsWith('throws: ') ? (() => { throw new Error(js.slice(8)); })() : JSON.parse(js)));
}

// ---------------------------------------------------------------------------- text codes
const textCards = [...presets.map((p) => p.card)];
for (const s of samples.slice(0, quick ? 3 : samples.length)) {
  const t = sf.applyScryfallText(presets[0].card, sf.scryfallFaces(s), undefined, {});
  textCards.push(t.card);
}
textCards.push({ text: { title: { text: '{i}Name{/i} $& x' }, nickname: { text: null } } }, { version: 'pokemon', text: {} }, { version: 'dossier', showsFlavorBar: true, text: {} });
const prepOpts = [{}, { hideReminderText: true }, { italicizeReminderText: true }, { copyright: '™ & © 2026 Test' }, { copyright: 'none' }, { copyright: '', fields: { 'info-artist': 'Someone' } }];
const extraBoxes = [
  { name: 'Rules', text: 'Fly (reminder) ~ and {cardname} - ok //{flavor}"Flavor (keep)"', allCaps: true },
  { name: 'wizards', text: 'old' }, { name: 'copyright', text: 'x' }, { name: 'Title', text: 'T (x)' },
  { name: 'Rules', text: '{flavor}At start ///second\nline', font: 'saloongirl' }, { text: 'a￮{savex2}{elemidinfo-artist}b' }, { text: null }, { text: 42 },
  { name: 'Rules', text: 'text{divider}more{-}dash{oldflavor}old', vertical: true }, { name: 'Mana', text: '{2}{W} {U}', manaCost: true, vertical: true },
];
let textCount = 0;
for (const card of textCards) {
  const boxes = [...Object.values(card.text || {}).filter((b) => b && typeof b === 'object'), ...(card === textCards[0] ? extraBoxes : [])];
  check('inlineCardName', [card], () => pre.inlineCardName(card));
  for (const box of boxes) {
    for (const o of card === textCards[0] ? prepOpts : prepOpts.slice(0, 2)) {
      check('prepareRawText', [box, card, o], () => pre.prepareRawText(box, card, o));
      textCount++;
    }
    const raw = pre.prepareRawText(box, card, {});
    check('tokenize', [raw, box, 30, 28.14], () => pre.tokenize(raw, box, 30, 28.14));
    check('splitWords', [raw], () => pre.splitWords(raw));
    for (const w of pre.tokenize(raw, box, 30, 28.14)) {
      if (!w.includes('{')) continue;
      check('codeOf', [w], () => pre.codeOf(w));
      check('classifyCode', [pre.codeOf(w), false], () => pre.classifyCode(pre.codeOf(w), false));
      check('classifyCode', [pre.codeOf(w), true], () => pre.classifyCode(pre.codeOf(w), true));
      check('isCodeToken', [w, false, false], () => pre.isCodeToken(w, false, false));
    }
  }
}
for (const c of ['line', 'lns', 'linenospace', '•', 'bullet', 'left', 'left20', 'right', 'right-5', 'up', 'up30', 'upinline5', 'down4', 'fontsize12', 'fontcolor#fff', 'font', 'fontbeleren', 'conditionalcolor:x', 'outlinecolor#000', 'outline2', 'ruby:a|b', 'roll1—9', 'rollcolor#f00', 'shadow3', 'kerning2', 'manacolordefault', 'manacolor#123', 'ptshift0,1', 'permashift1,2', 'arcradius3', 'arcstart2', 'rotate90', 'elemidx', 'savex', 'loadx2', 'indent', '/indent', 'w', 'w/u', '2/r', 'justify-center', 'planechase', 'fixtextalign', 'linecap', 'linejoinround', '']) {
  check('classifyCode', [c, false], () => pre.classifyCode(c, false));
  check('classifyCode', [c, true], () => pre.classifyCode(c, true));
}
for (const t of ['日本語 text', 'a b  c', '{a}{b}c{', '}x{y', 'émoji 😀 ok', '']) check('splitWords', [t], () => pre.splitWords(t));

// ---------------------------------------------------------------------------- image paths
// Every image address in the presets, plus old saved-card forms, against engine/assets.js.
const assets = await engine('assets.js');
const paths = new Set();
(function collect(v) {
  if (Array.isArray(v)) v.forEach(collect);
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) (typeof x === 'string' && /src|url|image/i.test(k) ? paths.add(x) : collect(x));
})(presets);
for (const base of [...paths].slice(0, 400)) {
  for (const p of [base, ` ${base} `, `https://drazzurr.github.io/cardconjurer${base.startsWith('/') ? '' : '/'}${base}`, `cc://app${base}?v=3#x`, `../../${base.replace(/^\//, '')}`]) paths.add(p);
}
for (const p of ['', '  ', 'data:image/png;base64,AAAA', 'BLOB:x', '//cardconjurer.com/img/a.png', 'https://www.CardConjurer.app/img/frames/borderless/m15GenericShowcaseFrameV.png',
  'https://raw.githubusercontent.com/someone/cardconjurer/abc123/img/x.png', 'https://cdn.jsdelivr.net/gh/x/cardconjurer@main/fonts/a.ttf', 'https://example.com/img/a.png',
  'cc://app', 'cc://app/', 'cc://app/other?q=1', 'http://localhost:8080/sfx/w.svg?x', 'img/frames/innerCrowns/new/fullart/w.png', './fonts/b.woff2', 'sfx/x', 'foo/img/a.png',
  'mailto:x', '/img/frames/innerCrowns/new/fullart/W.png', 'https://127.0.0.1/img/a\nb.png', 'https://card-conjurer.storage.googleapis.com/img/a.png?x=1', 'C:\\img\\a.png']) paths.add(p);
for (const p of paths) {
  check('normalizePath', [p, []], () => assets.normalizePath(p, { ownHosts: [] }));
  check('normalizePath', [p, ['My.Host']], () => assets.normalizePath(p.replace('cardconjurer.com', 'my.host'), { ownHosts: ['My.Host'] }), 'normalizePath (own host)');
}

// ---------------------------------------------------------------------------- library records
// Rows of the old app's stores (phone cards/history/trash, autosave, sync files) are read by the
// core only; its JS fallback (engine/core-wasm.js) must agree with the Rust build.
const jsCoreMod = await engine('core-wasm.js');
const jsCore = await jsCoreMod.loadCore({ disable: true });
const libTexts = [
  JSON.stringify(presets.slice(0, 3).map((p, i) => ({ key: p.name, json: JSON.stringify(p.card), savedAt: 1700000000000 + i }))),
  JSON.stringify({ json: JSON.stringify(presets[1].card), savedAt: 5 }),
  JSON.stringify({ name: 'x', json: JSON.stringify(presets[2].card) }),
  JSON.stringify([[presets[0].name, JSON.stringify(presets[0].card)], ['bad', 'not json']]),
  JSON.stringify({ json: '{}' }), JSON.stringify({ key: 'k', json: 'nope' }), JSON.stringify({ key: 'k', json: '{}', data: {} }),
];
for (const t of libTexts) {
  check('readEnvelope', [t], () => jsCore.readEnvelope(t), 'readEnvelope (library records, JS fallback)');
  check('readEnvelope', [JSON.parse(t)], () => jsCore.readEnvelope(JSON.parse(t)), 'readEnvelope (library records, JS fallback)');
}

flush();

// ---------------------------------------------------------------------------- report
let total = 0;
let diffs = 0;
const rows = [...stats.entries()].sort();
for (const [name, s] of rows) {
  total += s.cases;
  diffs += s.diffs;
  if (verbose || s.diffs) console.log(`${s.diffs ? 'DIFF' : 'ok  '} ${name}: ${s.cases} cases${s.diffs ? `, ${s.diffs} different` : ''}`);
}
console.log(`\nbuildAutoFrame combinations: ${combos}; applyScryfallText cases: ${applyCount}; prepareRawText cases: ${textCount}`);
console.log(`${rows.length} functions, ${total} cases, ${diffs} differences`);
for (const f of failures.slice(0, verbose ? 40 : 8)) {
  console.log(`\n--- ${f.label}\nargs: ${f.args}\njs:   ${f.js}\nrust: ${f.rust}`);
}
process.exit(diffs ? 1 : 0);

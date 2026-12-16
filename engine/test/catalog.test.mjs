// Catalog tests: run with `node --test engine/test/catalog.test.mjs`.
// The catalog is built from the real Card Conjurer files (CC_DIR, default
// /home/claude/joshbirnholz/cardconjurer) through the Node entry; those tests are skipped when
// the files are not there.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { buildCatalogFromDir } from '../catalog/node.js';
import {
  CATALOG_FORMAT,
  CATALOG_VERSION,
  validateCatalog,
  catalogCacheKey,
  memoryStore,
  loadOrBuildCatalog,
  layersForFrame,
  frameThumb,
  applyFrameVersion,
  applyFrameVersionDetailed,
  autoFrameStyles,
  frameStyleConfig,
  frameProperties,
  buildAutoFrame,
  detectColors,
  autoFrameCard,
  curlyQuotes,
  colorsOf,
  specToScryfall,
  scryfallCardFromText,
  scryfallFaces,
  setSymbolPath,
  applyScryfallText,
  importRulesText,
  importFlavorText,
  newCard,
  cardFromScryfallDetailed,
  cardFromSpecDetailed,
} from '../catalog/index.js';
import { settleLayoutData } from '../catalog/layout-data.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const CC_DIR = process.env.CC_DIR || '/home/claude/joshbirnholz/cardconjurer';
const haveCC = fs.existsSync(path.join(CC_DIR, 'js', 'frames'));
const require = createRequire(import.meta.url);
const presetsFile = path.join(repo, 'src', 'presets', 'presets.json');
const PRESETS = fs.existsSync(presetsFile) ? JSON.parse(fs.readFileSync(presetsFile, 'utf8')).presets : [];
const DEFS = fs.existsSync(path.join(repo, 'src', 'presets', 'definitions.js')) ? require(path.join(repo, 'src', 'presets', 'definitions.js')) : [];

const ONE = { width: 1, height: 1 }; // /img/blank.png is 1x1
const SIZES = { art: ONE, setSymbol: ONE, watermark: ONE };
const sig = (v) => JSON.stringify(v, (k, x) => (k === 'image' ? undefined : x));
const textOf = (card) => Object.fromEntries(Object.entries(card.text).map(([k, v]) => [k, v.text]));

let cat = null;
before(async () => {
  if (haveCC) cat = await buildCatalogFromDir(CC_DIR);
});

// ------------------------------------------------------------------------------------------ catalog
test('catalog: counts match the inventory (15 groups, 380 packs, 6,557 frames)', { skip: !haveCC }, () => {
  assert.equal(cat.format, CATALOG_FORMAT);
  assert.equal(cat.version, CATALOG_VERSION);
  assert.equal(cat.stats.groups, 15);
  assert.equal(cat.groups.filter((g) => g.packs).length, 15);
  assert.equal(cat.stats.packs, 380);
  assert.equal(Object.keys(cat.packs).length, 380);
  assert.equal(cat.stats.frames, 6557);
  assert.equal(Object.values(cat.packs).reduce((n, p) => n + p.frames.length, 0), 6557);
  assert.equal(cat.stats.versionScripts, 9);
  assert.ok(cat.stats.manaSymbolSets >= 10);
  assert.ok(cat.coreManaSymbols.length > 100);
  // The only errors are packs listed by a group whose file is not in Card Conjurer's repo.
  for (const e of cat.errors) assert.match(String(e.message || e.error || JSON.stringify(e)), /missing|not found|ENOENT|no such/i);
});

test('catalog: validates, survives JSON and is cached by ccRef', { skip: !haveCC }, async () => {
  const round = JSON.parse(JSON.stringify(cat));
  assert.doesNotThrow(() => validateCatalog(round));
  const store = memoryStore();
  let builds = 0;
  const build = async () => {
    builds++;
    return round;
  };
  const a = await loadOrBuildCatalog({ store, ccRef: 'abc', build });
  const b = await loadOrBuildCatalog({ store, ccRef: 'abc', build });
  assert.equal(builds, 1);
  assert.equal(sig(a.packs), sig(b.packs));
  assert.notEqual(catalogCacheKey({ ccRef: 'abc' }), catalogCacheKey({ ccRef: 'abd' }));
});

test('catalog: pack data (frames, thumbnails, versions)', { skip: !haveCC }, () => {
  const m15 = cat.packs['M15Regular-1'];
  assert.ok(m15.frames.length > 20);
  const white = m15.frames.find((f) => f.name === 'White Frame');
  assert.equal(white.src, '/img/frames/m15/regular/m15FrameW.png');
  assert.equal(white.thumb, '/img/frames/m15/regular/m15FrameWThumb.png');
  assert.equal(m15.version.kind, 'recorded');
  assert.equal(m15.version.summary.version, 'm15Regular');
  assert.equal(frameThumb({ src: '/img/black.png' }), '/img/black.png');
  assert.equal(frameThumb({ src: '/img/x.svg' }), '/img/xThumb.png');
  assert.equal(frameThumb({ src: '/img/x.png', noThumb: true }), '/img/x.png');
  // Every recorded version sets a card version.
  for (const p of Object.values(cat.packs)) if (p.version.kind === 'recorded') assert.ok(p.version.summary, p.id);
});

test('layersForFrame: masks, complementary frames and replacement masks', () => {
  const frames = [
    { name: 'A', src: '/a.png', masks: [{ name: 'M1', src: '/m1.png' }, { name: 'M2', src: '/m2.png' }], complementary: 'B' },
    { name: 'B', src: '/b.png' },
    { name: 'C', src: '/c.png', masks: [{ name: 'X', src: '/x.png', preserveAlpha: true }], noDefaultMask: true },
  ];
  assert.deepEqual(layersForFrame(frames, 0).map((l) => l.name), ['A', 'B']);
  assert.deepEqual(layersForFrame(frames, 0, { maskIndex: 2 }).map((l) => [l.name, l.masks.map((m) => m.name)]), [['A', ['M2']]]);
  const right = layersForFrame(frames, 1, { extraMasks: [{ name: 'Right Half', src: '/r.png' }], replacementMasks: { 'Right Half': '/r2.png' } });
  assert.equal(right[0].masks[0].src, '/r2.png');
  const c = layersForFrame(frames, 2);
  assert.deepEqual(c[0].masks.map((m) => m.name), ['X']);
  assert.equal(c[0].preserveAlpha, true);
});

// ------------------------------------------------------------------------------------------ versions
test('applyFrameVersion: keeps text and sf* fields, replaces boxes', { skip: !haveCC }, () => {
  const card = { ...newCard(), sfKey: 'k1', sfAutoFrame: 'M15Regular-1', text: { title: { text: 'Keep me', x: 0 }, oddBox: { text: 'gone' } } };
  const out = applyFrameVersion(card, cat.packs['M15Regular-1'], { catalog: cat, sizes: SIZES });
  assert.equal(out.sfKey, 'k1');
  assert.equal(out.sfAutoFrame, 'M15Regular-1');
  assert.equal(out.version, 'm15Regular');
  assert.equal(out.text.title.text, 'Keep me');
  assert.equal(out.text.title.x, 0.0854);
  assert.ok(!('oddBox' in out.text));
  assert.equal(card.text.title.x, 0, 'input card not changed');
  // The dropped box's text comes back when a later version has that box again (session memory).
  const saved = {};
  const a = applyFrameVersion({ ...newCard(), text: { rules: { text: 'R' }, reminder: { text: 'Rem' } } }, cat.packs['M15Regular-1'], { savedText: saved });
  assert.ok(!a.text.reminder);
  const b = applyFrameVersion(a, cat.packs.M15TransformFront, { savedText: saved });
  assert.equal(b.text.reminder.text, 'Rem');
});

test('applyFrameVersion: margin versions extend full-card art bounds', { skip: !haveCC }, () => {
  const margin = Object.values(cat.packs).find((p) => p.version.kind === 'margin');
  assert.ok(margin);
  const base = applyFrameVersion({ ...newCard(), text: {} }, cat.packs['M15Regular-1'], { sizes: SIZES });
  base.artBounds = { x: 0, y: 0, width: 1, height: 1 };
  const out = applyFrameVersion(base, margin, { sizes: SIZES });
  assert.equal(out.margins, true);
  assert.equal(out.marginX, 0.044);
  assert.equal(out.artBounds.x, -0.044);
  assert.equal(out.artBounds.width, 1 + 0.044 + 0.044);
});

test('applyFrameVersion: saga creature packs stop where Card Conjurer fails without a reminder box', { skip: !haveCC }, () => {
  const p = Object.values(cat.packs).find((x) => x.version.ops && x.version.ops.some((o) => o.op === 'requireText'));
  assert.ok(p, 'a pack reads a text box before loading its own');
  const r = applyFrameVersionDetailed({ ...newCard(), text: {} }, p, {});
  assert.ok(r.stopped);
  const r2 = applyFrameVersionDetailed({ ...newCard(), text: {} }, p, { stopWhenBoxMissing: false });
  assert.equal(r2.stopped, null);
});

// ------------------------------------------------------------------------------------------ auto-frame
test('auto-frame: 21 styles, ids map to configs', () => {
  const styles = autoFrameStyles();
  assert.equal(styles.length, 21);
  assert.deepEqual(
    styles.map((s) => s.label),
    ['Regular', 'Extended Art', 'Extended Art (Shorter Textbox)', 'Universes Beyond', 'Etched', 'Borderless (Alt)', 'Borderless (Alt) (Universes Beyond)', 'Phyrexian', 'Eighth Edition', 'Seventh Edition', 'Japan Showcase', 'Vault (BIG)', 'Adventure', 'Omen', 'Prepare', 'Regular (Accurate)', 'Full art (Accurate)', 'Universes Beyond (Accurate)', 'Circuit', 'M15-Eighth', 'M15-Eighth Universes Beyond'],
  );
  assert.equal(frameStyleConfig('false'), null);
  assert.equal(frameStyleConfig('BorderlessUB').pack, 'Borderless');
  assert.equal(frameStyleConfig('FullArtNew').group, 'Accurate');
});

test('auto-frame: colour rules', () => {
  assert.deepEqual(frameProperties(['U', 'W'], '{W}{U}', 'Creature', '2/2'), { pinline: 'W', pinlineRight: 'U', rules: 'W', rulesRight: 'U', typeTitle: 'M', pt: 'M', frame: 'M', frameRight: undefined });
  const hybrid = frameProperties(['W', 'U'], '{W/U}', 'Creature', '1/1');
  assert.equal(hybrid.typeTitle, 'L');
  assert.equal(hybrid.pt, 'C');
  assert.equal(hybrid.frame, 'W');
  assert.equal(hybrid.frameRight, 'U');
  assert.equal(frameProperties([], '{3}', 'Artifact Creature', '2/2').frame, 'A');
  assert.equal(frameProperties([], '{3}', 'Artifact — Vehicle', '3/3').pt, 'V');
  assert.equal(frameProperties(['G'], '', 'Land', '').pinline, 'GL');
  assert.equal(frameProperties(['W', 'U', 'B'], '', 'Land', '').pinline, 'ML');
  assert.equal(frameProperties([], '', 'Creature — Eldrazi', '').typeTitle, 'A'); // devoid / colourless
  assert.equal(frameProperties([], '', 'Creature — Eldrazi', '', 'Borderless').typeTitle, 'C');
  assert.equal(frameProperties(['R', 'G'], '{R}{G}', 'Instant', '', 'Seventh').rules, 'M');
});

test('auto-frame: land colours from mana abilities, basic types and fetch lands', () => {
  const land = (rules, type = 'Land') => ({ text: { type: { text: type }, rules: { text: rules }, mana: { text: '' } } });
  assert.deepEqual(detectColors(land('{T}: Add {U} or {B}.')), ['U', 'B']);
  assert.deepEqual(detectColors(land('', 'Basic Land — Forest')), ['G']);
  assert.deepEqual(detectColors(land('{T}, Pay 1 life, Sacrifice this land: Search your library for a basic land card, put it onto the battlefield, then shuffle.')), ['W', 'U', 'B', 'R', 'G']);
  assert.deepEqual(detectColors(land('{T}: Add one mana of any color.')), ['W', 'U', 'B', 'R', 'G']);
  assert.deepEqual(detectColors(land('{T}: Add {C}.{flavor}Forest memories')), []);
  assert.deepEqual(detectColors({ text: { type: { text: 'Creature' }, mana: { text: '{2}{G}{W}{W}' } } }), ['G', 'W']);
});

test('auto-frame: every style builds clean layers for every kind of card', () => {
  const cards = [
    { colors: ['R'], manaCost: '{R}', typeLine: 'Legendary Creature — Goblin', power: '1/1' },
    { colors: ['W', 'U'], manaCost: '{W}{U}', typeLine: 'Legendary Enchantment Creature — God', power: '4/5' },
    { colors: ['B', 'G'], manaCost: '{B/G}', typeLine: 'Instant', power: '' },
    { colors: ['W', 'U', 'B'], manaCost: '{W}{U}{B}', typeLine: 'Sorcery', power: '' },
    { colors: [], manaCost: '{3}', typeLine: 'Legendary Artifact — Vehicle', power: '3/3' },
    { colors: ['G', 'U'], manaCost: '', typeLine: 'Land', power: '' },
    { colors: [], manaCost: '', typeLine: 'Legendary Snow Land', power: '' },
    { colors: ['G'], manaCost: '{G}', typeLine: 'Creature — Elf', power: '1/1', manaCost2: '{1}{W/U}' },
  ];
  for (const s of autoFrameStyles()) {
    for (const c of cards) {
      const layers = buildAutoFrame(s.id, c);
      assert.ok(layers.length >= 4, `${s.id} ${c.typeLine}`);
      for (const l of layers) {
        assert.ok(l && typeof l.src === 'string' && l.src.startsWith('/img/'), `${s.id} ${c.typeLine}: ${sig(l)}`);
        assert.ok(Array.isArray(l.masks));
        // Card Conjurer's own odd layers, which we reproduce: M15-Eighth UB names its multicolour
        // holo stamp "undefined Holo Stamp" (no colour name for "WU") and gives a colourless land a
        // stamp pinline of "stamp/.png".
        const quirk = s.id === 'M15EighthUB' && (l.name === 'undefined Holo Stamp' || (l.name === 'undefined Stamp' && l.src.endsWith('/stamp/.png')));
        if (!quirk) assert.ok(!/undefined/.test(l.name) && !/\/\.png$/.test(l.src), `${s.id}: ${sig(l)}`);
      }
    }
  }
  // Nyx: enchantment creatures always; plain enchantments only with the option on.
  const ench = { colors: ['G'], manaCost: '{G}', typeLine: 'Enchantment', power: '' };
  assert.ok(buildAutoFrame('M15Regular-1', ench).some((l) => l.src.includes('Nyx')));
  assert.ok(!buildAutoFrame('M15Regular-1', { ...ench, alwaysNyx: false }).some((l) => l.src.includes('Nyx')));
});

test('autoFrameCard: keeps extension layers, colour pips and holo stamps; white vehicle P/T', () => {
  const card = {
    text: { mana: { text: '{3}' }, type: { text: 'Artifact — Vehicle' }, pt: { text: '3/3' }, rules: { text: '' } },
    frames: [
      { name: 'Pip', src: '/img/frames/m15/ciPips/r.png', masks: [] },
      { name: 'Frame Extension', src: '/img/x.png', masks: [] },
      { name: 'Old', src: '/img/old.png', masks: [] },
    ],
  };
  const out = autoFrameCard(card, 'M15Regular-1');
  assert.deepEqual(out.frames.slice(0, 2).map((f) => f.name), ['Pip', 'Frame Extension']);
  assert.ok(!out.frames.some((f) => f.name === 'Old'));
  assert.equal(out.text.pt.text, '{fontcolor#fff}3/3');
  assert.equal(autoFrameCard(out, 'M15Regular-1'), out, 'unchanged frames: same card');
  assert.equal(autoFrameCard(card, 'false'), card);
});

// ------------------------------------------------------------------------------------------ import
test('import text: rules, reminder italics, loyalty, rolls, flavor', () => {
  assert.equal(curlyQuotes(`"It's" 'x'`), '“It’s” ‘x’');
  assert.equal(importRulesText({ oracle_text: 'Flying (This creature can\'t be blocked.)' }), 'Flying {i}(This creature can’t be blocked.){/i}');
  assert.equal(importRulesText({ oracle_text: 'Landfall — Whenever a land enters, draw.' }), '{i}Landfall{/i} — Whenever a land enters, draw.');
  assert.equal(importRulesText({ oracle_text: '[+1]: Scry 1.\n[−2]: Draw.\n[0]: Untap {Q}.' }), '{+1}: Scry 1.\n{-2}: Draw.\n{+0}: Untap {untap}.');
  assert.equal(importRulesText({ oracle_text: 'Choose one —\n• A\n• B' }), 'Choose one —\n• {indent}A\n• {indent}B');
  assert.equal(importRulesText({ oracle_text: 'Roll a d20.\n1—9 | Draw.\n10—20 | Draw two.' }), 'Roll a d20.\n{roll1—9} Draw.\n{roll10—20} Draw two.');
  assert.equal(importFlavorText('"Hi," he said.\nNext *line*'), '“Hi,” he said.{lns}Next {/i}line{i}');
  assert.equal(setSymbolPath('ISD', 'mythic'), '/img/setSymbols/official/isd-m.svg');
  assert.equal(setSymbolPath('anb', 'c'), '/img/setSymbols/official/ana-c.svg');
  assert.equal(setSymbolPath('a22', 'r'), '/img/setSymbols/custom/a22-r.png');
  assert.equal(setSymbolPath('', ''), '/img/setSymbols/official/cmd-c.svg');
});

test('specToScryfall and pasted text', () => {
  const s = specToScryfall({ name: 'X', manaCost: '{1}{G/W}', typeLine: 'Creature', rules: 'Add {U}.', power: 2, setCode: 'ABC' });
  assert.equal(s.power, '2');
  assert.equal(s.toughness, '');
  assert.deepEqual(s.colors, ['W', 'G']);
  assert.deepEqual(s.color_identity, ['W', 'U', 'G']);
  assert.equal(s.set, 'abc');
  assert.equal(s.rarity, 'common');
  assert.equal(s.flavor_text, undefined);
  const p = scryfallCardFromText('Grizzly Bears {1}{G}\nCreature — Bear\n\n2/2');
  assert.deepEqual(p, { name: 'Grizzly Bears', lang: 'en', mana_cost: '{1}{G}', type_line: 'Creature — Bear', power: '2', toughness: '2', oracle_text: '' });
});

test('import: two-faced cards, planeswalkers, sagas, classes', { skip: !haveCC }, async () => {
  const withPack = (id) => applyFrameVersion({ ...newCard(), text: {} }, cat.packs[id], { catalog: cat, sizes: SIZES });
  const dfc = {
    object: 'card', layout: 'transform', lang: 'en', set: 'isd', rarity: 'rare', collector_number: '51',
    card_faces: [
      { object: 'card_face', name: 'Delver of Secrets', mana_cost: '{U}', type_line: 'Creature — Human Wizard', oracle_text: 'Transform it.', power: '1', toughness: '1' },
      { object: 'card_face', name: 'Insectile Aberration', mana_cost: '', type_line: 'Creature — Human Insect', oracle_text: 'Flying', power: '3', toughness: '2' },
    ],
  };
  const faces = scryfallFaces(dfc);
  assert.equal(faces.length, 2);
  assert.equal(faces[1].set, 'isd');
  let r = applyScryfallText(withPack('M15TransformFront'), faces);
  assert.deepEqual(textOf(r.card), { mana: '{U}', title: 'Delver of Secrets', type: 'Creature — Human Wizard', rules: 'Transform it.', reminder: '3/2', pt: '1/1' });
  assert.ok(Object.values(r.card.text).every((b) => b.fontSize === 0));

  const pw = { object: 'card', layout: 'normal', lang: 'en', name: 'Liliana of the Veil', mana_cost: '{1}{B}{B}', type_line: 'Legendary Planeswalker — Liliana', oracle_text: '+1: Each player discards a card.\n−2: Target player sacrifices a creature.\n−6: Separate piles.', loyalty: '3', set: 'isd', rarity: 'mythic' };
  r = applyScryfallText(withPack('PlaneswalkerRegular'), [pw]);
  assert.equal(r.card.text.loyalty.text, '3');
  assert.deepEqual(r.card.planeswalker.abilities.slice(0, 3), ['+1', '-2', '-6']);
  assert.equal(r.card.planeswalker.count, 3);
  assert.equal(r.card.text.ability0.height, 0.097); // round(0.2915 * 2814 / 3) px
  assert.equal(r.card.text.ability1.y, r.card.text.ability0.y + 0.097);
  assert.equal(r.setSymbol.path, '/img/setSymbols/official/isd-m.svg');

  const saga = { object: 'card', layout: 'saga', lang: 'en', name: 'The Eldest Reborn', mana_cost: '{4}{B}', type_line: 'Enchantment — Saga', oracle_text: '(Reminder.)\nI — One.\nII, III — Two words here.', set: 'dom', rarity: 'uncommon' };
  r = applyScryfallText(withPack('SagaRegular'), [saga]);
  assert.deepEqual(r.card.saga.abilities, ['1', '2', '0', '0']);
  assert.equal(r.card.saga.count, 2);
  assert.equal(r.card.text.reminder.text, '{i}(Reminder.){/i}');
  assert.equal(r.card.text.ability2.height, 0);

  const cls = { object: 'card', layout: 'class', lang: 'en', name: 'Wizard Class', mana_cost: '{U}', type_line: 'Enchantment — Class', oracle_text: '(Reminder.)\nNo max hand size.\n{2}{U}: Level 2\nDraw two.', set: 'afr', rarity: 'uncommon' };
  r = applyScryfallText(withPack('Class'), [cls]);
  assert.equal(r.card.text.level0c.text, '{i}(Reminder.){/i}{lns}{bar}{lns}No max hand size.');
  assert.equal(r.card.text.level1a.text, '{2}{U}:');
  assert.equal(r.card.text.level1b.text, 'Level 2');
  assert.deepEqual(r.card.class.abilities, ['', '{2}{U}:', '', '']);

  const adv = await cardFromScryfallDetailed(
    { object: 'card', layout: 'adventure', lang: 'en', set: 'eld', rarity: 'uncommon', card_faces: [
      { object: 'card_face', name: 'Bonecrusher Giant', mana_cost: '{2}{R}', type_line: 'Creature — Giant', oracle_text: 'Big.', power: '4', toughness: '3' },
      { object: 'card_face', name: 'Stomp', mana_cost: '{1}{W}', type_line: 'Instant — Adventure', oracle_text: 'Small.' },
    ] },
    { style: 'Adventure', catalog: cat },
  );
  assert.equal(adv.card.version, 'adventure');
  assert.equal(adv.card.text.title2.text, 'Stomp');
  assert.ok(adv.card.frames.some((f) => f.name === 'White Frame' && f.masks[0].name === 'Rules (Left)'));
  assert.deepEqual(adv.needsFit.sort(), ['art', 'setSymbol', 'watermark']);
});

// ------------------------------------------------------------------------------------------ presets
// The auto-framed presets were rendered by the real Card Conjurer (web/scripts/build-presets.js):
// frame version of the style's pack, Scryfall import of the spec, auto-frame. Rebuild each from its
// spec and compare the whole card (collector-info fields and sfAutoFrame aside, which the build
// script sets from the page).
const IGNORE = new Set(['infoNumber', 'infoRarity', 'infoSet', 'infoLanguage', 'infoArtist', 'infoNote', 'infoYear', 'sfAutoFrame', 'sfDFC', 'serialNumber', 'serialTotal', 'serialX', 'serialY', 'serialScale']);
const differingKeys = (got, exp) => [...new Set([...Object.keys(got), ...Object.keys(exp)])].filter((k) => !IGNORE.has(k) && sig(got[k]) !== sig(exp[k]));

/** The spec a preset was rendered from (rebuilt from its text where presets.json is older than definitions.js). */
function presetSpec(p) {
  const def = DEFS.find((d) => d.id === p.id);
  const tx = (k) => p.card.text[k]?.text || '';
  if (def && def.spec && curlyQuotes(def.spec.name) === tx('title')) return def.spec;
  const [power, toughness] = tx('pt') ? tx('pt').replace('{fontcolor#fff}', '').split('/') : [];
  return { name: tx('title'), manaCost: tx('mana'), typeLine: tx('type'), rules: tx('rules'), power, toughness };
}

test('presets: auto-frame + frame version reproduce the auto-framed presets', { skip: !haveCC || !PRESETS.length }, async (t) => {
  const auto = PRESETS.filter((p) => p.autoFrame !== 'false');
  let framesOk = 0;
  let textOk = 0;
  let fullOk = 0;
  const misses = [];
  for (const p of auto) {
    const ptFix = Object.values(p.card.text).some((b) => b.sfPtBaseline);
    const r = await cardFromSpecDetailed(presetSpec(p), {
      style: p.autoFrame,
      catalog: cat,
      spellforgeFixes: ptFix ? { lowerDefaultPT: true } : false,
      // (The first preset was rendered before the page had turned collector info on.)
      versionOptions: { sizes: SIZES, collectorInfo: !!p.card.bottomInfo?.midLeft?.name },
      measureImage: async (src) => (src === '/img/blank.png' ? ONE : null),
    });
    const frames = (l) => l.map((f) => ({ src: f.src, masks: f.masks, bounds: f.bounds }));
    if (sig(frames(r.card.frames)) === sig(frames(p.card.frames))) framesOk++;
    if (sig(r.card.text) === sig(p.card.text)) textOk++;
    const bad = differingKeys(r.card, p.card);
    if (bad.length) misses.push(`${p.id}: ${bad.join(', ')}`);
    else fullOk++;
  }
  const rate = (n) => `${n}/${auto.length} (${((100 * n) / auto.length).toFixed(1)}%)`;
  t.diagnostic(`auto-framed presets: frames ${rate(framesOk)}, text boxes ${rate(textOk)}, whole card ${rate(fullOk)}`);
  console.log(`  auto-framed presets: frames ${rate(framesOk)}, text boxes ${rate(textOk)}, whole card ${rate(fullOk)}`);
  assert.equal(auto.length, 82);
  assert.deepEqual(misses, []);
});

test('presets: pack presets (frame version + frames + layout settling)', { skip: !haveCC || !PRESETS.length }, (t) => {
  const packs = PRESETS.filter((p) => p.autoFrame === 'false');
  let ok = 0;
  let n = 0;
  const misses = [];
  for (const p of packs) {
    const def = DEFS.find((d) => d.id === p.id);
    if (!def || !def.pack || def.twoSided) continue; // two-sided presets are finished by faces.js
    n++;
    const pack = cat.packs[def.pack.pack];
    const ptFix = Object.values(p.card.text).some((b) => b.sfPtBaseline);
    const r = applyFrameVersionDetailed({ ...newCard(), text: {} }, pack, { catalog: cat, sizes: SIZES, collectorInfo: !!p.card.bottomInfo?.midLeft?.name, spellforgeFixes: ptFix ? { lowerDefaultPT: true } : false });
    const card = r.card;
    for (const name of def.pack.frames) card.frames.unshift(...layersForFrame(pack.frames, pack.frames.findIndex((f) => f.name === name), { replacementMasks: r.replacementMasks }));
    for (const [k, v] of Object.entries(def.text || {})) if (card.text[k]) card.text[k].text = v;
    for (const [k, v] of Object.entries(def.patch || {})) card[k] = { ...(card[k] || {}), ...v };
    settleLayoutData(card); // the build script re-opens the card, which reloads its layout script
    const bad = differingKeys(card, p.card);
    if (bad.length) misses.push(`${p.id}: ${bad.join(', ')}`);
    else ok++;
  }
  t.diagnostic(`pack presets: ${ok}/${n}`);
  console.log(`  pack presets: ${ok}/${n}${misses.length ? ` (differ: ${misses.join('; ')})` : ''}`);
  // "class": presets.json has level-4 text that definitions.js no longer gives (older render).
  assert.deepEqual(misses, ['class: text']);
});

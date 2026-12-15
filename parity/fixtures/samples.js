'use strict';
/**
 * Sample cards for the parity check, on top of the ~107 built-in presets. Each one exercises
 * something the presets don't: art, set symbols, watermarks, every auto-frame style, every
 * family of mana symbol and every text code. `covers` lists what a sample is there to test;
 * the report groups results by it.
 *
 * A sample is built once in today's app (`node parity/parity.js capture --resolve`), and the
 * resulting Card Conjurer card object is saved to fixtures/cards/<id>.json. From then on that
 * saved object is the input for both engines, so they always draw exactly the same card data.
 *
 * build: one of
 *   { spec, autoFrame }      a card spec (docs/card-spec.md) through Card Conjurer's auto-frame
 *   { preset }               start from a built-in preset's card
 *   { pack: {group, pack, frames} }   a frame pack, as in src/presets/definitions.js
 * then, in order: text (field -> text), art ({ file, zoom, dx, dy, rotate }: autoFit, then
 * adjusted; dx/dy in card fractions), setSymbol ({ code, rarity }), watermark ({ src, left,
 * right, opacity }), info (collector line: number, rarity, set, language, artist), patch
 * (shallow-merged into the card object).
 *
 * Art files are made by fixtures/make-art.js (original abstract pictures, safe to commit) and
 * are stored in the card as data: URLs, the way pictures people upload are stored.
 */
const sym = (s) => s; // marks strings that are mostly symbols, for readability

const creature = (name, manaCost, typeLine, rules, power = '3', toughness = '3', extra = {}) => ({ name, manaCost, typeLine, rules, power, toughness, ...extra });

const STYLE_SAMPLES = [
  ['M15Regular-1', 'Regular', '{1}{W}{U}', 'Creature — Sphinx', 'gold'],
  ['M15BoxTopper', 'Extended art', '{2}{R}', 'Creature — Dragon', 'red'],
  ['M15ExtendedArtShort', 'Extended art (shorter text box)', '{1}{G}', 'Creature — Elf Druid', 'green'],
  ['UB', 'Universes Beyond', '{2}{B}', 'Creature — Human Rogue', 'black'],
  ['Etched', 'Etched', '{3}{W}', 'Creature — Angel', 'white'],
  ['Borderless', 'Borderless (alt)', '{1}{U}', 'Creature — Merfolk Wizard', 'blue'],
  ['BorderlessUB', 'Borderless (alt) Universes Beyond', '{1}{R}{G}', 'Creature — Wolf', 'gold'],
  ['Praetors', 'Phyrexian', '{2}{B}{B}', 'Creature — Phyrexian Horror', 'black'],
  ['8th', 'Eighth Edition', '{2}{G}', 'Creature — Beast', 'green'],
  ['Seventh', 'Seventh Edition', '{1}{W}', 'Creature — Human Cleric', 'white'],
  ['JapanShowcase', 'Japan showcase', '{2}{U}{R}', 'Creature — Human Ninja', 'gold'],
  ['Vault', 'Vault', '{4}', 'Artifact Creature — Golem', 'artifact'],
  ['M15RegularNew', 'Regular (accurate)', '{1}{B}{G}', 'Creature — Elf Assassin', 'gold'],
  ['FullArtNew', 'Full art (accurate)', '{2}{U}', 'Creature — Leviathan', 'blue'],
  ['UBNew', 'Universes Beyond (accurate)', '{1}{R}{W}', 'Creature — Human Soldier', 'gold'],
  ['Circuit', 'Circuit', '{3}', 'Artifact Creature — Construct', 'artifact'],
  ['M15Eighth', 'M15-Eighth', '{2}{R}', 'Creature — Goblin Shaman', 'red'],
  ['M15EighthUB', 'M15-Eighth Universes Beyond', '{1}{G}{U}', 'Creature — Frog', 'gold'],
];

const ART = ['ember', 'tide', 'grove', 'dusk', 'dawn', 'storm'];

module.exports = [
  // ------------------------------------------------------------------ every auto-frame style, with art
  ...STYLE_SAMPLES.map(([style, label, cost, type, colour], i) => ({
    id: `style-${style.toLowerCase()}`,
    name: `${label} frame with art`,
    category: 'Frame styles',
    covers: ['frame-style', `frame:${style}`, `colour:${colour}`, 'art'],
    build: {
      autoFrame: style,
      spec: creature(`${label} Sample`, cost, type, 'Flying\nWhenever this creature attacks, scry 1.', String(2 + (i % 4)), String(2 + ((i + 1) % 4)), { flavor: 'Drawn the same, every time.', rarity: ['common', 'uncommon', 'rare', 'mythic'][i % 4], artist: 'Parity Fixture', setCode: 'PAR', collectorNumber: String(100 + i).padStart(3, '0') }),
    },
    art: { file: `${ART[i % ART.length]}.png` },
  })),

  // ------------------------------------------------------------------ colours and frame kinds (regular frame)
  { id: 'colour-two-gold', name: 'Two-colour gold', category: 'Colours', covers: ['colour:gold'], build: { spec: creature('Concord Envoy', '{1}{W}{B}', 'Creature — Human Advisor', 'Lifelink', '2', '3') } },
  { id: 'colour-three-gold', name: 'Three-colour gold', category: 'Colours', covers: ['colour:gold'], build: { spec: creature('Tri-Crown Regent', '{U}{B}{R}', 'Legendary Creature — Vampire Noble', 'Whenever you cast a noncreature spell, each opponent loses 1 life.', '3', '3') } },
  { id: 'colour-hybrid', name: 'Hybrid frame', category: 'Colours', covers: ['colour:hybrid', 'mana:hybrid'], build: { spec: creature('Brambleguard', '{G/W}{G/W}', 'Creature — Treefolk', 'Vigilance', '2', '4') } },
  { id: 'colour-colourless-artifact', name: 'Colourless artifact', category: 'Colours', covers: ['colour:artifact'], build: { spec: { name: 'Prism of Echoes', manaCost: '{3}', typeLine: 'Artifact', rules: '{T}: Add {C}{C}.\n{4}, {T}: Copy target activated ability you control.' } } },
  { id: 'colour-dual-land', name: 'Dual land', category: 'Colours', covers: ['colour:land', 'mana:basic'], build: { spec: { name: 'Ashen Crossing', typeLine: 'Land', rules: 'This land enters tapped.\n{T}: Add {R} or {G}.' } } },
  { id: 'colour-devoid', name: 'Devoid creature', category: 'Colours', covers: ['colour:devoid'], build: { spec: creature('Voidborn Stalker', '{2}{B}', 'Creature — Eldrazi Drone', 'Devoid {i}(This card has no color.){/i}\nIngest', '3', '2') } },
  { id: 'colour-snow', name: 'Snow land', category: 'Colours', covers: ['colour:snow', 'mana:snow'], build: { spec: { name: 'Frostbound Tundra', typeLine: 'Snow Land', rules: '{T}: Add {W} or {U}.\n{S}, {T}: Scry 1.' } } },
  { id: 'colour-nyx', name: 'Enchantment creature (Nyx)', category: 'Colours', covers: ['colour:nyx'], build: { spec: creature('Thassa\'s Oracle-Seer', '{1}{U}{U}', 'Enchantment Creature — Merfolk Wizard', 'Constellation — Whenever an enchantment you control enters, draw a card.', '1', '3') } },

  // ------------------------------------------------------------------ mana and other symbols
  {
    id: 'symbols-basic', name: 'Basic mana symbols', category: 'Symbols', covers: ['mana:basic', 'mana:numbers', 'mana:tap'],
    build: { spec: creature('Spectrum Weaver', '{X}{W}{U}{B}{R}{G}', 'Creature — Shapeshifter', 'Spectrum Weaver enters with X +1/+1 counters.', '0', '0') },
    text: { rules: sym('{T}: Add {W}, {U}, {B}, {R}, {G} or {C}.\n{untap}: Untap. {Q} costs {0}{1}{2}{3}{4}{5}{6}{7}{8}{9}{10}.\n{11}{12}{13}{14}{15}{16}{17}{18}{19}{20} {X}{Y}{Z}') },
  },
  {
    id: 'symbols-hybrid', name: 'Hybrid and Phyrexian symbols', category: 'Symbols', covers: ['mana:hybrid', 'mana:phyrexian', 'mana:twobrid'],
    build: { spec: creature('Compleat Hybridizer', '{W/U}{B/P}{2/G}', 'Creature — Phyrexian Mutant', 'Ward {2}', '3', '3') },
    text: { rules: sym('{W/U}{W/B}{U/B}{U/R}{B/R}{B/G}{R/G}{R/W}{G/W}{G/U}\n{2/W}{2/U}{2/B}{2/R}{2/G} {W/P}{U/P}{B/P}{R/P}{G/P}\n{W/U/P}{B/G/P}{R/W/P} {C/W}{C/U}{C/B}{C/R}{C/G}') },
  },
  {
    id: 'symbols-other', name: 'Energy, snow, chaos and other symbols', category: 'Symbols', covers: ['mana:other', 'mana:snow'],
    build: { spec: creature('Oddity Collector', '{3}', 'Artifact Creature — Construct', 'Trample', '2', '2') },
    text: { rules: sym('You get {E}{E}. Pay {S}: draw. {chaos}: roll. {tk} ticket, {a} acorn.\n{p} {h} {inf} {purple} {oldtap} {originaltap}') },
  },

  // ------------------------------------------------------------------ text codes
  {
    id: 'text-italic-flavor', name: 'Reminder text, flavor bar and line breaks', category: 'Text', covers: ['text:italic', 'text:flavor', 'text:lns', 'text:cardname'],
    build: { spec: creature('Lorekeeper Ansel', '{2}{U}', 'Creature — Human Wizard', 'Flash {i}(You may cast this spell any time you could cast an instant.){/i}\nWhen ~ enters, draw a card.{lns}{cardname} can block an additional creature.', '2', '2') },
    text: { rules: 'Flash {i}(You may cast this spell any time you could cast an instant.){/i}\nWhen ~ enters, draw a card.{lns}{cardname} can block an additional creature.{flavor}"Every answer begins as a question."' },
  },
  {
    id: 'text-bold-divider', name: 'Bold, divider bar and indent', category: 'Text', covers: ['text:bold', 'text:divider', 'text:bar', 'text:indent', 'text:line'],
    build: { spec: { name: 'Twin Doctrine', manaCost: '{1}{W}', typeLine: 'Instant', rules: 'x' } },
    text: { rules: '{bold}Choose one —{/bold}\n{indent}• Exile target attacking creature.\n• Gain 4 life.{/indent}{divider}{bold}Kicker{/bold} {2}{W}{line}If this spell was kicked, choose both instead.' },
  },
  {
    id: 'text-alignment', name: 'Centred, right and left alignment', category: 'Text', covers: ['text:center', 'text:right', 'text:left', 'text:justify'],
    build: { spec: { name: 'Measured Response', manaCost: '{2}{U}', typeLine: 'Sorcery', rules: 'x' } },
    text: { rules: '{center}Centred line of text.\n{right}Right-aligned line.\n{left}Back to the left edge.\n{justify-center}Justified centre.{justify-left}' },
  },
  {
    id: 'text-size-colour', name: 'Font size, colour, kerning, shadow and outline', category: 'Text', covers: ['text:fontsize', 'text:fontcolor', 'text:kerning', 'text:shadow', 'text:outline', 'text:updown'],
    build: { spec: { name: 'Painted Words', manaCost: '{1}{R}', typeLine: 'Instant', rules: 'x' } },
    text: { rules: '{fontsize12}Bigger text. {fontsize-12}Normal again.\n{fontcolor#b01010}Red words{fontcolor#000000} and black.\n{kerning6}Wide letters{kerning0} narrow.\n{shadow4}Shadowed{shadow0} {outline3}Outlined{outline0}\nSome {up20}raised{down20} and {down20}lowered{up20} text.' },
  },
  {
    id: 'text-long-rules', name: 'Long rules text that has to shrink', category: 'Text', covers: ['text:shrink'],
    build: { spec: creature('Archmage of Many Clauses', '{3}{U}{U}', 'Legendary Creature — Human Wizard', 'Flying, vigilance, ward {3}\nWhenever you cast an instant or sorcery spell, choose one or more —\n• Draw a card, then discard a card.\n• Create a 1/1 blue Illusion creature token with "This creature can block only creatures with flying."\n• Return up to one target nonland permanent an opponent controls to its owner\'s hand.\nAt the beginning of your end step, if you cast three or more spells this turn, copy each instant and sorcery spell you cast this turn. You may choose new targets for the copies.', '4', '5') },
  },
  {
    id: 'text-long-name-type', name: 'Long name and type line', category: 'Text', covers: ['text:shrink-title', 'text:shrink-type'],
    build: { spec: creature('Grand Archivist Thessaly of the Ninefold Library', '{2}{W}{U}', 'Legendary Enchantment Artifact Creature — Human Elf Advisor Wizard', 'Vigilance', '3', '4') },
  },
  {
    id: 'text-empty-rules', name: 'Vanilla creature with flavor only', category: 'Text', covers: ['text:flavor-only'],
    build: { spec: creature('Plainsland Aurochs', '{3}{G}', 'Creature — Aurochs', '', '4', '4', { flavor: 'It doesn\'t need tricks. It needs room.' }) },
  },
  {
    id: 'text-pt-extremes', name: 'Star and double-digit power/toughness', category: 'Text', covers: ['text:pt'],
    build: { spec: creature('Colossal Tally', '{8}{G}{G}', 'Creature — Beast', 'Colossal Tally\'s power is equal to the number of cards in your hand.', '*', '1+*') },
    text: { pt: '{fontsize-6}*/1+*' },
  },
  {
    id: 'text-pt-ten', name: 'Ten/ten creature', category: 'Text', covers: ['text:pt'],
    build: { spec: creature('Worldbreaker Titan', '{10}', 'Creature — Eldrazi Titan', 'Annihilator 4', '10', '10') },
  },

  // ------------------------------------------------------------------ art placement
  {
    id: 'art-autofit-regular', name: 'Art fitted to a regular frame', category: 'Art', covers: ['art', 'art:autofit'],
    build: { spec: creature('Ember Herald', '{1}{R}', 'Creature — Elemental', 'Haste', '2', '1') }, art: { file: 'ember.png' },
  },
  {
    id: 'art-zoom-offset', name: 'Art zoomed and moved', category: 'Art', covers: ['art', 'art:zoom', 'art:offset'],
    build: { spec: creature('Tide Watcher', '{2}{U}', 'Creature — Merfolk Scout', 'Islandwalk', '2', '3') }, art: { file: 'tide.png', zoom: 1.6, dx: -0.08, dy: 0.03 },
  },
  {
    id: 'art-rotated', name: 'Art rotated', category: 'Art', covers: ['art', 'art:rotate'],
    build: { spec: creature('Grove Spinner', '{1}{G}', 'Creature — Spider', 'Reach', '1', '3') }, art: { file: 'grove.png', zoom: 1.3, rotate: 12 },
  },
  {
    id: 'art-tall-image', name: 'Tall art in a wide frame', category: 'Art', covers: ['art', 'art:aspect'],
    build: { spec: creature('Dusk Sentinel', '{3}{B}', 'Creature — Zombie Knight', 'Deathtouch', '3', '3') }, art: { file: 'tall.png' },
  },
  {
    id: 'art-borderless-preset', name: 'Borderless preset with art', category: 'Art', covers: ['art', 'frame:Borderless', 'preset+art'],
    build: { preset: 'borderless-creature' }, art: { file: 'storm.png' },
  },
  {
    id: 'art-full-art-preset', name: 'Full-art preset with art', category: 'Art', covers: ['art', 'frame:FullArtNew', 'preset+art'],
    build: { preset: 'full-art-creature' }, art: { file: 'dawn.png' },
  },
  {
    id: 'art-extended-preset', name: 'Extended-art preset with art', category: 'Art', covers: ['art', 'frame:M15BoxTopper', 'preset+art'],
    build: { preset: 'extended-art-creature' }, art: { file: 'dusk.png' },
  },
  {
    id: 'art-planeswalker', name: 'Planeswalker with art and set symbol', category: 'Art', covers: ['art', 'layout:planeswalker', 'set-symbol'],
    build: { preset: 'planeswalker' }, art: { file: 'storm.png' }, setSymbol: { code: 'm21', rarity: 'm' },
  },
  {
    id: 'art-saga', name: 'Saga with art', category: 'Art', covers: ['art', 'layout:saga'],
    build: { preset: 'saga' }, art: { file: 'grove.png' },
  },
  {
    id: 'art-token', name: 'Token with art', category: 'Art', covers: ['art', 'layout:token'],
    build: { preset: 'token' }, art: { file: 'grove.png' },
  },

  // ------------------------------------------------------------------ set symbols and watermarks
  ...[['c', 'Common'], ['u', 'Uncommon'], ['r', 'Rare'], ['m', 'Mythic']].map(([r, label], i) => ({
    id: `setsymbol-${r}`, name: `${label} set symbol`, category: 'Set symbols', covers: ['set-symbol', `rarity:${r}`],
    build: { spec: creature(`${label} Marker`, '{2}{W}', 'Creature — Human Soldier', 'First strike', '2', '2', { rarity: ['common', 'uncommon', 'rare', 'mythic'][i] }) },
    setSymbol: { code: ['dom', 'neo', 'ltr', 'cmr'][i], rarity: r },
  })),
  {
    id: 'watermark-colour', name: 'Coloured watermark', category: 'Watermarks', covers: ['watermark'],
    build: { spec: creature('Abzan Elder', '{1}{W}{B}{G}', 'Creature — Human Warrior', 'Outlast {1}', '3', '3') },
    watermark: { src: '/img/watermarks/clan-abzan.svg', left: '#b79d58', opacity: 0.4 },
  },
  {
    id: 'watermark-two-tone', name: 'Two-tone watermark', category: 'Watermarks', covers: ['watermark', 'watermark:two-tone'],
    build: { spec: creature('Guildbound Envoy', '{G}{U}', 'Creature — Elf Wizard', 'Whenever you draw your second card each turn, untap target land.', '2', '2') },
    watermark: { src: '/img/watermarks/g.svg', left: '#6b8a3a', right: '#2d6aa6', opacity: 0.5 },
  },

  // ------------------------------------------------------------------ collector line
  {
    id: 'info-collector-line', name: 'Full collector line', category: 'Collector line', covers: ['info:number', 'info:rarity', 'info:set', 'info:language', 'info:artist'],
    build: { spec: creature('Archive Clerk', '{1}{W}', 'Creature — Human Advisor', 'When this creature enters, you gain 2 life.', '1', '3', { artist: 'Ana Fixture', setCode: 'SPF', collectorNumber: '042', language: 'de', rarity: 'uncommon' }) },
  },

  // ------------------------------------------------------------------ the two example cards from examples/cards.json
  { id: 'example-emberwake', name: 'Example: Emberwake Duelist', category: 'Examples', covers: ['example'], build: { spec: { name: 'Emberwake Duelist', manaCost: '{1}{R}', typeLine: 'Creature — Human Warrior', rules: 'Haste\nWhenever Emberwake Duelist attacks, it deals 1 damage to any target.', flavor: 'She never asks twice.', power: '2', toughness: '1', rarity: 'uncommon', artist: 'Your Name', setCode: 'SPF', collectorNumber: '001' } } },
  { id: 'example-tidecaller', name: 'Example: Tidecaller Archivist', category: 'Examples', covers: ['example'], build: { spec: { name: 'Tidecaller Archivist', manaCost: '{2}{U}{U}', typeLine: 'Legendary Creature — Merfolk Wizard', rules: 'Flying\n{T}: Draw a card, then discard a card.', power: '2', toughness: '4', rarity: 'rare', artist: 'Your Name', setCode: 'SPF', collectorNumber: '002' } } },
];

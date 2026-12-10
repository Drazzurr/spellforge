'use strict';
/**
 * Card-type presets: what each quick-start card looks like before the user edits it.
 *
 * Two kinds:
 *  - spec:  a simple card spec (docs/card-spec.md) built with Card Conjurer's auto-frame,
 *           so the frame keeps re-colouring itself as the mana cost / type change.
 *  - pack:  a Card Conjurer frame pack (group + pack + frames to add) for layouts that
 *           auto-frame can't build (planeswalkers, sagas, battles, split cards...).
 *           Auto-frame is switched off for these so it can't overwrite the layout.
 *
 * web/scripts/build-presets.js renders each one through the real Card Conjurer engine
 * and writes src/presets/presets.json (frame paths + text only; no images).
 */
const AUTO = 'M15Regular-1';

// The everyday card types. Each frame style (regular, borderless, extended art, full art)
// gets one preset per type, so every type exists in every style.
const TYPES = [
  { key: 'creature', name: 'Creature', spec: { name: 'Grovewatch Ranger', manaCost: '{1}{G}', typeLine: 'Creature — Elf Ranger', rules: 'Reach\nWhen this creature enters, look at the top card of your library. You may put it into your graveyard.', power: '2', toughness: '2' } },
  { key: 'instant', name: 'Instant', spec: { name: 'Quick Refrain', manaCost: '{1}{U}', typeLine: 'Instant', rules: 'Counter target spell unless its controller pays {2}.\nDraw a card.' } },
  { key: 'sorcery', name: 'Sorcery', spec: { name: 'Cinder Surge', manaCost: '{2}{R}', typeLine: 'Sorcery', rules: 'Cinder Surge deals 3 damage to any target. If you control a Wizard, it deals 4 damage instead.' } },
  { key: 'enchantment', name: 'Enchantment', spec: { name: 'Whispering Pact', manaCost: '{1}{B}', typeLine: 'Enchantment', rules: 'At the beginning of your end step, each opponent loses 1 life and you gain 1 life.' } },
  { key: 'aura', name: 'Aura', spec: { name: 'Gift of Wings', manaCost: '{W}', typeLine: 'Enchantment — Aura', rules: 'Enchant creature\nEnchanted creature gets +1/+1 and has flying.' } },
  { key: 'artifact', name: 'Artifact', spec: { name: 'Wayfinder Lantern', manaCost: '{2}', typeLine: 'Artifact', rules: '{T}: Add one mana of any color.\n{2}, {T}, Sacrifice this artifact: Draw a card.' } },
  { key: 'equipment', name: 'Equipment', spec: { name: 'Runed Gauntlet', manaCost: '{1}', typeLine: 'Artifact — Equipment', rules: 'Equipped creature gets +2/+0.\nEquip {2}' } },
  { key: 'vehicle', name: 'Vehicle', spec: { name: 'Skyreach Skiff', manaCost: '{3}', typeLine: 'Artifact — Vehicle', rules: 'Flying\nCrew 1', power: '3', toughness: '3' } },
  { key: 'artifact-creature', name: 'Artifact creature', spec: { name: 'Clockwork Sentinel', manaCost: '{4}', typeLine: 'Artifact Creature — Construct', rules: 'Vigilance', power: '3', toughness: '4' } },
  { key: 'enchantment-creature', name: 'Enchantment creature', spec: { name: 'Starborn Stag', manaCost: '{2}{G}{W}', typeLine: 'Enchantment Creature — Elk', rules: 'Whenever another enchantment you control enters, put a +1/+1 counter on this creature.', power: '3', toughness: '3' } },
  { key: 'land', name: 'Land', spec: { name: 'Mistfall Grotto', typeLine: 'Land', rules: 'This land enters tapped.\n{T}: Add {U} or {B}.' } },
  { key: 'legendary-creature', name: 'Legendary creature', spec: { name: 'Vessa, Ember Captain', manaCost: '{2}{R}{W}', typeLine: 'Legendary Creature — Human Soldier', rules: 'Haste\nWhenever Vessa attacks, other attacking creatures you control get +1/+0 until end of turn.', power: '4', toughness: '3' } },
  { key: 'legendary-artifact', name: 'Legendary artifact', spec: { name: 'The Gilded Orrery', manaCost: '{3}', typeLine: 'Legendary Artifact', rules: '{T}: Add two mana of any one color. Spend this mana only to cast legendary spells.\nAt the beginning of your upkeep, scry 1.' } },
  { key: 'legendary-equipment', name: 'Legendary equipment', spec: { name: 'Duskfang, Blade of Kings', manaCost: '{2}', typeLine: 'Legendary Artifact — Equipment', rules: 'Equipped creature gets +2/+1 and has lifelink.\nWhenever equipped creature deals combat damage to a player, draw a card.\nEquip {3}' } },
  { key: 'legendary-vehicle', name: 'Legendary vehicle', spec: { name: 'The Stormchaser', manaCost: '{4}', typeLine: 'Legendary Artifact — Vehicle', rules: 'Flying, haste\nWhenever The Stormchaser attacks, it deals 1 damage to each opponent.\nCrew 2', power: '5', toughness: '4' } },
  { key: 'legendary-artifact-creature', name: 'Legendary artifact creature', spec: { name: 'Ironforged Colossus', manaCost: '{6}', typeLine: 'Legendary Artifact Creature — Golem', rules: 'Trample\nOther artifact creatures you control get +1/+1.', power: '6', toughness: '6' } },
  { key: 'legendary-enchantment', name: 'Legendary enchantment', spec: { name: 'The Endless Archive', manaCost: '{2}{U}', typeLine: 'Legendary Enchantment', rules: 'At the beginning of your upkeep, look at the top two cards of your library. Put one into your hand and the other into your graveyard.' } },
  { key: 'legendary-enchantment-creature', name: 'Legendary enchantment creature', spec: { name: 'Ilyra, Dreaming Goddess', manaCost: '{2}{W}{U}', typeLine: 'Legendary Enchantment Creature — God', rules: 'Indestructible\nWhenever another enchantment you control enters, scry 2.', power: '4', toughness: '5' } },
  { key: 'legendary-sorcery', name: 'Legendary sorcery', spec: { name: 'Vessa\'s Last Charge', manaCost: '{3}{R}{W}', typeLine: 'Legendary Sorcery', rules: '{i}(You may cast a legendary sorcery only if you control a legendary creature or planeswalker.){/i}\nCreatures you control get +3/+0 and gain double strike until end of turn.' } },
  { key: 'legendary-land', name: 'Legendary land', spec: { name: 'Highspire Citadel', typeLine: 'Legendary Land', rules: '{T}: Add {C}.\n{1}, {T}: Add one mana of any color.' } },
];

// One preset per type in another frame style. keep: ids already used by older presets.
function styled(prefix, label, category, keep = {}, autoFrame = prefix === 'borderless' ? 'Borderless' : undefined) {
  return TYPES.map((t) => ({ id: keep[t.key] || `${prefix}-${t.key}`, name: `${label} ${t.name.toLowerCase()}`, category, autoFrame, spec: t.spec }));
}

module.exports = [
  // ------------------------------------------------------------ everyday types
  ...TYPES.filter((t) => !/^legendary-/.test(t.key)).map((t) => ({ id: t.key, name: t.name, category: 'Common types', spec: t.spec })),
  { id: 'basic-land', name: 'Basic land', category: 'Common types', spec: { name: 'Forest', typeLine: 'Basic Land — Forest', rules: '({T}: Add {G}.)' } },
  { id: 'kindred', name: 'Kindred spell', category: 'Common types', spec: { name: 'Pack Tactics', manaCost: '{1}{G}', typeLine: 'Kindred Instant — Wolf', rules: 'Target creature you control fights target creature you don\'t control.' } },
  ...TYPES.filter((t) => /^legendary-/.test(t.key)).map((t) => ({ id: t.key, name: t.name, category: 'Legendary', spec: t.spec })),

  // ------------------------------------------------------------ borderless, extended art, full art
  // Every common type again, built with a different Card Conjurer frame style (autoFrame).
  ...styled('borderless', 'Borderless', 'Borderless', { 'legendary-creature': 'borderless-legendary-creature', creature: 'borderless-creature', sorcery: 'borderless-spell', land: 'borderless-land' }),
  {
    id: 'borderless-planeswalker', name: 'Borderless planeswalker', category: 'Borderless',
    pack: { group: 'Planeswalker', pack: 'PlaneswalkerBorderless', frames: ['Red Frame'] },
    text: { title: 'Kaela, Storm Herald', mana: '{2}{R}{R}', type: 'Legendary Planeswalker — Kaela', ability0: 'Kaela deals 1 damage to each opponent.', ability1: 'Discard a card, then draw two cards.', ability2: 'You get an emblem with "Whenever you cast an instant or sorcery spell, copy it."', loyalty: '4' },
    patch: { planeswalker: { abilities: ['+1', '−2', '−7', '0'] } },
  },
  ...styled('extended-art', 'Extended-art', 'Extended art', { 'legendary-creature': 'extended-art-legendary-creature', creature: 'extended-art-creature' }, 'M15BoxTopper'),
  ...styled('full-art', 'Full-art', 'Full art', { 'legendary-creature': 'full-art-legendary-creature', creature: 'full-art-creature', instant: 'full-art-spell' }, 'FullArtNew'),
  {
    id: 'full-art-basic-land', name: 'Full-art basic land', category: 'Full art',
    pack: { group: 'Textless-4', pack: 'TextlessBasics2022', frames: ['Green Frame', 'Green Mana Symbol'] },
    text: { title: 'Forest', type: 'Basic Land — Forest' },
  },

  // ------------------------------------------------------------ special layouts
  {
    id: 'planeswalker', name: 'Planeswalker', category: 'Special layouts',
    pack: { group: 'Planeswalker', pack: 'PlaneswalkerRegular', frames: ['Red Frame'] },
    text: { title: 'Kaela, Storm Herald', mana: '{2}{R}{R}', type: 'Legendary Planeswalker — Kaela', ability0: 'Kaela deals 1 damage to each opponent.', ability1: 'Discard a card, then draw two cards.', ability2: 'You get an emblem with "Whenever you cast an instant or sorcery spell, copy it."', loyalty: '4' },
    patch: { planeswalker: { abilities: ['+1', '−2', '−7', '0'] } },
  },
  {
    id: 'saga', name: 'Saga', category: 'Special layouts',
    pack: { group: 'Saga-1', pack: 'SagaRegular', frames: ['Green Frame'] },
    text: { title: 'The Long Winter', mana: '{2}{G}', type: 'Enchantment — Saga', ability0: 'Create a 2/2 green Wolf creature token.', ability1: 'Put a +1/+1 counter on each creature you control.', ability2: 'Creatures you control gain trample until end of turn.' },
  },
  {
    id: 'battle', name: 'Battle', category: 'Special layouts',
    pack: { group: 'Standard-3', pack: 'Battle', frames: ['Red Frame'] },
    text: { title: 'Siege of Emberhold', mana: '{2}{R}', type: 'Battle — Siege', rules: 'When this Siege enters, it deals 2 damage to each creature target opponent controls.', defense: '5' },
  },
  {
    id: 'class', name: 'Class', category: 'Special layouts',
    pack: { group: 'Standard-3', pack: 'Class', frames: ['Blue Frame'] },
    text: { title: 'Scholar Class', mana: '{U}', type: 'Enchantment — Class', level0c: '{i}(Gain the next level as a sorcery to add its ability.){/i}{lns}{bar}{lns}Whenever you draw your second card each turn, scry 1.', level1c: 'When this Class becomes level 2, draw two cards.', level2c: 'You have no maximum hand size.' },
  },
  {
    id: 'case', name: 'Case', category: 'Special layouts',
    pack: { group: 'Standard-3', pack: 'Case', frames: ['White Frame'] },
    text: { title: 'Case of the Missing Bell', mana: '{1}{W}', type: 'Enchantment — Case' },
  },
  {
    id: 'adventure', name: 'Adventure', category: 'Special layouts',
    pack: { group: 'Standard-3', pack: 'Adventure', frames: ['Green Frame', 'Green Power/Toughness'] },
    text: { title: 'Thornwood Giant', mana: '{3}{G}', type: 'Creature — Giant', rules: 'Trample', pt: '5/4', title2: 'Uproot', mana2: '{1}{G}', type2: 'Sorcery — Adventure', rules2: 'Destroy target artifact or enchantment.' },
  },
  {
    id: 'omen', name: 'Omen', category: 'Special layouts',
    pack: { group: 'Standard-3', pack: 'Omen', frames: ['Blue Frame', 'Blue Power/Toughness'] },
    text: { title: 'Tidewing Drake', mana: '{3}{U}', type: 'Creature — Drake', rules: 'Flying', pt: '3/3', title2: 'Rising Tide', mana2: '{1}{U}', type2: 'Instant — Omen', rules2: 'Return target nonland permanent to its owner\'s hand.' },
  },
  {
    id: 'room', name: 'Room', category: 'Special layouts',
    pack: { group: 'Standard-3', pack: 'Room', frames: ['Black Frame'] },
    text: { title: 'Dusty Parlor', mana: '{1}{B}', type: 'Enchantment — Room', rules: 'When you unlock this door, each opponent discards a card.', title2: 'Locked Study', mana2: '{3}{B}', type2: 'Enchantment — Room', rules2: 'At the beginning of your upkeep, draw a card and lose 1 life.' },
  },
  {
    id: 'split', name: 'Split card', category: 'Special layouts',
    pack: { group: 'Standard-3', pack: 'Split', frames: ['Red Frame'] },
    text: { title: 'Spark', mana: '{R}', type: 'Instant', rules: 'Spark deals 2 damage to any target.', title2: 'Flare', mana2: '{2}{R}', type2: 'Instant', rules2: 'Flare deals 3 damage to each creature.' },
  },
  {
    id: 'aftermath', name: 'Aftermath', category: 'Special layouts',
    pack: { group: 'Standard-3', pack: 'Aftermath', frames: ['Black Frame'] },
    text: { title: 'Dig', mana: '{1}{B}', type: 'Sorcery', rules: 'Mill three cards.', title2: 'Unearth', mana2: '{2}{B}', type2: 'Sorcery', rules2: 'Aftermath\nReturn target creature card from your graveyard to your hand.' },
  },
  {
    id: 'flip', name: 'Flip card', category: 'Special layouts',
    pack: { group: 'Standard-3', pack: 'Flip', frames: ['Blue Frame', 'Blue Power/Toughness'] },
    text: { title: 'Apprentice of Tides', mana: '{1}{U}', type: 'Creature — Human Wizard', rules: 'When you cast your third spell in a turn, flip this creature.', pt: '1/2', title2: 'Master of Tides', type2: 'Creature — Human Wizard', rules2: 'Spells you cast cost {1} less.', pt2: '3/3' },
  },
  {
    id: 'leveler', name: 'Leveler', category: 'Special layouts',
    pack: { group: 'Standard-3', pack: 'Leveler', frames: ['White Frame', 'White PT'] },
    text: { title: 'Squire of the Dawn', mana: '{W}', type: 'Creature — Human Knight', pt: '1/1', rules2: 'First strike', pt2: '2/2', rules3: 'First strike, lifelink', pt3: '4/4' },
  },
  {
    id: 'mutate', name: 'Mutate', category: 'Special layouts',
    pack: { group: 'Standard-3', pack: 'M15Mutate', frames: ['Green Frame', 'Green Power/Toughness'] },
    text: { title: 'Mossback Behemoth', mana: '{3}{G}{G}', type: 'Creature — Beast', mutate: 'Mutate {2}{G} {i}(If you cast this spell for its mutate cost, put it over or under target non-Human creature you own. They mutate into the creature on top plus all abilities from under it.){/i}', rules2: 'Trample\nWhenever this creature mutates, put two +1/+1 counters on it.', pt: '5/5' },
  },
  // Two-sided presets are built as a transform front, then src/ui/faces.js gives them their
  // back face (twoSided: frame style, transform icon and the back face's text), so both faces
  // come ready with matching frames, icons and the grey back-face P/T on the front.
  {
    id: 'transform-front', name: 'Transform (two-sided)', category: 'Two-sided cards',
    pack: { group: 'DFC', pack: 'M15TransformFront', frames: ['Black Frame', 'Black Power/Toughness'] },
    text: { title: 'Village Recluse', mana: '{1}{B}', type: 'Creature — Human Werewolf', rules: 'At the beginning of each upkeep, if no spells were cast last turn, transform this creature.', pt: '2/2' },
    twoSided: { style: 'regular', icon: 'arrow', back: { title: 'Moonrise Ravager', type: 'Creature — Werewolf', rules: 'At the beginning of each upkeep, if a player cast two or more spells last turn, transform this creature.', pt: '4/3' } },
  },
  {
    id: 'transform-legendary', name: 'Legendary transform', category: 'Two-sided cards',
    pack: { group: 'DFC', pack: 'M15TransformFront', frames: ['Black Frame', 'Black Power/Toughness'] },
    text: { title: 'Aldric, Lantern Warden', mana: '{1}{W}{W}', type: 'Legendary Creature — Human Cleric', rules: 'Vigilance\nWhen you gain life for the third time each turn, transform Aldric.', pt: '2/3' },
    twoSided: { style: 'regular', icon: 'sun', back: { title: 'Aldric, Dawn Ascendant', type: 'Legendary Creature — Angel Cleric', rules: 'Flying, vigilance, lifelink\nOther creatures you control get +1/+1.', pt: '4/4' } },
  },
  {
    id: 'borderless-transform-legendary', name: 'Borderless legendary transform', category: 'Two-sided cards',
    pack: { group: 'DFC', pack: 'M15TransformFront', frames: ['Black Frame', 'Black Power/Toughness'] },
    text: { title: 'Sigrun, Moonlit Huntress', mana: '{2}{G}{G}', type: 'Legendary Creature — Human Werewolf', rules: 'Trample\nAt the beginning of each upkeep, if no spells were cast last turn, transform Sigrun.', pt: '3/3' },
    twoSided: { style: 'borderless', icon: 'sun', back: { title: 'Sigrun, Howl of the Wilds', type: 'Legendary Creature — Werewolf', rules: 'Trample, haste\nWhenever Sigrun attacks, other Wolves and Werewolves you control get +2/+2 until end of turn.\nAt the beginning of each upkeep, if a player cast two or more spells last turn, transform Sigrun.', pt: '6/5' } },
  },
  {
    id: 'borderless-transform-creature', name: 'Borderless transform creature', category: 'Two-sided cards',
    pack: { group: 'DFC', pack: 'M15TransformFront', frames: ['Black Frame', 'Black Power/Toughness'] },
    text: { title: 'Gravecrypt Acolyte', mana: '{1}{B}', type: 'Creature — Human Cleric', rules: 'When this creature dies, return it to the battlefield transformed under its owner\'s control.', pt: '2/1' },
    twoSided: { style: 'borderless', icon: 'sun', back: { title: 'Risen Gravelord', type: 'Creature — Zombie Cleric', rules: 'Menace\nWhenever another creature you control dies, each opponent loses 1 life.', pt: '3/3' } },
  },
  {
    id: 'borderless-transform-land', name: 'Borderless legendary enchantment to land', category: 'Two-sided cards',
    pack: { group: 'DFC', pack: 'M15TransformFront', frames: ['Black Frame', 'Black Power/Toughness'] },
    text: { title: 'The Drowned Beacon', mana: '{1}{U}{U}', type: 'Legendary Enchantment', rules: 'At the beginning of your end step, scry 1. Then if there are seven or more cards in your graveyard, transform The Drowned Beacon.' },
    twoSided: { style: 'borderless', icon: 'compass', back: { title: 'Beacon of the Deep', type: 'Legendary Land', rules: '{T}: Add {U}.\n{2}{U}, {T}: Draw a card, then discard a card.' } },
  },
  {
    id: 'extended-transform-legendary', name: 'Extended-art legendary transform', category: 'Two-sided cards',
    pack: { group: 'DFC', pack: 'M15TransformFront', frames: ['Black Frame', 'Black Power/Toughness'] },
    text: { title: 'Corwin, Ember Scholar', mana: '{1}{R}', type: 'Legendary Creature — Human Wizard', rules: 'Whenever you cast an instant or sorcery spell, Corwin deals 1 damage to each opponent. Then if you\'ve cast three or more spells this turn, transform Corwin.', pt: '1/3' },
    twoSided: { style: 'extended', icon: 'spark', back: { title: 'Corwin, Unbound Inferno', type: 'Legendary Creature — Human Wizard', rules: 'Instant and sorcery spells you cast deal 1 additional damage.\n{T}: Corwin deals 2 damage to any target.', pt: '3/4' } },
  },
  {
    id: 'nyx-transform', name: 'Enchantment transform (Nyx)', category: 'Two-sided cards',
    pack: { group: 'DFC', pack: 'M15TransformFront', frames: ['Black Frame', 'Black Power/Toughness'] },
    text: { title: 'Oracle of the Fates', mana: '{1}{U}', type: 'Enchantment Creature — Human Advisor', rules: 'Whenever you scry, put a lore counter on this creature. Then if it has three or more, transform it.', pt: '1/3' },
    twoSided: { style: 'nyx', icon: 'arrow', back: { title: 'Thread of Destiny', type: 'Enchantment', rules: 'At the beginning of your upkeep, scry 2, then draw a card.' } },
  },
  {
    id: 'mdfc', name: 'Modal double-faced', category: 'Two-sided cards',
    pack: { group: 'Modal-1', pack: 'ModalRegular', frames: ['Green Frame (Front)', 'Green Power/Toughness'] },
    text: { title: 'Rootcaller Druid', mana: '{1}{G}', type: 'Creature — Elf Druid', rules: '{T}: Add {G}.', pt: '1/2' },
  },

  // ------------------------------------------------------------ tokens
  {
    id: 'token', name: 'Creature token', category: 'Tokens',
    pack: { group: 'Token-2', pack: 'TokenRegular-1', frames: ['Green Frame', 'Green Power/Toughness'] },
    text: { title: 'Wolf', type: 'Token Creature — Wolf', rules: '', pt: '2/2' },
  },
  {
    id: 'emblem', name: 'Emblem', category: 'Tokens',
    pack: { group: 'Token-2', pack: 'Emblem', frames: ['Emblem Frame'] },
    text: { title: 'Kaela', type: 'Emblem — Kaela', rules: 'Whenever you cast an instant or sorcery spell, copy it. You may choose new targets for the copy.' },
  },
];

module.exports.AUTO = AUTO;

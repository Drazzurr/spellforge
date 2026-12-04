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

module.exports = [
  // ------------------------------------------------------------ everyday types
  { id: 'creature', name: 'Creature', category: 'Common types', spec: { name: 'Grovewatch Ranger', manaCost: '{1}{G}', typeLine: 'Creature — Elf Ranger', rules: 'Reach\nWhen this creature enters, look at the top card of your library. You may put it into your graveyard.', power: '2', toughness: '2' } },
  { id: 'legendary-creature', name: 'Legendary creature', category: 'Common types', spec: { name: 'Vessa, Ember Captain', manaCost: '{2}{R}{W}', typeLine: 'Legendary Creature — Human Soldier', rules: 'Haste\nWhenever Vessa attacks, other attacking creatures you control get +1/+0 until end of turn.', power: '4', toughness: '3' } },
  { id: 'instant', name: 'Instant', category: 'Common types', spec: { name: 'Quick Refrain', manaCost: '{1}{U}', typeLine: 'Instant', rules: 'Counter target spell unless its controller pays {2}.\nDraw a card.' } },
  { id: 'sorcery', name: 'Sorcery', category: 'Common types', spec: { name: 'Cinder Surge', manaCost: '{2}{R}', typeLine: 'Sorcery', rules: 'Cinder Surge deals 3 damage to any target. If you control a Wizard, it deals 4 damage instead.' } },
  { id: 'enchantment', name: 'Enchantment', category: 'Common types', spec: { name: 'Whispering Pact', manaCost: '{1}{B}', typeLine: 'Enchantment', rules: 'At the beginning of your end step, each opponent loses 1 life and you gain 1 life.' } },
  { id: 'aura', name: 'Aura', category: 'Common types', spec: { name: 'Gift of Wings', manaCost: '{W}', typeLine: 'Enchantment — Aura', rules: 'Enchant creature\nEnchanted creature gets +1/+1 and has flying.' } },
  { id: 'artifact', name: 'Artifact', category: 'Common types', spec: { name: 'Wayfinder Lantern', manaCost: '{2}', typeLine: 'Artifact', rules: '{T}: Add one mana of any color.\n{2}, {T}, Sacrifice this artifact: Draw a card.' } },
  { id: 'equipment', name: 'Equipment', category: 'Common types', spec: { name: 'Runed Gauntlet', manaCost: '{1}', typeLine: 'Artifact — Equipment', rules: 'Equipped creature gets +2/+0.\nEquip {2}' } },
  { id: 'vehicle', name: 'Vehicle', category: 'Common types', spec: { name: 'Skyreach Skiff', manaCost: '{3}', typeLine: 'Artifact — Vehicle', rules: 'Flying\nCrew 1', power: '3', toughness: '3' } },
  { id: 'artifact-creature', name: 'Artifact creature', category: 'Common types', spec: { name: 'Clockwork Sentinel', manaCost: '{4}', typeLine: 'Artifact Creature — Construct', rules: 'Vigilance', power: '3', toughness: '4' } },
  { id: 'enchantment-creature', name: 'Enchantment creature', category: 'Common types', spec: { name: 'Starborn Stag', manaCost: '{2}{G}{W}', typeLine: 'Enchantment Creature — Elk', rules: 'Whenever another enchantment you control enters, put a +1/+1 counter on this creature.', power: '3', toughness: '3' } },
  { id: 'land', name: 'Land', category: 'Common types', spec: { name: 'Mistfall Grotto', typeLine: 'Land', rules: 'This land enters tapped.\n{T}: Add {U} or {B}.' } },
  { id: 'basic-land', name: 'Basic land', category: 'Common types', spec: { name: 'Forest', typeLine: 'Basic Land — Forest', rules: '({T}: Add {G}.)' } },
  { id: 'kindred', name: 'Kindred spell', category: 'Common types', spec: { name: 'Pack Tactics', manaCost: '{1}{G}', typeLine: 'Kindred Instant — Wolf', rules: 'Target creature you control fights target creature you don\'t control.' } },

  // ------------------------------------------------------------ full art & borderless
  // Same auto-frame specs, built with a different Card Conjurer frame style (autoFrame).
  { id: 'full-art-legendary-creature', name: 'Full-art legendary creature', category: 'Full art & borderless', autoFrame: 'FullArtNew', spec: { name: 'Vessa, Ember Captain', manaCost: '{2}{R}{W}', typeLine: 'Legendary Creature — Human Soldier', rules: 'Haste\nWhenever Vessa attacks, other attacking creatures you control get +1/+0 until end of turn.', power: '4', toughness: '3' } },
  { id: 'full-art-creature', name: 'Full-art creature', category: 'Full art & borderless', autoFrame: 'FullArtNew', spec: { name: 'Grovewatch Ranger', manaCost: '{1}{G}', typeLine: 'Creature — Elf Ranger', rules: 'Reach\nWhen this creature enters, look at the top card of your library. You may put it into your graveyard.', power: '2', toughness: '2' } },
  { id: 'full-art-spell', name: 'Full-art instant', category: 'Full art & borderless', autoFrame: 'FullArtNew', spec: { name: 'Quick Refrain', manaCost: '{1}{U}', typeLine: 'Instant', rules: 'Counter target spell unless its controller pays {2}.\nDraw a card.' } },
  { id: 'borderless-legendary-creature', name: 'Borderless legendary creature', category: 'Full art & borderless', autoFrame: 'Borderless', spec: { name: 'Thessaly, Tide Oracle', manaCost: '{1}{U}{U}', typeLine: 'Legendary Creature — Merfolk Wizard', rules: 'Flying\nWhenever you cast an instant or sorcery spell, scry 1.', power: '2', toughness: '3' } },
  { id: 'borderless-creature', name: 'Borderless creature', category: 'Full art & borderless', autoFrame: 'Borderless', spec: { name: 'Ashmaw Prowler', manaCost: '{2}{B}', typeLine: 'Creature — Cat Horror', rules: 'Menace\nWhen this creature dies, each opponent loses 2 life.', power: '3', toughness: '2' } },
  { id: 'borderless-spell', name: 'Borderless sorcery', category: 'Full art & borderless', autoFrame: 'Borderless', spec: { name: 'Cinder Surge', manaCost: '{2}{R}', typeLine: 'Sorcery', rules: 'Cinder Surge deals 3 damage to any target. If you control a Wizard, it deals 4 damage instead.' } },
  { id: 'borderless-land', name: 'Borderless land', category: 'Full art & borderless', autoFrame: 'Borderless', spec: { name: 'Mistfall Grotto', typeLine: 'Land', rules: 'This land enters tapped.\n{T}: Add {U} or {B}.' } },
  { id: 'extended-art-legendary-creature', name: 'Extended-art legendary creature', category: 'Full art & borderless', autoFrame: 'M15BoxTopper', spec: { name: 'Orin, Warden of Roots', manaCost: '{3}{G}{G}', typeLine: 'Legendary Creature — Treefolk Druid', rules: 'Vigilance, reach\nLands you control have "{T}: Add one mana of any color."', power: '5', toughness: '6' } },
  { id: 'extended-art-creature', name: 'Extended-art creature', category: 'Full art & borderless', autoFrame: 'M15BoxTopper', spec: { name: 'Clockwork Sentinel', manaCost: '{4}', typeLine: 'Artifact Creature — Construct', rules: 'Vigilance', power: '3', toughness: '4' } },
  {
    id: 'borderless-planeswalker', name: 'Borderless planeswalker', category: 'Full art & borderless',
    pack: { group: 'Planeswalker', pack: 'PlaneswalkerBorderless', frames: ['Red Frame'] },
    text: { title: 'Kaela, Storm Herald', mana: '{2}{R}{R}', type: 'Legendary Planeswalker — Kaela', ability0: 'Kaela deals 1 damage to each opponent.', ability1: 'Discard a card, then draw two cards.', ability2: 'You get an emblem with "Whenever you cast an instant or sorcery spell, copy it."', loyalty: '4' },
    patch: { planeswalker: { abilities: ['+1', '−2', '−7', '0'] } },
  },
  {
    id: 'full-art-basic-land', name: 'Full-art basic land', category: 'Full art & borderless',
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
  {
    id: 'transform-front', name: 'Transform (two-sided)', category: 'Double-faced',
    pack: { group: 'DFC', pack: 'M15TransformFront', frames: ['Black Frame', 'Black Power/Toughness'] },
    text: { title: 'Village Recluse', mana: '{1}{B}', type: 'Creature — Human Werewolf', rules: 'At the beginning of each upkeep, if no spells were cast last turn, transform this creature.', pt: '2/2' },
  },
  {
    id: 'mdfc', name: 'Modal double-faced', category: 'Double-faced',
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

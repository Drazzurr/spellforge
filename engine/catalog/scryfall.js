/**
 * Spellforge card import: Scryfall card objects (and Spellforge's simple card specs) to card
 * objects, with the same text, layout data and frame choices as Card Conjurer's import.
 *
 * Steps, in the order the editor runs them:
 *  1. the frame style's pack is loaded and its frame version applied (frame-version.js);
 *  2. the card's text boxes are filled from the Scryfall object (applyScryfallText);
 *  3. auto-frame rebuilds the frame layers from the new text (auto-frame.js);
 *  4. art and set symbol are placed (fitted when the caller can measure the images).
 */
import { applyFrameVersionDetailed, fitArt, fitSetSymbol } from './frame-version.js';
import { autoFrameCard, frameStyleConfig } from './auto-frame.js';
import { hPx, planeswalkerInputs, applyPlaneswalkerInputs, sizeSagaChapters } from './layout-data.js';

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

// ---------------------------------------------------------------------------- small text helpers
/** Typographic quotes, the way the editor converts typed quotes (straight ' and " to curly). */
export function curlyQuotes(input) {
  let s = String(input);
  s = s.replace(/ '/g, ' ‘');
  s = s.replace(/^'/, '‘');
  s = s.replace(/'/g, '’');
  s = s.replace(/ "/g, ' “');
  s = s.replace(/" /g, '” ');
  s = s.replace(/\."/, '.”');
  s = s.replace(/"$/, '”');
  s = s.replace(/"\)/g, '”)');
  return s.replace(/"/g, '“');
}

/** Colours (W U B R G) named inside {..} mana symbols of a text. */
export function colorsOf(text) {
  const t = String(text || '');
  return ['W', 'U', 'B', 'R', 'G'].filter((c) => new RegExp(`\\{[^}]*${c}[^}]*\\}`).test(t));
}

/** Roman numeral for a positive whole number (saga chapters). */
export function romanNumeral(n) {
  if (!(n > 0)) return n;
  const table = [
    [1000, 'M'],
    [900, 'CM'],
    [500, 'D'],
    [400, 'CD'],
    [100, 'C'],
    [90, 'XC'],
    [50, 'L'],
    [40, 'XL'],
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ];
  let rest = n;
  let out = '';
  for (const [value, letters] of table) {
    while (rest >= value) {
      out += letters;
      rest -= value;
    }
  }
  return out;
}

/** First "(...)" of an ability gets italic tags; only the first pair is touched. */
const italicizeFirstReminder = (s) => String(s).replace('(', '{i}(').replace(')', '){/i}');
const minusToHyphen = (s) => String(s).replace('−', '-');

// ---------------------------------------------------------------------------- input shapes
/**
 * A Spellforge card spec (docs/card-spec.md) as the Scryfall-shaped object the importer reads.
 * spec: { name, manaCost, typeLine, rules, flavor, power, toughness, loyalty, artist, setCode,
 *         rarity, collectorNumber, language, art }
 */
export function specToScryfall(spec) {
  const s = spec || {};
  const hasPT = s.power != null || s.toughness != null;
  return {
    object: 'card',
    layout: 'normal',
    lang: (s.language || 'en').toLowerCase(),
    name: s.name || 'Untitled',
    mana_cost: s.manaCost || '',
    type_line: s.typeLine || '',
    oracle_text: s.rules || '',
    flavor_text: s.flavor || undefined,
    power: hasPT ? String(s.power ?? '') : undefined,
    toughness: hasPT ? String(s.toughness ?? '') : undefined,
    loyalty: s.loyalty != null ? String(s.loyalty) : undefined,
    colors: colorsOf(s.manaCost || ''),
    color_identity: colorsOf(`${s.manaCost || ''} ${s.rules || ''}`),
    artist: s.artist || '',
    set: (s.setCode || 'cus').toLowerCase(),
    rarity: s.rarity || 'common',
    collector_number: s.collectorNumber || '',
    image_uris: s.art ? { art_crop: s.art } : undefined,
  };
}

/**
 * Card text pasted as plain lines (name and cost, type line, rules..., P/T last) as a
 * Scryfall-shaped object.
 */
export function scryfallCardFromText(text) {
  const lines = String(text)
    .trim()
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');
  let name = lines.shift();
  if (name === undefined) return { name: undefined, lang: 'en', type_line: undefined };
  const out = {};
  let cost;
  const brace = name.indexOf('{');
  if (brace > 0) {
    cost = name.slice(brace).trim();
    name = name.slice(0, brace).trim();
  }
  out.name = name;
  out.lang = 'en';
  if (cost !== undefined) out.mana_cost = cost;
  out.type_line = lines.length ? lines.shift().trim() : undefined;
  if (!lines.length) {
    // The editor reads the last line for a P/T even when there is none, and fails; keep what was read.
    return out;
  }
  const pt = lines[lines.length - 1].match(/[0-9+\-*]+\/[0-9+*]+/);
  if (pt) {
    const [p, t] = pt[0].split('/');
    out.power = p;
    out.toughness = t;
    lines.pop();
  }
  out.oracle_text = lines.join('\n');
  return out;
}

/**
 * The importable entries of a Scryfall card object: the card itself, or each face of a
 * multi-faced card (faces take the card's set, rarity, number, language and layout; printed
 * text replaces Oracle text for printed / non-English cards).
 */
export function scryfallFaces(obj) {
  const list = [];
  const usePrinted = (o, card) => {
    if (card.lang != 'en' || o.printed_name) {
      o.oracle_text = o.printed_text || o.oracle_text;
      o.name = o.printed_name || o.name;
      o.type_line = o.printed_type_line || o.type_line;
    }
  };
  for (const raw of Array.isArray(obj) ? obj : [obj]) {
    const card = clone(raw);
    if (card && Array.isArray(card.card_faces)) {
      for (const face of card.card_faces) {
        face.set = card.set;
        face.rarity = card.rarity;
        face.collector_number = card.collector_number;
        face.lang = card.lang;
        face.layout = card.layout;
        if (card.lang != 'en' || face.printed_name) usePrinted(face, card);
        list.push(face);
        if (!face.image_uris) face.image_uris = card.image_uris;
      }
    } else if (card) {
      usePrinted(card, card);
      if (!card.layout) card.layout = 'normal';
      list.push(card);
    }
  }
  return list;
}

/** Index of the entry the importer opens first: the first with a real type line. */
export function firstImportIndex(list) {
  const i = list.findIndex((c) => c && c.type_line && c.type_line != 'Card');
  return i < 0 ? 0 : i;
}

/** Root-relative path of an official set symbol (rarity: 'common' | 'c' | 'uncommon' | ...). */
export function setSymbolPath(code, rarity) {
  const set = String(code || '').toLowerCase() || 'cmd';
  const r =
    String(rarity || '')
      .toLowerCase()
      .replace('uncommon', 'u')
      .replace('common', 'c')
      .replace('rare', 'r')
      .replace('mythic', 'm') || 'c';
  if (['a22', 'a23', 'j22', 'hlw'].includes(set)) return `/img/setSymbols/custom/${set}-${r}.png`;
  if (['cc', 'logan', 'joe'].includes(set)) return `/img/setSymbols/custom/${set}-${r}.svg`;
  const alias = { anb: 'ana', tsb: 'tsp', pmei: 'sld' };
  return `/img/setSymbols/official/${alias[set] || set}-${r}.svg`;
}

// ---------------------------------------------------------------------------- layout parsers
/** Front and back of a two-part card (faces of the object, or the other face in `list`). */
export function multiFacedParts(entry, list = []) {
  let [front, back] = Array.isArray(entry.card_faces) ? entry.card_faces : [];
  if (entry.object === 'card_face') {
    front = entry;
    back = list.find((f) => f && f.object === 'card_face' && f.name !== entry.name);
  }
  if (!front || !back) return null;
  const part = (f) => ({
    name: f.name || '',
    type: f.type_line || '',
    rules: f.oracle_text || '',
    mana: f.mana_cost || '',
    pt: f.power ? `${f.power}/${f.toughness}` : '',
    defense: f.defense || '',
    flavor: f.flavor_text || '',
  });
  return { front: part(front), back: part(back) };
}

const basePT = (c) => (c.power && c.toughness ? `${c.power}/${c.toughness}` : '');

/** Level-up cards: level-up cost and the level sections (range, P/T, rules). */
export function parseLeveler(c) {
  if (c.layout !== 'leveler' || !c.oracle_text) return null;
  const lines = c.oracle_text.split('\n');
  const head = lines[0].match(/Level up (.+?) \((.+?)\)/);
  const cost = head ? head[1] : '';
  const reminder = head ? head[2] : '';
  const sections = [];
  let cur = null;
  for (const line of lines.slice(1)) {
    const m = line.match(/^LEVEL (.+)$/);
    if (m) {
      if (cur) sections.push(cur);
      cur = { range: m[1], lines: [] };
    } else if (cur && line.trim()) cur.lines.push(line);
  }
  if (cur) sections.push(cur);
  return {
    layout: 'leveler',
    name: c.name || '',
    type: c.type_line || '',
    mana: c.mana_cost || '',
    basePT: basePT(c),
    levelUpCost: cost,
    levelUpText: `Level up ${cost} {i}(${reminder}){/i}`,
    levels: sections.map((s) => {
      const ptLine = s.lines.find((l) => /^\d+\/\d+$/.test(l.trim()));
      const abilities = ptLine ? s.lines.filter((l) => l.trim() !== ptLine.trim()) : s.lines;
      return { range: s.range, pt: ptLine ? ptLine.trim() : '', abilities, rulesText: abilities.join('\n') };
    }),
  };
}

/** Prototype cards: the prototype cost, P/T and reminder line, and the other rules. */
export function parsePrototype(c) {
  if (c.layout !== 'prototype' || !c.oracle_text) return null;
  const m = c.oracle_text.match(/^Prototype (.+?) — (\d+)\/(\d+) \((.+?)\)/);
  if (!m) return null;
  return {
    layout: 'prototype',
    name: c.name || '',
    type: c.type_line || '',
    mana: c.mana_cost || '',
    basePT: basePT(c),
    rules: c.oracle_text.split('\n').slice(1).join('\n').trim(),
    prototype: { cost: m[1], pt: `${m[2]}/${m[3]}`, reminderText: `Prototype ${m[1]} — ${m[2]}/${m[3]} {i}(${m[4]}){/i}` },
  };
}

/** Mutate cards: the mutate line and the other rules. */
export function parseMutate(c) {
  if (c.layout !== 'mutate' || !c.oracle_text) return null;
  const m = c.oracle_text.match(/^Mutate (.+?) \((.+?)\)/);
  if (!m) return null;
  return {
    layout: 'mutate',
    name: c.name || '',
    type: c.type_line || '',
    mana: c.mana_cost || '',
    basePT: basePT(c),
    rules: c.oracle_text.split('\n').slice(1).join('\n').trim(),
    mutate: { cost: m[1], reminderText: `Mutate ${m[1]} {i}(${m[2]}){/i}` },
  };
}

/** Vanguard cards: rules, flavor and the hand / life modifiers. */
export function parseVanguard(c) {
  if (c.layout !== 'vanguard' || !c.oracle_text) return null;
  return {
    layout: 'vanguard',
    name: c.name || '',
    type: c.type_line || '',
    rules: c.oracle_text || '',
    flavor: c.flavor_text || '',
    handModifier: c.hand_modifier || '',
    lifeModifier: c.life_modifier || '',
  };
}

/** "Roll a d20" tables: "1—9 | text" lines become "{roll1—9} text". null when there is no roll. */
export function rollText(text) {
  if (!String(text).toLowerCase().includes('roll a d20')) return null;
  let out = text;
  const lines = text.split('\n');
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    const m = line.match(/^(\d+(?:—\d+)?)\s*\|\s*(.+)$/);
    if (m) out = out.replace(line, `{roll${m[1]}} ${m[2]}`);
  }
  return out;
}

/** Station cards: text before the first STATION line, and the "N+ | text" abilities. */
export function parseStation(oracle) {
  if (!oracle || !oracle.includes('Station')) return null;
  const pre = oracle
    .split(/STATION \d+\+/)[0]
    .trim()
    .replace(/Station (\([^)]+\))/g, 'Station {i}$1{/i}');
  const abilities = [];
  const re = /(\d+\+)\s*\|\s*([^\n]+)/g;
  let m;
  while ((m = re.exec(oracle)) !== null) abilities.push({ number: m[1], text: m[2].trim() });
  return { preStationText: pre, stationAbilities: abilities };
}

/** Saga chapters: each distinct ability with the number of chapters it covers, in chapter order. */
export function parseSagaChapters(text) {
  const byChapter = {};
  const body = String(text).replace(/^\(.*?\)\s*/, '');
  const re = /([IVX, ]+)\s+—\s+([^]+?)(?=(?:\n[IVX, ]+\s+—|$))/g;
  let m;
  while ((m = re.exec(body)) !== null) {
    const ability = m[2].trim();
    for (const ch of m[1].split(',').map((s) => s.trim())) byChapter[ch] = ability;
  }
  const seen = new Map();
  for (let n = 1; n <= 24; n++) {
    const ability = byChapter[romanNumeral(n)];
    if (!ability) continue;
    if (seen.has(ability)) seen.get(ability).steps += 1;
    else seen.set(ability, { ability, steps: 1 });
  }
  return [...seen.values()];
}

/** The reminder paragraph that opens a saga's text, or null. */
export const sagaReminder = (text) => {
  const m = String(text).match(/^\([^)]*\)/);
  return m ? m[0] : null;
};

/** Class levels: { cost: '{G}:' or '', ability } per level; the opening reminder joins level 1. */
export function parseClassLevels(text) {
  const lines = String(text).split('\n');
  const out = [];
  const reminder = lines[0] && lines[0].startsWith('(') ? lines.shift() : '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const m = line.match(/^(\{.*?\}):\s*Level \d+/);
    if (m) {
      out.push({ cost: `${m[1]}:`, ability: lines[i + 1]?.trim() || '' });
      i++;
    } else if (out.length === 0) out.push({ cost: '', ability: line });
  }
  if (reminder && out.length) out[0].ability = `${reminder}{lns}{bar}{lns}${out[0].ability}`;
  return out;
}

// ---------------------------------------------------------------------------- text import
const ITALIC_EXEMPT = new Set(['Boast', 'Cycling', 'Visit', 'Prize', 'I', 'II', 'III', 'IV', 'I, II', 'II, III', 'III, IV', 'I, II, III', 'II, III, IV', 'I, II, III, IV', '• Khans', '• Dragons', '• Mirran', '• Phyrexian', 'Prototype', 'Companion', 'To solve', 'Solved']);
const MULTI_FACE_LAYOUTS = ['flip', 'modal_dfc', 'transform', 'split', 'adventure', 'omen', 'prepare'];
const MULTI_FACE_VERSIONS = ['flip', 'split', 'fuse', 'aftermath', 'adventure', 'omen', 'room', 'battle', 'transform', 'modal', 'prepare'];
const UNIQUE_LAYOUTS = ['leveler', 'prototype', 'mutate', 'vanguard'];
const OLD_COMPANION = '(If this card is your chosen companion, you may put it into your hand from outside the game for {3} any time you could cast a sorcery.)';
const NEW_COMPANION = '(If this card is your chosen companion, you may put it into your hand from outside the game for {3} as a sorcery.)';

/** Rules text as the importer writes it: italic reminders and ability words, symbols, bullets. */
export function importRulesText(entry) {
  let rules = '';
  if (entry.oracle_text) {
    const spree = Array.isArray(entry.keywords) && entry.keywords.indexOf('Spree') != -1;
    const source = rollText(entry.oracle_text) || entry.oracle_text || '';
    rules = source.replace(/(?:\((?:.*?)\)|[^"\n]+(?= — ))/g, (a) => (ITALIC_EXEMPT.has(a) || (spree && a.startsWith('+')) ? a : `{i}${a}{/i}`));
    const cleave = rules.toLowerCase().includes('cleave') || (Array.isArray(entry.keywords) && entry.keywords.includes('Cleave'));
    if (!cleave) rules = rules.replace(/\[([+\-−]\d+|0)\]/g, (m, n) => `{${minusToHyphen(n === '0' ? '+0' : n)}}`);
  }
  rules = curlyQuotes(rules).replace(/{Q}/g, '{untap}').replace(/{∞}/g, '{inf}').replace(/• /g, '• {indent}');
  return rules.replace(OLD_COMPANION, NEW_COMPANION);
}

/** Flavor text as the importer writes it: *..* to italics, straight quotes to curly pairs. */
export function importFlavorText(flavor) {
  let f = String(flavor);
  let n = 1;
  while (f.includes('*') || f.includes('"')) {
    const opening = n % 2 === 1;
    f = f.replace('*', opening ? '{/i}' : '{i}');
    f = f.replace('"', opening ? '“' : '”');
    n++;
  }
  return curlyQuotes(f.replace('\n', '{lns}'));
}

/**
 * Fills a card's text boxes (and planeswalker / saga / class / station data) from one entry of
 * an import list, the way the editor's import does. Returns a new card and what else the import
 * asks for (art, artist, set symbol, collector info).
 *
 * @param {object} card     the card after its frame version was applied
 * @param {object[]} list   import list (see scryfallFaces)
 * @param {number} [index]  entry to import (default: the first with a real type line)
 * @param {object} [o]
 * @param {number} [o.selectedTextIndex=0]  the text box open in the editor (gets quote fixing)
 * @param {boolean} [o.importCollectorInfo=false]  the editor's "import collector info" option
 * @param {boolean} [o.lockSetSymbolCode=false]
 * @returns {{ card, entry, art: string|null, artist: string|null, setSymbol: { code, rarity, path }|null,
 *             collector: object|null, stopped: string|null }}
 */
export function applyScryfallText(card0, list, index = firstImportIndex(list), o = {}) {
  const card = clone(card0) || {};
  const res = { card, entry: null, art: null, artist: null, setSymbol: null, collector: null, stopped: null };
  const src = list && list[index];
  if (!src) {
    res.stopped = 'nothing to import';
    return res;
  }
  const c = clone(src);
  res.entry = c;
  const version = String(card.version || '');
  const T = card.text || (card.text = {});
  const set = (key, value) => {
    if (T[key]) T[key].text = value;
  };

  if (c.set == 'plst' && typeof c.collector_number === 'string') {
    const parts = c.collector_number.split('-');
    c.set = parts[0];
    c.collector_number = parts[1];
  }

  // Clear every box except the vanguard side labels; fuse / room cards keep their reminder.
  const fuseOrRoom = version === 'fuse' || version === 'room';
  const savedReminder = fuseOrRoom && T.reminder ? T.reminder.text : '';
  const keepSides = {};
  for (const k of ['left', 'right']) if (T[k] && T[k].text) keepSides[k] = T[k].text;
  for (const k of Object.keys(T)) if (T[k]) T[k].text = '';
  for (const [k, v] of Object.entries(keepSides)) T[k].text = v;
  const reminderInText = c.oracle_text ? (c.oracle_text.match(/\([^)]+\)/) || [''])[0] : '';
  if (T.reminder && fuseOrRoom) T.reminder.text = reminderInText || savedReminder;

  const lang = c.lang == 'ph' ? '{fontphyrexian}' : '';
  const lowVersion = version.toLowerCase();
  const art = c.image_uris && c.image_uris.art_crop;

  // Two-part cards first fill both halves; the general pass below then refills the front.
  if (MULTI_FACE_LAYOUTS.includes(c.layout) && MULTI_FACE_VERSIONS.some((k) => lowVersion.includes(k))) {
    const parts = multiFacedParts(c, list);
    if (!parts) {
      res.stopped = 'could not find both faces';
      return res;
    }
    const { front, back } = parts;
    if (T.title && T.mana) {
      T.title.text = lang + front.name;
      set('type', lang + front.type);
      set('rules', lang + front.rules);
      if (front.flavor && T.rules) T.rules.text += `{flavor}${curlyQuotes(front.flavor.replace('\n', '{lns}'))}`;
      T.mana.text = front.mana || '';
      if (version === 'battle') set('defense', front.defense || '');
      else set('pt', front.pt || '');
    }
    if (c.layout === 'modal_dfc' && T.flipsideType && T.flipSideReminder) {
      T.flipsideType.text = lang + back.type;
      T.flipSideReminder.text = lang + back.rules;
    } else if (T.title2 && T.mana2) {
      T.title2.text = lang + back.name;
      if (!(c.type_line || '').toLowerCase().includes('room')) set('type2', lang + back.type);
      set('rules2', lang + back.rules);
      if (back.flavor && T.rules2) T.rules2.text += `{flavor}${curlyQuotes(back.flavor.replace('\n', '{lns}'))}`;
      T.mana2.text = back.mana || '';
      set('pt2', back.pt || '');
    }
    const transform = version.includes('transform') || version.includes('Transform');
    if ((version === 'battle' || transform) && T.pt2) T.pt2.text = back.pt || '';
    if (transform && T.reminder && back.pt) T.reminder.text = back.pt;
  } else if (UNIQUE_LAYOUTS.includes(c.layout) && UNIQUE_LAYOUTS.includes(version)) {
    const parser = { leveler: parseLeveler, prototype: parsePrototype, mutate: parseMutate, vanguard: parseVanguard }[c.layout];
    const u = parser(c);
    if (!u) {
      res.stopped = `could not read the ${c.layout} text`;
      return res;
    }
    if (T.title) {
      T.title.text = lang + u.name;
      set('type', lang + u.type);
      set('mana', u.mana);
      set('pt', u.basePT);
      if (u.layout === 'leveler') {
        set('levelup', lang + u.levelUpText);
        const levelBox = (r) => `LEVEL\n{fontsize${hPx(card, 0.0162)}}${r}`;
        if (u.levels[0]) {
          set('level2', levelBox(u.levels[0].range));
          set('rules2', lang + u.levels[0].rulesText);
          set('pt2', u.levels[0].pt);
        }
        if (u.levels[1]) {
          set('level3', levelBox(u.levels[1].range));
          set('rules3', lang + u.levels[1].rulesText);
          set('pt3', u.levels[1].pt);
        }
      } else if (u.layout === 'prototype') {
        set('rules2', lang + u.rules);
        set('prototype', lang + u.prototype.reminderText);
        set('mana2', u.prototype.cost);
        set('pt2', u.prototype.pt);
      } else if (u.layout === 'mutate') {
        set('rules2', lang + u.rules);
        set('mutate', lang + u.mutate.reminderText);
      } else {
        set('ability', lang + u.rules);
        set('flavor', lang + u.flavor);
        set('leftval', u.handModifier);
        set('rightval', u.lifeModifier);
      }
    }
  } else if (c.oracle_text && c.oracle_text.includes('Station') && version.includes('station')) {
    importStation(card, c, lang);
  }

  // ------------------------------------------------ general pass (every card)
  let name = c.printed_name || c.name || '';
  if (name.startsWith('A-')) name = name.replace('A-', '{alchemy}');
  if (T.title) {
    if (version == 'wanted' && T.subtitle) {
      const comma = name.indexOf(', ');
      if (comma > 0) {
        T.subtitle.text = lang + curlyQuotes(name.slice(comma + 2));
        T.title.text = lang + curlyQuotes(name.slice(0, comma + 1));
      } else {
        T.title.text = lang + curlyQuotes(name);
        T.subtitle.text = '';
      }
    } else T.title.text = lang + curlyQuotes(name);
  }
  set('nickname', c.flavor_name || '');
  set('mana', c.mana_cost || '');
  // (A missing type line imports as the word "undefined", as in the editor.)
  if (T.type) T.type.text = `${lang}${c.type_line}` || '';

  const rules = importRulesText(c);
  const typeLow = String(c.type_line || '').toLowerCase();
  if (T.rules) {
    if (version == 'pokemon') importPokemonRules(card, c, lang, rules, typeLow);
    else T.rules.text = lang + rules;
    if (c.flavor_text) {
      const flavor = importFlavorText(c.flavor_text);
      T.rules.text += '{flavor}';
      if (version == 'pokemon' && !typeLow.includes('creature')) set('rulesnoncreature', (T.rulesnoncreature ? T.rulesnoncreature.text : '') + flavor);
      else T.rules.text += flavor;
    }
  } else if (T.case) {
    T.case.text = lang + rules.replace(/(\r\n|\r|\n)/g, '//{bar}//');
  }

  if (T.pt) {
    if (version == 'invocation') T.pt.text = `${c.power}\n${c.toughness}`;
    else if (version == 'pokemon') {
      set('middleStat', `{${c.power || ''}}`);
      T.pt.text = `{${c.toughness || ''}}`;
      if (T.middleStat && T.middleStat.text == '{}') T.middleStat.text = '';
    } else T.pt.text = `${c.power}/${c.toughness}`;
    if (T.pt.text == 'undefined/undefined' || T.pt.text == 'undefined\nundefined' || T.pt.text == '{}') T.pt.text = '';
  }

  if (version.includes('planeswalker')) importPlaneswalker(card, c);
  else if (version.includes('saga')) importSaga(card, c);
  else if (lowVersion.includes('class') && !version.includes('classicshifted')) importClass(card, c);
  else if (version.includes('battle')) set('defense', c.defense || '');

  for (const k of Object.keys(T)) if (T[k]) T[k].fontSize = 0;
  const keys = Object.keys(T);
  const sel = keys[o.selectedTextIndex || 0];
  if (sel && T[sel] && typeof T[sel].text === 'string') T[sel].text = curlyQuotes(T[sel].text);

  if (o.importCollectorInfo) {
    res.collector = {
      infoNumber: c.collector_number || '',
      infoRarity: String((c.rarity || '')[0] || '').toUpperCase(),
      infoSet: String(c.set || '').toUpperCase(),
      infoLanguage: String(c.lang || '').toUpperCase(),
    };
  }
  res.art = art || null;
  res.artist = c.artist || null;
  const code = o.lockSetSymbolCode ? o.setSymbolCode : c.set;
  const rarity = String(c.rarity || '').slice(0, 1);
  res.setSymbol = { code, rarity, path: setSymbolPath(code, rarity) };
  return res;
}

function importPokemonRules(card, c, lang, rules, typeLow) {
  const T = card.text;
  const set = (k, v) => {
    if (T[k]) T[k].text = v;
  };
  if (typeLow.includes('creature')) {
    T.rules.text = lang + rules;
    set('rulesnoncreature', '');
    set('middleStatTitle', 'power');
    set('rightStatTitle', 'toughness');
  } else if (typeLow.includes('planeswalker') || typeLow.includes('battle')) {
    T.rules.text = lang + rules;
    set('rulesnoncreature', '');
    // (Only "{" + the value: the closing brace is kept only when there is no value, as in the editor.)
    const value = typeLow.includes('planeswalker') ? c.loyalty : c.defense;
    set('pt', `{${value || '}'}`);
    set('middleStatTitle', '');
    set('rightStatTitle', typeLow.includes('planeswalker') ? 'loyalty' : 'defense');
  } else {
    set('rulesnoncreature', lang + rules);
    T.rules.text = '';
    set('middleStatTitle', '');
    set('rightStatTitle', '');
  }
}

function importPlaneswalker(card, c) {
  const T = card.text;
  if (T.loyalty) T.loyalty.text = c.loyalty || '';
  let lines = String(c.oracle_text || '')
    .split('\n')
    .map((l) => l.replace(/\[([+\-−]\d+)\]/g, (m, n) => `{${minusToHyphen(n)}}`));
  while (lines.length > 4) {
    const last = lines.pop();
    lines[lines.length - 1] = `${lines[lines.length - 1]}\n${last}`;
  }
  const inputs = planeswalkerInputs(card);
  const tall = card.version == 'planeswalkerTall' || card.version == 'planeswalkerCompleated';
  for (let i = 0; i < 4; i++) {
    const box = T[`ability${i}`];
    if (lines[i]) {
      const at = lines[i].indexOf(': ');
      const parts = at === -1 ? ['', lines[i]] : [lines[i].slice(0, at), lines[i].slice(at + 2)];
      if (!parts[1]) {
        parts[1] = parts[0];
        parts[0] = '';
      }
      if (box) box.text = italicizeFirstReminder(parts[1]);
      inputs.heights[i] = Math.round(hPx(card, tall ? 0.3572 : 0.2915) / lines.length);
      inputs.costs[i] = minusToHyphen(parts[0]);
    } else {
      if (box) box.text = '';
      inputs.heights[i] = 0;
    }
  }
  applyPlaneswalkerInputs(card, inputs);
}

function importSaga(card, c) {
  const T = card.text;
  if (T.rules2) T.rules2.text = [c.flavor_text, ...(c.keywords || [])].filter(Boolean).join('\n');
  const chapters = parseSagaChapters(c.oracle_text || '');
  for (let i = 0; i < chapters.length; i++) if (T[`ability${i}`]) T[`ability${i}`].text = italicizeFirstReminder(chapters[i].ability);
  // (A saga with no reminder paragraph gets "{i}null{/i}", as in the editor.)
  if (T.reminder) T.reminder.text = `{i}${sagaReminder(c.oracle_text || '')}{/i}`;
  const steps = chapters.map((a) => a.steps);
  while (steps.length < 4) steps.push(0);
  card.saga = { ...(card.saga || {}), abilities: steps, count: chapters.length };
  sizeSagaChapters(card);
}

function importClass(card, c) {
  const T = card.text;
  if (T.flavor) T.flavor.text = c.flavor_text || '';
  const levels = parseClassLevels(c.oracle_text || '');
  levels.forEach((lv, i) => {
    if (lv.cost && T[`level${i}a`]) T[`level${i}a`].text = minusToHyphen(lv.cost);
    if (i !== 0 && T[`level${i}b`]) T[`level${i}b`].text = `Level ${i + 1}`;
    if (T[`level${i}c`]) T[`level${i}c`].text = italicizeFirstReminder(lv.ability);
  });
  const costs = levels.map((l) => l.cost);
  while (costs.length < 4) costs.push('');
  card.class = { ...(card.class || {}), abilities: costs, count: levels.length };
}

function importStation(card, c, lang) {
  const T = card.text;
  for (const k of ['ability0', 'ability1', 'ability2']) if (T[k]) T[k].text = '';
  if (card.station && card.station.badgeValues) {
    card.station.badgeValues[1] = '';
    card.station.badgeValues[2] = '';
  }
  const data = parseStation(c.oracle_text);
  const name = (c.printed_name || c.name || '').replace(/^A-/, '{alchemy}');
  const fields = { title: curlyQuotes(name), type: c.type_line, mana: c.mana_cost || '', pt: c.power && c.toughness ? `${c.power}/${c.toughness}` : '' };
  for (const [k, v] of Object.entries(fields)) if (T[k]) T[k].text = lang + v;
  if (!data) return;
  let pre = '';
  let reminder = '';
  if (data.preStationText) {
    const m = data.preStationText.match(/(.*?)(Station \{i\}\([^)]+\)\{\/i\}|Station \([^)]+\))/s);
    if (m) {
      pre = m[1].trim();
      reminder = m[2].includes('{i}') ? m[2] : m[2].replace(/Station (\([^)]+\))/, 'Station {i}$1{/i}');
    } else pre = data.preStationText.trim();
  }
  const ab = data.stationAbilities;
  const n = ab.length;
  let plan = null;
  if (n === 1) plan = [pre, reminder, ab[0]?.text, [null, ab[0]?.number]];
  else if (n === 2) plan = [pre ? pre + (reminder ? `\n${reminder}` : '') : reminder, ab[0]?.text, ab[1]?.text, [ab[0]?.number, ab[1]?.number]];
  if (!plan) return;
  [plan[0], plan[1], plan[2]].forEach((text, i) => {
    if (text && T[`ability${i}`]) T[`ability${i}`].text = lang + text;
  });
  // The editor applies these a moment later, after the text.
  const st = card.station;
  if (!st) return;
  st.disableFirstAbility = n === 1;
  const settings = st.importSettings;
  if (n === 1 && !pre && settings && settings.singleAbility) {
    const s = (settings.versionOverrides || {})[card.version] || settings.singleAbility;
    if (st.squares && st.squares[1]) {
      st.squares[1].y = s.yOffset + 76;
      st.squares[1].height = s.height1;
    }
  }
  if (st.badgeValues) plan[3].forEach((badge, i) => badge && (st.badgeValues[i + 1] = badge));
}

// ---------------------------------------------------------------------------- whole import
/** A new, empty card, as the editor starts with. */
export function newCard() {
  return {
    width: 2010,
    height: 2814,
    marginX: 0,
    marginY: 0,
    frames: [],
    artSource: '/img/blank.png',
    artX: 0,
    artY: 0,
    artZoom: 1,
    artRotate: 0,
    setSymbolSource: '/img/blank.png',
    setSymbolX: 0,
    setSymbolY: 0,
    setSymbolZoom: 1,
    watermarkSource: '/img/blank.png',
    watermarkX: 0,
    watermarkY: 0,
    watermarkZoom: 1,
    watermarkLeft: 'none',
    watermarkRight: 'none',
    watermarkOpacity: 0.4,
    version: '',
    manaSymbols: [],
  };
}

/**
 * Imports a Scryfall card into a card object, with a frame style's frame version and
 * auto-frame, the way the editor does with auto-frame on. Returns details.
 *
 * @param {object|object[]} input  a Scryfall card object, or an already-built import list
 * @param {object} [o]
 * @param {string} [o.style]        auto-frame style id (default: the card's sfAutoFrame); 'false' = none
 * @param {object} [o.catalog]      the frame catalog (needed to load the style's frame version)
 * @param {object} [o.card]         the card to import into (default: a new card)
 * @param {boolean} [o.loadVersion=true]  apply the style pack's frame version first
 * @param {number} [o.index]        which import-list entry
 * @param {(src:string)=>Promise<{width,height}|null>} [o.measureImage]  image size, for fitting
 * @param {string} [o.art]          art to use instead of the Scryfall art crop
 * @param {boolean} [o.alwaysNyx=true]  auto-frame's "Nyx frame for all enchantments"
 * @param {boolean} [o.importCollectorInfo=false]
 * @param {boolean|object} [o.spellforgeFixes]  see applyFrameVersion
 * @param {object} [o.versionOptions]  more options for applyFrameVersion (sizes, savedText, ...)
 */
export async function cardFromScryfallDetailed(input, o = {}) {
  const list = Array.isArray(input) ? input : scryfallFaces(input);
  const index = o.index != null ? o.index : firstImportIndex(list);
  let card = clone(o.card) || newCard();
  if (!card.text) card.text = {};
  const style = o.style !== undefined ? String(o.style) : String(card.sfAutoFrame ?? 'false');
  const cfg = frameStyleConfig(style);
  const needsFit = new Set();
  const notes = [];
  let replacementMasks = null;
  if (cfg && o.catalog && o.loadVersion !== false) {
    const pack = o.catalog.packs && o.catalog.packs[cfg.pack];
    if (!pack) notes.push(`frame pack ${cfg.pack} is not in the catalog`);
    else {
      const r = applyFrameVersionDetailed(card, pack, { catalog: o.catalog, spellforgeFixes: o.spellforgeFixes, ...(o.versionOptions || {}) });
      card = r.card;
      replacementMasks = r.replacementMasks;
      r.needsFit.forEach((n) => needsFit.add(n));
      if (r.stopped) notes.push(r.stopped);
    }
  }
  if (cfg) card.sfAutoFrame = cfg.id;
  const t = applyScryfallText(card, list, index, o);
  card = t.card;
  if (t.stopped) notes.push(t.stopped);
  if (cfg && !t.stopped) card = autoFrameCard(card, cfg.id, { alwaysNyx: o.alwaysNyx, spellforge: o.spellforge });

  if (!t.stopped) {
    const measure = o.measureImage;
    const art = o.art || t.art;
    if (art) {
      const size = measure ? await measure(art) : null;
      if (!measure || size) card.artSource = art;
      if (size) {
        if (!o.preserveArtPosition) fitArt(card, size);
        needsFit.delete('art');
      } else needsFit.add('art');
    }
    if (t.artist) card.infoArtist = t.artist;
    if (t.setSymbol && !o.lockSetSymbolURL) {
      const size = measure ? await measure(t.setSymbol.path) : null;
      if (!measure || size) card.setSymbolSource = t.setSymbol.path;
      if (size) {
        fitSetSymbol(card, size);
        needsFit.delete('setSymbol');
      } else if (!measure) needsFit.add('setSymbol');
    }
    if (t.collector) Object.assign(card, t.collector);
  }
  return { card, entry: t.entry, needsFit: [...needsFit], replacementMasks, notes };
}

/** cardFromScryfallDetailed, returning only the card. */
export async function cardFromScryfall(input, o = {}) {
  return (await cardFromScryfallDetailed(input, o)).card;
}

/**
 * Imports a Spellforge card spec (docs/card-spec.md), as Spellforge's importSpec does: through
 * the Scryfall import, then the spec's art, artist and collector fields.
 */
export async function cardFromSpecDetailed(spec, o = {}) {
  const s = spec || {};
  const r = await cardFromScryfallDetailed([specToScryfall(s)], { ...o, art: s.art || o.art });
  const card = r.card;
  if (s.artist) card.infoArtist = s.artist;
  const put = (k, v) => {
    if (v != null && v !== '') card[k] = v;
  };
  put('infoNumber', s.collectorNumber);
  put('infoRarity', s.rarity ? String(s.rarity)[0].toUpperCase() : '');
  put('infoSet', s.setCode ? String(s.setCode).toUpperCase() : '');
  put('infoLanguage', s.language ? String(s.language).toUpperCase() : '');
  return r;
}

export async function cardFromSpec(spec, o = {}) {
  return (await cardFromSpecDetailed(spec, o)).card;
}

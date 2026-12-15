/**
 * Text preparation for the Spellforge text engine: from a text box's stored string to the
 * list of words and {codes} the typesetter walks through. Behaviour follows Card Conjurer's
 * text renderer so saved cards lay out the same; the implementation is Spellforge's own.
 */

const BOX_NAMES_WITHOUT_REMINDERS = ['Title', 'Type', 'Mana Cost', 'Power/Toughness'];
const FLAVOR_BAR = '{/indent}{lns}{bar}{lns}{fixtextalign}';

/** The name ~ and {cardname} stand for: the nickname when the card has that box, else the title. */
export function inlineCardName(card) {
  const text = card && card.text;
  if (!text || !text.title) return 'unnamed';
  let name = text.title.text || 'unnamed';
  if (text.nickname) name = text.nickname.text;
  return String(name == null ? '' : name).replace(/\{[^}]+\}/g, '');
}

/** Splits a box string at its flavour text: [rules, flavour]. */
function splitAtFlavor(raw) {
  // Card Conjurer takes the position of {flavor}; only when that position is 0 does it take
  // the position of '///' instead. Not found (-1) means no flavour part.
  let at = raw.indexOf('{flavor}');
  if (!at) at = raw.indexOf('///');
  if (at >= 0) return [raw.substring(0, at), raw.substring(at)];
  return [raw, ''];
}

/**
 * The box string after every whole-text rewrite (reminder options, caps, card name,
 * '///' and '//', flavour style for the card's version, ' - ' dashes).
 * opts: { hideReminderText, italicizeReminderText, copyright (string|null), fields }
 */
export function prepareRawText(box, card, opts = {}) {
  let raw = box.text == null ? '' : String(box.text);
  const name = box.name;
  const reminderBox = !!name && !BOX_NAMES_WITHOUT_REMINDERS.includes(name);
  if (opts.hideReminderText && reminderBox) {
    const [rules, flavor] = splitAtFlavor(raw);
    raw = rules.replace(/ ?{i}\([^\)]+\){\/i}/g, '') + flavor;
  } else if (opts.italicizeReminderText && reminderBox) {
    const [rules, flavor] = splitAtFlavor(raw);
    raw = rules.replace(/\(([^)]+)\)/g, '{i}($1){/i}') + flavor;
  }
  if (box.allCaps) raw = raw.toUpperCase();
  if ((name === 'wizards' || name === 'copyright') && opts.copyright != null && (opts.copyright !== '' || card.margins)) {
    raw = String(opts.copyright);
    if (raw === 'none') raw = '';
  }
  const lower = raw.toLowerCase();
  if (lower.includes('{cardname}') || lower.includes('~')) raw = raw.replace(/{cardname}|~/gi, inlineCardName(card));
  const fields = opts.fields || {};
  if ((fields['info-artist'] ?? '') === '') raw = raw.replace('\uFFEE{savex2}{elemidinfo-artist}', '');
  if (raw.includes('///')) raw = raw.replace(/\/\/\//g, '{flavor}');
  if (raw.includes('//')) raw = raw.replace(/\/\//g, '{lns}');
  if (card.version === 'pokemon') {
    raw = raw.replace(/{flavor}/g, '{oldflavor}{fontsize-20}{fontgillsansbolditalic}');
  } else if (card.version === 'dossier') {
    raw = raw.replace(/{flavor}(.*)/g, (whole) => FLAVOR_BAR + whole.replace(/{flavor}/g, '').toUpperCase());
  } else if (!card.showsFlavorBar) {
    raw = raw.replace(/{flavor}/g, '{oldflavor}');
  }
  if (box.font === 'saloongirl') raw = raw.replace(/\*/g, '{fontbelerenbsc}*{fontsaloongirl}');
  return raw.replace(/ - /g, ' — ');
}

const CJK = /[\u3000-\u9FFF\uF900-\uFAFF]/;

/** Breaks a string into words, single spaces and {codes}. */
export function splitWords(text) {
  const out = [];
  let cur = '';
  const flush = () => {
    if (cur) out.push(cur);
    cur = '';
  };
  for (const ch of text) {
    if (ch === '{') {
      flush();
      cur = '{';
    } else if (ch === '}') {
      cur += '}';
      flush();
    } else if (ch === ' ') {
      flush();
      out.push(' ');
    } else cur += ch;
  }
  flush();
  return out;
}

/** Words with Chinese/Japanese characters are broken into single characters so they can wrap anywhere. */
function splitCJK(words) {
  const out = [];
  for (const w of words) {
    if (w.includes('{') || w === ' ' || !CJK.test(w)) out.push(w);
    else for (let i = 0; i < w.length; i++) out.push(w[i]);
  }
  return out;
}

/**
 * Words and codes for one box, ending with the '' that closes the last line.
 * `startSize` is the box's starting text size in px and `px01h` is 1% of the card height
 * in px (both used by vertical text).
 */
export function tokenize(raw, box, startSize, px01h) {
  let t = raw.replace(/\n/g, '{line}').replace(/{-}/g, '—').replace(/{divider}/g, FLAVOR_BAR);
  const trimmed = raw.trim();
  if (trimmed.startsWith('{flavor}') || trimmed.startsWith('{oldflavor}')) {
    t = t.replace(/{flavor}/g, '{i}').replace(/{oldflavor}/g, '{i}');
  } else {
    t = t.replace(/{flavor}/g, FLAVOR_BAR + '{i}').replace(/{oldflavor}/g, '{/indent}{lns}{lns}{up30}{i}');
  }
  let words = splitCJK(splitWords(t));
  if (box.manaCost) words = words.filter((w) => w !== ' ');
  if (box.vertical) words = verticalWords(words, !!box.manaCost, startSize, px01h);
  words.push('');
  return words;
}

/** Vertical text: one character per line, spaces become a small step down. */
function verticalWords(words, manaCost, startSize, px01h) {
  const out = [];
  const lastIndex = words.length - 1;
  words.forEach((w, index) => {
    if (w.includes('{') && w.includes('}')) {
      out.push(w, '{lns}');
    } else if (w === ' ') {
      out.push(`{down${px01h}}`);
    } else {
      for (const ch of w.split('')) {
        if (ch === '’') out.push(`{right${startSize * 0.6}}`, '’', '{lns}', `{up${startSize * 0.75}}`);
        else if (manaCost && index === lastIndex) out.push(ch);
        else out.push(ch, '{lns}');
      }
    }
  });
  return out;
}

/**
 * What a code means. `code` is the token lower-cased with its first '{' and first '}'
 * removed. Tests run in Card Conjurer's order, which matters: many are substring tests
 * ('{left20}' moves left, '{left}' aligns left). `fontHold` is true right after a {roll}
 * (the next code-path word restores the font). Returns a kind; 'other' means "a symbol if
 * the table has it, else plain text".
 */
const CODE_TESTS = [
  ['line', (c) => c === 'line'],
  ['lns', (c) => c === 'lns' || c === 'linenospace'],
  ['bullet', (c) => c === 'bullet' || c === '•'],
  ['bar', (c) => c === 'bar'],
  ['italic', (c) => c === 'i'],
  ['/italic', (c) => c === '/i'],
  ['bold', (c) => c === 'bold'],
  ['/bold', (c) => c === '/bold'],
  ['alignleft', (c) => c === 'left'],
  ['aligncenter', (c) => c === 'center'],
  ['alignright', (c) => c === 'right'],
  ['justifyleft', (c) => c === 'justify-left'],
  ['justifycenter', (c) => c === 'justify-center'],
  ['justifyright', (c) => c === 'justify-right'],
  ['ruby', (c) => c.startsWith('ruby:')],
  ['conditionalcolor', (c) => c.includes('conditionalcolor')],
  ['fontcolor', (c) => c.includes('fontcolor')],
  ['fontsize', (c) => c.includes('fontsize')],
  ['font', (c, hold) => c.includes('font') || hold],
  ['outlinecolor', (c) => c.includes('outlinecolor')],
  ['outline', (c) => c.includes('outline')],
  ['linecap', (c) => c.includes('linecap')],
  ['linejoin', (c) => c.includes('linejoin')],
  ['upinline', (c) => c.includes('upinline')],
  ['up', (c) => c.substring(0, 2) === 'up' && c !== 'up'],
  ['down', (c) => c.includes('down')],
  ['moveleft', (c) => c.includes('left')],
  ['moveright', (c) => c.includes('right')],
  ['shadow', (c) => c.includes('shadow')],
  ['planechase', (c) => c === 'planechase'],
  ['indent', (c) => c === 'indent'],
  ['/indent', (c) => c === '/indent'],
  ['elemid', (c) => c.includes('elemid')],
  ['savex', (c) => c === 'savex'],
  ['loadx', (c) => c === 'loadx'],
  ['savex2', (c) => c === 'savex2'],
  ['loadx2', (c) => c === 'loadx2'],
  ['ptshift', (c) => c.includes('ptshift')],
  ['rollcolor', (c) => c.includes('rollcolor')],
  ['roll', (c) => c.includes('roll')],
  ['permashift', (c) => c.includes('permashift')],
  ['arcradius', (c) => c.includes('arcradius')],
  ['arcstart', (c) => c.includes('arcstart')],
  ['rotate', (c) => c.includes('rotate')],
  ['manacolordefault', (c) => c === 'manacolordefault'],
  ['manacolor', (c) => c.includes('manacolor')],
  ['fixtextalign', (c) => c.includes('fixtextalign')],
  ['kerning', (c) => c.includes('kerning')],
];

export function classifyCode(code, fontHold = false) {
  for (const [kind, test] of CODE_TESTS) if (test(code, fontHold)) return kind;
  return 'other';
}

/** The code text of a token: lower case, first '{' and first '}' removed. */
export function codeOf(token) {
  return token.toLowerCase().replace('{', '').replace('}', '');
}

/** True when a token goes through code handling (rather than being plain text). */
export function isCodeToken(token, manaCost, fontHold) {
  return (token.includes('{') && token.includes('}')) || !!manaCost || !!fontHold;
}

/**
 * Spellforge editor (EDITOR-B): the layout tabs a frame version's layout script brings with it.
 *
 *   Planeswalker  ability heights, loyalty costs, loyalty placement, inverted text box colours
 *   Saga          chapter heights and chapter counts
 *   Class         level heights
 *   Dungeon       room plan and wall colour
 *   Station       badges, P/T plate, coloured squares (colour modes, opacity), reset
 *   QR Code       the decklist address
 *   Mystical Archive (JP, and its horizontal frames), Kamigawa basics   frame stretching
 *
 * A tab's section (#creator-menu-<key>) is added to #creator-menu-sections the first time an
 * open card needs it, as the old page did, and stays there (Spellforge's side rail lists it).
 * While the open card's version doesn't use it, the controls are disabled and say so.
 * Every value is written into the card fields the engine's layouts read (engine/layouts/*.js,
 * engine/catalog/layout-data.js).
 */
import { applyPlaneswalkerInputs, planeswalkerInputs, applySagaInputs, classInputs, applyClassInputs, hPx } from '../engine/catalog/layout-data.js';
import { onloadName, geometry } from '../engine/layouts/common.js';
import { dungeonState, planRooms, roomBoxes, DEFAULT_PLAN } from '../engine/layouts/dungeon.js';
import { stationDefaults, manaColors, fillStationDefaults } from '../engine/layouts/station.js';
import { PLACEHOLDER_URL } from '../engine/layouts/qrcode.js';
import { edit, el, checkbox, select, syncValue, syncChecked, liveInput, num } from './popups.js';

// ------------------------------------------------------------------------------- which tabs

/** Layout script name (card.onload) -> tab key and title. */
export const LAYOUT_TABS = Object.freeze({
  Planeswalker: { key: 'planeswalker', title: 'Planeswalker' },
  Saga: { key: 'saga', title: 'Saga' },
  Class: { key: 'class', title: 'Class' },
  Dungeon: { key: 'dungeon', title: 'Dungeon' },
  Station: { key: 'station', title: 'Station' },
  QRCode: { key: 'qrCode', title: 'QR Code' },
  MysticalArchiveJP: { key: 'mysticalArchive', title: 'Mystical Archive' },
  MysticalArchiveJPHorizontal: { key: 'mysticalArchiveHorizontal', title: 'Mystical Archive (H)' },
  NeoBasics: { key: 'neoBasics', title: 'Kamigawa Basics' },
});

/** The layout tab the card's version uses, or null. */
export function layoutKeyFor(card) {
  const t = LAYOUT_TABS[onloadName(card)];
  return t ? t.key : null;
}

const W = (card) => Number(card.width) || 2010;
const H = (card) => Number(card.height) || 2814;

// ---------------------------------------------------------------------- planeswalker, saga

/** The planeswalker data a version without any starts with (Compleated walkers count from the top). */
export function planeswalkerDefaults(version) {
  const compleated = String(version || '').includes('Compleated');
  return { abilities: compleated ? ['+1', '0', '-7', ''] : ['', '+1', '0', '-7'], abilityAdjust: [0, 0, 0, 0], count: 3, x: 0.1167, width: 0.8094 };
}

export function ensurePlaneswalker(card) {
  if (!card.planeswalker || typeof card.planeswalker !== 'object') card.planeswalker = planeswalkerDefaults(card.version);
  const pw = card.planeswalker;
  if (!Array.isArray(pw.abilities)) pw.abilities = ['', '', '', ''];
  if (!Array.isArray(pw.abilityAdjust)) pw.abilityAdjust = [0, 0, 0, 0];
  return pw;
}

export function sagaDefaults(version) {
  const old = version === 'oldSaga';
  return { abilities: [1, 1, 1, 0], count: 3, x: old ? 0.1114 : 0.1, width: old ? 0.3727 : 0.3947 };
}

export function ensureSaga(card) {
  if (!card.saga || typeof card.saga !== 'object') card.saga = sagaDefaults(card.version);
  if (!Array.isArray(card.saga.abilities)) card.saga.abilities = [1, 1, 1, 0];
  return card.saga;
}

/** Saga chapter counts as the inputs show them (min 0, max 6, whole numbers). */
export function sagaInputs(card) {
  const saga = card.saga || sagaDefaults(card.version);
  return [0, 1, 2, 3].map((i) => {
    const box = card.text && card.text[`ability${i}`];
    return { height: box ? hPx(card, box.height) : 0, chapters: saga.abilities[i] ?? '' };
  });
}

// ----------------------------------------------------------------------------- frame stretch

/**
 * Stretch controls: which frames they act on (by picture path), and how an input value turns
 * into a stretch change ([dx, dy] as fractions) on which stretch entries, plus the text box
 * the bar holds.
 */
export const STRETCH = Object.freeze({
  mysticalArchive: {
    match: 'Archive/jp',
    inputs: [
      { id: 'ma-change1', label: "Adjust the title bar's height:", min: 100, max: 1000, base: 270, step: 5, axis: 1, scale: 2100, entries: [0], box: ['title', 'height', 270 / 2100] },
      { id: 'ma-change2', label: "Adjust the type bar's width:", min: 150, max: 1000, base: 430, step: 5, axis: 0, scale: 1260, entries: [1, 2], box: ['type', 'width', 430 / 1500] },
    ],
  },
  mysticalArchiveHorizontal: {
    match: 'Archive/jp/horizontal',
    boxesFirst: true, // Card Conjurer sizes the text boxes before it looks for frames to stretch
    inputs: [
      { id: 'mah-change1', label: "Adjust the title bar's width:", min: 100, max: 1000, base: 270, step: 5, axis: 0, scale: 1500, entries: [0], box: ['title', 'width', 270 / 1500] },
      { id: 'mah-change2', label: "Adjust the type bar's width:", min: 150, max: 1000, base: 430, step: 5, axis: 0, scale: 1260, entries: [1, 2], box: ['type', 'width', 430 / 1500] },
    ],
  },
  neoBasics: {
    match: 'neo/basics/',
    inputs: [{ id: 'nb-change', label: "Adjust the title bar's height:", min: 330, max: 1000, base: 330, step: 10, axis: 1, scale: 2100, entries: [0, 1, 2, 3], box: ['title', 'height', 500 / 2100] }],
  },
});

const stretchFrames = (card, kind) => (card.frames || []).filter((f) => f && typeof f.src === 'string' && f.src.includes(STRETCH[kind].match) && Array.isArray(f.stretch));

/** The change pair an input value means. */
export function stretchChange(def, value) {
  const d = (Number(value) - def.base) / def.scale;
  return def.axis === 0 ? [d, 0] : [0, d];
}

/** Input values read back from the card's stretched frames (the base values when it has none). */
export function stretchValues(card, kind) {
  const frame = stretchFrames(card, kind)[0];
  return STRETCH[kind].inputs.map((def) => {
    const s = frame && frame.stretch[def.entries[0]];
    const c = s && Array.isArray(s.change) ? Number(s.change[def.axis]) : NaN;
    return Number.isFinite(c) ? Math.round(c * def.scale + def.base) : def.base;
  });
}

/**
 * Stretches the card's frames for one input. Returns false when nothing changed: the card has
 * no frame to stretch (the Mystical Archive horizontal bars still size their text box then, as
 * in Card Conjurer, which sizes the boxes before it looks for frames).
 */
export function applyStretch(card, kind, index, value) {
  const def = STRETCH[kind].inputs[index];
  const n = Number(value);
  if (!def || !Number.isFinite(n)) return false;
  const frames = stretchFrames(card, kind);
  const change = stretchChange(def, n);
  const [key, field, base] = def.box;
  const sizeBox = () => {
    if (card.text && card.text[key]) card.text[key][field] = change[def.axis] + base;
  };
  if (!frames.length) {
    if (!STRETCH[kind].boxesFirst || !(card.text && card.text[key])) return false;
    sizeBox();
    return true;
  }
  for (const f of frames) for (const e of def.entries) if (f.stretch[e]) f.stretch[e].change = change.slice();
  sizeBox();
  return true;
}

// ------------------------------------------------------------------------------------ station

const COLOR_MODES = [
  ['auto', 'Auto (Based on Mana Cost)'],
  ['white', 'White'],
  ['blue', 'Blue'],
  ['black', 'Black'],
  ['red', 'Red'],
  ['green', 'Green'],
  ['multi', 'Multicolored'],
  ['colorless', 'Colorless'],
];
const SQUARE_MODES = [...COLOR_MODES, ['artifact', 'Artifact'], ['land', 'Land'], ['custom', 'Custom']];
const PRESET_KEY = { white: 'w', blue: 'u', black: 'b', red: 'r', green: 'g', multi: 'm', colorless: 'default', artifact: 'a', land: 'l' };

/** card.station, created with the engine's defaults when missing, every missing part filled in. */
export function ensureStation(card) {
  if (!card.station || typeof card.station !== 'object') card.station = stationDefaults();
  fillStationDefaults(card.station);
  const st = card.station;
  if (!st.colorModes[1]) st.colorModes[1] = 'auto';
  if (!st.colorModes[2]) st.colorModes[2] = 'auto';
  return st;
}

const manaText = (card) => {
  const t = card.text && card.text.mana && card.text.mana.text;
  return t == null ? '' : String(t);
};

/** Square colours from the mana cost (auto mode). Returns true when something changed. */
export function stationAutoColors(card) {
  const st = card.station;
  if (!st || !st.colorSettings || !st.squares || !card.text || !card.text.mana) return false;
  const m1 = st.colorModes && st.colorModes[1];
  const m2 = st.colorModes && st.colorModes[2];
  if (m1 !== 'auto' && m2 !== 'auto') return false;
  const c = manaColors(manaText(card));
  const set = st.colorSettings[c.length === 1 ? c[0] : c.length > 1 ? 'm' : 'default'];
  if (!set) return false;
  let changed = false;
  const sq = st.squares;
  if (m1 === 'auto' && sq[1].color !== set.square1) {
    sq[1].color = set.square1;
    changed = true;
  }
  if (m2 === 'auto') {
    const op = st.disableFirstAbility ? sq[1].opacity : Math.min(1, sq[1].opacity + (set.square2OpacityOffset || 0.2));
    if (sq[2].color !== set.square1 || Math.abs(sq[2].opacity - op) > 0.01) {
      sq[2].color = set.square1;
      sq[2].opacity = op;
      changed = true;
    }
  }
  return changed;
}

/** Square colour mode for both squares: presets reset the opacities and take the preset colour. */
export function setSquareMode(card, mode) {
  const st = ensureStation(card);
  st.colorModes[1] = mode;
  st.colorModes[2] = mode;
  if (mode === 'custom') return card;
  const sq = st.squares;
  sq[1].opacity = 0.2;
  sq[2].opacity = 0.4;
  if (mode === 'auto') {
    stationAutoColors(card);
    return card;
  }
  const set = st.colorSettings[PRESET_KEY[mode]] || st.colorSettings.default;
  sq[1].color = set.square1;
  sq[2].color = set.square1;
  sq[2].opacity = st.disableFirstAbility ? 0.2 : Math.min(1, 0.2 + (set.square2OpacityOffset || 0.2));
  return card;
}

/** The station tab's field values for a card. */
export function stationInputs(card) {
  const st = card.station ? card.station : stationDefaults();
  const sq = st.squares || stationDefaults().squares;
  const off = st.borderlessXOffset || 0;
  const pt = st.ptSettings || {};
  const modes = st.colorModes || {};
  return {
    badgeMode: st.badgeColorMode || 'auto',
    badge1: (st.badgeValues && st.badgeValues[1]) || '',
    badge2: (st.badgeValues && st.badgeValues[2]) || '',
    ptMode: st.ptColorMode || 'auto',
    ptX: pt.x || 0,
    ptY: pt.y || 0,
    width: sq[1].width,
    x: sq[1].x - off,
    y: sq[1].y - 76,
    height1: sq[1].height,
    height2: sq[2].height,
    disable: !!st.disableFirstAbility,
    squareMode: modes[1] || 'auto',
    color: /^#[0-9a-f]{6}$/i.test(String(sq[1].color || '')) ? sq[1].color : '#e6ecf2',
    opacity1: sq[1].opacity || 0.7,
    opacity2: sq[2].opacity || 0.7,
  };
}

const int = (v) => parseInt(v, 10) || 0;

/** Writes one station field (as the tab names them) into card.station. */
export function applyStationField(card, field, value) {
  const st = ensureStation(card);
  const sq = st.squares;
  const off = st.borderlessXOffset || 0;
  switch (field) {
    case 'badgeMode':
      st.badgeColorMode = String(value);
      break;
    case 'ptMode':
      st.ptColorMode = String(value);
      break;
    case 'badge1':
    case 'badge2':
      st.badgeValues[field === 'badge1' ? 1 : 2] = String(value);
      break;
    case 'ptX':
      st.ptSettings.x = int(value);
      break;
    case 'ptY':
      st.ptSettings.y = int(value);
      break;
    case 'width':
      sq[1].width = sq[2].width = int(value);
      break;
    case 'x':
      sq[1].x = sq[2].x = int(value) + off;
      break;
    case 'y':
      sq[1].y = int(value) + 76;
      break;
    case 'height1':
      sq[1].height = int(value);
      break;
    case 'height2':
      sq[2].height = int(value);
      break;
    case 'disable':
      st.disableFirstAbility = !!value;
      break;
    case 'squareMode':
      setSquareMode(card, String(value));
      return card;
    case 'color':
      if (st.colorModes[1] === 'custom') sq[1].color = sq[2].color = String(value);
      break;
    case 'opacity1':
    case 'opacity2': {
      const n = Number(value);
      if (Number.isFinite(n)) sq[field === 'opacity1' ? 1 : 2].opacity = Math.min(1, Math.max(0, n));
      break;
    }
    default:
      return card;
  }
  stationAutoColors(card);
  return card;
}

/** Reset Station Settings to Defaults: keeps the badge values and "disable first square". */
export function resetStation(card) {
  const old = card.station || {};
  const badges = Array.isArray(old.badgeValues) ? old.badgeValues.slice() : ['', '', ''];
  const disable = old.disableFirstAbility;
  card.station = stationDefaults();
  ensureStation(card);
  card.station.badgeValues = badges;
  if (disable !== undefined) card.station.disableFirstAbility = disable;
  stationAutoColors(card);
  return card;
}

// ------------------------------------------------------------------------------------ dungeon

export const DUNGEON_PLAN = DEFAULT_PLAN;
export const DUNGEON_COLORS = Object.freeze([
  ['W', 'White'],
  ['U', 'Blue'],
  ['B', 'Black'],
  ['R', 'Red'],
  ['G', 'Green'],
  ['C', 'Colorless'],
]);

/** Rooms of a plan, or null while the text isn't a usable plan (half-typed lines). */
export function dungeonRooms(plan) {
  return planRooms(String(plan || ''));
}

/**
 * Dungeon plan and wall colour: the title and one text box per room (words typed in a box of
 * the same key are kept); the plan and colour are kept in card.dungeon.sfPlan / sfColor.
 * Returns false when the plan can't be used yet.
 */
export function applyDungeonPlan(card, plan, color) {
  const rooms = dungeonRooms(plan);
  if (!rooms) return false;
  const saved = card.text || {};
  const base = dungeonState(Object.assign({}, card, { text: {} }), 'load').text || {};
  const text = Object.assign({ title: base.title }, roomBoxes(rooms, geometry(card)));
  for (const k of Object.keys(text)) if (saved[k] && typeof saved[k] === 'object' && saved[k].text !== undefined) text[k].text = saved[k].text;
  card.text = text;
  card.dungeon = Object.assign({ abilities: [1, 1, 1, 0], count: 3, x: 0.1, width: 0.3947 }, card.dungeon || {}, { sfPlan: String(plan), sfColor: String(color || 'B') });
  return true;
}

// ---------------------------------------------------------------------------------------- QR

export function qrDefaults() {
  return { x: 0.36, y: 0.73, size: 0.2, fgColor: '#fff', fgAlpha: 1, bgColor: '#000', bgAlpha: 0, padding: 0, url: PLACEHOLDER_URL };
}

/** The decklist address goes into the card (it is saved with it and drawn from it). */
export function applyQrUrl(card, url) {
  if (!card.qrCode || typeof card.qrCode !== 'object') card.qrCode = qrDefaults();
  card.qrCode.url = String(url || '').trim() || PLACEHOLDER_URL;
  return card;
}

export const qrInputValue = (card) => {
  const u = card.qrCode && card.qrCode.url;
  return typeof u === 'string' && u !== PLACEHOLDER_URL ? u : '';
};

// ------------------------------------------------------------------------------------- DOM

const st = { store: null, root: null, sections: {}, key: null, dungeonTimer: 0 };
const ORDINAL = ['First', 'Second', 'Third', 'Fourth'];

const h5 = (text, extra = '') => el('h5', { class: `padding margin-bottom input-description ${extra}`.trim(), text });
const sub = (text) => el('h5', { class: 'padding margin-bottom input-description', style: { fontStyle: 'normal' }, text });
const panel = (...c) => el('div', { class: 'readable-background padding' }, ...c);
const numberInput = (id, attrs = {}) => el('input', { id, type: 'number', class: 'input', ...attrs });

/** One store.update for a layout edit (never a hand edit of the layers). */
function layoutEdit(fn, { history = true, frames = false } = {}) {
  edit(st.store, fn, { text: true, frames }, { history, source: 'layout' });
}

function buildPlaneswalker(s) {
  const rows = [];
  s.inputs = [];
  for (let i = 0; i < 4; i++) {
    const r = {
      height: numberInput(`planeswalker-height-${i}`, { min: '0', title: `${ORDINAL[i]} ability height` }),
      cost: el('input', { id: `planeswalker-cost-${i}`, type: 'text', class: 'input', title: `${ORDINAL[i]} ability loyalty cost` }),
      shift: numberInput(`planeswalker-shift-${i}`, { title: `${ORDINAL[i]} ability loyalty placement` }),
    };
    s.inputs.push(r);
    rows.push(h5(`${ORDINAL[i]} Ability:`), el('div', { class: 'padding input-grid margin-bottom' }, r.height, r.cost, r.shift));
  }
  const apply = (_v, { history }) => {
    const heights = s.inputs.map((r) => r.height.value);
    const costs = s.inputs.map((r) => r.cost.value);
    const shifts = s.inputs.map((r) => num(r.shift.value) ?? 0);
    if (heights.some((h) => num(h) === null)) return;
    layoutEdit((card) => {
      ensurePlaneswalker(card);
      applyPlaneswalkerInputs(card, { heights, costs, shifts });
    }, { history });
  };
  for (const r of s.inputs) for (const k of ['height', 'cost', 'shift']) liveInput(r[k], apply);
  s.invert = el('input', { id: 'planeswalker-invert', class: 'input margin-bottom', type: 'checkbox', title: 'Invert textbox colors', dataset: { onchange: 'invertPlaneswalkerColors()' } });
  s.invert.addEventListener('change', () => layoutEdit((card) => {
    ensurePlaneswalker(card).invert = s.invert.checked;
  }));
  s.sync = (card) => {
    const v = planeswalkerInputs(card);
    s.inputs.forEach((r, i) => {
      syncValue(r.height, v.heights[i]);
      syncValue(r.cost, v.costs[i]);
      syncValue(r.shift, v.shifts[i]);
    });
    syncChecked(s.invert, !!(card.planeswalker && card.planeswalker.invert));
  };
  return [panel(h5('Adjust the height (first input), loyalty cost (second input), and loyalty placement (third input) of each Planeswalker ability'), ...rows, h5('Invert textbox colors:'), s.invert)];
}

function buildSaga(s) {
  const rows = [];
  s.inputs = [];
  for (let i = 0; i < 4; i++) {
    const r = {
      height: numberInput(`saga-height-${i}`, { min: '0', title: `${ORDINAL[i]} chapter height` }),
      chapters: numberInput(`saga-chapters-${i}`, { min: '0', max: '6', step: '1', title: `${ORDINAL[i]} ability chapter count` }),
    };
    s.inputs.push(r);
    rows.push(h5(`${ORDINAL[i]} Ability:`), el('div', { class: 'padding input-grid margin-bottom' }, r.height, r.chapters));
  }
  const apply = (_v, { history }) => {
    const heights = s.inputs.map((r) => r.height.value);
    if (heights.some((h) => num(h) === null)) return;
    const chapters = s.inputs.map((r) => {
      const n = num(r.chapters.value);
      return n === null ? r.chapters.value : Math.min(6, Math.max(0, Math.round(n)));
    });
    layoutEdit((card) => {
      ensureSaga(card);
      applySagaInputs(card, { heights, chapters });
    }, { history });
  };
  for (const r of s.inputs) for (const k of ['height', 'chapters']) liveInput(r[k], apply);
  s.sync = (card) => {
    sagaInputs(card).forEach((v, i) => {
      syncValue(s.inputs[i].height, v.height);
      syncValue(s.inputs[i].chapters, v.chapters);
    });
  };
  return [panel(h5('Adjust the height (first input) and chapter count (second input) of each Saga ability'), ...rows)];
}

function buildClass(s) {
  const rows = [];
  s.inputs = [];
  for (let i = 0; i < 4; i++) {
    const input = numberInput(`class-height-${i}`, { min: '0', title: `${ORDINAL[i]} level height` });
    s.inputs.push(input);
    rows.push(h5(`${ORDINAL[i]} Level:`), el('div', { class: 'padding input-grid margin-bottom' }, input));
  }
  const apply = (_v, { history }) => {
    const heights = s.inputs.map((i) => i.value);
    if (heights.some((h) => num(h) === null)) return;
    layoutEdit((card) => applyClassInputs(card, heights), { history });
  };
  for (const i of s.inputs) liveInput(i, apply);
  s.sync = (card) => classInputs(card).forEach((v, i) => syncValue(s.inputs[i], v));
  return [panel(h5('Adjust the height of each Class level'), ...rows)];
}

function buildDungeon(s) {
  s.plan = el('textarea', { id: 'dungeon-input', class: 'input margin-bottom', rows: '10', spellcheck: 'false', title: 'Dungeon room plan', dataset: { oninput: 'dungeonEditedBuffer()' } });
  s.plan.value = DUNGEON_PLAN;
  s.color = select({ id: 'dungeon-color', title: 'Dungeon wall color', dataset: { onchange: 'dungeonEditedBuffer()' } }, DUNGEON_COLORS);
  s.color.value = 'B';
  let burst = false;
  const apply = () => {
    clearTimeout(st.dungeonTimer);
    st.dungeonTimer = setTimeout(() => {
      const plan = s.plan.value;
      const color = s.color.value;
      if (!dungeonRooms(plan)) return;
      layoutEdit((card) => applyDungeonPlan(card, plan, color), { history: !burst });
      burst = true;
    }, 500);
  };
  s.plan.addEventListener('input', apply);
  s.plan.addEventListener('blur', () => (burst = false));
  s.color.addEventListener('change', () => {
    burst = false;
    apply();
  });
  s.sync = (card) => {
    const d = card.dungeon || {};
    syncValue(s.plan, typeof d.sfPlan === 'string' ? d.sfPlan : DUNGEON_PLAN);
    syncValue(s.color, typeof d.sfColor === 'string' ? d.sfColor : 'B');
  };
  const help = el('h5', { class: 'padding margin-bottom input-description' },
    'Use the following textbox to specify your room locations and sizes.', el('br'), el('br'),
    'Each room must be separated by a new line, and may only include numeric characters.', el('br'), el('br'),
    'Each number must be separated by a comma, and ordered as follows:', el('br'), 'X,Y,Width,Height,Door-1,Door-2,...', el('br'), '(doors are optional).');
  return [
    el('div', { class: 'readable-background padding margin-bottom' }, help, s.plan),
    panel(h5('Select the dungeon wall color:'), s.color),
  ];
}

function buildStation(s) {
  const f = (s.fields = {});
  const onEdit = (field) => (value, { history }) => layoutEdit((card) => applyStationField(card, field, value), { history });
  f.badgeMode = select({ id: 'station-badge-color-mode', dataset: { onchange: 'updateBadgeColorMode()' } }, COLOR_MODES);
  f.badge1 = el('input', { id: 'station-badge-value-1', type: 'text', class: 'input', placeholder: 'Badge Text' });
  f.badge2 = el('input', { id: 'station-badge-value-2', type: 'text', class: 'input', placeholder: 'Badge Text' });
  f.ptMode = select({ id: 'station-pt-color-mode', dataset: { onchange: 'updatePTColorMode()' } }, COLOR_MODES);
  f.ptX = numberInput('station-pt-x-offset', { placeholder: 'PT X Offset' });
  f.ptY = numberInput('station-pt-y-offset', { placeholder: 'PT Y Offset' });
  f.width = numberInput('station-square-width', { min: '0', placeholder: 'Square Width' });
  f.x = numberInput('station-square-x', { placeholder: 'Square X Offset' });
  f.y = numberInput('station-square-y', { placeholder: 'Square Y Offset' });
  f.height1 = numberInput('station-square-height-1', { min: '0', placeholder: 'First Square Height' });
  f.height2 = numberInput('station-square-height-2', { min: '0', placeholder: 'Second Square Height' });
  const disable = checkbox('Disable First Square Color (First square becomes transparent. Second square gets first squares base opacity for each color on auto. Set to a color mode to get independent opacity)', 'station-disable-first-ability');
  f.disable = disable.input;
  f.squareMode = select({ id: 'station-square-color-mode', dataset: { onchange: 'toggleSquareColorPicker()' } }, SQUARE_MODES);
  f.color = el('input', { id: 'station-square-color', type: 'color', class: 'input', value: '#e6ecf2' });
  f.opacity1 = el('input', { id: 'station-square-opacity-1', type: 'range', class: 'input', min: '0', max: '1', step: '0.05', value: '0.7' });
  f.opacity2 = el('input', { id: 'station-square-opacity-2', type: 'range', class: 'input', min: '0', max: '1', step: '0.05', value: '0.7' });
  for (const k of ['badge1', 'badge2', 'ptX', 'ptY', 'width', 'x', 'y', 'height1', 'height2', 'opacity1', 'opacity2']) {
    liveInput(f[k], (value, o) => {
      if (f[k].type === 'number' && num(value) === null) return;
      onEdit(k)(value, o);
    });
  }
  for (const k of ['badgeMode', 'ptMode', 'squareMode', 'color', 'disable']) {
    f[k].addEventListener('change', () => onEdit(k)(k === 'disable' ? f.disable.checked : f[k].value, { history: true }));
  }
  const pickerWrap = el('div', { id: 'station-square-color-picker', class: 'hidden' }, sub('Square Color:'), f.color);
  const op1Label = el('h5', { id: 'station-square-opacity-1-label', class: 'padding margin-bottom input-description', style: { fontStyle: 'normal' }, text: 'Square Opacity:' });
  const op2Wrap = el('div', { id: 'station-square-opacity-2-container' }, sub('Second Square Opacity:'), f.opacity2);
  const reset = el('button', { id: 'station-reset-button', type: 'button', class: 'input sf-station-reset', text: 'Reset Station Settings to Defaults', dataset: { onclick: 'resetStationSettings()' } });
  reset.addEventListener('click', () => layoutEdit((card) => resetStation(card)));
  const cell = (label, input) => el('div', {}, sub(label), input);
  const rule = () => el('div', { class: 'sf-station-rule' });
  s.sync = (card) => {
    const v = stationInputs(card);
    for (const k of ['badgeMode', 'badge1', 'badge2', 'ptMode', 'ptX', 'ptY', 'width', 'x', 'y', 'height1', 'height2', 'squareMode', 'color', 'opacity1', 'opacity2']) syncValue(f[k], v[k]);
    syncChecked(f.disable, v.disable);
    pickerWrap.classList.toggle('hidden', v.squareMode !== 'custom');
    op2Wrap.classList.toggle('hidden', v.squareMode === 'auto');
    op1Label.textContent = v.squareMode === 'auto' ? 'Square Opacity:' : 'First Square Opacity:';
  };
  return [
    panel(
      h5('Station Card Controls - Adjust text box heights and colored square backgrounds for each ability'),
      h5('Station Badge Settings:'),
      el('div', { class: 'padding input-grid margin-bottom' }, cell('Badge Color Mode:', f.badgeMode), cell('First Ability Badge Value:', f.badge1), cell('Second Ability Badge Value:', f.badge2)),
      rule(),
      h5('Station PT Box Settings:'),
      el('div', { class: 'padding input-grid margin-bottom' }, cell('PT Color Mode:', f.ptMode), cell('PT X Offset:', f.ptX), cell('PT Y Offset:', f.ptY)),
      rule(),
      h5('Station Square Settings:'),
      el('div', { class: 'padding input-grid margin-bottom' }, cell('Square Width (Both Squares):', f.width), cell('Square X Offset (Both Squares):', f.x), cell('Square Y Offset (Starting point of first square):', f.y)),
      el('div', { class: 'padding input-grid margin-bottom' }, cell('First Square Height:', f.height1), cell('Second Square Height (Set to bottom of text box automatically from bottom of first square):', f.height2)),
      el('div', { class: 'padding input-grid' }, disable.label),
      el('div', { class: 'padding input-grid margin-bottom' }, cell('Square Color Mode:', f.squareMode), pickerWrap),
      el('div', { class: 'padding input-grid margin-bottom' }, el('div', {}, op1Label, f.opacity1), op2Wrap),
      el('div', { class: 'padding margin-bottom sf-station-reset-row' }, reset),
    ),
  ];
}

function buildQr(s) {
  s.url = el('input', { id: 'qr-code-url', class: 'input', type: 'url', title: 'Decklist URL', placeholder: 'https://', dataset: { oninput: 'updateQRCode(this.value)' } });
  liveInput(s.url, (value, { history }) => layoutEdit((card) => applyQrUrl(card, value), { history }));
  s.sync = (card) => syncValue(s.url, qrInputValue(card));
  return [panel(h5('Enter the URL of your decklist:'), s.url)];
}

function buildStretch(s, kind) {
  const defs = STRETCH[kind].inputs;
  s.inputs = defs.map((def) => numberInput(def.id, { min: String(def.min), max: String(def.max), step: String(def.step), value: String(def.base), title: def.label.replace(/:$/, '') }));
  s.inputs.forEach((input, i) => {
    liveInput(input, (value, { history }) => {
      if (num(value) === null) return;
      if (!stretchFrames(st.store.card, kind).length) return;
      layoutEdit((card) => applyStretch(card, kind, i, value), { history, frames: true });
    });
  });
  s.sync = (card) => stretchValues(card, kind).forEach((v, i) => syncValue(s.inputs[i], v));
  return defs.map((def, i) => panel(h5(def.label), s.inputs[i]));
}

const BUILDERS = {
  planeswalker: buildPlaneswalker,
  saga: buildSaga,
  class: buildClass,
  dungeon: buildDungeon,
  station: buildStation,
  qrCode: buildQr,
  mysticalArchive: (s) => buildStretch(s, 'mysticalArchive'),
  mysticalArchiveHorizontal: (s) => buildStretch(s, 'mysticalArchiveHorizontal'),
  neoBasics: (s) => buildStretch(s, 'neoBasics'),
};

function titleOf(key) {
  return (Object.values(LAYOUT_TABS).find((t) => t.key === key) || {}).title || key;
}

/** Builds #creator-menu-<key> once (and its tab heading when the page has a tab strip). */
function ensureSection(key) {
  if (st.sections[key]) return st.sections[key];
  const s = { key };
  const body = el('fieldset', { class: 'sf-layout-body' }, ...BUILDERS[key](s));
  s.note = el('h5', { class: 'readable-background padding margin-bottom input-description sf-layout-note', hidden: true, text: `The open card's frame version doesn't use these ${titleOf(key)} options. Load a ${titleOf(key)} frame version to use them.` });
  s.body = body;
  s.node = el('div', { id: `creator-menu-${key}`, class: 'hidden' }, s.note, body);
  st.sections[key] = s;
  const tabs = typeof document !== 'undefined' && document.getElementById('creator-menu-tabs');
  if (tabs && !tabs.querySelector(`[data-tab="${key}"]`)) {
    const h3 = el('h3', { class: 'selectable readable-background', text: titleOf(key), dataset: { tab: key, onclick: `toggleCreatorTabs(event, \`${key}\`)` } });
    h3.addEventListener('click', (e) => {
      if (typeof window !== 'undefined' && typeof window.toggleCreatorTabs === 'function') window.toggleCreatorTabs(e, key);
    });
    tabs.append(h3);
  }
  st.root.append(s.node);
  return s;
}

/** Station squares follow the mana cost in auto mode (no undo step of its own). */
function followMana(card) {
  if (!card.station || !card.station.colorModes) return;
  const probe = JSON.parse(JSON.stringify({ station: card.station, text: { mana: card.text && card.text.mana } }));
  if (!stationAutoColors(probe)) return;
  edit(st.store, (c) => stationAutoColors(c), {}, { history: false, source: 'layout' });
}

function onChange(info) {
  const store = st.store;
  const card = store.card || {};
  const key = layoutKeyFor(card);
  if (key && BUILDERS[key]) ensureSection(key);
  st.key = key;
  for (const s of Object.values(st.sections)) {
    const active = s.key === key;
    s.note.hidden = active;
    s.body.disabled = !active;
    if (active) s.sync(card);
  }
  if (key === 'station' && info && info.source !== 'layout' && info.source !== 'view' && info.source !== 'redraw') followMana(card);
}

/**
 * Mounts the layout tabs. `container` is #creator-menu-sections (the sections' parent); the
 * tabs' sections are appended there when a card first needs them.
 */
export function mount(container, store) {
  st.store = store;
  st.root = (typeof document !== 'undefined' && document.getElementById('creator-menu-sections')) || container;
  store.on('change', onChange);
  onChange({ source: 'mount' });
}

/**
 * Spellforge editor (EDITOR-B): the Collector tab (#creator-menu-bottomInfo).
 *
 * Collector number, rarity, note, set, language, artist and year; import / new style / show
 * options; the serial-number plate; star / dot toggle; saved default collector info.
 */
import { collectorInfoBoxes } from '../engine/catalog/index.js';
import {
  PARTS,
  edit,
  redrawOnly,
  getSetting,
  setSetting,
  el,
  block,
  button,
  checkbox,
  syncValue,
  syncChecked,
  liveInput,
} from './popups.js';

// ------------------------------------------------------------------------------- pure helpers

/** Collector-info texts that are not collector info (they are drawn as plain text, unnamed). */
const FIXED_TEXTS = ['NOT FOR SALE', 'Wizards of the Coast', 'CardConjurer.com', 'cardconjurer.com'];

/** Card field per collector box id. */
export const INFO_FIELDS = Object.freeze({
  'info-number': 'infoNumber',
  'info-rarity': 'infoRarity',
  'info-note': 'infoNote',
  'info-set': 'infoSet',
  'info-language': 'infoLanguage',
  'info-artist': 'infoArtist',
  'info-year': 'infoYear',
});

/** Swaps the star (foil) and the dot in every collector box: the first '*' becomes ' • ', or the first ' • ' becomes '*'. */
export function toggleStarDotText(text) {
  const s = String(text);
  return s.includes('*') ? s.replace('*', ' • ') : s.replace(' • ', '*');
}

/** Toggles star / dot in card.bottomInfo (in place). */
export function toggleStarDotCard(card) {
  for (const box of Object.values(card.bottomInfo || {})) if (box && typeof box.text === 'string') box.text = toggleStarDotText(box.text);
  return card;
}

/** Collector field values for a new card, from the saved default (or the usual defaults). */
export function collectorDefaults(saved, year = new Date().getFullYear()) {
  const d = saved && typeof saved === 'object' && 'number' in saved ? saved : null;
  return {
    infoNumber: d ? String(d.number ?? '') : String(year),
    infoRarity: d ? String(d.rarity ?? '') : 'P',
    infoSet: d ? String(d.setCode ?? '') : 'MTG',
    infoLanguage: d ? String(d.lang ?? '') : 'EN',
    infoNote: d ? String(d.note ?? '') : '',
    infoYear: String(year),
    starDot: !!(d && d.starDot),
  };
}

/**
 * Gives a new card the collector defaults (A calls this when it makes a new card): the fields,
 * and the star instead of the dot when the saved default says so.
 */
export function applyCollectorDefaults(card, saved, year) {
  const d = collectorDefaults(saved, year);
  for (const k of ['infoNumber', 'infoRarity', 'infoSet', 'infoLanguage', 'infoNote', 'infoYear']) card[k] = d[k];
  if (d.starDot) toggleStarDotCard(card);
  return card;
}

/** Rebuilds the collector boxes in the chosen style; boxes that are collector info get their key as name. */
export function restyleBottomInfo(card, { newCollectorStyle = false, collectorInfo = true } = {}) {
  card.bottomInfo = JSON.parse(JSON.stringify(collectorInfoBoxes(card, { newCollectorStyle })));
  if (collectorInfo) {
    for (const [k, box] of Object.entries(card.bottomInfo)) {
      if (box && typeof box.text === 'string' && !FIXED_TEXTS.some((t) => box.text.includes(t))) box.name = k;
    }
  }
  return card;
}

/** Serial plate's default placement on this card (px), as Reset puts it. */
export function serialDefaults(card) {
  const W = Number(card.width) || 2010;
  const H = Number(card.height) || 2814;
  return {
    serialX: Math.round((172 / 2010 + (Number(card.marginX) || 0)) * W),
    serialY: Math.round((1383 / 2814 + (Number(card.marginY) || 0)) * H),
    serialScale: 1,
  };
}

// ------------------------------------------------------------------------------------ actions

const ui = {};
let current = null;
let starDot = false;

const enabled = (store, key, d) => {
  const v = getSetting(store, key, d);
  return v !== false && v !== 'false';
};

/** Compat bottomInfoEdited(): writes every collector box into the card. */
export function bottomInfoEdited(store = current, { history = true } = {}) {
  if (!store || !ui['info-number']) return;
  edit(store, (card) => {
    for (const [id, field] of Object.entries(INFO_FIELDS)) card[field] = ui[id].value;
    if (enabled(store, 'enableCollectorInfo', true)) {
      for (const [k, box] of Object.entries(card.bottomInfo || {})) {
        if (box && typeof box.text === 'string' && !FIXED_TEXTS.some((t) => box.text.includes(t))) box.name = k;
      }
    }
  }, PARTS.bottomInfo, { history });
}

/** Compat artistEdited(value): the artist credit (Art tab and collector line). */
export function artistEdited(store = current, value, opts) {
  if (ui['info-artist']) ui['info-artist'].value = String(value ?? '');
  const art = typeof document !== 'undefined' && document.getElementById('art-artist');
  if (art && document.activeElement !== art) art.value = String(value ?? '');
  bottomInfoEdited(store, opts);
}

/** Compat serialInfoEdited(). */
export function serialInfoEdited(store = current, { history = true } = {}) {
  if (!store || !ui.serialNumber) return;
  edit(store, (card) => {
    card.serialNumber = ui.serialNumber.value;
    card.serialTotal = ui.serialTotal.value;
    card.serialX = ui.serialX.value;
    card.serialY = ui.serialY.value;
    card.serialScale = ui.serialScale.value;
  }, PARTS.bottomInfo, { history });
}

export function resetSerial(store = current) {
  if (!store) return;
  edit(store, (card) => Object.assign(card, serialDefaults(card)), PARTS.bottomInfo);
}

export function toggleStarDot(store = current) {
  if (!store) return;
  edit(store, (card) => toggleStarDotCard(card), PARTS.bottomInfo);
  starDot = !starDot;
}

export function setDefaultCollector(store = current) {
  setSetting(store, 'defaultCollector', {
    number: ui['info-number'].value,
    rarity: ui['info-rarity'].value,
    setCode: ui['info-set'].value,
    lang: ui['info-language'].value,
    note: ui['info-note'].value,
    starDot,
  });
}

export function removeDefaultCollector(store = current) {
  setSetting(store, 'defaultCollector', null);
}

// ------------------------------------------------------------------------------------ mount

export function mount(container, store) {
  current = store;
  const saved = getSetting(store, 'defaultCollector', {});
  starDot = !!(saved && saved.starDot);
  const d = collectorDefaults(saved);
  const input = (id, placeholder, value, type = 'text') => {
    ui[id] = el('input', { id, type, class: 'input', placeholder, value });
    return ui[id];
  };
  const row = (...c) => el('div', { class: 'padding input-grid' }, ...c);
  input('info-number', 'Number', d.infoNumber);
  input('info-rarity', 'Rarity', d.infoRarity);
  input('info-note', 'Note', d.infoNote);
  input('info-set', 'Set', d.infoSet);
  input('info-language', 'Language', d.infoLanguage);
  input('info-artist', 'Artist', '');
  input('info-year', '0', d.infoYear, 'number');
  for (const id of Object.keys(INFO_FIELDS)) {
    if (id === 'info-artist') liveInput(ui[id], (v, o) => artistEdited(store, v, o));
    else liveInput(ui[id], (_v, o) => bottomInfoEdited(store, o));
  }

  const imp = checkbox('Enable imports', 'enableImportCollectorInfo');
  const style = checkbox('Use new (post-ONE) collector info style', 'enableNewCollectorStyle');
  const show = checkbox('Show collector info (uncheck to hide)', 'enableCollectorInfo');
  ui.imp = imp.input;
  ui.style = style.input;
  ui.show = show.input;
  syncChecked(ui.imp, enabled(store, 'enableImportCollectorInfo', false));
  syncChecked(ui.style, enabled(store, 'enableNewCollectorStyle', false));
  syncChecked(ui.show, enabled(store, 'enableCollectorInfo', true));
  ui.imp.addEventListener('change', () => setSetting(store, 'enableImportCollectorInfo', ui.imp.checked));
  ui.style.addEventListener('change', () => {
    setSetting(store, 'enableNewCollectorStyle', ui.style.checked);
    edit(store, (card) => restyleBottomInfo(card, { newCollectorStyle: ui.style.checked, collectorInfo: enabled(store, 'enableCollectorInfo', true) }), PARTS.bottomInfo);
  });
  ui.show.addEventListener('change', () => {
    setSetting(store, 'enableCollectorInfo', ui.show.checked);
    redrawOnly(store, PARTS.bottomInfo);
  });

  ui.serialNumber = el('input', { id: 'serial-number', type: 'number', class: 'input', placeholder: '001', min: '0', value: '' });
  ui.serialTotal = el('input', { id: 'serial-total', type: 'number', class: 'input', placeholder: '500', min: '0', value: '' });
  ui.serialX = el('input', { id: 'serial-x', type: 'number', class: 'input', min: '0', value: '172', 'aria-label': 'Serial Number X Position' });
  ui.serialY = el('input', { id: 'serial-y', type: 'number', class: 'input', min: '0', value: '1383', 'aria-label': 'Serial Number Y Position' });
  ui.serialScale = el('input', { id: 'serial-scale', type: 'number', class: 'input', min: '0', step: '0.01', value: '1', 'aria-label': 'Serial Number Scale' });
  for (const c of [ui.serialNumber, ui.serialTotal, ui.serialX, ui.serialY, ui.serialScale]) liveInput(c, (_v, o) => serialInfoEdited(store, o));

  const act = (text, legacy, fn) => {
    const b = button(text, { dataset: { onclick: legacy } });
    b.classList.add('padding');
    b.addEventListener('click', fn);
    return b;
  };
  const head = (text) => el('h5', { class: 'input-description padding margin-bottom', text });

  container.replaceChildren(
    block(
      el('h5', { class: 'padding margin-bottom input-description', text: "Enter the card number, rarity, set code, language, and artist's name" }),
      row(ui['info-number'], ui['info-rarity'], ui['info-note']),
      row(ui['info-set'], ui['info-language'], ui['info-artist']),
      row(ui['info-year']),
    ),
    block(el('h5', { class: 'input-description margin-bottom', text: 'Enable importing collector information' }), imp.label),
    block(el('h5', { class: 'input-description margin-bottom', text: 'Collector info style' }), style.label),
    block(el('h5', { class: 'input-description margin-bottom', text: 'Show collector info' }), show.label),
    block(
      el('h5', { class: 'padding input-description', text: 'Serial Number (leave both blank to hide)' }),
      row(ui.serialNumber, ui.serialTotal),
      el('h5', { class: 'padding input-description', text: 'Placement (X, Y, Scale)' }),
      row(ui.serialX, ui.serialY, ui.serialScale),
      row(act('Reset Serial Number Placement', 'resetSerial()', () => resetSerial(store))),
    ),
    block(head('Toggle between star (seen on foils) and dot (seen on regular cards)'), el('div', { class: 'padding' }, act('Toggle Star/Dot', 'toggleStarDot()', () => toggleStarDot(store)))),
    block(
      head('Save current collector info as default'),
      el('div', { class: 'padding' }, act('Save as Default', 'setDefaultCollector()', () => setDefaultCollector(store))),
      head('Clear your saved default collector info'),
      el('div', { class: 'padding' }, act('Clear Saved Defaults', 'removeDefaultCollector()', () => removeDefaultCollector(store))),
    ),
  );
  for (const l of [imp.label, style.label, show.label]) l.classList.add('margin-bottom');

  const sync = (info) => {
    const card = store.card || {};
    // An opened card shows its own collector line; a field it lacks shows empty, not the last card's.
    const loaded = !!info && (info.source === 'load' || info.source === 'undo' || info.source === 'redo');
    for (const [id, field] of Object.entries(INFO_FIELDS)) {
      if (field === 'infoYear') syncValue(ui[id], card.infoYear || new Date().getFullYear());
      else if (card[field] !== undefined && card[field] !== null) syncValue(ui[id], card[field]);
      else if (loaded || field === 'infoArtist' || field === 'infoNote') syncValue(ui[id], '');
    }
    syncValue(ui.serialNumber, card.serialNumber ?? '');
    syncValue(ui.serialTotal, card.serialTotal ?? '');
    syncValue(ui.serialX, card.serialX ?? 172);
    syncValue(ui.serialY, card.serialY ?? 1383);
    syncValue(ui.serialScale, card.serialScale ?? 1);
  };
  store.on('change', sync);
  sync();
}

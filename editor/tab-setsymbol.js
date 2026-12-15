/**
 * Spellforge editor (EDITOR-B): the Set Symbol tab (#creator-menu-setSymbol).
 *
 * Upload (file / URL / drop), set code + rarity with the CardConjurer / Gatherer / Hexproof.io
 * sources, position and scale, reset (fit into the frame's set symbol box), remove, outline,
 * "drag moves the set symbol", and the lock code / lock URL options.
 */
import { fitSetSymbol } from '../engine/catalog/index.js';
import {
  PARTS,
  edit,
  getSetting,
  setSetting,
  el,
  desc,
  block,
  grid,
  button,
  checkbox,
  select,
  collapsible,
  syncValue,
  syncChecked,
  liveInput,
  num,
  toast,
  dropArea,
  urlInput,
  imageSize,
  BLANK,
} from './popups.js';

// ------------------------------------------------------------------------------- pure helpers

const ALIASES = new Map([
  ['anb', 'ana'],
  ['tsb', 'tsp'],
  ['pmei', 'sld'],
]);
const CUSTOM_PNG = ['a22', 'a23', 'j22', 'hlw'];
const CUSTOM_SVG = ['cc', 'logan', 'joe'];

/** A rarity as the symbol files name it: c, u, r, m (words are shortened); empty = c. */
export function normalizeRarity(r) {
  const s = String(r || '')
    .toLowerCase()
    .replace('uncommon', 'u')
    .replace('common', 'c')
    .replace('rare', 'r')
    .replace('mythic', 'm');
  return s || 'c';
}

/**
 * Where a set symbol comes from for a set code, rarity and source
 * ('cardconjurer' | 'gatherer' | 'hexproof'). An empty code is 'cmd'.
 */
export function setSymbolUrl(code, rarity, source = 'cardconjurer', { noProxy = false } = {}) {
  let c = String(code || '').toLowerCase() || 'cmd';
  const r = normalizeRarity(rarity);
  if (CUSTOM_PNG.includes(c)) return `/img/setSymbols/custom/${c}-${r}.png`;
  if (CUSTOM_SVG.includes(c)) return `/img/setSymbols/custom/${c}-${r}.svg`;
  if (ALIASES.has(c)) c = ALIASES.get(c);
  if (source === 'gatherer') return `https://gatherer.wizards.com/Handlers/Image.ashx?type=symbol&set=${encodeURIComponent(c)}&size=large&rarity=${encodeURIComponent(r)}`;
  if (source === 'hexproof') {
    const u = `https://api.hexproof.io/symbols/set/${encodeURIComponent(c)}/${encodeURIComponent(r)}`;
    return noProxy ? u : `https://corsproxy.io/?url=${encodeURIComponent(u)}`;
  }
  return `/img/setSymbols/official/${c}-${r}.svg`;
}

/** A zoom fraction as the scale box shows it (percent, at most 3 decimals). */
export const zoomPercent = (z) => String(Math.round((Number(z) || 0) * 100 * 1000) / 1000);

/** The position boxes' values for a card (px, no margin; scale in percent). */
export function setSymbolInputs(card) {
  const W = Number(card.width) || 2010;
  const H = Number(card.height) || 2814;
  const b = card.setSymbolBounds || {};
  return {
    x: Math.round((Number(card.setSymbolX) || 0) * W),
    y: Math.round((Number(card.setSymbolY) || 0) * H),
    zoom: zoomPercent(card.setSymbolZoom === undefined ? 1 : card.setSymbolZoom),
    outline: Math.round((Number(b.outlineWidth) || 0) * H),
    outlineColor: /^#[0-9a-f]{6}$/i.test(String(b.outlineColor || '')) ? b.outlineColor : '#000000',
  };
}

const noProxy = () => typeof location !== 'undefined' && new URLSearchParams(location.search).has('noproxy');

// ------------------------------------------------------------------------------------ actions

const ui = {};
let current = null; // the store
let loadToken = 0;

/**
 * Sets the set symbol image. With 'resetSetSymbol' it is then fitted into the frame's set
 * symbol box. A symbol that does not load leaves the card as it was.
 */
export async function uploadSetSymbol(store, src, otherParams) {
  if (!store || !src) return false;
  const token = ++loadToken;
  const blank = /\/img\/blank\.png$/.test(src);
  const size = blank ? null : await imageSize(store, src);
  if (token !== loadToken) return false; // a newer symbol was asked for meanwhile
  if (!blank && !size) {
    toast('That set symbol could not be loaded. Check the set code and rarity.');
    return false;
  }
  edit(store, (card) => {
    card.setSymbolSource = src;
    if (otherParams === 'resetSetSymbol' && size) fitSetSymbol(card, size);
  }, PARTS.setSymbol);
  rememberLockedUrl(store);
  return true;
}

/** Fits the current set symbol into the frame's set symbol box. */
export async function resetSetSymbol(store = current) {
  if (!store || !store.card || store.card.setSymbolBounds == undefined) return false;
  const size = await imageSize(store, store.card.setSymbolSource);
  if (!size) return false;
  edit(store, (card) => fitSetSymbol(card, size), PARTS.setSymbol);
  return true;
}

/** Fetches the symbol for the code / rarity boxes from the chosen source. */
export function fetchSetSymbol(store = current) {
  if (!store || !ui.code) return Promise.resolve(false);
  const code = ui.code.value.toLowerCase() || 'cmd';
  if (ui.lockCode && ui.lockCode.checked) setSetting(store, 'lockSetSymbolCode', code);
  setSetting(store, 'setSymbolSource', ui.source.value);
  return uploadSetSymbol(store, setSymbolUrl(code, ui.rarity.value, ui.source.value, { noProxy: noProxy() }), 'resetSetSymbol');
}

/** Compat setSymbolEdited(): reads the position boxes into the card. */
export function setSymbolEdited(store = current, { history = true } = {}) {
  if (!store || !ui.x) return;
  const x = num(ui.x.value);
  const y = num(ui.y.value);
  const z = num(ui.zoom.value);
  edit(store, (card) => {
    if (x !== null) card.setSymbolX = x / (Number(card.width) || 2010);
    if (y !== null) card.setSymbolY = y / (Number(card.height) || 2814);
    if (z !== null) card.setSymbolZoom = z / 100;
  }, PARTS.setSymbol, { history });
  setSetting(store, 'setSymbolSource', ui.source.value);
  rememberLockedUrl(store);
}

function rememberLockedUrl(store) {
  if (ui.lockUrl && ui.lockUrl.checked && store.card) setSetting(store, 'lockSetSymbolURL', store.card.setSymbolSource || '');
}

/**
 * Set symbol of an imported card (A's import calls this): honours the lock options, as the
 * import did before (a locked code keeps the code box; a locked URL keeps the image).
 */
export function setSymbolFromImport(store, setCode, rarity) {
  if (!ui.code) return Promise.resolve(false);
  if (!ui.lockCode.checked) ui.code.value = String(setCode || '');
  ui.rarity.value = String(rarity || '').slice(0, 1);
  if (ui.lockUrl.checked) return Promise.resolve(false);
  return fetchSetSymbol(store);
}

/** For a new card: the locked URL, else the locked code's symbol (as at start-up before). */
export function applyLockedSetSymbol(store = current) {
  const url = getSetting(store, 'lockSetSymbolURL', '');
  if (url) {
    edit(store, (card) => {
      card.setSymbolSource = url;
    }, PARTS.setSymbol, { history: false });
    return Promise.resolve(true);
  }
  if (getSetting(store, 'lockSetSymbolCode', '')) return fetchSetSymbol(store);
  return Promise.resolve(false);
}

// -------------------------------------------------------------------------------------- sync

function sync(store) {
  const card = store.card || {};
  const v = setSymbolInputs(card);
  syncValue(ui.x, v.x);
  syncValue(ui.y, v.y);
  syncValue(ui.zoom, v.zoom);
  syncValue(ui.outline, v.outline);
  syncValue(ui.outlineColor, v.outlineColor);
  const hasBounds = !!card.setSymbolBounds;
  ui.outline.disabled = !hasBounds;
  ui.outlineColor.disabled = !hasBounds;
}

// ------------------------------------------------------------------------------------ mount

export function mount(container, store) {
  current = store;
  const upload = dropArea((src) => uploadSetSymbol(store, src, 'resetSetSymbol'), { legacy: 'uploadFiles(event.target.files, uploadSetSymbol, "resetSetSymbol")' });
  const viaUrl = urlInput((src) => uploadSetSymbol(store, src, 'resetSetSymbol'), { legacy: 'imageURL(this.value, uploadSetSymbol, "resetSetSymbol")' });

  ui.code = el('input', { id: 'set-symbol-code', type: 'text', placeholder: 'Set Code', class: 'input', autocomplete: 'off' });
  ui.rarity = el('input', { id: 'set-symbol-rarity', type: 'text', placeholder: 'Rarity', class: 'input', autocomplete: 'off' });
  ui.source = select({ id: 'set-symbol-source', 'aria-label': 'Set symbol source' }, [
    ['cardconjurer', 'CardConjurer'],
    ['gatherer', 'Gatherer'],
    ['hexproof', 'Hexproof.io'],
  ]);
  ui.source.value = getSetting(store, 'setSymbolSource', 'cardconjurer');
  if (!ui.source.value) ui.source.value = 'cardconjurer';
  for (const c of [ui.code, ui.rarity, ui.source]) c.addEventListener('change', () => fetchSetSymbol(store));

  ui.x = el('input', { id: 'setSymbol-x', type: 'number', class: 'input', value: '0', 'aria-label': 'Set Symbol X Position' });
  ui.y = el('input', { id: 'setSymbol-y', type: 'number', class: 'input', value: '0', 'aria-label': 'Set Symbol Y Position' });
  ui.zoom = el('input', { id: 'setSymbol-zoom', type: 'number', class: 'input', value: '100', step: '0.1', min: '0', 'aria-label': 'Set Symbol Scale' });
  for (const c of [ui.x, ui.y, ui.zoom]) liveInput(c, (_v, { history }) => setSymbolEdited(store, { history }));
  const reset = button('Reset Set Symbol', { dataset: { onclick: 'resetSetSymbol()' } });
  reset.addEventListener('click', () => resetSetSymbol(store));

  ui.outline = el('input', { id: 'setSymbol-outline-width', type: 'number', class: 'input', min: '0', step: '1', 'aria-label': 'Set Symbol Outline Width' });
  ui.outlineColor = el('input', { id: 'setSymbol-outline-color', type: 'color', class: 'input', value: '#000000', 'aria-label': 'Set Symbol Outline Color' });
  liveInput(ui.outline, (value, { history }) => {
    const n = num(value);
    if (n === null || !store.card.setSymbolBounds) return;
    edit(store, (card) => {
      if (!card.setSymbolBounds) return;
      if (n > 0) card.setSymbolBounds.outlineWidth = n / (Number(card.height) || 2814);
      else delete card.setSymbolBounds.outlineWidth;
    }, PARTS.setSymbol, { history });
  });
  ui.outlineColor.addEventListener('change', () => {
    if (!store.card.setSymbolBounds) return;
    edit(store, (card) => {
      if (card.setSymbolBounds) card.setSymbolBounds.outlineColor = ui.outlineColor.value;
    }, PARTS.setSymbol);
  });

  const remove = button('Remove Set Symbol', { dataset: { onclick: 'uploadSetSymbol(blank.src)' } });
  remove.classList.add('margin-bottom');
  remove.addEventListener('click', () => uploadSetSymbol(store, BLANK));

  const drag = checkbox('Click and drag to move set symbol instead of art', 'drag-target-setSymbol');
  const lockCode = checkbox('Lock set symbol code', 'lockSetSymbolCode');
  const lockUrl = checkbox('Lock set symbol URL', 'lockSetSymbolURL');
  ui.lockCode = lockCode.input;
  ui.lockUrl = lockUrl.input;
  ui.lockCode.addEventListener('change', () => setSetting(store, 'lockSetSymbolCode', ui.lockCode.checked ? ui.code.value || 'cmd' : ''));
  ui.lockUrl.addEventListener('change', () => setSetting(store, 'lockSetSymbolURL', ui.lockUrl.checked ? (store.card && store.card.setSymbolSource) || '' : ''));
  const lockedCode = getSetting(store, 'lockSetSymbolCode', '');
  syncChecked(ui.lockCode, !!lockedCode);
  if (lockedCode) ui.code.value = lockedCode;
  syncChecked(ui.lockUrl, !!getSetting(store, 'lockSetSymbolURL', ''));

  const link = (href, text) => el('a', { class: 'underline', href, target: '_blank', rel: 'noopener noreferrer', text });
  container.replaceChildren(
    block(
      desc('Choose/upload your set symbol'),
      grid(upload.area, el('div', {}, viaUrl)),
      desc('Or enter a set code/rarity'),
      grid(ui.code, ui.rarity),
      desc('Load set symbols from:'),
      grid(ui.source),
      ...collapsible(
        'How to find set codes',
        el('div', { class: 'padding' },
          el('h5', { class: 'margin-top', text: 'Set codes are the two-three character combinations that represent sets. For sets released after 2015, the three-character set code can be found in the lower left hand corner.' }),
          el('h5', { class: 'margin-top', text: 'For older sets, the code may be different depending on your use:' }),
          el('p', { class: 'margin-top padding' }, 'Set symbol images are named using the same codes as used in ', link('https://scryfall.com/sets', 'Scryfall'), '.'),
          el('p', { class: 'padding' }, 'For watermarks, please reference ', link('https://keyrune.andrewgioia.com/icons.html', 'Keyrune'), '.'),
        ),
      ),
    ),
    block(
      desc('Position/scale your Set Symbol (X, Y, Scale)'),
      grid(ui.x, ui.y, ui.zoom),
      el('div', { class: 'input-grid' }, reset),
    ),
    block(
      desc('Outline around the set symbol (width in pixels, color)'),
      el('div', { class: 'input-grid' }, ui.outline, ui.outlineColor),
    ),
    block(el('h5', { class: 'padding margin-bottom input-description', text: 'Clears the Set Symbol, making it blank' }), remove),
    block(el('h5', { class: 'input-description margin-bottom', text: 'Click and drag to move set symbol instead of art (hold shift to zoom)' }), drag.label),
    el(
      'div',
      { class: 'readable-background padding' },
      el('h5', { class: 'input-description margin-bottom', text: 'Lock the set symbol code (saves between reloads)' }),
      lockCode.label,
      el('h5', { class: 'input-description margin-bottom', text: 'Lock the set symbol URL (saves between reloads)' }),
      lockUrl.label,
    ),
  );
  drag.label.classList.add('margin-bottom');
  lockCode.label.classList.add('margin-bottom');

  store.on('change', () => sync(store));
  sync(store);
  // An imported card: its set code and rarity show in the boxes (the import already set the symbol).
  if (typeof document !== 'undefined') {
    document.addEventListener('spellforge:imported', (e) => {
      const s = e && e.detail && e.detail.setSymbol;
      if (!s) return;
      if (!ui.lockCode.checked && s.code) ui.code.value = String(s.code);
      if (s.rarity) ui.rarity.value = String(s.rarity);
    });
  }
}

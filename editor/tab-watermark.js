/**
 * Spellforge editor (EDITOR-B): the Watermark tab (#creator-menu-watermark).
 *
 * Upload (file / URL / drop), set-code watermarks (Keyrune), the lore watermark list with
 * Spellforge's extra watermarks (/sfx/catalog.json), left / right colours (list or picker),
 * opacity, position and scale, reset (fit into the frame's watermark box) and remove.
 */
import { fitWatermark } from '../engine/catalog/index.js';
import {
  PARTS,
  edit,
  el,
  desc,
  block,
  grid,
  button,
  select,
  syncValue,
  liveInput,
  num,
  toast,
  dropArea,
  urlInput,
  imageSize,
  assetUrl,
  BLANK,
} from './popups.js';

// ----------------------------------------------------------------------------------- data

/** The lore watermark list: [group, [[label, file name], ...]] (files in /img/watermarks/). */
export const LORE_WATERMARKS = [
  ['General', [['Planeswalker', 'planeswalker'], ['Desparked Planeswalker', 'desparked-planeswalker'], ['DCI Star', 'misc-star'], ['DCI Logo', 'misc-dci']]],
  ['Monocolors', [['White', 'w'], ['Blue', 'u'], ['Black', 'b'], ['Red', 'r'], ['Green', 'g'], ['Colorless', 'c']]],
  ['Mechanics', [['Foretell', 'ability-foretell']]],
  ['Phyrexian/Mirrodin', [['Phyrexian', 'phyrexian'], ['Mirran', 'mirran']]],
  ['Guilds (Ravnica)', [['Azorius', 'guild-azorius'], ['Dimir', 'guild-dimir'], ['Rakdos', 'guild-rakdos'], ['Gruul', 'guild-gruul'], ['Selesnya', 'guild-selesnya'], ['Orzhov', 'guild-orzhov'], ['Izzet', 'guild-izzet'], ['Golgari', 'guild-golgari'], ['Boros', 'guild-boros'], ['Simic', 'guild-simic']]],
  ['Schools (Strixhaven)', [['Silverquill', 'school-silverquill'], ['Prismari', 'school-prismari'], ['Witherbloom', 'school-witherbloom'], ['Lorehold', 'school-lorehold'], ['Quandrix', 'school-quandrix']]],
  ['Echoverse (Reality Fracture)', [['Echoverse', 'fracture']]],
  ['Families (New Capenna)', [['Brokers', 'family-brokers'], ['Obscura', 'family-obscura'], ['Maestros', 'family-maestros'], ['Riveteers', 'family-riveteers'], ['Cabaretti', 'family-cabaretti']]],
  ['Clans (Tarkir - Old Timeline)', [['Abzan', 'clan-abzan'], ['Jeskai', 'clan-jeskai'], ['Sultai', 'clan-sultai'], ['Mardu', 'clan-mardu'], ['Temur', 'clan-temur']]],
  ['Clans (Tarkir - New Timeline)', [['Ojutai', 'clan-ojutai'], ['Silumgar', 'clan-silumgar'], ['Kolaghan', 'clan-kolaghan'], ['Atarka', 'clan-atarka'], ['Dromoka', 'clan-dromoka']]],
  ['Poleis (Theros)', [['Akros', 'polis-akros'], ['Meletis', 'polis-meletis'], ['Setessa', 'polis-setessa']]],
  ['Unstable Factions (Bablovia)', [['Order of the Widget', 'faction-order-of-the-widget'], ['Agents of S.N.E.A.K.', 'faction-agents-of-sneak'], ['League of Dastardly Doom', 'faction-league-of-dastardly-doom'], ['Goblin Explosioneers', 'faction-goblin-explosioneers'], ['Crossbreed Labs', 'faction-crossbreed-labs']]],
  ['Avatar The Last Airbender (TLA)', [['Water Tribe', 'atla-water'], ['Earth Kingdom', 'atla-earth'], ['Fire Nation', 'atla-fire'], ['Air Nomads', 'atla-air']]],
  ['Custom', [['Purple Mana', 'purple']]],
];

/** Watermark colour choices: [value, label]. */
export const WATERMARK_COLORS = [
  ['none', 'None'],
  ['default', 'Actual Image'],
  ['#b79d58', 'White'],
  ['#8cacc5', 'Blue'],
  ['#5e5e5e', 'Black'],
  ['#c66d39', 'Red'],
  ['#598c52', 'Green'],
  ['#cab34d', 'Gold'],
  ['#647d86', 'Artifact/Colorless'],
  ['#5e5448', 'Land'],
  ['#ffffff', 'True White'],
  ['#000000', 'True Black'],
];

/** Select options of the lore list (first a disabled "None"). */
export function loreOptions() {
  const out = [[null, 'None']];
  for (const [group, items] of LORE_WATERMARKS) {
    out.push([null, group]);
    for (const [label, file] of items) out.push([`/img/watermarks/${file}.svg`, label]);
  }
  return out;
}

/** Where a set-code watermark comes from (a bare code is a Keyrune icon). */
export function watermarkSourceFor(codeOrUrl) {
  const v = String(codeOrUrl || '').trim();
  if (!v) return '';
  return v.includes('/') ? v : `https://cdn.jsdelivr.net/npm/keyrune/svg/${v.toLowerCase()}.svg`;
}

/** The position boxes' values (px, no margin; scale and opacity in percent). */
export function watermarkInputs(card) {
  const W = Number(card.width) || 2010;
  const H = Number(card.height) || 2814;
  const pct = (v, d) => String(Math.round((v === undefined || v === null || v === '' ? d : Number(v)) * 100 * 1000) / 1000);
  return {
    x: Math.round((Number(card.watermarkX) || 0) * W),
    y: Math.round((Number(card.watermarkY) || 0) * H),
    zoom: pct(card.watermarkZoom, 1),
    opacity: pct(card.watermarkOpacity, 0.4),
  };
}

/** Removes what could run from an SVG document before it is measured in the page. */
export function scrubSvg(root) {
  for (const bad of root.querySelectorAll('script, foreignObject, iframe, object, embed')) bad.remove();
  for (const node of [root, ...root.querySelectorAll('*')]) {
    for (const a of [...node.attributes]) {
      const n = a.name.toLowerCase();
      if (n.startsWith('on') || ((n === 'href' || n === 'xlink:href') && /^\s*javascript:/i.test(a.value))) node.removeAttribute(a.name);
    }
  }
  return root;
}

// ------------------------------------------------------------------------------------ actions

const ui = {};
let current = null;
let loadToken = 0;

/** The left colour list's choice (a version or an edit takes it when the card's is 'none'). */
const leftChoice = () => (ui.left ? ui.left.value : '#b79d58');

/**
 * Sets the watermark image; with 'resetWatermark' it is fitted into the frame's watermark box.
 * An image that does not load leaves the card as it was.
 */
export async function uploadWatermark(store, src, otherParams) {
  if (!store || !src) return false;
  const token = ++loadToken;
  const blank = /\/img\/blank\.png$/.test(src);
  const size = blank ? null : await imageSize(store, src);
  if (token !== loadToken) return false;
  if (!blank && !size) {
    toast('That watermark could not be loaded.');
    return false;
  }
  edit(store, (card) => {
    card.watermarkSource = src;
    if (otherParams === 'resetWatermark' && size) fitWatermark(card, size, leftChoice());
  }, PARTS.watermark);
  return true;
}

/** Fits the current watermark into the frame's watermark box. */
export async function resetWatermark(store = current) {
  if (!store || !store.card || !store.card.watermarkBounds) return false;
  const size = await imageSize(store, store.card.watermarkSource);
  if (!size) return false;
  edit(store, (card) => fitWatermark(card, size, leftChoice()), PARTS.watermark);
  return true;
}

/**
 * A set-code (Keyrune) or SVG watermark: the SVG is cropped to its drawing, then used as the
 * watermark and fitted.
 */
export async function getSetSymbolWatermark(store, codeOrUrl) {
  const src = watermarkSourceFor(codeOrUrl);
  if (!src || !store) return false;
  let text;
  try {
    const res = await fetch(assetUrl(store, src));
    if (!res.ok) throw new Error(String(res.status));
    text = await res.text();
  } catch {
    toast('No watermark was found for that set code.');
    return false;
  }
  const svg = croppedSvg(text);
  if (!svg) {
    // Not an SVG that can be measured: use the image as it is.
    return uploadWatermark(store, src, 'resetWatermark');
  }
  return uploadWatermark(store, `data:image/svg+xml,${encodeURIComponent(svg)}`, 'resetWatermark');
}

/** An SVG's markup with its viewBox, width and height set to the box around what it draws. */
function croppedSvg(text) {
  if (typeof DOMParser === 'undefined') return null;
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = doc.documentElement;
  if (!root || root.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) return null;
  scrubSvg(root);
  const holder = el('div', { 'aria-hidden': 'true', style: { position: 'absolute', left: '-10000px', top: '0', visibility: 'hidden', pointerEvents: 'none' } });
  const node = document.importNode(root, true);
  holder.append(node);
  document.body.append(holder);
  try {
    const box = node.getBBox();
    if (!(box.width > 0 && box.height > 0)) return null;
    node.setAttribute('viewBox', [box.x, box.y, box.width, box.height].join(' '));
    node.setAttribute('width', box.width);
    node.setAttribute('height', box.height);
    return new XMLSerializer().serializeToString(node);
  } catch {
    return null;
  } finally {
    holder.remove();
  }
}

/** Compat watermarkEdited(): reads the boxes into the card. */
export function watermarkEdited(store = current, { history = true } = {}) {
  if (!store || !ui.x) return;
  const x = num(ui.x.value);
  const y = num(ui.y.value);
  const z = num(ui.zoom.value);
  const o = num(ui.opacity.value);
  edit(store, (card) => {
    if (x !== null) card.watermarkX = x / (Number(card.width) || 2010);
    if (y !== null) card.watermarkY = y / (Number(card.height) || 2814);
    if (z !== null) card.watermarkZoom = z / 100;
    if (card.watermarkLeft == 'none' && leftChoice() != 'none') card.watermarkLeft = leftChoice();
    if (o !== null) card.watermarkOpacity = o / 100;
  }, PARTS.watermark, { history });
}

function setColor(store, side, value) {
  edit(store, (card) => {
    if (side === 'left') card.watermarkLeft = value;
    else card.watermarkRight = value;
    if (card.watermarkLeft == 'none' && leftChoice() != 'none') card.watermarkLeft = leftChoice();
  }, PARTS.watermark);
}

/** Spellforge's extra watermarks, appended to the lore list once. */
async function addExtras(store, list) {
  if (list.dataset.sfExtras) return;
  list.dataset.sfExtras = '1';
  try {
    const res = await fetch(assetUrl(store, '/sfx/catalog.json'));
    if (!res.ok) return;
    const data = await res.json();
    for (const g of (data && data.watermarks) || []) {
      if (!g || !Array.isArray(g.items) || !g.items.length) continue;
      list.append(el('option', { disabled: true, text: `${g.group} (Spellforge extras)` }));
      for (const item of g.items) {
        if (Array.isArray(item) && item.length >= 2) list.append(el('option', { value: String(item[1]), text: String(item[0]) }));
      }
    }
  } catch {
    /* the extras are optional */
  }
}

// ------------------------------------------------------------------------------------ mount

export function mount(container, store) {
  current = store;
  const upload = dropArea((src) => uploadWatermark(store, src, 'resetWatermark'), { legacy: 'uploadFiles(event.target.files, uploadWatermark, "resetWatermark")' });
  const viaUrl = urlInput((src) => uploadWatermark(store, src, 'resetWatermark'), { legacy: 'imageURL(this.value, uploadWatermark, "resetWatermark")' });
  viaUrl.classList.add('margin-bottom');
  const viaCode = urlInput((v) => getSetSymbolWatermark(store, v), { placeholder: 'Via Set Code', type: 'text', legacy: 'getSetSymbolWatermark(this.value)', toUrl: (v) => v });

  ui.lore = select({ class: 'input padding margin-bottom', 'aria-label': 'Select lore-based watermarks', dataset: { onchange: 'getSetSymbolWatermark(fixUri(this.value))' } }, loreOptions());
  ui.lore.selectedIndex = 0;
  ui.lore.addEventListener('change', () => {
    if (ui.lore.value) getSetSymbolWatermark(store, ui.lore.value);
  });
  addExtras(store, ui.lore);

  ui.left = select({ id: 'watermark-left', 'aria-label': 'Watermark left color' }, WATERMARK_COLORS);
  ui.left.value = '#b79d58';
  ui.right = select({ id: 'watermark-right', 'aria-label': 'Watermark right color' }, WATERMARK_COLORS);
  ui.right.value = 'none';
  ui.left.addEventListener('change', () => setColor(store, 'left', ui.left.value));
  ui.right.addEventListener('change', () => setColor(store, 'right', ui.right.value));
  const pickLeft = el('input', { class: 'input', type: 'color', value: '#000000', title: 'Watermark left custom color', placeholder: 'Color', dataset: { onchange: 'watermarkLeftColor(this.value)' } });
  const pickRight = el('input', { class: 'input', type: 'color', value: '#000000', title: 'Watermark right custom color', placeholder: 'Color', dataset: { onchange: 'watermarkRightColor(this.value)' } });
  pickLeft.addEventListener('change', () => setColor(store, 'left', pickLeft.value));
  pickRight.addEventListener('change', () => setColor(store, 'right', pickRight.value));

  ui.opacity = el('input', { id: 'watermark-opacity', type: 'number', class: 'input', value: '40', step: '1', min: '0', max: '100', 'aria-label': 'Watermark opacity' });
  ui.x = el('input', { id: 'watermark-x', type: 'number', class: 'input', value: '0', 'aria-label': 'Watermark X Position' });
  ui.y = el('input', { id: 'watermark-y', type: 'number', class: 'input', value: '0', 'aria-label': 'Watermark Y Position' });
  ui.zoom = el('input', { id: 'watermark-zoom', type: 'number', class: 'input', value: '100', step: '0.1', min: '0', 'aria-label': 'Watermark Scale' });
  for (const c of [ui.opacity, ui.x, ui.y, ui.zoom]) liveInput(c, (_v, { history }) => watermarkEdited(store, { history }));
  const reset = button('Reset Watermark', { dataset: { onclick: 'resetWatermark()' } });
  reset.addEventListener('click', () => resetWatermark(store));
  const remove = button('Remove Watermark', { dataset: { onclick: 'uploadWatermark(blank.src)' } });
  remove.classList.add('margin-bottom');
  remove.addEventListener('click', () => uploadWatermark(store, BLANK));

  container.replaceChildren(
    block(
      desc('Choose/upload your watermark'),
      el('div', { class: 'input-grid' }, upload.area, el('div', {}, viaUrl, viaCode)),
      desc('Select lore-based watermarks'),
      ui.lore,
      desc('Select watermark colors (left, right)'),
      grid(ui.left, ui.right),
      desc('Or choose them manually (left, right)'),
      grid(pickLeft, pickRight),
      desc('And enter an opacity'),
      grid(ui.opacity),
    ),
    block(desc('Position/scale your watermark (X, Y, Scale)'), grid(ui.x, ui.y, ui.zoom), el('div', { class: 'input-grid' }, reset)),
    el('div', { class: 'readable-background padding' }, el('h5', { class: 'padding margin-bottom input-description', text: 'Clears the watermark, making it blank' }), remove),
  );

  const sync = () => {
    const v = watermarkInputs(store.card || {});
    syncValue(ui.x, v.x);
    syncValue(ui.y, v.y);
    syncValue(ui.zoom, v.zoom);
    syncValue(ui.opacity, v.opacity);
  };
  store.on('change', sync);
  sync();
}

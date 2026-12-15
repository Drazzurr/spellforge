/**
 * Spellforge editor (EDITOR-B): shared panel helpers and the two popups.
 *
 *  - Helpers every B tab uses: a small element builder, Card Conjurer-styled controls
 *    (input grids, check boxes, collapsible sections, drop areas), file / URL image intake,
 *    image sizes, settings access, live-input undo grouping, toasts.
 *  - Frame Image Editor (#frame-element-editor): position, size, opacity, erase, preserve alpha,
 *    colour overlay, HSL and the layer's masks, for one frame layer.
 *  - Textbox Editor (#textbox-editor): position and size of one text box.
 *
 * Every card change goes through store.update with the redraw parts in PARTS.
 * No inline handlers anywhere (the page may run under a strict CSP). Where Spellforge's help
 * overlay finds a Card Conjurer control by its old inline handler, the element carries the same
 * words in a data-onclick / data-oninput / data-onchange attribute instead.
 */

// ------------------------------------------------------------------------------------- parts

/**
 * Redraw parts B passes to store.update (the contract's frames / text / art / all; the engine
 * caches each piece, so every update redraws the card and only changed pieces are rebuilt).
 * The set symbol and watermark use `art` and the collector line `text`, as compat.js does.
 * Hand edits of the layers turn auto-frame off for the card (the frame tab's hook, run inside
 * the edit); automatic layer changes pass source 'auto-frame' / 'load-version' / 'layout'.
 */
export const PARTS = Object.freeze({
  frames: { frames: true },
  text: { text: true },
  all: { all: true },
  setSymbol: { art: true },
  watermark: { art: true },
  bottomInfo: { text: true },
  corners: {},
  guidelines: {},
  layout: { all: true },
});

/** store.update with parts merged with extra options (history...). */
export function edit(store, fn, parts = {}, extra = {}) {
  return store.update(fn, { ...parts, ...extra });
}

/** A redraw with no card change (a render option such as guidelines changed). */
export function redrawOnly(store, parts) {
  if (typeof store.redraw === 'function') return store.redraw(parts);
  return store.update(() => {}, { ...parts, history: false, source: 'view' });
}

// ---------------------------------------------------------------------------------- settings

/** A persisted editor setting, or `fallback` when it was never set. */
export function getSetting(store, key, fallback) {
  const s = store && store.settings;
  if (!s) return fallback;
  const v = s[key];
  return v === undefined || v === null ? fallback : v;
}

/** Stores a setting (A's store persists it under its own prefix). */
export function setSetting(store, key, value) {
  if (typeof store.setSetting === 'function') return store.setSetting(key, value);
  const s = store.settings;
  if (!s) return undefined;
  s[key] = value;
  if (typeof store.saveSettings === 'function') store.saveSettings();
  return value;
}

// ----------------------------------------------------------------------------------- elements

/**
 * Builds an element. attrs: class, id, text, dataset, style (object), on (event map), any other
 * attribute (set with setAttribute; true = empty attribute; false / null skipped).
 */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
    else if (k === 'value' && 'value' in node) node.value = v;
    else if (k === 'checked' && 'checked' in node) node.checked = !!v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

/** Card Conjurer's small grey caption. */
export const desc = (text, extra = 'margin-bottom padding') => el('h5', { class: `${extra} input-description`.trim(), text });
/** A panel block. */
export const block = (...children) => el('div', { class: 'readable-background padding margin-bottom' }, ...children);
/** A row of inputs. */
export const grid = (...children) => el('div', { class: 'input-grid margin-bottom' }, ...children);
/** A plain button styled as an input. */
export const button = (text, attrs = {}) => el('button', { type: 'button', class: 'input', ...attrs, text });

/** A Card Conjurer check box: <label class="checkbox-container input">text<input><span class="checkmark"></label>. */
export function checkbox(text, id, attrs = {}) {
  const input = el('input', { type: 'checkbox', id, ...attrs });
  const label = el('label', { class: 'checkbox-container input' }, text, input, el('span', { class: 'checkmark' }));
  return { label, input };
}

/** A select from [[value, label, disabled?]] entries. */
export function select(attrs, options) {
  const s = el('select', { class: 'input', ...attrs });
  fillSelect(s, options);
  return s;
}

/** Replaces a select's options: entries are [value, label] or [null, heading] (disabled). */
export function fillSelect(s, options) {
  const frag = document.createDocumentFragment();
  for (const o of options) {
    const [value, label, disabled] = o;
    const opt = el('option', { text: label });
    if (value === null || disabled) opt.disabled = true;
    if (value !== null) opt.value = value;
    frag.append(opt);
  }
  s.replaceChildren(frag);
  return s;
}

/** A collapsible section: the heading toggles `collapsed` (the theme hides the next sibling). */
export function collapsible(title, ...body) {
  const head = el('h5', { class: 'collapsible collapsed padding input-description', text: title, role: 'button', tabindex: '0' });
  const toggle = () => head.classList.toggle('collapsed');
  head.addEventListener('click', toggle);
  head.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggle();
    }
  });
  return [head, el('div', {}, ...body)];
}

/** Sets an input's value unless the user is typing in it. */
export function syncValue(input, value) {
  if (!input || (typeof document !== 'undefined' && document.activeElement === input)) return;
  const v = value === undefined || value === null ? '' : String(value);
  if (input.value !== v) input.value = v;
}

/** Sets a check box unless it is focused. */
export function syncChecked(input, value) {
  if (!input) return;
  const v = !!value;
  if (input.checked !== v) input.checked = v;
}

/**
 * Groups a burst of 'input' events into one undo step: the first one of a burst is saved to
 * history, the rest are not, until the control commits (change / blur).
 * apply(value, { history }) is called for every input event.
 */
export function liveInput(input, apply, { event = 'input' } = {}) {
  let inBurst = false;
  input.addEventListener(event, () => {
    apply(input.type === 'checkbox' ? input.checked : input.value, { history: !inBurst });
    inBurst = true;
  });
  const end = () => (inBurst = false);
  input.addEventListener('change', end);
  input.addEventListener('blur', end);
  return input;
}

/** Parses a number input; null when it is not a number (the edit is then ignored). */
export function num(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// --------------------------------------------------------------------------------- toasts

let toastNode = null;
let toastTimer = 0;
/** One Spellforge toast at a time, gone after 3.5 s. */
export function toast(message) {
  if (typeof document === 'undefined') return;
  // Inside Spellforge its own toasts are used, so every notice looks the same.
  const sf = typeof window !== 'undefined' && window.spellforge;
  if (sf && typeof sf.toast === 'function') return void sf.toast(String(message));
  if (toastNode) toastNode.remove();
  clearTimeout(toastTimer);
  toastNode = el('div', { class: 'sf-toast', role: 'status', text: message });
  document.body.append(toastNode);
  toastTimer = setTimeout(() => {
    if (toastNode) toastNode.remove();
    toastNode = null;
  }, 3500);
}

// ------------------------------------------------------------------------------ image intake

export const BLANK = '/img/blank.png';
export const BLACK = '/img/black.png';
export const ACCEPT = '.png, .svg, .jpg, .jpeg, .bmp, .webp';
let customCount = 1;
/** Name for an uploaded frame or mask ("Uploaded Image (n)"); the count is shared, as before. */
export function nextCustomName() {
  return `Uploaded Image (${customCount++})`;
}

/**
 * Reads picked or dropped files as data URLs and hands each to `onImage`. Asks first when more
 * than nine files come at once. A file that cannot be read hands over the blank image.
 */
export function readFiles(files, onImage) {
  const list = [...(files || [])];
  if (!list.length) return;
  if (list.length > 9 && typeof confirm === 'function' && !confirm(`You are about to add ${list.length} images. Continue?`)) return;
  for (const file of list) {
    const reader = new FileReader();
    reader.onload = () => onImage(String(reader.result));
    reader.onerror = () => onImage(BLANK);
    reader.readAsDataURL(file);
  }
}

/**
 * Image URL as the editor loads it: a bare name is a file in /local_art/, a web address goes
 * through the CORS proxy unless the page has ?noproxy.
 */
export function imageUrlFor(url, { noProxy } = {}) {
  const u = String(url || '').trim();
  if (!u) return '';
  if (/^(data|blob):/i.test(u)) return u;
  if (!u.includes('http')) return `/local_art/${u}`;
  const skip = noProxy !== undefined ? noProxy : typeof location !== 'undefined' && new URLSearchParams(location.search).has('noproxy');
  return skip ? u : `https://corsproxy.io/?url=${encodeURIComponent(u)}`;
}

/**
 * A drop area: Card Conjurer's "Drag and drop" box with its file input. Drops are handled here
 * (and not passed on to the page's own drop handling).
 */
export function dropArea(onImage, { label = 'Drag and drop', legacy = '', multiple = true } = {}) {
  const input = el('input', { type: 'file', accept: ACCEPT, class: 'input', 'aria-label': 'File upload', multiple, dataset: legacy ? { oninput: legacy } : undefined });
  input.addEventListener('change', () => {
    readFiles(input.files, onImage);
    input.value = '';
  });
  const area = el('div', { class: 'padding drop-area' }, desc(label), input);
  const over = (e) => {
    e.preventDefault();
    e.stopPropagation();
    area.classList.add('hover');
  };
  area.addEventListener('dragenter', over);
  area.addEventListener('dragover', over);
  area.addEventListener('dragleave', (e) => {
    if (!area.contains(e.relatedTarget)) area.classList.remove('hover');
  });
  area.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    area.classList.remove('hover');
    const dt = e.dataTransfer;
    if (dt && dt.files && dt.files.length) readFiles(dt.files, onImage);
    else if (dt) {
      const url = dt.getData('text/uri-list') || dt.getData('text/plain');
      if (url) onImage(imageUrlFor(url.split('\n')[0]));
    }
  });
  return { area, input };
}

/** A "Via URL" box: Enter or leaving the box loads the address. */
export function urlInput(onImage, { placeholder = 'Via URL', legacy = '', type = 'url', toUrl = imageUrlFor } = {}) {
  const input = el('input', { type, placeholder, class: 'input', 'aria-label': placeholder, dataset: legacy ? { onchange: legacy } : undefined });
  input.addEventListener('change', () => {
    const v = input.value.trim();
    if (v) onImage(toUrl(v));
  });
  return input;
}

/** { width, height } of an image path through the engine's image cache, or null. */
export async function imageSize(store, path) {
  if (!path || !store || !store.engine || !store.engine.assets) return null;
  try {
    const img = await store.engine.assets.image(path);
    if (!img) return null;
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    return width > 0 && height > 0 ? { width, height } : null;
  } catch {
    return null;
  }
}

/** Thumbnail <img> source for a path (assets.url when the store offers it). */
export function assetUrl(store, path) {
  if (!path) return '';
  if (/^(data|blob):/i.test(path)) return path;
  try {
    if (store && store.assets && typeof store.assets.url === 'function') return store.assets.url(path) || path;
  } catch {
    /* fall through */
  }
  return path;
}

// -------------------------------------------------------------------------- frame layer math

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/**
 * Prepares a layer for the editor: bounds default to {} and the original bounds are kept the
 * first time (masks are drawn relative to them when the layer is moved or resized).
 * Returns true when the layer changed.
 */
export function ensureOgBounds(layer) {
  let changed = false;
  if (!layer.bounds || typeof layer.bounds !== 'object') {
    layer.bounds = {};
    changed = true;
  }
  if (layer.ogBounds === undefined || layer.ogBounds === null) {
    layer.ogBounds = clone(layer.bounds);
    changed = true;
  }
  return changed;
}

/** The Frame Image Editor's field values for a layer (px on the card, no margin offset). */
export function layerEditorValues(layer, card) {
  const b = (layer && layer.bounds) || {};
  const W = Number(card.width) || 2010;
  const H = Number(card.height) || 2814;
  const op = layer.opacity;
  return {
    x: Math.round((Number(b.x) || 0) * W),
    y: Math.round((Number(b.y) || 0) * H),
    width: Math.round((Number(b.width) || 1) * W),
    height: Math.round((Number(b.height) || 1) * H),
    opacity: op === undefined || op === null || op === '' ? 100 : Number(op),
    erase: !!layer.erase,
    preserveAlpha: !!layer.preserveAlpha,
    colorOverlayCheck: !!layer.colorOverlayCheck,
    colorOverlay: /^#[0-9a-f]{6}$/i.test(String(layer.colorOverlay || '')) ? layer.colorOverlay : '#000000',
    hslHue: Number(layer.hslHue) || 0,
    hslSaturation: Number(layer.hslSaturation) || 0,
    hslLightness: Number(layer.hslLightness) || 0,
  };
}

/**
 * Writes one Frame Image Editor field into a layer. Position and size are px on the card
 * (stored as fractions of its width / height). Returns false when the value is not usable.
 */
export function applyLayerField(layer, field, value, card) {
  const W = Number(card.width) || 2010;
  const H = Number(card.height) || 2814;
  switch (field) {
    case 'x':
    case 'width':
    case 'y':
    case 'height': {
      const n = num(value);
      if (n === null) return false;
      ensureOgBounds(layer);
      layer.bounds[field] = n / (field === 'x' || field === 'width' ? W : H);
      return true;
    }
    case 'opacity': {
      const n = num(value);
      if (n === null) return false;
      layer.opacity = Math.max(0, Math.min(100, n));
      return true;
    }
    case 'hslHue':
    case 'hslSaturation':
    case 'hslLightness': {
      const n = num(value);
      if (n === null) return false;
      const lim = field === 'hslHue' ? 180 : 100;
      layer[field] = Math.max(-lim, Math.min(lim, Math.round(n)));
      return true;
    }
    case 'erase':
    case 'preserveAlpha':
    case 'colorOverlayCheck':
      layer[field] = !!value;
      return true;
    case 'colorOverlay':
      layer.colorOverlay = String(value);
      return true;
    default:
      return false;
  }
}

/** Removes every mask with that name from a layer; true when one was removed. */
export function removeMaskByName(layer, name) {
  const before = (layer.masks || []).length;
  layer.masks = (layer.masks || []).filter((m) => m.name !== name);
  return layer.masks.length !== before;
}

/** Textbox Editor values for a text box (px, no margin offset). */
export function textboxEditorValues(box, card) {
  const W = Number(card.width) || 2010;
  const H = Number(card.height) || 2814;
  return {
    x: Math.round((Number(box.x) || 0) * W),
    y: Math.round((Number(box.y) || 0) * H),
    width: Math.round((Number(box.width) || 1) * W),
    height: Math.round((Number(box.height) || 1) * H),
  };
}

// ------------------------------------------------------------------------------- frame editor

const fe = { root: null, store: null, layer: null, index: -1, inputs: {}, masks: null };

let handEditHook = null;
/**
 * The frame tab registers what a hand edit of the layers does (auto-frame off for the card).
 * hook(card, store) runs inside the same store.update as the edit, so both are one undo step.
 */
export function onFrameHandEdit(fn) {
  handEditHook = typeof fn === 'function' ? fn : null;
}

const sameLayer = (a, b) => !!a && !!b && a.name === b.name && a.src === b.src;

/**
 * Where the edited layer is now. Undo, redo and auto-frame put new layer objects on the card,
 * so a layer at the same place with the same name and picture is still the edited one.
 */
function feLayerIndex() {
  const frames = (fe.store && fe.store.card && fe.store.card.frames) || [];
  if (!fe.layer) return -1;
  let i = frames.indexOf(fe.layer);
  if (i < 0 && sameLayer(frames[fe.index], fe.layer)) {
    i = fe.index;
    fe.layer = frames[i];
  }
  if (i >= 0) fe.index = i;
  return i;
}

function feEdit(fn, extra = {}) {
  const i = feLayerIndex();
  if (i < 0) return closeFrameLayerEditor();
  const store = fe.store;
  edit(store, (card) => {
    if (handEditHook) handEditHook(card, store);
    fn(card.frames[i], card);
  }, PARTS.frames, extra);
  feLayerIndex();
  return undefined;
}

function buildFrameEditor(root) {
  const numIn = (id, label, attrs = {}) => el('input', { id, class: 'input', type: 'number', step: '1', 'aria-label': label, ...attrs });
  const i = fe.inputs;
  i.x = numIn('frame-editor-x', 'X');
  i.y = numIn('frame-editor-y', 'Y');
  i.width = numIn('frame-editor-width', 'Width');
  i.height = numIn('frame-editor-height', 'Height');
  i.opacity = numIn('frame-editor-opacity', 'Opacity', { min: '0', max: '100' });
  const erase = checkbox('Erase Card', 'frame-editor-erase');
  const alpha = checkbox('Preserve Alpha', 'frame-editor-alpha');
  const overlay = checkbox('Color Overlay', 'frame-editor-color-overlay-check');
  i.erase = erase.input;
  i.preserveAlpha = alpha.input;
  i.colorOverlayCheck = overlay.input;
  i.colorOverlay = el('input', { id: 'frame-editor-color-overlay', class: 'input', type: 'color', value: '#000000', 'aria-label': 'Overlay color' });
  const hsl = [];
  for (const [key, id, label, lim] of [
    ['hslHue', 'hue', 'Hue', 180],
    ['hslSaturation', 'saturation', 'Saturation', 100],
    ['hslLightness', 'lightness', 'Lightness', 100],
  ]) {
    const range = el('input', { id: `frame-editor-hsl-${id}-slider`, class: 'input', type: 'range', min: -lim, max: lim, step: '1', value: '0', 'aria-label': `HSL ${label} Slider` });
    const box = el('input', { id: `frame-editor-hsl-${id}`, class: 'input', type: 'number', min: -lim, max: lim, step: '1', value: '0', 'aria-label': `HSL ${label} Value` });
    // The slider and its number box show the same value; the layer changes when either commits.
    range.addEventListener('input', () => (box.value = range.value));
    box.addEventListener('input', () => (range.value = box.value));
    for (const c of [range, box]) c.addEventListener('change', () => feEdit((layer) => applyLayerField(layer, key, c.value, fe.store.card)));
    i[key] = box;
    i[`${key}Slider`] = range;
    hsl.push(range, box);
  }
  for (const key of ['x', 'y', 'width', 'height', 'opacity']) {
    i[key].addEventListener('change', () => feEdit((layer, card) => applyLayerField(layer, key, i[key].value, card)));
  }
  for (const key of ['erase', 'preserveAlpha', 'colorOverlayCheck']) {
    i[key].addEventListener('change', () => feEdit((layer) => applyLayerField(layer, key, i[key].checked)));
  }
  i.colorOverlay.addEventListener('change', () => feEdit((layer) => applyLayerField(layer, 'colorOverlay', i.colorOverlay.value)));

  fe.masks = el('select', { id: 'frame-editor-masks', class: 'input margin-bottom', 'aria-label': 'Frame editor masks' });
  const removeMask = button('Remove mask', { dataset: { onclick: 'frameElementMaskRemoved()' } });
  removeMask.addEventListener('click', () => {
    const opt = fe.masks.selectedOptions[0];
    if (!opt || opt.disabled) return;
    const name = opt.value;
    feEdit((layer) => removeMaskByName(layer, name));
    fillMaskSelect();
  });
  const upload = dropArea(
    (src) => {
      const name = nextCustomName();
      feEdit((layer) => {
        layer.masks = layer.masks || [];
        layer.masks.push({ name, src, noThumb: true });
      });
      fillMaskSelect();
    },
    { label: 'Drag and drop masks to add', legacy: 'uploadFiles uploadMaskOption' },
  );

  const field = (label, ...controls) => el('div', {}, label ? el('h5', { class: 'input-description', text: label }) : null, ...controls);
  const close = el('h2', { class: 'frame-element-editor-close', text: 'X', role: 'button', tabindex: '0', 'aria-label': 'Close' });
  close.addEventListener('click', closeFrameLayerEditor);
  close.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && closeFrameLayerEditor());
  root.classList.add('frame-element-editor');
  root.replaceChildren(
    el('h2', { class: 'frame-element-editor-title', text: 'Frame Image Editor' }),
    close,
    field('X', i.x),
    field('Y', i.y),
    field('Width', i.width),
    field('Height', i.height),
    field('Opacity', i.opacity),
    field('Erase', erase.label),
    field('Blending Mode', alpha.label),
    field('', overlay.label, i.colorOverlay),
    field('HSL Adjustments', ...hsl),
    field('Select and remove masks', fe.masks, removeMask),
    upload.area,
  );
}

function fillMaskSelect() {
  if (!fe.masks) return;
  const layer = fe.layer;
  const opts = [[null, 'None Selected']];
  for (const m of (layer && layer.masks) || []) opts.push([String(m.name), String(m.name)]);
  fillSelect(fe.masks, opts);
  fe.masks.selectedIndex = 0;
}

function syncFrameEditor() {
  if (!fe.root || !fe.layer || !fe.store) return;
  if (feLayerIndex() < 0) return closeFrameLayerEditor();
  const v = layerEditorValues(fe.layer, fe.store.card);
  const i = fe.inputs;
  for (const k of ['x', 'y', 'width', 'height', 'opacity', 'colorOverlay', 'hslHue', 'hslSaturation', 'hslLightness']) syncValue(i[k], v[k]);
  for (const k of ['hslHue', 'hslSaturation', 'hslLightness']) syncValue(i[`${k}Slider`], v[k]);
  for (const k of ['erase', 'preserveAlpha', 'colorOverlayCheck']) syncChecked(i[k], v[k]);
  const names = ((fe.layer.masks || []).map((m) => String(m.name))).join('\n');
  if (fe.masks.dataset.names !== names) {
    fe.masks.dataset.names = names;
    fillMaskSelect();
  }
  return undefined;
}

/** Opens the Frame Image Editor for card.frames[index]. */
export function openFrameLayerEditor(store, index) {
  const root = fe.root || document.getElementById('frame-element-editor');
  if (!root || !store || !store.card || !Array.isArray(store.card.frames)) return;
  if (!fe.root) mountPopups(store);
  fe.store = store;
  const layer = store.card.frames[index];
  if (!layer) return;
  fe.layer = layer;
  fe.index = index;
  // Bounds and the original bounds are recorded the first time a layer is opened.
  if (!layer.bounds || layer.ogBounds === undefined || layer.ogBounds === null) {
    edit(store, (card) => ensureOgBounds(card.frames[index]), {}, { history: false, source: 'view' });
  }
  fe.masks.dataset.names = '';
  syncFrameEditor();
  root.classList.add('opened');
}

export function closeFrameLayerEditor() {
  if (fe.root) fe.root.classList.remove('opened');
  fe.layer = null;
  fe.index = -1;
}

// ----------------------------------------------------------------------------- textbox editor

const te = { root: null, store: null, key: null, inputs: {} };

function buildTextboxEditor(root) {
  const i = te.inputs;
  const field = (label, input) => el('div', {}, el('h5', { class: 'input-description', text: label }), input);
  for (const k of ['x', 'y', 'width', 'height']) {
    i[k] = el('input', { id: `textbox-editor-${k}`, class: 'input', type: 'number', step: '1', 'aria-label': k === 'x' || k === 'y' ? k.toUpperCase() : k[0].toUpperCase() + k.slice(1) });
    i[k].addEventListener('change', () => {
      const n = num(i[k].value);
      const key = te.key;
      if (n === null || !te.store || !te.store.card.text || !te.store.card.text[key]) return;
      edit(te.store, (card) => {
        const box = card.text && card.text[key];
        if (box) box[k] = n / (k === 'x' || k === 'width' ? Number(card.width) || 2010 : Number(card.height) || 2814);
      }, PARTS.text);
    });
  }
  const close = el('h2', { class: 'textbox-editor-close', text: 'X', role: 'button', tabindex: '0', 'aria-label': 'Close' });
  close.addEventListener('click', closeTextboxEditor);
  close.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && closeTextboxEditor());
  root.classList.add('textbox-editor');
  root.replaceChildren(
    el('h2', { class: 'textbox-editor-title', text: 'Textbox Editor' }),
    close,
    field('X', i.x),
    field('Y', i.y),
    field('Width', i.width),
    field('Height', i.height),
  );
}

function syncTextboxEditor() {
  if (!te.root || !te.store || te.key === null) return;
  const box = te.store.card && te.store.card.text && te.store.card.text[te.key];
  if (!box) return closeTextboxEditor();
  const v = textboxEditorValues(box, te.store.card);
  for (const k of ['x', 'y', 'width', 'height']) syncValue(te.inputs[k], v[k]);
  return undefined;
}

/** Opens the Textbox Editor for a text box key (default: the selected box). */
export function openTextboxEditor(store, key = store && store.selectedText) {
  const root = te.root || document.getElementById('textbox-editor');
  if (!root || !store || !store.card || !store.card.text) return;
  if (!te.root) mountPopups(store);
  let k = key;
  if (typeof k === 'number') k = Object.keys(store.card.text)[k];
  if (k === undefined || k === null || !store.card.text[k]) k = Object.keys(store.card.text)[0];
  if (k === undefined) return;
  te.store = store;
  te.key = k;
  syncTextboxEditor();
  root.classList.add('opened');
}

export function closeTextboxEditor() {
  if (te.root) te.root.classList.remove('opened');
  te.key = null;
}

// ------------------------------------------------------------------------------------ mount

let mountedStore = null;
/**
 * Fills #frame-element-editor and #textbox-editor (found by id wherever they are; Spellforge's
 * shell moves them to <body>). Safe to call more than once.
 */
export function mountPopups(store) {
  if (typeof document === 'undefined') return;
  fe.store = fe.store || store;
  te.store = te.store || store;
  if (!fe.root) {
    const root = document.getElementById('frame-element-editor');
    if (root) {
      fe.root = root;
      buildFrameEditor(root);
    }
  }
  if (!te.root) {
    const root = document.getElementById('textbox-editor');
    if (root) {
      te.root = root;
      buildTextboxEditor(root);
    }
  }
  if (store && mountedStore !== store && typeof store.on === 'function') {
    mountedStore = store;
    // store.selectFrameLayer(i) and compat's window.textboxEditor() open these popups.
    store.hooks = store.hooks || {};
    store.hooks.selectFrameLayer = (index) => openFrameLayerEditor(store, Number(index));
    store.hooks.textboxEditor = (key) => openTextboxEditor(store, key);
    store.on('change', () => {
      if (fe.root && fe.root.classList.contains('opened')) syncFrameEditor();
      if (te.root && te.root.classList.contains('opened')) syncTextboxEditor();
    });
  }
}

/** Module entry: popups need no container of their own. */
export function mount(_container, store) {
  mountPopups(store);
}

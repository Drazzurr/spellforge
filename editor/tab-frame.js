/**
 * Spellforge editor (EDITOR-B): the Frame tab (#creator-menu-frame).
 *
 * Auto-frame block (per-card style, Nyx option), frame group / pack selects from the catalog,
 * pack search, Load Frame Version + auto-load, frame and mask pickers with lazily loaded
 * thumbnails, the Add buttons (and double-click shortcuts), the layer list (drag to reorder,
 * click to edit, X to remove), custom frame upload, rounded corners, guidelines and
 * transparency highlight.
 *
 * Auto-frame keeps Spellforge's rules: the style is per card (card.sfAutoFrame); older cards
 * with special layouts or hand-built layers get 'false'; a hand edit of the layers turns it off
 * for that card (with a notice); colour pips, transform icons and holo stamps survive rebuilds;
 * nothing changes when the rebuild would give the same layers.
 */
import {
  getPack,
  packsForVersion,
  layersForFrame,
  inheritStretch,
  frameThumb,
  applyFrameVersionDetailed,
  autoFrameStyles,
  frameStyleConfig,
  autoFrameCard,
  autoFrameInputs,
} from '../engine/catalog/index.js';
import {
  PARTS,
  edit,
  redrawOnly,
  getSetting,
  setSetting,
  el,
  desc,
  block,
  grid,
  button,
  checkbox,
  select,
  fillSelect,
  collapsible,
  syncChecked,
  toast,
  dropArea,
  urlInput,
  imageSize,
  assetUrl,
  nextCustomName,
  BLACK,
  mountPopups,
  onFrameHandEdit,
  openFrameLayerEditor,
} from './popups.js';

// ------------------------------------------------------------------------------- pure helpers

/** The Add buttons: id, label, extra masks. */
export const ADD_BUTTONS = Object.freeze([
  ['addToFull', 'Add Frame to Card', []],
  ['addToRightHalf', 'Add Frame to Card (Right Half)', [{ src: '/img/frames/maskRightHalf.png', name: 'Right Half' }]],
  ['addToLeftHalf', 'Add Frame to Card (Left Half)', [{ src: '/img/frames/maskLeftHalf.png', name: 'Left Half' }]],
  ['addToMiddleThird', 'Add Frame to Card (Middle Third)', [{ src: '/img/frames/maskMiddleThird.png', name: 'Middle Third' }]],
  ['addToTopHalf', 'Add Frame to Card (Top Half)', [{ src: '/img/frames/maskTopHalf.png', name: 'Top Half' }]],
  ['addToBottomHalf', 'Add Frame to Card (Bottom Half)', [{ src: '/img/frames/maskBottomHalf.png', name: 'Bottom Half' }]],
]);
const extraMasksFor = (id) => JSON.parse(JSON.stringify((ADD_BUTTONS.find((b) => b[0] === id) || ADD_BUTTONS[0])[2]));

/** Which Add button a double click with these modifier keys means. */
export function doubleClickTarget(e) {
  if (e && e.shiftKey) return 'addToRightHalf';
  if (e && e.ctrlKey) return 'addToLeftHalf';
  if (e && e.altKey) return 'addToMiddleThird';
  return 'addToFull';
}

/** Moves list[from] to position `to` (in place). Returns the list. */
export function moveItem(list, from, to) {
  if (!Array.isArray(list) || from === to || from < 0 || from >= list.length) return list;
  const t = Math.max(0, Math.min(list.length - 1, to));
  const [item] = list.splice(from, 1);
  list.splice(t, 0, item);
  return list;
}

/**
 * Index of the row under a pointer: rows are [{ top, bottom }] in list order. Above the first
 * row is 0, below the last row is the last index.
 */
export function indexAtY(rows, y) {
  if (!rows.length) return -1;
  if (y < rows[0].top) return 0;
  for (let i = 0; i < rows.length; i++) if (y >= rows[i].top && y < rows[i].bottom) return i;
  return rows.length - 1;
}

const SPECIAL_LAYOUT = /transform|modal|dfc|saga|planeswalker|battle|split|fuse|aftermath|flip|room|class|case|level|mutate|token|emblem|meld/i;
const HAND_BUILT_SRC = /\/transform\/|\/modal\/|\/ciPips\//;

/** True for a card saved before per-card auto-frame that must not get it (special layouts, hand-built layers). */
export function legacyAutoFrameOff(card) {
  if (!card) return false;
  if (SPECIAL_LAYOUT.test(String(card.version || ''))) return true;
  if ((card.frames || []).some((f) => f && HAND_BUILT_SRC.test(String(f.src || '')))) return true;
  return !!(card.sfFrameStyle || card.sfDFC);
}

/** The auto-frame style that applies to a card: its own, else 'false' for legacy special cards, else the default. */
export function effectiveAutoFrame(card, fallback = 'false') {
  if (card && typeof card.sfAutoFrame === 'string') return card.sfAutoFrame;
  if (legacyAutoFrameOff(card)) return 'false';
  return fallback == null ? 'false' : String(fallback);
}

/** What an auto-frame rebuild depends on (colours, mana, type, P/T, second mana cost, style, Nyx). */
export function autoFrameSignature(card, style, alwaysNyx) {
  if (!card) return '';
  const i = autoFrameInputs(card);
  return JSON.stringify([style, !!alwaysNyx, i.colors, i.manaCost, i.typeLine, i.power, i.manaCost2]);
}

/**
 * Whether a change should rebuild the frame: only with a real style, and only when something
 * auto-frame reads changed since the last check (prev null = first look at this card: no rebuild).
 */
export function autoFrameTrigger(prevSig, card, style, alwaysNyx) {
  const sig = autoFrameSignature(card, style, alwaysNyx);
  const rebuild = prevSig !== null && prevSig !== undefined && sig !== prevSig && !!frameStyleConfig(style);
  return { sig, rebuild };
}

/** The layer list's label: frame name, then its masks' names. */
export function layerLabel(layer) {
  return [layer && layer.name, ...((layer && layer.masks) || []).map((m) => m && m.name)].filter((x) => x !== undefined && x !== null).join(', ');
}

const isData = (s) => /^(data|blob):/i.test(String(s || ''));
/** Thumbnails of a layer in the layer list: { frame, mask } paths. */
export function layerThumbs(layer) {
  const src = String((layer && layer.src) || '');
  const frame = !src || layer.noThumb || src.includes('/img/black.png') || isData(src) ? src : src.replace('.png', 'Thumb.png');
  const m = layer && layer.masks && layer.masks[0];
  let mask = BLACK;
  if (m && m.src && !String(m.src).includes('/img/frames/mask')) mask = m.noThumb || isData(m.src) ? m.src : String(m.src).replace('.png', 'Thumb.png');
  return { frame, mask };
}

/** Thumbnail of a frame in the picker. */
export function pickerThumb(frame) {
  if (!frame) return '';
  if (isData(frame.src)) return frame.src;
  return frame.thumb || frameThumb(frame) || frame.src;
}

/** Mask picker options of a frame: [{ name, thumb, maskIndex }] in picker order. */
export function maskOptions(frame) {
  if (!frame) return [];
  const out = [];
  const shift = frame.noDefaultMask ? 1 : 0;
  if (!shift) out.push({ name: 'No Mask', thumb: BLACK, maskIndex: 0 });
  (frame.masks || []).forEach((m, i) => {
    const src = String(m.src || '');
    out.push({ name: m.name, thumb: m.noThumb || isData(src) ? src : src.replace('.png', 'Thumb.png').replace('.svg', 'Thumb.png'), maskIndex: i + 1 - shift });
  });
  return out;
}

/** "(Selected: frame, mask)" under the pickers. */
export function selectedPreviewText(frame, maskIndex) {
  if (!frame) return '';
  const opt = maskOptions(frame).find((o) => o.maskIndex === maskIndex);
  return `(Selected: ${frame.name}, ${opt ? opt.name : 'No Mask'})`;
}

/** A cheap signature of the layer list (names, mask names, start and end of each source). */
export function frameListSignature(frames) {
  return (frames || [])
    .map((f) => {
      const s = String((f && f.src) || '');
      return [f && f.name, s.length, s.slice(0, 80), s.slice(-40), ((f && f.masks) || []).map((m) => `${m && m.name}:${String((m && m.src) || '').slice(-40)}`).join(';')].join('|');
    })
    .join('\n');
}

/**
 * Pack search entries from the catalog: [{ label, packId, groupId }], one per pack id. A name
 * used by more than one pack gets the sub-heading it is listed under in its group (or the
 * group's name), and the pack id when even that repeats.
 */
export function packSearchIndex(cat) {
  const seen = new Map();
  const count = (map, k) => map.set(k, (map.get(k) || 0) + 1);
  const names = new Map();
  for (const g of (cat && cat.groups) || []) {
    if (g.heading) continue;
    let section = '';
    for (const p of g.packs || []) {
      if (!p.id) {
        section = String(p.name || '').trim();
        continue;
      }
      if (seen.has(p.id) || !cat.packs[p.id]) continue;
      const name = String(p.name).trim();
      seen.set(p.id, { name, packId: p.id, groupId: g.id, groupName: String(g.name), where: section || String(g.name) });
      count(names, name);
    }
  }
  const entries = [...seen.values()].map((e) => ({ ...e, label: names.get(e.name) > 1 ? `${e.name} (${e.where})` : e.name }));
  const relabel = (list, next) => {
    const seenLabels = new Map();
    for (const e of list) count(seenLabels, e.label);
    return list.map((e) => (seenLabels.get(e.label) > 1 ? { ...e, label: next(e) } : e));
  };
  let out = relabel(entries, (e) => (e.where === e.groupName ? `${e.label} [${e.packId}]` : `${e.name} (${e.where}, ${e.groupName})`));
  out = relabel(out, (e) => `${e.label} [${e.packId}]`);
  return out.map((e) => ({ label: e.label, packId: e.packId, groupId: e.groupId }));
}

/** Whether a pack's Load Frame Version button does anything. */
export const versionEnabled = (pack) => !!(pack && pack.versionButton !== false && pack.version && pack.version.kind !== 'none');

/** Replaces target's own fields with source's, keeping target's object (and `keep` fields). */
export function assignCard(target, source, keep = []) {
  for (const k of Object.keys(target)) if (!keep.includes(k) && !(k in source)) delete target[k];
  for (const [k, v] of Object.entries(source)) if (!keep.includes(k)) target[k] = v;
  return target;
}

/** Headings in the auto-frame menu, before these style ids. */
const AUTO_HEADINGS = { JapanShowcase: 'Showcase frames', Adventure: 'Alternative Layouts', M15RegularNew: 'Redone frames', Circuit: 'Custom frames' };
export function autoFrameMenu() {
  const out = [['false', 'Disabled']];
  for (const s of autoFrameStyles()) {
    if (AUTO_HEADINGS[s.id]) out.push([null, AUTO_HEADINGS[s.id]]);
    out.push([s.id, s.label]);
  }
  return out;
}

// ------------------------------------------------------------------------------------ state

const resolveCatalog = (r) => (r && r.catalog && r.catalog.packs ? r.catalog : r);

/** The tab's state (also the compat layer's view of `availableFrames` and friends). */
export const frameState = {
  store: null,
  catalog: null,
  groupId: null,
  packId: null,
  pack: null,
  availableFrames: [],
  uploaded: [],
  selectedFrameIndex: 0,
  selectedMaskIndex: 0,
  replacementMasks: {},
  savedText: {},
};
const st = frameState;
const ui = {};
const priv = { loads: 0, noticeAt: 0, autoSig: null, autoTimer: 0, applying: 0, listSig: null, observer: null, lastFrameClick: { i: -1, t: 0 }, lastMaskClick: { i: -1, t: 0 }, searchIndex: [] };

const autoDefault = (store) => getSetting(store, 'autoFrame', 'false');
const alwaysNyx = (store) => getSetting(store, 'alwaysNyx', true) !== false && getSetting(store, 'alwaysNyx', true) !== 'false';
const autoLoad = (store) => {
  const v = getSetting(store, 'autoLoadFrameVersion', true);
  return v !== false && v !== 'false';
};

// --------------------------------------------------------------------------- auto-frame rules

/**
 * What a hand edit of the layers does, inside the edit's own store.update (one undo step):
 * tells Spellforge's modules, and turns auto-frame off for this card so the change stays
 * (with a notice at most every 20 s). Automatic layer changes (auto-frame, frame versions,
 * layers re-listed by a loading card) never call it.
 */
function handEditHook(card, store) {
  if (typeof document !== 'undefined' && typeof CustomEvent === 'function') document.dispatchEvent(new CustomEvent('spellforge:frame-hand-edit'));
  if (!card || card.sfFrameStyle) return;
  if (effectiveAutoFrame(card, autoDefault(store)) === 'false') return;
  clearTimeout(priv.autoTimer); // a rebuild queued by the last keystroke
  card.sfAutoFrame = 'false';
  setSetting(store, 'autoFrame', 'false');
  if (ui.auto) ui.auto.value = 'false';
  if (Date.now() - priv.noticeAt > 20000) {
    priv.noticeAt = Date.now();
    toast('Auto-frame is now off for this card, so your frame changes stay. Turn it back on under "Automatically update frame".');
  }
}

/** A hand edit of the layers made elsewhere (compat: Spellforge's modules). */
export function frameEditedByHand(store = st.store) {
  if (store && store.card) handEditHook(store.card, store);
}

/**
 * Rebuilds the card's layers with its auto-frame style. Returns true when the layers changed.
 * Text-triggered rebuilds join the text edit's undo step (history false).
 */
export function runAutoFrame(store = st.store, { history = false } = {}) {
  if (!store || !store.card) return false;
  const card = store.card;
  const style = effectiveAutoFrame(card, autoDefault(store));
  const nyx = alwaysNyx(store);
  if (!frameStyleConfig(style)) return false;
  // JS, not the Rust core: this runs after every text edit, where a call into WebAssembly costs
  // about 0.3 ms against 0.02 ms in JS (the card crosses as JSON). Same result (rust/tools/diff-autoframe.mjs).
  const next = autoFrameCard(card, style, { alwaysNyx: nyx });
  if (next === card) {
    priv.autoSig = autoFrameSignature(card, style, nyx);
    return false;
  }
  const ptText = next.text && next.text.pt ? next.text.pt.text : undefined;
  const ptChanged = !!(card.text && card.text.pt && ptText !== undefined && card.text.pt.text !== ptText);
  priv.applying++;
  try {
    edit(
      store,
      (c) => {
        c.frames = next.frames;
        if (ptChanged && c.text && c.text.pt) c.text.pt.text = ptText;
      },
      { frames: true, text: ptChanged },
      { history, source: 'auto-frame' },
    );
  } finally {
    priv.applying--;
  }
  priv.autoSig = autoFrameSignature(store.card, style, nyx);
  return true;
}

/** The auto-frame select changed (compat: window.setAutoFrame). */
export function setAutoFrameStyle(store = st.store, value) {
  if (!store || !store.card) return;
  const v = value === undefined || value === null ? (ui.auto ? ui.auto.value : 'false') : String(value);
  clearTimeout(priv.autoTimer);
  priv.applying++;
  try {
    edit(store, (card) => {
      card.sfAutoFrame = v;
    }, {}, { history: true, source: 'auto-frame' });
  } finally {
    priv.applying--;
  }
  setSetting(store, 'autoFrame', v);
  if (v === 'false') return;
  setSetting(store, 'autoLoadFrameVersion', true);
  syncChecked(ui.autoLoad, true);
  runAutoFrame(store, { history: false });
  // The style's own frame pack, whose frame version then applies (when it is another pack).
  const cfg = frameStyleConfig(v);
  if (cfg && st.catalog && getPack(st.catalog, cfg.pack) && st.packId !== cfg.pack) {
    showPack(cfg.pack, cfg.group);
    loadPack(cfg.pack, { applyVersion: autoLoad(store) });
  }
}

function scheduleAutoFrame(store) {
  clearTimeout(priv.autoTimer);
  const loads = priv.loads;
  priv.autoTimer = setTimeout(() => {
    if (priv.loads !== loads) return; // another card was opened meanwhile
    // Spellforge's two-sided cards wrap window.autoFrame (they rebuild their own way).
    const g = typeof window !== 'undefined' ? window.autoFrame : null;
    if (typeof g === 'function') g();
    else runAutoFrame(store);
  }, 500);
}

// ------------------------------------------------------------------------------ packs, picker

function groupOf(id) {
  return ((st.catalog && st.catalog.groups) || []).find((g) => !g.heading && g.id === id) || null;
}

function fillGroupSelect() {
  const opts = [];
  for (const g of (st.catalog && st.catalog.groups) || []) opts.push(g.heading ? [null, g.name] : [g.id, g.name]);
  fillSelect(ui.group, opts);
}

function fillPackSelect(groupId) {
  const g = groupOf(groupId);
  const opts = [];
  for (const p of (g && g.packs) || []) opts.push(p.id && st.catalog.packs[p.id] ? [p.id, p.name] : [null, p.name]);
  fillSelect(ui.pack, opts);
}

/** Shows a group and pack in the selects without loading anything. */
function showPack(packId, groupId) {
  const pack = getPack(st.catalog, packId);
  const gid = groupId && groupOf(groupId) ? groupId : pack && pack.group;
  if (gid && gid !== st.groupId) {
    st.groupId = gid;
    ui.group.value = gid;
    fillPackSelect(gid);
  }
  if (packId) ui.pack.value = packId;
}

/** Loads a frame group: its pack list, then its first pack (compat: group script). */
export function loadGroup(groupId, { applyVersion = autoLoad(st.store) } = {}) {
  if (!st.catalog || !groupOf(groupId)) return Promise.resolve(false);
  st.groupId = groupId;
  ui.group.value = groupId;
  fillPackSelect(groupId);
  const first = [...ui.pack.options].find((o) => !o.disabled);
  if (!first) return Promise.resolve(false);
  ui.pack.value = first.value;
  return loadPack(first.value, { applyVersion });
}

/** Loads a frame pack into the picker; applies its frame version when asked and possible. */
export function loadPack(packId, { applyVersion = autoLoad(st.store) } = {}) {
  const pack = getPack(st.catalog, packId);
  if (!pack) return Promise.resolve(false);
  st.packId = packId;
  st.pack = pack;
  if (ui.pack.value !== packId) {
    const g = groupOf(st.groupId);
    showPack(packId, g && g.packs.some((p) => p.id === packId) ? st.groupId : pack.group);
  }
  st.availableFrames = [...pack.frames, ...st.uploaded];
  ui.loadVersion.disabled = !versionEnabled(pack);
  renderFramePicker(0);
  if (applyVersion && versionEnabled(pack)) return applyFrameVersion();
  return Promise.resolve(false);
}

/** The compat layer's loadScript for frame data: '/js/frames/group<ID>.js', '/js/frames/pack<ID>.js'. */
export async function handleScript(path) {
  const m = /\/js\/frames\/(group|pack)([^/]+?)\.js(?:[?#].*)?$/.exec(String(path || ''));
  if (!m) return false;
  if (!st.catalog && st.store && st.store.catalog) st.catalog = resolveCatalog(await st.store.catalog);
  if (!st.catalog || !ui.group) return false;
  if (m[1] === 'group') {
    await loadGroup(m[2]);
    return true;
  }
  await loadPack(m[2]);
  return true;
}

/** The watermark tab's left colour choice (a version takes it when the card's is 'none'). */
function watermarkLeftChoice() {
  const s = typeof document !== 'undefined' && document.getElementById('watermark-left');
  return s && s.value ? s.value : '#b79d58';
}

/** Card image sizes a frame version fits (art, set symbol, watermark). */
async function cardImageSizes(store) {
  const c = store.card;
  const [art, setSymbol, watermark] = await Promise.all([imageSize(store, c.artSource), imageSize(store, c.setSymbolSource), imageSize(store, c.watermarkSource)]);
  const sizes = {};
  if (art) sizes.art = art;
  if (setSymbol) sizes.setSymbol = setSymbol;
  if (watermark) sizes.watermark = watermark;
  return sizes;
}

/** Load Frame Version for the selected pack. Resolves true when the card changed. */
export async function applyFrameVersion(pack = st.pack) {
  const store = st.store;
  if (!store || !versionEnabled(pack)) return false;
  const sizes = await cardImageSizes(store);
  let result = null;
  // The version is replayed on the card as it is now (the image sizes were the only wait).
  edit(store, (card) => {
    result = applyFrameVersionDetailed(card, pack, {
      sizes,
      preserveArtPosition: !!getSetting(store, 'preserveArtPosition', false),
      savedText: store.savedText || st.savedText,
      newCollectorStyle: !!getSetting(store, 'enableNewCollectorStyle', false),
      collectorInfo: getSetting(store, 'enableCollectorInfo', true) !== false,
      watermarkLeft: watermarkLeftChoice(),
      spellforgeFixes: true,
      catalog: st.catalog,
    });
    // A frame version never changes the layers; the card keeps its own layer objects.
    assignCard(card, result.card, ['frames']);
  }, PARTS.all, { source: 'load-version' });
  if (!result) return false;
  store.replacementMasks = st.replacementMasks = result.replacementMasks || {};
  for (const type of result.addTextbox || []) {
    if (typeof store.addTextbox === 'function') store.addTextbox(type);
    else if (typeof window !== 'undefined' && typeof window.addTextbox === 'function') window.addTextbox(type);
  }
  if (result.stopped) toast(`This frame version could not be loaded completely: ${result.stopped}.`);
  return true;
}

/**
 * Applies a pack's frame version from outside the tab (My Frames, spellforgeEditor.loadFrameVersion):
 * the pickers first switch to that pack, as they did when the old app loaded the pack's script and
 * pressed Load Frame Version.
 */
export async function loadFrameVersionOf(pack) {
  const id = pack && pack.id;
  if (id && id !== st.packId && st.catalog && getPack(st.catalog, id) && ui.pack) await loadPack(id, { applyVersion: false });
  return applyFrameVersion(id && st.catalog && getPack(st.catalog, id) ? getPack(st.catalog, id) : pack);
}

// ---------------------------------------------------------------------------- picker DOM

/**
 * Loads a picker thumbnail once it comes near the visible area (the viewport, so it works
 * whether the picker or the panel scrolls; hidden tabs load nothing).
 */
function lazyImage(img, src) {
  img.decoding = 'async';
  img.alt = '';
  if (typeof IntersectionObserver === 'undefined') {
    img.loading = 'lazy';
    img.src = src;
    return;
  }
  if (!priv.observer) {
    priv.observer = new IntersectionObserver(
      (entries, obs) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          obs.unobserve(e.target);
          const im = e.target;
          if (im.dataset.src) {
            im.src = im.dataset.src;
            delete im.dataset.src;
          }
        }
      },
      { root: null, rootMargin: '300px 0px' },
    );
  }
  img.dataset.src = src;
  priv.observer.observe(img);
}

function renderFramePicker(selectIndex = 0) {
  if (priv.observer) priv.observer.disconnect();
  priv.observer = null;
  const frag = document.createDocumentFragment();
  st.availableFrames.forEach((f, i) => {
    const img = el('img');
    const opt = el('div', { class: 'frame-option sf-thumb-loading', dataset: { index: String(i) }, title: String(f.name || ''), role: 'button', tabindex: '0', 'aria-label': String(f.name || '') }, img);
    img.addEventListener('load', () => opt.classList.remove('sf-thumb-loading'));
    img.addEventListener('error', () => opt.classList.add('hidden'));
    frag.append(opt);
    lazyImage(img, assetUrl(st.store, pickerThumb(f)));
  });
  ui.framePicker.replaceChildren(frag);
  ui.framePicker.scrollTop = 0;
  priv.lastFrameClick = { i: -1, t: 0 };
  selectFrame(Math.min(selectIndex, Math.max(0, st.availableFrames.length - 1)));
}

function selectFrame(i) {
  st.selectedFrameIndex = i;
  for (const o of ui.framePicker.querySelectorAll('.frame-option.selected')) o.classList.remove('selected');
  const opt = ui.framePicker.querySelector(`.frame-option[data-index="${i}"]`);
  if (opt) opt.classList.add('selected');
  const frame = st.availableFrames[i];
  const frag = document.createDocumentFragment();
  for (const m of maskOptions(frame)) {
    const img = el('img', { alt: '', decoding: 'async' });
    const o = el('div', { class: 'mask-option', dataset: { mask: String(m.maskIndex) }, role: 'button', tabindex: '0' }, img, el('p', { text: m.name }));
    img.addEventListener('error', () => o.classList.add('hidden'));
    img.src = assetUrl(st.store, m.thumb);
    frag.append(o);
  }
  ui.maskPicker.replaceChildren(frag);
  priv.lastMaskClick = { i: -1, t: 0 };
  selectMask(0);
}

function selectMask(maskIndex) {
  st.selectedMaskIndex = maskIndex;
  for (const o of ui.maskPicker.querySelectorAll('.mask-option.selected')) o.classList.remove('selected');
  const o = ui.maskPicker.querySelector(`.mask-option[data-mask="${maskIndex}"]`);
  if (o) o.classList.add('selected');
  ui.preview.textContent = selectedPreviewText(st.availableFrames[st.selectedFrameIndex], maskIndex);
}

/** Adds the selected frame (with the selected mask and any extra masks) on top of the card's layers. */
export function addSelectedFrame(store = st.store, extraMasks = []) {
  if (!store || !st.availableFrames[st.selectedFrameIndex]) return;
  const layers = layersForFrame(st.availableFrames, st.selectedFrameIndex, {
    maskIndex: st.selectedMaskIndex,
    extraMasks: JSON.parse(JSON.stringify(extraMasks || [])),
    replacementMasks: store.replacementMasks || st.replacementMasks,
  });
  if (!layers.length) return;
  edit(store, (card) => {
    handEditHook(card, store);
    if (!Array.isArray(card.frames)) card.frames = [];
    inheritStretch(card, layers);
    card.frames.unshift(...layers);
  }, PARTS.frames);
}

/**
 * Compat addFrame(additionalMasks, loadingFrame): with loadingFrame the layer is already on the
 * card (a card or Spellforge module restoring layers): the list is refreshed, nothing is added.
 */
export function addFrame(store = st.store, additionalMasks = [], loadingFrame = false) {
  if (loadingFrame) {
    renderLayerList(true);
    return;
  }
  addSelectedFrame(store, additionalMasks);
}

/** Removes card.frames[index] (a hand edit). */
export function removeFrame(store = st.store, index) {
  if (!store || !store.card || !Array.isArray(store.card.frames) || !(index >= 0 && index < store.card.frames.length)) return;
  edit(store, (card) => {
    handEditHook(card, store);
    card.frames.splice(index, 1);
  }, PARTS.frames);
}

function uploadFrame(src) {
  const f = { name: nextCustomName(), src, noThumb: true };
  st.uploaded.push(f);
  st.availableFrames.push(f);
  renderFramePicker(st.availableFrames.length - 1);
  const opt = ui.framePicker.lastElementChild;
  if (opt && opt.scrollIntoView) opt.scrollIntoView({ block: 'nearest' });
}

// --------------------------------------------------------------------------------- layer list

function openLayer(store, index) {
  if (typeof store.selectFrameLayer === 'function') store.selectFrameLayer(index);
  else openFrameLayerEditor(store, index);
}

function renderLayerList(force = false) {
  const store = st.store;
  if (!store || !ui.list || priv.drag) return;
  const frames = (store.card && store.card.frames) || [];
  const sig = frameListSignature(frames);
  if (!force && sig === priv.listSig && ui.list.childElementCount === frames.length) return;
  priv.listSig = sig;
  const frag = document.createDocumentFragment();
  frames.forEach((f, i) => {
    const t = layerThumbs(f);
    const close = el('h4', { class: 'frame-element-close', text: 'X', role: 'button', 'aria-label': 'Remove layer' });
    const row = el(
      'div',
      { class: 'draggable frame-element', dataset: { index: String(i) }, tabindex: '0', title: 'Drag to reorder, click to edit' },
      el('img', { src: assetUrl(store, t.frame), alt: '', decoding: 'async', loading: 'lazy' }),
      el('img', { src: assetUrl(store, t.mask), alt: '', decoding: 'async', loading: 'lazy' }),
      el('h4', { text: layerLabel(f) }),
      close,
    );
    frag.append(row);
  });
  ui.list.replaceChildren(frag);
}

function moveLayer(from, to) {
  const store = st.store;
  if (from === to || !store) return;
  edit(store, (card) => {
    handEditHook(card, store);
    moveItem(card.frames, from, to);
  }, PARTS.frames);
}

function bindLayerList(list) {
  list.addEventListener('pointerdown', (e) => {
    const row = e.target.closest('.frame-element');
    if (!row || e.button > 0 || e.target.closest('.frame-element-close')) return;
    priv.press = { row, id: e.pointerId, y: e.clientY, from: Number(row.dataset.index), to: Number(row.dataset.index) };
  });
  list.addEventListener('pointermove', (e) => {
    const p = priv.press;
    if (!p || p.id !== e.pointerId) return;
    if (!priv.drag) {
      if (Math.abs(e.clientY - p.y) < 6) return;
      priv.drag = p;
      p.row.classList.add('dragging');
      try {
        list.setPointerCapture(e.pointerId);
      } catch {
        /* capture is a nicety */
      }
    }
    e.preventDefault();
    const rows = [...list.children];
    const target = indexAtY(rows.map((r) => r.getBoundingClientRect()), e.clientY);
    const current = rows.indexOf(p.row);
    if (target >= 0 && target !== current) {
      // Live feedback: the row moves in the list while dragging; the card changes on release.
      if (target > current) rows[target].after(p.row);
      else rows[target].before(p.row);
      p.to = target;
    }
  });
  const finish = (e, cancel) => {
    const p = priv.press;
    if (!p || p.id !== e.pointerId) return;
    priv.press = null;
    const dragged = priv.drag === p;
    priv.drag = null;
    p.row.classList.remove('dragging');
    if (dragged) {
      priv.suppressClick = true;
      setTimeout(() => (priv.suppressClick = false), 0);
      if (!cancel && p.to !== p.from) moveLayer(p.from, p.to);
      else renderLayerList(true);
    }
  };
  list.addEventListener('pointerup', (e) => finish(e, false));
  list.addEventListener('pointercancel', (e) => finish(e, true));
  list.addEventListener('click', (e) => {
    if (priv.suppressClick) return;
    const row = e.target.closest('.frame-element');
    if (!row) return;
    const i = Number(row.dataset.index);
    if (e.target.closest('.frame-element-close')) removeFrame(st.store, i);
    else openLayer(st.store, i);
  });
  list.addEventListener('keydown', (e) => {
    const row = e.target.closest('.frame-element');
    if (!row) return;
    const i = Number(row.dataset.index);
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openLayer(st.store, i);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      removeFrame(st.store, i);
    } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const to = i + (e.key === 'ArrowUp' ? -1 : 1);
      if (to < 0 || to >= list.childElementCount) return;
      moveLayer(i, to);
      const moved = list.querySelector(`.frame-element[data-index="${to}"]`);
      if (moved) moved.focus();
    }
  });
}

// ------------------------------------------------------------------------------- frame search

function bindSearch(input, wrap) {
  let active = -1;
  const close = () => {
    const l = wrap.querySelector('.autocomplete-items');
    if (l) l.remove();
    active = -1;
  };
  const choose = (entry) => {
    input.value = entry.label;
    close();
    showPack(entry.packId, entry.groupId);
    loadPack(entry.packId);
  };
  input.addEventListener('input', () => {
    close();
    const q = input.value.trim().toUpperCase();
    if (!q) return;
    const list = el('div', { id: 'frameSearchautocomplete-list', class: 'autocomplete-items', role: 'listbox' });
    for (const entry of priv.searchIndex.filter((x) => x.label.toUpperCase().includes(q)).slice(0, 60)) {
      const item = el('div', { class: 'input', text: entry.label, role: 'option' });
      item.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the box
      item.addEventListener('click', () => choose(entry));
      list.append(item);
    }
    if (list.childElementCount) wrap.append(list);
  });
  input.addEventListener('keydown', (e) => {
    const items = [...wrap.querySelectorAll('.autocomplete-items > div')];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!items.length) return;
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items.forEach((it, k) => it.classList.toggle('autocomplete-active', k === active));
      items[active].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (active > -1 && items[active]) items[active].click();
      else {
        const exact = priv.searchIndex.find((x) => x.label.toUpperCase() === input.value.trim().toUpperCase());
        if (exact) choose(exact);
      }
    } else if (e.key === 'Escape') close();
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
}

// ------------------------------------------------------------------------------------ sync

function syncPackToCard(card) {
  if (!st.catalog || !card || !card.version) return;
  if (st.pack && st.pack.version && st.pack.version.summary && st.pack.version.summary.version === card.version) return;
  const list = packsForVersion(st.catalog, card.version);
  if (!list.length) return;
  const g = groupOf(st.groupId);
  const inGroup = g && list.find((p) => g.packs.some((x) => x.id === p.id));
  const pick = inGroup || list.find((p) => groupOf(p.group)) || list[0];
  showPack(pick.id, inGroup ? st.groupId : pick.group);
  loadPack(pick.id, { applyVersion: false });
}

function syncControls(store) {
  const card = store.card || {};
  if (ui.auto) {
    const v = effectiveAutoFrame(card, autoDefault(store));
    if ([...ui.auto.options].some((o) => o.value === v && !o.disabled) && ui.auto.value !== v) ui.auto.value = v;
  }
  syncChecked(ui.nyx, alwaysNyx(store));
  syncChecked(ui.autoLoad, autoLoad(store));
  syncChecked(ui.corners, !card.noCorners);
  syncChecked(ui.guides, !!getSetting(store, 'showGuidelines', false));
  syncChecked(ui.transp, !!getSetting(store, 'highlightTransparencies', false));
  renderLayerList();
}

/** Change sources after which the store holds another card (or another state of it). */
const RELOAD_SOURCES = new Set(['load', 'undo', 'redo', 'mount']);

function onChange(info) {
  const store = st.store;
  const card = store.card;
  const src = (info && info.source) || 'edit';
  if (RELOAD_SOURCES.has(src)) {
    // Another card (opened, new, or restored): its own auto-frame setting, no rebuild now.
    clearTimeout(priv.autoTimer);
    if (src === 'load') priv.loads++;
    // Cards saved before styles were per card: special layouts and hand-built frames stay as they are.
    if (src === 'load' && card && typeof card.sfAutoFrame !== 'string' && legacyAutoFrameOff(card)) card.sfAutoFrame = 'false';
    priv.autoSig = autoFrameSignature(card, effectiveAutoFrame(card, autoDefault(store)), alwaysNyx(store));
    if (src === 'load' || src === 'mount') syncPackToCard(card);
    syncControls(store);
    return;
  }
  syncControls(store);
  if (src === 'view' || src === 'redraw') return;
  const style = effectiveAutoFrame(card, autoDefault(store));
  if (src === 'auto-frame' || priv.applying) {
    // The frame tab shows the pack of the style that just built the layers.
    const cfg = frameStyleConfig(style);
    if (cfg && st.catalog && st.packId !== cfg.pack && getPack(st.catalog, cfg.pack)) {
      showPack(cfg.pack, cfg.group);
      loadPack(cfg.pack, { applyVersion: false });
    }
    priv.autoSig = autoFrameSignature(card, style, alwaysNyx(store));
    return;
  }
  const t = autoFrameTrigger(priv.autoSig, card, style, alwaysNyx(store));
  priv.autoSig = t.sig;
  if (t.rebuild) scheduleAutoFrame(store);
}

// ------------------------------------------------------------------------------------ mount

/** Builds the Frame tab into its section (#creator-menu-frame). */
export function mount(container, store) {
  st.store = store;
  mountPopups(store);
  onFrameHandEdit(handEditHook);
  // compat.js routes the legacy globals here (addFrame, removeFrame, loadScript, availableFrames).
  store.hooks = store.hooks || {};
  store.hooks.addFrame = (masks, loadingFrame) => addFrame(store, masks, loadingFrame);
  store.hooks.removeFrame = (index) => removeFrame(store, Number(index));
  store.hooks.loadScript = (path) => handleScript(path);
  store.hooks.loadFrameVersion = (pack) => loadFrameVersionOf(pack || st.pack);
  if (typeof window !== 'undefined') {
    // Spellforge's My Frames empties and then watches window.availableFrames while a pack loads.
    try {
      Object.defineProperty(window, 'availableFrames', {
        configurable: true,
        get: () => st.availableFrames,
        set: (v) => {
          if (Array.isArray(v)) st.availableFrames = v;
        },
      });
    } catch {}
  }

  // Automatically update frame (Spellforge shows this block at the top of the Frame tab).
  ui.auto = select({ id: 'autoFrame', 'aria-label': 'Automatically update frame' }, autoFrameMenu());
  ui.auto.addEventListener('change', () => {
    // Spellforge's own modules wrap window.setAutoFrame (My Frames styles).
    if (typeof window !== 'undefined' && typeof window.setAutoFrame === 'function') window.setAutoFrame();
    else setAutoFrameStyle(store, ui.auto.value);
  });
  const nyx = checkbox('Use Nyx frame for all Enchantments (where applicable)', 'autoframe-always-nyx');
  ui.nyx = nyx.input;
  ui.nyx.addEventListener('change', () => {
    setSetting(store, 'alwaysNyx', ui.nyx.checked);
    priv.autoSig = null;
    if (typeof window !== 'undefined' && typeof window.setAutoFrame === 'function') window.setAutoFrame();
    else setAutoFrameStyle(store, ui.auto.value);
  });
  const autoBlock = el(
    'div',
    { class: 'readable-background padding margin-bottom sf-auto-frame' },
    el('h5', { class: 'padding input-description', text: 'Automatically update frame' }),
    el('div', { class: 'padding input-grid' }, ui.auto),
    el('div', { class: 'padding input-grid' }, nyx.label),
  );

  // Group, pack, search, frame version.
  ui.group = select({ id: 'selectFrameGroup', 'aria-label': 'Select Frame Group' }, [[null, 'Loading frames…']]);
  ui.pack = select({ id: 'selectFramePack', 'aria-label': 'Select Frame Pack' }, []);
  ui.group.addEventListener('change', () => loadGroup(ui.group.value));
  ui.pack.addEventListener('change', () => loadPack(ui.pack.value));
  ui.search = el('input', { id: 'frameSearch', type: 'text', class: 'input', placeholder: 'Search Frames...', autocomplete: 'off', 'aria-label': 'Search frame packs' });
  const searchWrap = el('div', { class: 'autocomplete' }, ui.search);
  bindSearch(ui.search, searchWrap);
  ui.loadVersion = button('Load Frame Version', { id: 'loadFrameVersion' });
  ui.loadVersion.addEventListener('click', () => {
    if (!ui.loadVersion.disabled) applyFrameVersion();
  });
  const al = checkbox('Auto load', 'autoLoadFrameVersion');
  ui.autoLoad = al.input;
  ui.autoLoad.addEventListener('change', () => setSetting(store, 'autoLoadFrameVersion', ui.autoLoad.checked));

  // Pickers and Add buttons.
  ui.framePicker = el('div', { id: 'frame-picker', class: 'frame-picker' });
  ui.maskPicker = el('div', { id: 'mask-picker', class: 'mask-picker' });
  const addButtons = {};
  for (const [id, label] of ADD_BUTTONS) {
    addButtons[id] = button(label, { id, dataset: { onclick: id === 'addToFull' ? 'addFrame()' : 'addFrame(masks)' } });
    addButtons[id].addEventListener('click', () => addSelectedFrame(store, extraMasksFor(id)));
  }
  const pickerClick = (e, kind) => {
    const opt = e.target.closest(kind === 'frame' ? '.frame-option' : '.mask-option');
    if (!opt) return;
    const i = Number(kind === 'frame' ? opt.dataset.index : opt.dataset.mask);
    const last = kind === 'frame' ? priv.lastFrameClick : priv.lastMaskClick;
    const now = Date.now();
    const current = kind === 'frame' ? st.selectedFrameIndex : st.selectedMaskIndex;
    const isDouble = last.i === i && i === current && now - last.t < 500;
    if (kind === 'frame') priv.lastFrameClick = { i, t: now };
    else priv.lastMaskClick = { i, t: now };
    if (isDouble) {
      addButtons[doubleClickTarget(e)].click();
      if (kind === 'frame') priv.lastFrameClick = { i: -1, t: 0 };
      else priv.lastMaskClick = { i: -1, t: 0 };
      return;
    }
    if (kind === 'frame' && i !== st.selectedFrameIndex) selectFrame(i);
    else if (kind === 'mask') selectMask(i);
  };
  ui.framePicker.addEventListener('click', (e) => pickerClick(e, 'frame'));
  ui.maskPicker.addEventListener('click', (e) => pickerClick(e, 'mask'));
  for (const p of [ui.framePicker, ui.maskPicker]) {
    p.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('.frame-option, .mask-option')) {
        e.preventDefault();
        e.target.click();
      }
    });
  }
  ui.preview = el('h5', { id: 'selectedPreview', class: 'padding input-description', text: '(Selected: …)' });

  // Layer list.
  ui.list = el('div', { id: 'frame-list', class: 'frame-list margin-bottom' });
  bindLayerList(ui.list);

  // Custom frame images.
  const upload = dropArea(uploadFrame, { legacy: 'uploadFiles(event.target.files, uploadFrameOption)' });
  const viaUrl = urlInput(uploadFrame, { legacy: 'imageURL(this.value, uploadFrameOption)' });

  // Corners, guidelines, transparencies.
  const corners = checkbox('Rounded Corners', 'rounded-corners', { checked: true });
  ui.corners = corners.input;
  ui.corners.addEventListener('change', () => edit(store, (card) => {
    card.noCorners = !ui.corners.checked;
  }, PARTS.corners));
  const guides = checkbox('Guidelines', 'show-guidelines');
  ui.guides = guides.input;
  const setGuides = (on) => {
    setSetting(store, 'showGuidelines', !!on);
    syncChecked(ui.guides, on);
    const other = document.getElementById('show-guidelines-2');
    if (other) syncChecked(other, on);
    redrawOnly(store, PARTS.guidelines);
  };
  ui.guides.addEventListener('change', () => setGuides(ui.guides.checked));
  // The Text tab has a second guidelines box; both show the same setting.
  document.addEventListener('change', (e) => {
    if (e.target && e.target.id === 'show-guidelines-2') setGuides(e.target.checked);
  });
  const transp = checkbox('Transparencies', 'highlight-transparencies');
  ui.transp = transp.input;
  transp.input.addEventListener('change', () => {
    setSetting(store, 'highlightTransparencies', transp.input.checked);
    redrawOnly(store, PARTS.guidelines);
  });

  container.replaceChildren(
    autoBlock,
    block(
      desc('Select a Frame Group and a Frame Pack, or type to search. Then you may Load the selected Frame Version (loading the frame version configures text placement, art size, etc...)'),
      grid(ui.group, ui.pack, searchWrap),
      grid(ui.loadVersion),
      el('h5', { class: 'input-description margin-bottom', text: 'Automatically load Frame Version when loading Frame Packs' }),
      al.label,
    ),
    block(
      desc('Select a Frame Image and a Mask, then add it to your card'),
      el('div', { class: 'split-grid margin-bottom' }, ui.framePicker, ui.maskPicker),
      grid(addButtons.addToFull, addButtons.addToRightHalf),
      ...collapsible(
        'More options',
        grid(addButtons.addToLeftHalf, addButtons.addToMiddleThird, addButtons.addToTopHalf, addButtons.addToBottomHalf),
        el('h5', { class: 'padding input-description', text: 'You can now double click frames and masks to add them to the card. You can do so while holding the shift, control, or alt keys to add to the right half, left half, or middle third, respectively.' }),
      ),
      ui.preview,
    ),
    block(desc('Drag to reorder frame images'), ui.list, el('h5', { class: 'padding input-description', text: 'You may also click to edit opacity, position, size, and more' })),
    block(desc('Upload custom frame images'), el('div', { class: 'input-grid' }, upload.area, el('div', {}, viaUrl))),
    el(
      'div',
      { class: 'readable-background padding' },
      el('h5', { class: 'input-description margin-bottom', text: 'Rounded Corners (When Downloaded)' }),
      corners.label,
      el('h5', { class: 'input-description margin-bottom', text: 'Show guidelines for text, art, watermark, and set symbols' }),
      guides.label,
      el('h5', { class: 'input-description margin-bottom', text: 'Highlight transparencies in card' }),
      transp.label,
    ),
  );
  corners.label.classList.add('margin-bottom');
  guides.label.classList.add('margin-bottom');

  store.on('change', onChange);
  onChange({ source: 'mount' });

  // The catalog comes later; the selects fill in then (startup never applies a frame version).
  Promise.resolve(store.catalog)
    .then((r) => {
      const cat = resolveCatalog(r);
      if (!cat || !cat.packs) return;
      st.catalog = cat;
      priv.searchIndex = packSearchIndex(cat);
      fillGroupSelect();
      const before = st.packId;
      if (!before) {
        const byVersion = store.card && store.card.version ? packsForVersion(cat, store.card.version) : [];
        if (byVersion.length) syncPackToCard(store.card);
        if (!st.packId) {
          const first = groupOf('Standard-3') ? 'Standard-3' : ((cat.groups || []).find((g) => !g.heading) || {}).id;
          if (first) loadGroup(first, { applyVersion: false });
        }
      }
    })
    .catch((e) => {
      fillSelect(ui.group, [[null, 'Frames could not be loaded']]);
      if (typeof console !== 'undefined') console.warn('[spellforge editor] frame catalog:', e);
    });
}

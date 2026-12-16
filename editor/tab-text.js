/**
 * The Text tab (#creator-menu-text): the text box picker, the text editor (Italic / Bold),
 * Edit Bounds, the font size adjustment, the reminder text switches and "Add a textbox".
 *
 * The markup is in creator.html; this module fills the box picker, keeps the editor and the size
 * field in step with the card, and turns typing into card changes. Each keystroke is one store
 * update of the text part; the preview redraws at the next animation frame and the engine lays out
 * again only the box that changed.
 */
import { curlyQuotes } from '../engine/catalog/index.js';
import { toggleTag } from './compat.js';

const num = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

/**
 * What a font size change does, given the size it had, the size asked for and how many pixels
 * the box's text was shrunk to fit (before the change):
 *  - one step down from a box whose text was already shrunk counts from the size it is drawn at,
 *    so the text really gets smaller;
 *  - a typed number is used as typed.
 * Returns the size to store.
 */
export function sizeToApply({ before, want, shrink, typed }) {
  if (!typed && want != null && shrink > 0 && before - want === 1) return before - shrink - 1;
  return want;
}

/**
 * After a size change has been laid out: when the text was shrunk to fit, the stored size is
 * brought back to the size actually drawn (so the number means what you see), except for a typed
 * number. Returns { size (string|null: no change), note (boolean: tell that it is as big as fits) }.
 */
export function settleSize({ size, shrink, up, typed }) {
  const note = !!up && shrink > 0;
  if (typed || !(shrink > 0) || size == null || size <= 0) return { size: null, note };
  return { size: String(Math.max(0, size - shrink)), note };
}

/** Signature of the box picker (keys and names), to rebuild it only when the boxes change. */
export const pickerSignature = (text) =>
  JSON.stringify(Object.entries(text || {}).map(([k, b]) => [k, b && typeof b === 'object' ? b.name : '']));

/**
 * @param {object} store
 * @param {object} o
 * @param {object} o.engine       for layoutText (honest font size feedback)
 * @param {()=>object} [o.renderOptions]  renderOptions(...) of render-loop.js (text switches for layoutText)
 * @param {(msg:string)=>void} o.notify
 * @param {Document} [o.doc]
 * @param {Window} [o.win]
 */
export function mountTextTab(store, o = {}) {
  const doc = o.doc || document;
  const win = o.win || window;
  const $ = (s) => doc.querySelector(s);
  const notify = o.notify || ((m) => console.info(m));
  const editor = $('#text-editor');
  const sizeField = $('#text-editor-font-size');
  const options = $('#text-options');
  const settings = store.settings;

  // ------------------------------------------------------------------ the box picker
  let pickerSig = null;
  function renderPicker() {
    if (!options) return;
    const text = store.card.text || {};
    const sig = pickerSignature(text);
    if (sig !== pickerSig) {
      pickerSig = sig;
      options.textContent = '';
      for (const [key, b] of Object.entries(text)) {
        const h = doc.createElement('h4');
        h.className = 'selectable text-option';
        h.dataset.key = key;
        h.tabIndex = 0;
        h.setAttribute('role', 'button');
        h.textContent = (b && b.name) || key;
        options.appendChild(h);
      }
    }
    const sel = store.selectedText;
    for (const h of options.children) h.classList.toggle('selected', h.dataset.key === sel);
  }
  if (options) {
    options.addEventListener('click', (e) => {
      const h = e.target.closest('.text-option');
      if (!h || !options.contains(h)) return;
      store.selectedText = h.dataset.key;
    });
    options.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('text-option')) {
        e.preventDefault();
        e.target.click();
      }
    });
  }

  // ------------------------------------------------------------------ editor and size field follow the card
  /** Shows the selected box's text, unless the editor already holds it (keeps the caret). */
  function syncEditor(force = false) {
    const box = (store.card.text || {})[store.selectedText];
    const text = box && typeof box.text === 'string' ? box.text : '';
    if (editor) {
      if (force || curlyQuotes(editor.value) !== text) {
        const focused = doc.activeElement === editor;
        const [a, b] = [editor.selectionStart, editor.selectionEnd];
        editor.value = text;
        if (focused && !force) {
          const n = editor.value.length;
          editor.setSelectionRange(Math.min(a, n), Math.min(b, n));
        }
      }
      editor.disabled = !box;
    }
    if (sizeField && doc.activeElement !== sizeField) {
      const v = box && box.fontSize != null && box.fontSize !== 'undefined' ? String(box.fontSize) : '';
      if (sizeField.value !== v) sizeField.value = v;
    }
  }
  let shownKey = null;
  function sync() {
    renderPicker();
    const key = store.selectedText;
    syncEditor(key !== shownKey);
    shownKey = key;
  }
  store.on('change', sync);
  store.on('select-text', sync);

  // ------------------------------------------------------------------ typing
  function textEdited() {
    const key = store.selectedText;
    if (!editor || key == null || !store.card.text || !store.card.text[key]) return;
    const value = curlyQuotes(editor.value);
    if (store.card.text[key].text === value) return;
    store.update((c) => {
      c.text[key].text = value;
    }, { text: true, source: 'edit' });
    // The Frame tab rebuilds the frame itself when what auto-frame reads changes. A face of a
    // two-sided card (faces.js) and a card in one of My Frames' styles (myframes.js) follow
    // their text through their own window.autoFrame instead, so that is asked after every
    // edit, as Card Conjurer did.
    const own = !!(store.card && (store.card.sfFace || store.card.sfFrameStyle));
    if ((own || !o.frameTabWatchesText) && typeof win.autoFrameBuffer === 'function') win.autoFrameBuffer();
  }

  /** Wraps the selection in {tag}...{/tag}, or takes the tags off. */
  function toggleTagOnSelection(tag) {
    if (!editor) return;
    const r = toggleTag(editor.value, editor.selectionStart ?? 0, editor.selectionEnd ?? 0, tag);
    editor.value = r.value;
    editor.focus({ preventScroll: true });
    editor.setSelectionRange(r.start, r.end);
    textEdited();
  }

  // ------------------------------------------------------------------ font size, with honest feedback
  async function layout(key) {
    try {
      if (!o.engine || typeof o.engine.layoutText !== 'function') return null;
      const opts = typeof o.renderOptions === 'function' ? o.renderOptions() : null;
      return await o.engine.layoutText(store.card, key, opts ? { options: opts.options } : undefined);
    } catch (e) {
      console.warn('[spellforge editor] text layout', e);
      return null;
    }
  }
  let sizeToken = 0;
  async function fontSizeEdited(ev) {
    const key = store.selectedText;
    const box = key != null && store.card.text ? store.card.text[key] : null;
    if (!box || !sizeField) return;
    const e = ev || win.event;
    const typed = !!e && typeof e.inputType === 'string' && e.inputType !== '';
    const before = num(box.fontSize) ?? 0;
    const want = num(sizeField.value);
    const token = ++sizeToken;
    let size = want;
    if (!typed && want != null && before - want === 1) {
      const lay = await layout(key);
      if (token !== sizeToken || store.card.text[key] !== box) return;
      size = sizeToApply({ before, want, shrink: lay ? lay.shrink : 0, typed });
      if (size !== want) sizeField.value = String(size);
    }
    const stored = size == null ? sizeField.value : String(size);
    store.update((c) => {
      c.text[key].fontSize = stored;
    }, { text: true });
    const up = want != null && want > before;
    const lay = await layout(key);
    if (!lay || token !== sizeToken || store.card.text[key] !== box || box.fontSize !== stored) return;
    const r = settleSize({ size: num(stored), shrink: lay.shrink, up, typed });
    if (r.note) notify(`${box.name || 'This text'} is already as big as fits in its box. Shorten the text or make the box bigger to go larger.`);
    if (r.size != null && r.size !== stored) {
      store.update((c) => {
        c.text[key].fontSize = r.size;
      }, { text: true });
      if (store.selectedText === key) sizeField.value = r.size;
    }
  }

  // ------------------------------------------------------------------ reminder text switches
  const box = (id, name) => {
    const el = $(id);
    if (!el) return;
    el.checked = !!settings[name];
    el.addEventListener('change', () => {
      settings[name] = el.checked;
      store.redraw({ text: true });
    });
  };
  box('#hide-reminder-text', 'hideReminderText');
  box('#italicize-reminder-text', 'italicizeReminderText');

  /** Edit Bounds without the popups module: open the empty popup so nothing silently fails. */
  function openBounds() {
    const p = $('#textbox-editor');
    if (p) p.classList.add('opened');
  }

  sync();
  return { textEdited, fontSizeEdited, toggleTag: toggleTagOnSelection, openBounds, sync };
}

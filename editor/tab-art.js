/**
 * The Art tab (#creator-menu-art): art from a file, a web address, the clipboard, a drop or a real
 * card's name (Scryfall); the artist credit; position, scale and rotation (fields, or dragging on
 * the card with the mouse: Shift scales, Ctrl rotates); auto fit; preserve position; grayscale;
 * remove art; guidelines.
 *
 * The markup is in creator.html (same ids and handler attributes as before, which Spellforge's help
 * tips look for); this module keeps the fields in step with the card and wires the rest.
 * Touch, pinch and wheel gestures on the card are Spellforge's ui.js; the mouse is handled here.
 */

/** Field values for the card's art position (what the X / Y / scale / rotation boxes show). */
export function artFieldValues(card) {
  const W = Number(card.width) || 2010;
  const H = Number(card.height) || 2814;
  const mx = Number(card.marginX) || 0;
  const my = Number(card.marginY) || 0;
  const x = Math.round(((Number(card.artX) || 0) + mx) * W) - Math.round(mx * W);
  const y = Math.round(((Number(card.artY) || 0) + my) * H) - Math.round(my * H);
  const zoom = Math.round((Number(card.artZoom) || 0) * 100 * 1000) / 1000;
  const rotate = card.artRotate == null || card.artRotate === '' ? '0' : String(card.artRotate);
  return { x: String(x), y: String(y), zoom: String(zoom), rotate };
}

/** Scryfall search results that can give art, as the art list shows them. */
export function artChoices(list) {
  return (list || []).filter((c) => c && c.image_uris && c.image_uris.art_crop && (c.object === 'card' || c.type_line !== 'Card') && c.artist);
}
export const artChoiceLabel = (c) => `${c.name} (${String(c.set || '').toUpperCase()} - ${c.artist})`;

/** One step of a mouse drag: new field values. Shift scales, Ctrl rotates, otherwise moves. */
export function dragStep(fields, { dx, dy, shift, ctrl, canRotate }) {
  const out = { ...fields };
  if (ctrl && canRotate) {
    const r = (parseFloat(fields.rotate) || 0) + dy / 10;
    out.rotate = String(Math.round((r % 360) * 10) / 10);
  } else if (shift || ctrl) {
    const z = (parseFloat(fields.zoom) || 100) * 1.002 ** -dy;
    out.zoom = String(Math.max(0.1, Math.round(z * 10) / 10));
  } else {
    out.x = String(Math.round((parseFloat(fields.x) || 0) + dx));
    out.y = String(Math.round((parseFloat(fields.y) || 0) + dy));
  }
  return out;
}

/**
 * @param {object} store
 * @param {object} o
 * @param {Document} [o.doc]
 * @param {Window} [o.win]
 * @param {object} o.view          { grayscaleArt } (session-only display options)
 * @param {object} [o.artGesture]  the preview's fast art painter (render-loop.js)
 */
export function mountArtTab(store, o = {}) {
  const doc = o.doc || document;
  const win = o.win || window;
  const view = o.view || {};
  const $ = (s) => doc.querySelector(s);
  const settings = store.settings;
  const call = (name, ...a) => (typeof win[name] === 'function' ? win[name](...a) : undefined);
  const setIfIdle = (el, v) => {
    if (el && doc.activeElement !== el && el.value !== v) el.value = v;
  };

  // ------------------------------------------------------------------ fields follow the card
  let dragging = false;
  function sync() {
    const c = store.card;
    if (!dragging && !(o.artGesture && o.artGesture.active)) {
      const v = artFieldValues(c);
      setIfIdle($('#art-x'), v.x);
      setIfIdle($('#art-y'), v.y);
      setIfIdle($('#art-zoom'), v.zoom);
      setIfIdle($('#art-rotate'), v.rotate);
    }
    setIfIdle($('#art-artist'), c.infoArtist == null ? '' : String(c.infoArtist));
  }
  store.on('change', sync);

  // ------------------------------------------------------------------ settings boxes
  const box = (id, get, set) => {
    const el = $(id);
    if (!el) return;
    el.checked = !!get();
    el.addEventListener('change', () => set(el.checked));
  };
  box('#art-update-autofit', () => settings.autoFit !== false, (v) => (settings.autoFit = v));
  box('#art-preserve-position', () => !!settings.preserveArtPosition, (v) => (settings.preserveArtPosition = v));
  box('#grayscale-art', () => !!view.grayscaleArt, (v) => {
    view.grayscaleArt = v;
    store.redraw({ art: true });
  });
  const guides2 = $('#show-guidelines-2');
  if (guides2) guides2.checked = !!settings.showGuidelines;
  store.on('settings', ({ key, value }) => {
    if (key === 'showGuidelines' && guides2) guides2.checked = !!value;
    if (key === 'autoFit' && $('#art-update-autofit')) $('#art-update-autofit').checked = value !== false;
    if (key === 'preserveArtPosition' && $('#art-preserve-position')) $('#art-preserve-position').checked = !!value;
  });
  // Without the Frame tab (which owns the guidelines setting), the box sets it itself.
  if (guides2 && !$('#show-guidelines')) {
    guides2.addEventListener('change', () => {
      settings.showGuidelines = guides2.checked;
      store.redraw({ guidelines: true });
    });
  }

  // ------------------------------------------------------------------ art from a real card's name
  let choices = [];
  /** Fills the art list from Scryfall results; picks `prefer` (an illustration id) or the first. */
  function fillArtList(list, prefer) {
    choices = artChoices(list);
    const sel = $('#art-index');
    if (!sel) return -1;
    sel.textContent = '';
    choices.forEach((c, i) => {
      const op = doc.createElement('option');
      op.value = String(i);
      op.textContent = artChoiceLabel(c);
      sel.appendChild(op);
    });
    let i = prefer ? choices.findIndex((c) => c.illustration_id === prefer) : -1;
    if (i < 0) i = choices.length ? 0 : -1;
    if (i >= 0) sel.value = String(i);
    return i;
  }
  /** Uses the art picked in the list (and credits its artist). */
  function changeArtIndex() {
    const sel = $('#art-index');
    const c = sel && sel.value !== '' ? choices[Number(sel.value)] : null;
    if (!c) return undefined;
    const p = call('uploadArt', c.image_uris.art_crop, 'autoFit');
    call('artistEdited', c.artist);
    return p;
  }
  win.changeArtIndex = changeArtIndex;
  win.artFromScryfall = (list) => {
    if (fillArtList(list, null) >= 0) return changeArtIndex();
    return undefined;
  };
  /**
   * After a real card is imported: its name goes in the art search and the list shows its other
   * arts, with the imported printing's art picked (that art is already on the card).
   */
  function artFromName(entry) {
    const name = entry && entry.name;
    if (!name) return Promise.resolve();
    const field = $('#art-name');
    if (field) field.value = name;
    const crop = entry.image_uris && entry.image_uris.art_crop;
    return call('fetchScryfallData', name, (list) => {
      const i = fillArtList(list, entry.illustration_id || null);
      // The import already used this printing's art; only a different pick changes it.
      if (i >= 0 && !crop) changeArtIndex();
    }, 'art');
  }

  // ------------------------------------------------------------------ drop a picture or a link
  const autoFitParam = () => (settings.autoFit !== false ? 'autoFit' : '');
  async function dropped(e) {
    const dt = e.dataTransfer;
    if (!dt) return;
    const files = [...(dt.files || [])].filter((f) => !f.type || f.type.startsWith('image/'));
    if (files.length) {
      e.preventDefault();
      return call('uploadFiles', files, win.uploadArt, autoFitParam());
    }
    const url = (dt.getData('text/uri-list') || dt.getData('text/plain') || '').split(/\r?\n/).find((l) => /^(https?:|data:image\/)/i.test(l.trim()));
    if (url) {
      e.preventDefault();
      return call('imageURL', url.trim(), win.uploadArt, autoFitParam());
    }
    return undefined;
  }
  const dropTargets = [$('#creator-menu-art .drop-area'), $('#previewCanvas')].filter(Boolean);
  for (const t of dropTargets) {
    t.addEventListener('dragover', (e) => {
      if (e.dataTransfer && [...e.dataTransfer.types].some((x) => x === 'Files' || x === 'text/uri-list')) {
        e.preventDefault();
        t.classList.add('hover');
      }
    });
    t.addEventListener('dragleave', () => t.classList.remove('hover'));
    t.addEventListener('drop', (e) => {
      t.classList.remove('hover');
      dropped(e);
    });
  }

  // ------------------------------------------------------------------ mouse drag on the card
  const canvas = $('#previewCanvas');
  if (canvas) {
    let last = null;
    let raf = 0;
    let target = 'art';
    let fast = false;
    const ids = (t) => ({ x: `#${t}-x`, y: `#${t}-y`, zoom: `#${t}-zoom`, rotate: `#${t}-rotate` });
    const read = (t) => {
      const i = ids(t);
      return { x: $(i.x)?.value, y: $(i.y)?.value, zoom: $(i.zoom)?.value, rotate: $(i.rotate)?.value };
    };
    const write = (t, v) => {
      const i = ids(t);
      for (const k of ['x', 'y', 'zoom', 'rotate']) {
        const el = $(i[k]);
        if (el && v[k] != null) el.value = v[k];
      }
    };
    const apply = () => {
      raf = 0;
      if (fast && o.artGesture.move()) return;
      call(target === 'art' ? 'artEdited' : 'setSymbolEdited');
    };
    const pending = { dx: 0, dy: 0, shift: false, ctrl: false };
    const flush = () => {
      if (!pending.dx && !pending.dy) return;
      const step = dragStep(read(target), { ...pending, canRotate: target === 'art' });
      pending.dx = pending.dy = 0;
      write(target, step);
      if (!raf) raf = win.requestAnimationFrame(apply);
    };
    canvas.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      target = $('#drag-target-setSymbol')?.checked ? 'setSymbol' : 'art';
      last = { x: e.clientX, y: e.clientY };
      dragging = true;
      fast = target === 'art' && !!o.artGesture && o.artGesture.start();
    });
    win.addEventListener('mousemove', (e) => {
      if (!last) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const k = (Number(store.card.width) || 2010) / Math.max(1, rect.width);
      pending.dx += (e.clientX - last.x) * k;
      pending.dy += (e.clientY - last.y) * (e.shiftKey || e.ctrlKey ? 1 : k);
      pending.shift = e.shiftKey;
      pending.ctrl = e.ctrlKey;
      last = { x: e.clientX, y: e.clientY };
      flush();
    });
    const stop = () => {
      if (!last) return;
      last = null;
      dragging = false;
      if (raf) {
        win.cancelAnimationFrame(raf);
        raf = 0;
      }
      if (fast) {
        fast = false;
        o.artGesture.end(); // the full redraw (artEdited) and the undo step
      } else call(target === 'art' ? 'artEdited' : 'setSymbolEdited');
      sync();
    };
    win.addEventListener('mouseup', stop);
    win.addEventListener('blur', stop);
  }

  sync();
  return { sync, artFromName, fillArtList, changeArtIndex };
}

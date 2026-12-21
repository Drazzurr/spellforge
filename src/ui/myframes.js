/*
 * My Frames: your own frame styles (for example GPT-made showcase frames from the
 * showcase kit), imported once and applied to any standard card in one tap.
 *
 * A frame style is three full-card (2010 x 2814) transparent PNGs: the frame itself,
 * an optional power/toughness box and an optional legendary crown. Styles live in this
 * device's browser storage (IndexedDB), so they stay in the picker across cards and restarts.
 *
 * A card using a style carries everything it needs (the images are copied into the card),
 * so it still opens on another device or a friend's copy. It is marked with
 * card.sfFrameStyle, and while that mark is there Card Conjurer's auto-frame leaves the card
 * alone; instead the P/T box and crown follow the card's own text (a P/T value shows the box,
 * "Legendary" in the type line shows the crown). Picking a normal style under
 * "Automatically update frame" removes the mark and goes back to normal frames.
 */
(() => {
  if (window.SpellforgeFrameImport) return;

  const W = 2010;
  const H = 2814;
  const PT_BOUNDS = { x: 0.7573, y: 0.8848, width: 0.188, height: 0.0733 }; // standard P/T box
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 20000) => {
    const t = Date.now();
    while (!fn()) {
      if (Date.now() - t > ms) throw new Error('timed out');
      await sleep(60);
    }
  };

  // ------------------------------------------------------------------ storage
  let dbp = null;
  function db() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const r = indexedDB.open('spellforge-frames', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('styles', { keyPath: 'id' });
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    }
    return dbp;
  }
  async function store(mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction('styles', mode);
      const req = fn(t.objectStore('styles'));
      t.oncomplete = () => resolve(req?.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }
  const listStyles = async () => ((await store('readonly', (s) => s.getAll())) || []).sort((a, b) => a.createdAt - b.createdAt);
  const putStyle = (style) => store('readwrite', (s) => s.put(style));
  const deleteStyle = (id) => store('readwrite', (s) => s.delete(id));

  // ------------------------------------------------------------------ images
  const loadImage = (src) =>
    new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('not a readable image'));
      img.src = src;
    });
  const blobToDataURL = (blob) =>
    new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });

  /** Any PNG -> full-card PNG data URL (resized if it isn't 2010 x 2814), plus warnings. */
  async function normalise(blob, role) {
    const src = await blobToDataURL(blob);
    const img = await loadImage(src);
    const warnings = [];
    if (img.naturalWidth === W && img.naturalHeight === H) return { src, img, warnings };
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');
    if (role === 'pt' && img.naturalWidth > img.naturalHeight) {
      // A close-up of just the box: put it where the box goes.
      ctx.drawImage(img, PT_BOUNDS.x * W, PT_BOUNDS.y * H, PT_BOUNDS.width * W, PT_BOUNDS.height * H);
    } else {
      ctx.drawImage(img, 0, 0, W, H);
      warnings.push(`the ${role} image was ${img.naturalWidth} x ${img.naturalHeight}, so it was stretched to fit`);
    }
    const out = c.toDataURL('image/png');
    return { src: out, img: await loadImage(out), warnings };
  }

  /** True when the middle of the art window is see-through (so art will show). */
  function artWindowClear(img) {
    const c = document.createElement('canvas');
    c.width = 201;
    c.height = 281;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, 201, 281);
    const d = ctx.getImageData(40, 50, 120, 90).data; // well inside 154,318 -> 1858,1564 at 1/10 scale
    let clear = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] < 16) clear++;
    return clear / (d.length / 4) > 0.8;
  }

  async function thumbnail(images) {
    const c = document.createElement('canvas');
    c.width = 240;
    c.height = 336;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#2b3040';
    ctx.fillRect(0, 0, c.width, c.height);
    for (const img of images) if (img) ctx.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/webp', 0.85);
  }

  // ------------------------------------------------------------------ import
  const IGNORE_DIR = /(^|\/)(masks|templates|reference|__macosx)(\/|$)/i;
  function roleOf(name) {
    const base = name.split('/').pop().toLowerCase();
    if (!base.endsWith('.png') || base.startsWith('.')) return null;
    if (/preview|check|guide|canvas|render/.test(base)) return null;
    if (/(^|[-_ ])(pt|p-t|power)/.test(base)) return 'pt';
    if (/crown|legend/.test(base)) return 'crown';
    if (/frame/.test(base) || base === 'showcase.png') return 'frame';
    return null;
  }
  const prettyName = (s) =>
    s
      .replace(/\.(zip|png)$/i, '')
      .replace(/[-_]+/g, ' ')
      .replace(/\b(showcase )?frames?\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\b\w/g, (m) => m.toUpperCase()) || 'My frame';

  /** Files from the picker -> [{name, frame, pt, crown}] blobs, grouped by folder. */
  async function readFiles(files) {
    const groups = new Map();
    const add = (dir, fallbackName, role, blob) => {
      if (!groups.has(dir)) groups.set(dir, { name: prettyName(dir.split('/').filter(Boolean).pop() || fallbackName) });
      const g = groups.get(dir);
      if (!g[role]) g[role] = blob;
    };
    for (const f of files) {
      if (/\.zip$/i.test(f.name)) {
        if (typeof window.JSZip === 'undefined') throw new Error('the zip reader is still loading, try again in a moment');
        const zip = await window.JSZip.loadAsync(f);
        for (const entry of Object.values(zip.files)) {
          if (entry.dir || IGNORE_DIR.test(entry.name)) continue;
          const role = roleOf(entry.name);
          if (!role) continue;
          const dir = entry.name.includes('/') ? entry.name.slice(0, entry.name.lastIndexOf('/')) : '';
          add(`${f.name}/${dir}`, f.name, role, await entry.async('blob'));
        }
      } else {
        const role = roleOf(f.name) || 'frame';
        add('', prettyName(f.name), role, f);
      }
    }
    // A zip with a single set is named after the zip, not its inner folder.
    const list = [...groups.entries()].filter(([, g]) => g.frame);
    if (list.length === 1 && files.length === 1) list[0][1].name = prettyName(files[0].name);
    return list.map(([, g]) => g);
  }

  async function importFiles(files) {
    const sets = await readFiles([...files]);
    if (!sets.length) throw new Error("no frame found. Pick the frames zip from ChatGPT, or a PNG named like showcase-frame.png");
    const added = [];
    for (const set of sets) {
      const frame = await normalise(set.frame, 'frame');
      const pt = set.pt ? await normalise(set.pt, 'pt') : null;
      const crown = set.crown ? await normalise(set.crown, 'crown') : null;
      const warnings = [...frame.warnings, ...(pt?.warnings || []), ...(crown?.warnings || [])];
      if (!artWindowClear(frame.img)) warnings.push("the art window isn't see-through, so art will be hidden (run the kit's sf_frame.py on it)");
      let name = set.name;
      if (sets.length === 1) {
        const typed = window.prompt('Name this frame style:', name);
        if (typed === null) return [];
        name = typed.trim() || name;
      }
      const style = {
        id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        name,
        createdAt: Date.now(),
        frame: frame.src,
        pt: pt?.src || null,
        crown: crown?.src || null,
        thumb: await thumbnail([frame.img, crown?.img, pt?.img]),
      };
      await putStyle(style);
      added.push({ style, warnings });
    }
    return added;
  }

  // Importing also works outside the editor (the Frame library screen loads this file for it).
  window.SpellforgeFrameImport = { importFiles, listStyles, deleteStyle };
  if (typeof window.card === 'undefined' || !document.querySelector('#frame-picker')) return;

  // ------------------------------------------------------------------ applying a style
  const wantsPT = () => !!(window.card.text?.pt?.text || '').replace(/\{[^}]*\}/g, '').trim();
  const wantsCrown = () => /legendary/i.test(window.card.text?.type?.text || '');

  /** Puts the standard card layout (text boxes, art window) on the card, keeping its text. */
  async function ensureStandardLayout() {
    if (window.card.version === 'm15Regular') return;
    // Spellforge's own editor applies the frame version straight from its frame catalog.
    if (window.spellforgeEditor) {
      await window.spellforgeEditor.loadFrameVersion('M15Regular-1');
      await window.spellforge?.whenIdle?.();
      return;
    }
    const group = document.querySelector('#selectFrameGroup');
    group.value = 'Standard-3';
    window.loadScript('/js/frames/groupStandard-3.js');
    await until(() => [...document.querySelectorAll('#selectFramePack option')].some((o) => o.value === 'M15Regular-1'));
    window.availableFrames = [];
    document.querySelector('#selectFramePack').value = 'M15Regular-1';
    window.loadScript('/js/frames/packM15Regular-1.js');
    await until(() => window.availableFrames.some((f) => f.name === 'White Frame'));
    document.querySelector('#loadFrameVersion').click();
    await until(() => window.card.version === 'm15Regular');
    await window.spellforge?.whenIdle?.();
  }

  function layer(name, src, role, extra = {}) {
    return { name, src, masks: [], noThumb: true, sfStyleLayer: role, ...extra };
  }

  /** Rebuilds the card's frame layers from its style: frame at the bottom, P/T and crown on top. */
  function setLayers(style, frameSrc) {
    const frames = [];
    if (style.crown && wantsCrown()) frames.push(layer(`${style.name} Crown`, style.crown, 'crown'));
    if (style.pt && wantsPT()) frames.push(layer(`${style.name} Power/Toughness`, style.pt, 'pt'));
    frames.push(layer(`${style.name} Frame`, frameSrc, 'frame'));
    window.card.frames = frames;
    document.querySelector('#frame-list').innerHTML = '';
    // Same steps as Card Conjurer's own loadCard().
    window.card.frames.reverse();
    window.card.frames.forEach((item) => window.addFrame([], item));
    window.card.frames.reverse();
    window.drawFrames();
  }

  /**
   * Where the art shows through a style's frame: the bounding box of every big see-through
   * area (small specks and the cut-off card corners don't count), found on a small copy of
   * the frame. A normal frame gives the art window, a borderless one the whole card, a
   * full-art one everything inside the border.
   */
  async function artAreaOf(src) {
    const img = await loadImage(src);
    const w = 201;
    const h = 281;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    const clear = (i) => d[i * 4 + 3] < 40;
    const seen = new Uint8Array(w * h);
    const minArea = w * h * 0.02;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let s = 0; s < w * h; s++) {
      if (seen[s] || !clear(s)) continue;
      const stack = [s];
      seen[s] = 1;
      let n = 0, a0 = w, b0 = h, a1 = 0, b1 = 0;
      while (stack.length) {
        const i = stack.pop();
        n++;
        const x = i % w;
        const y = (i - x) / w;
        if (x < a0) a0 = x;
        if (x > a1) a1 = x;
        if (y < b0) b0 = y;
        if (y > b1) b1 = y;
        for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
          if (j >= 0 && !seen[j] && clear(j)) {
            seen[j] = 1;
            stack.push(j);
          }
        }
      }
      if (n < minArea) continue;
      x0 = Math.min(x0, a0);
      y0 = Math.min(y0, b0);
      x1 = Math.max(x1, a1);
      y1 = Math.max(y1, b1);
    }
    if (x1 < 0) return null;
    // One step of slack on every side so the art always reaches under the frame's edge.
    const fx = (v) => Math.min(1, Math.max(0, v / w));
    const fy = (v) => Math.min(1, Math.max(0, v / h));
    const bx = fx(x0 - 1);
    const by = fy(y0 - 1);
    return { x: bx, y: by, width: fx(x1 + 2) - bx, height: fy(y1 + 2) - by };
  }

  async function applyStyle(style) {
    await ensureStandardLayout();
    // Show that normal auto-frame is off for this card (it would be skipped anyway).
    const sel = document.querySelector('#autoFrame');
    if (sel && sel.value !== 'false') {
      sel.value = 'false';
      try {
        window.localStorage.setItem('autoFrame', 'false');
      } catch {}
    }
    window.card.sfFrameStyle = { id: style.id, name: style.name, pt: style.pt, crown: style.crown };
    if (window.spellforgeEditor) window.card.sfAutoFrame = 'false'; // its frame tab shows the card's own setting
    setLayers(window.card.sfFrameStyle, style.frame);
    // Fit the art to where this frame shows it (borderless and full-art frames show more).
    try {
      const area = await artAreaOf(style.frame);
      if (area && area.width > 0.2 && area.height > 0.2) {
        window.card.artBounds = area;
        if (window.art?.width && typeof window.autoFitArt === 'function') window.autoFitArt();
      }
    } catch {}
    await window.spellforge?.whenIdle?.();
    document.dispatchEvent(new Event('change')); // undo snapshot + auto-save
    renderList();
  }

  /** Text changed (auto-frame's moment): show or hide the P/T box and crown to match. */
  function syncLayers() {
    const st = window.card.sfFrameStyle;
    const frameLayer = (window.card.frames || []).find((f) => f.sfStyleLayer === 'frame');
    if (!st || !frameLayer) return;
    const has = (role) => window.card.frames.some((f) => f.sfStyleLayer === role);
    if (has('pt') === !!(st.pt && wantsPT()) && has('crown') === !!(st.crown && wantsCrown())) return;
    setLayers(st, frameLayer.src);
  }

  // Auto-frame would replace a styled card's frames with normal ones; keep the style instead.
  const rawAutoFrame = window.autoFrame;
  if (typeof rawAutoFrame === 'function') {
    window.autoFrame = function autoFrame(...args) {
      if (window.card?.sfFrameStyle) return syncLayers();
      return rawAutoFrame.apply(this, args);
    };
  }
  // Choosing a normal style in "Automatically update frame" means: back to normal frames.
  const rawSetAutoFrame = window.setAutoFrame;
  if (typeof rawSetAutoFrame === 'function') {
    window.setAutoFrame = function setAutoFrame(...args) {
      const value = document.querySelector('#autoFrame')?.value;
      if (window.card?.sfFrameStyle && value && value !== 'false') {
        delete window.card.sfFrameStyle;
        window.card.frames = (window.card.frames || []).filter((f) => !f.sfStyleLayer);
        queueMicrotask(renderList);
      }
      return rawSetAutoFrame.apply(this, args);
    };
  }

  // ------------------------------------------------------------------ panel
  const toast = (text, isError) => {
    const el = document.createElement('div');
    el.className = 'sf-toast' + (isError ? ' sf-error' : '');
    el.textContent = text;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), isError ? 6000 : 3500);
  };

  const panel = document.createElement('div');
  panel.className = 'readable-background sf-myframes';
  panel.innerHTML = `
    <div class="sf-myframes-head">
      <h5 class="input-description">My frames</h5>
      <label class="sf-btn sf-myframes-import"><input type="file" accept=".zip,.png,image/png,application/zip" multiple hidden><span>Import</span></label>
    </div>
    <h5 class="input-description sf-hint">Your own frame styles, like showcase frames from ChatGPT. Import the frames zip once, then tap a style to use it on this card.</h5>
    <div class="sf-myframes-list" role="list"></div>`;
  const listEl = panel.querySelector('.sf-myframes-list');
  const fileInput = panel.querySelector('input[type=file]');
  fileInput.addEventListener('change', async () => {
    const files = [...fileInput.files];
    fileInput.value = '';
    if (!files.length) return;
    try {
      const added = await importFiles(files);
      if (!added.length) return;
      await renderList();
      const warn = added.flatMap((a) => a.warnings.map((w) => `${a.style.name}: ${w}`));
      if (warn.length) toast(`Imported, but ${warn.join('; ')}.`, true);
      if (added.length === 1) {
        await applyStyle(added[0].style);
        if (!warn.length) toast(`"${added[0].style.name}" added to My frames and used on this card.`);
      } else toast(`Added ${added.length} frame styles. Tap one to use it.`);
    } catch (err) {
      toast(`Couldn't import: ${err.message || err}`, true);
    }
  });

  let styleCache = [];
  async function renderList() {
    try {
      styleCache = await listStyles();
    } catch (err) {
      listEl.innerHTML = '';
      listEl.textContent = `My frames can't use storage here (${err.message || err}).`;
      return;
    }
    const active = window.card?.sfFrameStyle?.id;
    listEl.innerHTML = '';
    if (!styleCache.length) {
      const empty = document.createElement('p');
      empty.className = 'sf-myframes-empty';
      empty.textContent = 'No frame styles yet.';
      listEl.appendChild(empty);
      return;
    }
    for (const s of styleCache) {
      const item = document.createElement('div');
      item.className = 'sf-myframes-item' + (s.id === active ? ' active' : '');
      item.setAttribute('role', 'listitem');
      const use = document.createElement('button');
      use.type = 'button';
      use.className = 'sf-myframes-use';
      use.title = `Use ${s.name} on this card`;
      const img = document.createElement('img');
      img.src = s.thumb;
      img.alt = '';
      const label = document.createElement('span');
      label.textContent = s.name;
      use.append(img, label);
      use.onclick = async () => {
        use.disabled = true;
        try {
          await applyStyle(s);
        } catch (err) {
          toast(`Couldn't use that frame: ${err.message || err}`, true);
        } finally {
          use.disabled = false;
        }
      };
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'sf-myframes-del sf-x';
      del.setAttribute('aria-label', `Remove ${s.name} from My frames`);
      del.title = 'Remove';
      del.onclick = async () => {
        if (!window.confirm(`Remove "${s.name}" from My frames? Cards already using it keep their frame.`)) return;
        await deleteStyle(s.id);
        renderList();
      };
      item.append(use, del);
      listEl.appendChild(item);
    }
  }

  function mount() {
    const auto = document.querySelector('.sf-auto-frame');
    const section = document.querySelector('#creator-menu-frame');
    if (auto?.parentElement) auto.after(panel);
    else if (section) section.prepend(panel);
    else return false;
    renderList();
    return true;
  }
  // ui.js moves Card Conjurer's blocks into the panel when it runs; mount after it.
  if (!mount()) document.addEventListener('DOMContentLoaded', mount, { once: true });
  // Opening another card changes which style is highlighted.
  document.addEventListener('spellforge:card-loaded', () => renderList());

  window.spellforgeFrames = { list: listStyles, import: importFiles, apply: applyStyle, remove: deleteStyle, sync: syncLayers };
})();

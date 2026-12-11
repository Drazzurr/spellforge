/*
 * My fonts: import your own font files (TTF, OTF, WOFF, WOFF2, or a zip holding them) and
 * pick one for any text box (name, type line, rules, P/T...) in the Text tab.
 *
 * Fonts live in this device's browser storage only (IndexedDB 'spellforge-fonts'), nothing
 * is bundled with the app, and Sync carries them to your other devices. A card remembers
 * which font each box uses in card.sfFonts ({ boxKey: { f: family, n: label } }); the
 * box's own font from the frame is left alone, so "Frame's own font" just drops the entry
 * and a frame change keeps the choice.
 *
 * Each imported face is registered for the canvas under its own name (sff-<family>-<weight>[i]),
 * with the family's bold and italic faces attached, so Card Conjurer's {i}, {bold} and
 * flavor text switch to the right face of the same font.
 */
(() => {
  if (window.SpellforgeFonts) return;

  // ------------------------------------------------------------------ storage
  let dbp = null;
  function db() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const r = indexedDB.open('spellforge-fonts', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('fonts', { keyPath: 'id' });
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    }
    return dbp;
  }
  async function store(mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction('fonts', mode);
      const req = fn(t.objectStore('fonts'));
      t.oncomplete = () => resolve(req?.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }
  const listFamilies = async () => ((await store('readonly', (s) => s.getAll())) || []).sort((a, b) => a.name.localeCompare(b.name));
  const putFamily = (f) => store('readwrite', (s) => s.put(f));
  const deleteFamily = (id) => store('readwrite', (s) => s.delete(id));

  // ------------------------------------------------------------------ reading font files
  const slug = (s) =>
    String(s || 'font')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'font';
  const WEIGHT_WORDS = [
    [/hairline|thin/i, 100],
    [/extra[- ]?light|ultra[- ]?light/i, 200],
    [/light/i, 300],
    [/semi[- ]?bold|demi[- ]?bold/i, 600],
    [/extra[- ]?bold|ultra[- ]?bold/i, 800],
    [/black|heavy/i, 900],
    [/bold/i, 700],
    [/medium/i, 500],
  ];
  const WEIGHT_NAMES = { 100: 'Thin', 200: 'Extra Light', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'Semibold', 700: 'Bold', 800: 'Extra Bold', 900: 'Black' };
  const faceLabel = (w, italic) => {
    const n = WEIGHT_NAMES[Math.round(w / 100) * 100] || String(w);
    if (!italic) return n;
    return n === 'Regular' ? 'Italic' : `${n} Italic`;
  };
  /** Guesses from a file name like "CartenonInscription-BoldItalic.ttf". */
  function fromFileName(name) {
    const stem = name.split('/').pop().replace(/\.[^.]+$/, '');
    const [fam, style = ''] = stem.includes('-') ? [stem.slice(0, stem.lastIndexOf('-')), stem.slice(stem.lastIndexOf('-') + 1)] : [stem, ''];
    let weight = 400;
    for (const [re, w] of WEIGHT_WORDS) if (re.test(style)) { weight = w; break; }
    return {
      family: fam.replace(/[_]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim() || 'My font',
      weight,
      italic: /italic|oblique/i.test(style),
    };
  }

  async function inflate(bytes) {
    const ds = new DecompressionStream('deflate');
    const out = new Response(new Blob([bytes]).stream().pipeThrough(ds));
    return new Uint8Array(await out.arrayBuffer());
  }
  /** name / OS/2 tables of a TTF, OTF or WOFF file -> { family, weight, italic } (null when it can't tell). */
  async function readMeta(buf) {
    const dv = new DataView(buf);
    const tag = (o) => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
    const tables = {};
    const sig = tag(0);
    if (sig === 'wOFF') {
      const n = dv.getUint16(12);
      for (let i = 0; i < n; i++) {
        const o = 44 + i * 20;
        const off = dv.getUint32(o + 4), comp = dv.getUint32(o + 8), orig = dv.getUint32(o + 12);
        let bytes = new Uint8Array(buf, off, comp);
        if (comp < orig) bytes = await inflate(bytes);
        tables[tag(o)] = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      }
    } else if (sig === 'OTTO' || sig === 'true' || dv.getUint32(0) === 0x00010000) {
      const n = dv.getUint16(4);
      for (let i = 0; i < n; i++) {
        const o = 12 + i * 16;
        tables[tag(o)] = new DataView(buf, dv.getUint32(o + 8), dv.getUint32(o + 12));
      }
    } else return null;
    const out = { family: null, weight: 400, italic: false };
    const os2 = tables['OS/2'];
    if (os2 && os2.byteLength >= 64) {
      out.weight = os2.getUint16(4) || 400;
      out.italic = !!(os2.getUint16(62) & 1);
    }
    const name = tables.name;
    if (name) {
      const count = name.getUint16(2), strOff = name.getUint16(4);
      const found = {};
      for (let i = 0; i < count; i++) {
        const r = 6 + i * 12;
        const pid = name.getUint16(r), id = name.getUint16(r + 6), len = name.getUint16(r + 8), off = name.getUint16(r + 10);
        if (id !== 1 && id !== 16) continue;
        let s = '';
        if (pid === 3 || pid === 0) for (let j = 0; j + 1 < len; j += 2) s += String.fromCharCode(name.getUint16(strOff + off + j));
        else if (pid === 1) for (let j = 0; j < len; j++) s += String.fromCharCode(name.getUint8(strOff + off + j));
        if (s && (!found[id] || pid === 3)) found[id] = s;
      }
      out.family = (found[16] || found[1] || '').trim() || null;
    }
    return out;
  }

  const MIME = { ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2' };
  const extOf = (n) => (/\.(ttf|otf|woff2?)$/i.exec(n)?.[1] || '').toLowerCase();
  const toDataURL = (buf, mime) => {
    const b = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    return `data:${mime};base64,${btoa(s)}`;
  };
  const fromDataURL = (url) => {
    const s = atob(url.slice(url.indexOf(',') + 1));
    const b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
    return b.buffer;
  };

  /** Picker files -> [{ name, ext, buf }] font files (zips opened). */
  async function collect(files) {
    const out = [];
    for (const f of files) {
      if (/\.zip$/i.test(f.name)) {
        if (typeof window.JSZip === 'undefined') throw new Error('the zip reader is still loading, try again in a moment');
        const zip = await window.JSZip.loadAsync(f);
        for (const e of Object.values(zip.files)) {
          if (e.dir || /(^|\/)(__macosx|\.)/i.test(e.name) || !extOf(e.name)) continue;
          out.push({ name: e.name, ext: extOf(e.name), buf: await e.async('arraybuffer') });
        }
      } else if (extOf(f.name)) out.push({ name: f.name, ext: extOf(f.name), buf: await f.arrayBuffer() });
    }
    return out;
  }

  /** Imports font files. Returns the families that were added or extended. */
  async function importFiles(files) {
    const found = await collect(files);
    if (!found.length) throw new Error('no font found. Pick .ttf, .otf, .woff or .woff2 files, or a zip with them');
    // The same face often comes as both .ttf and .woff2: one entry per file stem, storing the
    // smallest file and reading the details from one that has readable tables.
    const byStem = new Map();
    for (const x of found) {
      const stem = x.name.split('/').pop().replace(/\.[^.]+$/, '').toLowerCase();
      if (!byStem.has(stem)) byStem.set(stem, []);
      byStem.get(stem).push(x);
    }
    const faces = [];
    for (const group of byStem.values()) {
      let meta = null;
      for (const x of group) if (x.ext !== 'woff2') meta = meta || (await readMeta(x.buf).catch(() => null));
      const guess = fromFileName(group[0].name);
      const keep = [...group].sort((a, b) => a.buf.byteLength - b.buf.byteLength)[0];
      // Make sure the browser can actually use it before keeping it.
      try {
        await new FontFace('sf-font-check', keep.buf).load();
      } catch {
        throw new Error(`${keep.name.split('/').pop()} isn't a font this app can read`);
      }
      faces.push({
        family: meta?.family || guess.family,
        weight: meta ? Math.min(900, Math.max(100, meta.weight)) : guess.weight,
        italic: meta ? meta.italic || guess.italic : guess.italic,
        file: keep.name.split('/').pop(),
        data: toDataURL(keep.buf, MIME[keep.ext]),
      });
    }
    const existing = new Map((await listFamilies()).map((f) => [f.id, f]));
    const touched = new Map();
    for (const face of faces) {
      const id = slug(face.family);
      const fam = touched.get(id) || existing.get(id) || { id, name: face.family, faces: [], createdAt: Date.now() };
      fam.faces = fam.faces.filter((x) => !(x.weight === face.weight && x.italic === face.italic));
      fam.faces.push({ weight: face.weight, italic: face.italic, file: face.file, data: face.data });
      fam.faces.sort((a, b) => a.italic - b.italic || a.weight - b.weight);
      touched.set(id, fam);
    }
    for (const fam of touched.values()) await putFamily(fam);
    // Ask the browser to keep this app's storage for good, so it never clears imported fonts to free space.
    try {
      await navigator.storage?.persist?.();
    } catch {}
    await register();
    changed();
    return [...touched.values()];
  }

  // ------------------------------------------------------------------ registering for the canvas
  const familyName = (fam, face) => `sff-${fam.id}-${face.weight}${face.italic ? 'i' : ''}`;
  /** What the picker offers: one entry per face. */
  let choices = []; // [{ f, n, fam, face }]
  let added = []; // FontFace objects this page added
  let ready = Promise.resolve();
  let families = [];

  function register() {
    ready = (async () => {
      families = await listFamilies().catch(() => []);
      for (const ff of added) document.fonts.delete(ff);
      added = [];
      choices = [];
      const loads = [];
      for (const fam of families) {
        const bufs = new Map(fam.faces.map((x) => [x, fromDataURL(x.data)]));
        const uprights = fam.faces.filter((x) => !x.italic);
        const italics = fam.faces.filter((x) => x.italic);
        const near = (list, w) => [...list].sort((a, b) => Math.abs(a.weight - w) - Math.abs(b.weight - w))[0];
        for (const face of fam.faces) {
          const name = familyName(fam, face);
          choices.push({ f: name, n: `${fam.name} ${faceLabel(face.weight, face.italic)}`, fam, face });
          const pool = face.italic && italics.length ? italics : uprights.length ? uprights : fam.faces;
          const bold = pool.filter((x) => x.weight >= 600 && x.weight > face.weight).sort((a, b) => a.weight - b.weight)[0];
          const ital = face.italic ? face : near(italics, face.weight);
          const boldItal = italics.filter((x) => x.weight >= 600).sort((a, b) => b.weight - a.weight)[0] || ital;
          const parts = [
            [face, { weight: '400', style: 'normal' }],
            [bold, { weight: '700', style: 'normal' }],
            [ital, { weight: '400', style: 'italic' }],
            [bold || ital ? boldItal : null, { weight: '700', style: 'italic' }],
          ];
          for (const [src, desc] of parts) {
            if (!src) continue;
            const ff = new FontFace(name, bufs.get(src), desc);
            document.fonts.add(ff);
            added.push(ff);
            loads.push(ff.load().catch(() => {}));
          }
        }
      }
      await Promise.all(loads);
    })();
    return ready.then(() => {
      if (window.card?.text && (families.length || window.card.sfFonts)) window.drawTextBuffer?.();
      renderPanel();
    });
  }

  // ------------------------------------------------------------------ drawing
  const boxKey = (textObject) => {
    for (const [k, v] of Object.entries(window.card?.text || {})) if (v === textObject) return k;
    return null;
  };
  if (typeof window.writeText === 'function') {
    const rawWriteText = window.writeText;
    window.writeText = function writeText(textObject, ...rest) {
      const map = window.card?.sfFonts;
      const key = map && textObject && !textObject.manaCost ? boxKey(textObject) : null;
      const pick = key && map[key];
      if (!pick || !pick.f) return rawWriteText.call(this, textObject, ...rest);
      const run = () => {
        const had = { font: Object.prototype.hasOwnProperty.call(textObject, 'font'), fontStyle: Object.prototype.hasOwnProperty.call(textObject, 'fontStyle') };
        const old = { font: textObject.font, fontStyle: textObject.fontStyle };
        textObject.font = pick.f;
        textObject.fontStyle = '';
        const restore = () => {
          for (const p of ['font', 'fontStyle']) {
            if (had[p]) textObject[p] = old[p];
            else delete textObject[p];
          }
        };
        try {
          const out = rawWriteText.call(this, textObject, ...rest);
          if (out && typeof out.then === 'function') return out.finally(restore);
          restore();
          return out;
        } catch (err) {
          restore();
          throw err;
        }
      };
      // Fonts still loading (just after start): wait, so the first draw isn't in a fallback font.
      return ready.then(run, run);
    };
  }

  // ------------------------------------------------------------------ per-card choice
  const selectedKey = () => Object.keys(window.card?.text || {})[window.selectedTextIndex] ?? null;
  /** Boxes a font can go on (everything but the mana cost, which is symbols only). */
  const fontBoxes = () => Object.entries(window.card?.text || {}).filter(([, t]) => t && typeof t === 'object' && !t.manaCost);
  /** The box the font list works on: the selected one, or the name when the mana cost is selected. */
  const targetKey = () => {
    const boxes = fontBoxes();
    const k = selectedKey();
    if (boxes.some(([b]) => b === k)) return k;
    return (boxes.find(([b]) => b === 'title') || boxes[0] || [null])[0];
  };
  function setFont(keys, pickFor) {
    if (!window.card) return;
    const map = { ...(window.card.sfFonts || {}) };
    for (const k of keys) {
      const c = pickFor(k);
      if (c) map[k] = { f: c.f, n: c.n };
      else delete map[k];
    }
    if (Object.keys(map).length) window.card.sfFonts = map;
    else delete window.card.sfFonts;
    window.drawTextBuffer?.();
    document.dispatchEvent(new Event('change')); // undo snapshot + auto-save
    renderPanel();
  }
  /** A whole-card set-up: heavier faces for the name, type line and P/T, the regular face elsewhere. */
  function roleFace(fam, key) {
    const ups = fam.faces.filter((x) => !x.italic);
    const list = ups.length ? ups : fam.faces;
    const near = (w) => [...list].sort((a, b) => Math.abs(a.weight - w) - Math.abs(b.weight - w) || a.weight - b.weight)[0];
    const k = key.toLowerCase();
    if (/title|name|nickname|^pt$|power|loyalty|defense/.test(k)) return near(700);
    if (/type/.test(k)) return near(500);
    return near(400);
  }

  // ------------------------------------------------------------------ Text tab panel
  const toast = (text, isError) => {
    const el = document.createElement('div');
    el.className = 'sf-toast' + (isError ? ' sf-error' : '');
    el.textContent = text;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), isError ? 6000 : 3500);
  };
  const coarse = window.matchMedia?.('(pointer: coarse)').matches;
  const panel = document.createElement('div');
  panel.className = 'readable-background padding margin-bottom sf-fonts';
  panel.innerHTML = `
    <div class="sf-fonts-head">
      <h5 class="input-description">Fonts</h5>
      <label class="sf-btn sf-fonts-import"><input type="file" ${coarse ? '' : 'accept=".ttf,.otf,.woff,.woff2,.zip,font/ttf,font/otf,font/woff,font/woff2,application/zip"'} multiple hidden><span>Import font</span></label>
    </div>
    <label class="sf-fonts-field"><span>Text box</span><select class="input sf-fonts-box" aria-label="Text box to set the font for"></select></label>
    <label class="sf-fonts-field"><span>Font</span><select class="input sf-fonts-select" aria-label="Font for that text box"></select></label>
    <div class="sf-fonts-row">
      <select class="input sf-fonts-whole" aria-label="Use one font family on the whole card"></select>
    </div>
    <p class="sf-fonts-missing" hidden></p>
    <details class="sf-fonts-manage">
      <summary>Your fonts</summary>
      <p class="sf-fonts-note">These are saved in Spellforge, ready for any card. Pick one in the list above to use it. Deleting one here removes it from the app.</p>
      <div class="sf-fonts-list" role="list"></div>
    </details>`;
  const sel = panel.querySelector('.sf-fonts-select');
  const boxSel = panel.querySelector('.sf-fonts-box');
  boxSel.addEventListener('change', () => {
    const i = Object.keys(window.card?.text || {}).indexOf(boxSel.value);
    // Select the same box in Card Conjurer's list, so typing goes there too.
    if (i >= 0) document.querySelector('#text-options')?.children[i]?.click();
    lastSig = '';
    renderPanel();
  });
  const whole = panel.querySelector('.sf-fonts-whole');
  const listEl = panel.querySelector('.sf-fonts-list');
  const manage = panel.querySelector('.sf-fonts-manage');
  const manageTitle = manage.querySelector('summary');
  const missingEl = panel.querySelector('.sf-fonts-missing');
  const fileInput = panel.querySelector('input[type=file]');

  fileInput.addEventListener('change', async () => {
    const files = [...fileInput.files];
    fileInput.value = '';
    if (!files.length) return;
    try {
      const fams = await importFiles(files);
      const n = fams.reduce((s, f) => s + f.faces.length, 0);
      if (fams.length === 1) {
        toast(`"${fams[0].name}" imported (${fams[0].faces.length} style${fams[0].faces.length === 1 ? '' : 's'}). Pick it in the font list, or use "Whole card".`);
      } else toast(`Imported ${fams.length} fonts (${n} styles).`);
    } catch (err) {
      toast(`Couldn't import: ${err.message || err}`, true);
    }
  });
  sel.addEventListener('change', () => {
    const key = boxSel.value || targetKey();
    if (key == null) return;
    const c = choices.find((x) => x.f === sel.value);
    setFont([key], () => c || null);
  });
  whole.addEventListener('change', () => {
    const v = whole.value;
    whole.value = '';
    if (!v || !window.card) return;
    const keys = Object.entries(window.card.text || {})
      .filter(([, t]) => t && typeof t === 'object' && !t.manaCost)
      .map(([k]) => k);
    if (v === '__frame') return setFont(keys, () => null);
    const fam = families.find((f) => f.id === v);
    if (!fam) return;
    setFont(keys, (k) => {
      const face = roleFace(fam, k);
      return choices.find((c) => c.fam === fam && c.face === face);
    });
  });

  function option(value, text) {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = text;
    return o;
  }
  let lastSig = '';
  function renderPanel() {
    const key = targetKey();
    const map = window.card?.sfFonts || {};
    const cur = key != null ? map[key] : null;
    const box = key != null ? window.card?.text?.[key] : null;
    // Called after every redraw: only rebuild when something shown here changed.
    const sig = JSON.stringify([key, !!box?.manaCost, map, choices.map((c) => c.f), families.map((f) => f.id + f.faces.length)]);
    if (sig === lastSig) return;
    lastSig = sig;
    boxSel.innerHTML = '';
    for (const [k, t] of fontBoxes()) boxSel.append(option(k, t.name || k));
    boxSel.value = key ?? '';
    boxSel.disabled = !boxSel.options.length;
    sel.innerHTML = '';
    sel.append(option('', "Frame's own font"));
    for (const c of choices) sel.append(option(c.f, c.n));
    if (cur && !choices.some((c) => c.f === cur.f)) sel.append(option(cur.f, `${cur.n || cur.f} (not on this device)`));
    sel.value = cur ? cur.f : '';
    sel.disabled = !box;

    whole.innerHTML = '';
    whole.append(option('', 'Whole card...'));
    for (const f of families) whole.append(option(f.id, `${f.name} on every box`));
    if (Object.keys(map).length) whole.append(option('__frame', "Frame's own fonts everywhere"));
    whole.disabled = !families.length && !Object.keys(map).length;

    const missing = [...new Set(Object.values(map).filter((p) => !choices.some((c) => c.f === p.f)).map((p) => (p.n || p.f).replace(/ (Regular|Medium|Bold|Italic|Light|Semibold|Black|Thin|Extra Bold|Extra Light|Bold Italic)$/, '')))];
    missingEl.hidden = !missing.length;
    missingEl.textContent = missing.length ? `This card uses ${missing.join(', ')}, which isn't on this device yet. Import it here (or turn on Sync) to see it.` : '';

    manage.hidden = !families.length;
    manageTitle.textContent = `Your fonts (${families.length}) - saved in the app`;
    const onCard = new Set(Object.values(map).map((p) => p.f));
    listEl.innerHTML = '';
    for (const f of families) {
      const item = document.createElement('div');
      item.className = 'sf-fonts-item';
      item.setAttribute('role', 'listitem');
      const label = document.createElement('span');
      label.textContent = f.name;
      label.style.fontFamily = familyName(f, f.faces.find((x) => !x.italic && x.weight === 400) || f.faces[0]);
      const meta = document.createElement('small');
      const used = f.faces.some((x) => onCard.has(familyName(f, x)));
      meta.textContent = f.faces.map((x) => faceLabel(x.weight, x.italic)).join(', ') + (used ? ' \u00b7 used on this card' : '');
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'sf-fonts-del';
      del.textContent = 'Delete';
      del.title = 'Delete this font from Spellforge (you would need to import it again)';
      del.setAttribute('aria-label', `Delete ${f.name} from Spellforge`);
      del.onclick = async () => {
        if (!window.confirm(`Delete the font "${f.name}" from Spellforge on this device?\n\nYou would have to import it again to use it. To just stop using it on this card, pick "Frame's own font" in the font list instead.`)) return;
        await deleteFamily(f.id);
        await register();
        changed();
      };
      item.append(label, meta, del);
      listEl.appendChild(item);
    }
  }
  const changed = () => document.dispatchEvent(new CustomEvent('spellforge:studio-changed', { detail: { what: 'fonts' } }));

  function mount() {
    // Right under the text box picker (pick a box, then its font), in view without scrolling.
    const anchor =
      document.querySelector('#text-options')?.closest('.readable-background') ||
      document.querySelector('#text-editor')?.closest('.readable-background') ||
      document.querySelector('.sf-engrave');
    if (!anchor) return false;
    anchor.after(panel);
    renderPanel();
    return true;
  }
  if (!mount()) document.addEventListener('DOMContentLoaded', mount, { once: true });
  document.querySelector('#text-options')?.addEventListener('click', () => setTimeout(renderPanel, 0));
  document.addEventListener('spellforge:drawn', renderPanel);
  document.addEventListener('spellforge:card-loaded', renderPanel);
  register();

  window.SpellforgeFonts = { list: listFamilies, import: importFiles, remove: deleteFamily, register, readMeta, get choices() { return choices; }, get ready() { return ready; } };
})();

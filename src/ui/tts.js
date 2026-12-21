/*
 * Pure helpers for whole-deck Tabletop Simulator exports (no DOM): which cards go in which
 * pile, card ids on the sheets, the saved-object JSON, the deck list text and the zip's
 * install helper. Shared by the dialog below and the unit tests (test/tts-deck.test.js).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SpellforgeTTSCore = api;
})(typeof self !== 'undefined' ? self : this, () => {
  const PER_SHEET = 69; // 10 x 7, the last cell holds the hidden-card back
  /** Image placeholders in a saved object; the host (or the zip) swaps in real addresses. */
  const IMG = { sheet: (n) => `sf-img://sheet/${n}`, back: 'sf-img://back' };
  const PILES = [
    { board: 'commander', name: 'Commander', faceUp: true, x: -3.5 },
    { board: 'main', name: 'Deck', faceUp: false, x: 0 },
    { board: 'side', name: 'Sideboard', faceUp: false, x: 3.5 },
  ];

  /**
   * A deck -> piles in table order: [{ board, name, faceUp, x, counts: [{ key, count }] }].
   * Commander and main always, the sideboard only when asked, the maybeboard never. Same
   * key twice in one board is merged; empty piles are left out.
   */
  function deckPiles(deck, { sideboard = false } = {}) {
    const by = new Map(PILES.map((p) => [p.board, new Map()]));
    for (const c of (deck && deck.cards) || []) {
      const b = ['commander', 'side', 'maybe'].includes(c && c.board) ? c.board : 'main';
      if (b === 'maybe' || (b === 'side' && !sideboard)) continue;
      const n = Math.max(0, Math.min(99, Math.floor(Number(c.count) || 0)));
      if (!n || !c.key) continue;
      const m = by.get(b);
      m.set(c.key, Math.min(99, (m.get(c.key) || 0) + n));
    }
    return PILES.map((p) => ({ ...p, counts: [...by.get(p.board)].map(([key, count]) => ({ key, count })) })).filter((p) => p.counts.length);
  }

  /** TTS card id for the i-th unique face: deck key (sheet number from 1) * 100 + cell. */
  const cardId = (i) => (Math.floor(i / PER_SHEET) + 1) * 100 + (i % PER_SHEET);

  /** Smallest grid (at most 10 x 7) for n cards plus the back cell, with little empty space. */
  function grid(n) {
    const cells = n + 1;
    const rows = Math.min(7, Math.ceil(cells / 10));
    return { cols: Math.ceil(cells / rows), rows };
  }

  let guidN = 0;
  const guid = () => ((Date.now() * 7919 + ++guidN * 104729) & 0xffffff).toString(16).padStart(6, '0');

  /**
   * The saved object: one object per pile, side by side (commander face up on the left).
   * sheets: [{ url, cols, rows }] (deck key = index + 1); piles: [{ name, faceUp, x, cards: [{ name, id, back?: { name, id } }] }].
   * Two-sided cards are one card with a second state (number keys or the state menu flip it).
   */
  function buildSavedObject({ name, sheets, backUrl, piles }) {
    const custom = {};
    sheets.forEach((s, i) => {
      custom[i + 1] = { FaceURL: s.url, BackURL: backUrl, NumWidth: s.cols, NumHeight: s.rows, BackIsHidden: true, UniqueBack: false, Type: 0 };
    });
    const key = (id) => Math.floor(id / 100);
    const transform = (x, faceUp) => ({ posX: x, posY: 1, posZ: 0, rotX: 0, rotY: 180, rotZ: faceUp ? 0 : 180, scaleX: 1, scaleY: 1, scaleZ: 1 });
    const card = (c, x, faceUp) => ({
      GUID: guid(),
      Name: 'Card',
      Transform: transform(x, faceUp),
      Nickname: c.name,
      Description: '',
      ColorDiffuse: { r: 0.713, g: 0.713, b: 0.713 },
      CardID: c.id,
      SidewaysCard: false,
      HideWhenFaceDown: true,
      CustomDeck: { [key(c.id)]: custom[key(c.id)] },
    });
    const states = [];
    for (const p of piles) {
      if (!p.cards.length) continue;
      const objects = p.cards.map((c) => {
        const o = card(c, p.x || 0, p.faceUp);
        if (c.back) o.States = { 2: card(c.back, p.x || 0, p.faceUp) };
        return o;
      });
      if (objects.length === 1) {
        states.push(objects[0]);
        continue;
      }
      const used = {};
      for (const c of p.cards) for (const id of [c.id, c.back && c.back.id]) if (id != null) used[key(id)] = custom[key(id)];
      states.push({
        GUID: guid(),
        Name: 'DeckCustom',
        Transform: transform(p.x || 0, p.faceUp),
        Nickname: piles.length > 1 ? `${name} - ${p.name}` : name,
        Description: 'Made with Spellforge',
        ColorDiffuse: { r: 0.713, g: 0.713, b: 0.713 },
        HideWhenFaceDown: true,
        DeckIDs: p.cards.map((c) => c.id),
        CustomDeck: used,
        ContainedObjects: objects,
      });
    }
    return { SaveName: name || '', Date: '', VersionNumber: '', GameMode: '', GameType: '', GameComplexity: '', Tags: [], Gravity: 0.5, PlayArea: 0.5, Table: '', Sky: '', Note: '', TabStates: {}, LuaScript: '', LuaScriptState: '', XmlUI: '', ObjectStates: states };
  }

  /** Swaps the sf-img:// placeholders for real addresses: urlOf('sheet', n) / urlOf('back'). */
  function fillImages(json, urlOf) {
    return JSON.parse(JSON.stringify(json).replace(/"sf-img:\/\/(sheet\/(\d+)|back)"/g, (_, what, n) => JSON.stringify(n ? urlOf('sheet', Number(n)) : urlOf('back'))));
  }

  /** Plain deck list (Moxfield / Arena style) that any deck site or TTS importer reads. */
  function deckListText(piles) {
    const head = { commander: 'Commander', main: 'Deck', side: 'Sideboard' };
    const out = [];
    for (const p of piles) {
      if (!p.lines || !p.lines.length) continue;
      if (out.length) out.push('');
      out.push(head[p.board] || p.name);
      for (const l of p.lines) out.push(`${l.count} ${l.name}`);
    }
    return out.join('\r\n') + '\r\n';
  }

  /** File-name-safe text (Windows rules), never empty. */
  const safeName = (s, max = 60) => String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '').replace(/[. ]+$/, '').trim().slice(0, max) || 'Deck';

  /** Where the zip's saved object expects its pictures: a folder every Windows PC has. */
  const PUBLIC_DIR = 'C:/Users/Public/Documents/Spellforge TTS';
  const publicUrl = (folder, file) => `file:///${PUBLIC_DIR}/${folder}/${file}`;

  /** Windows helper in the zip: two plain copy commands, nothing else. */
  function installBat(folder) {
    return [
      '@echo off',
      'rem Spellforge: puts this deck into Tabletop Simulator. It only copies two folders:',
      `rem   "Spellforge TTS\\${folder}"  ->  C:\\Users\\Public\\Documents\\Spellforge TTS\\${folder}  (the card pictures)`,
      'rem   "Saved Objects\\Spellforge"  ->  Documents\\My Games\\Tabletop Simulator\\Saves\\Saved Objects\\Spellforge',
      'setlocal',
      'for /f "usebackq delims=" %%D in (`powershell -NoProfile -Command "[Environment]::GetFolderPath(\'MyDocuments\')"`) do set "DOCS=%%D"',
      'if not defined DOCS set "DOCS=%USERPROFILE%\\Documents"',
      `xcopy /E /I /Y "%~dp0Spellforge TTS\\${folder}" "C:\\Users\\Public\\Documents\\Spellforge TTS\\${folder}" >nul`,
      'xcopy /E /I /Y "%~dp0Saved Objects\\Spellforge" "%DOCS%\\My Games\\Tabletop Simulator\\Saves\\Saved Objects\\Spellforge" >nul',
      'echo Done. In Tabletop Simulator: Objects ^> Saved Objects ^> Spellforge.',
      'pause',
      '',
    ].join('\r\n');
  }

  return { PER_SHEET, IMG, PILES, deckPiles, cardId, grid, buildSavedObject, fillImages, deckListText, safeName, PUBLIC_DIR, publicUrl, installBat };
});

/*
 * Tabletop Simulator deck export.
 *
 * Tabletop Simulator's Custom Deck takes one big picture holding up to 10 x 7 cards (a
 * "deck sheet") plus a card back. Making those by hand means exporting every card and
 * pasting them into a grid. Here you tick the library cards you want (and how many
 * copies), and Spellforge draws every card exactly like Export PNG, lays them out in
 * sheets, and saves a zip with the sheets, the card back and the numbers to type into
 * Tabletop Simulator's Custom Deck box.
 *
 *  - Up to 69 cards per sheet; the last cell of each sheet holds the card back, which
 *    Tabletop Simulator shows for cards hidden in a hand.
 *  - Two-sided cards add both faces (front, then back) as separate cards.
 *  - Landscape cards (battles) are turned upright to fit the card shape.
 */
(() => {
  if (typeof window === 'undefined' || typeof window.card === 'undefined' || !document.querySelector('#previewCanvas')) return;
  const sf = () => window.spellforge;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const MAX_COLS = 10;
  const MAX_ROWS = 7;
  const PER_SHEET = MAX_COLS * MAX_ROWS - 1; // the last cell is the hidden-card back
  const QUALITY = {
    standard: { w: 409, h: 571, label: 'Standard', note: 'About 4,000 px sheets. Quick to upload, fine for play.' },
    sharp: { w: 744, h: 1039, label: 'Sharp', note: 'About 7,400 px sheets. Crisp when you zoom in on a card.' },
  };
  const DEFAULT_BACK = '/img/frames/cardbacks/cardback.png'; // Card Conjurer's blank frame back
  const MAGIC_BACK = '/sfx/back/magic.png'; // the real Magic back, downloaded on first use (src/assets/extras.js)

  const loadImage = (src) =>
    new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('could not load the card back picture'));
      img.src = src;
    });

  /** Draws a card picture into a w x h cell, turning landscape cards upright. */
  function drawCell(ctx, src, x, y, w, h) {
    ctx.save();
    ctx.imageSmoothingQuality = 'high';
    if (src.width > src.height) {
      ctx.translate(x, y + h);
      ctx.rotate(-Math.PI / 2);
      ctx.drawImage(src, 0, 0, h, w);
    } else ctx.drawImage(src, x, y, w, h);
    ctx.restore();
  }

  /** Smallest grid (at most 10 x 7) for n cards plus the back cell, with little empty space. */
  function grid(n) {
    const cells = n + 1;
    const rows = Math.min(MAX_ROWS, Math.ceil(cells / MAX_COLS));
    return { cols: Math.ceil(cells / rows), rows };
  }

  function canvasBlob(canvas, type = 'image/jpeg', q = 0.92) {
    return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('the picture was too big to save'))), type, q));
  }

  // ------------------------------------------------------------------ dialog
  let dialog = null;
  /** mode 'tts' or 'print'; preset { counts: [{ key, count }], name } fills in the copies (a deck). */
  async function open(mode = 'tts', preset = null) {
    if (dialog) return;
    const print = mode === 'print';
    let paper = /^en-(US|CA)|^es-(MX|US)/.test(navigator.language || '') ? 'letter' : 'a4';
    let cutMarks = true;
    const rows = ((await sf().libraryList().catch(() => [])) || []).sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true, sensitivity: 'base' }));
    const counts = new Map(); // key -> copies (0 = not in the deck)
    for (const c of preset?.counts || []) if (c.count > 0 && rows.some((r) => r.key === c.key)) counts.set(c.key, Math.min(99, c.count));
    let backSrc = MAGIC_BACK;
    const coarse = matchMedia('(pointer: coarse)').matches;
    let quality = coarse ? 'standard' : 'sharp';
    const host = window.spellforgeHost || {};
    const canObject = !print && typeof host.ttsSaveObject === 'function';
    let output = canObject ? 'object' : 'zip';

    dialog = document.createElement('div');
    dialog.className = 'sf-picker sf-tts';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-label', print ? 'Print sheets' : 'Tabletop Simulator deck');
    dialog.innerHTML = `<div class="sf-picker-panel">
      <div class="sf-picker-head"><h2>${print ? 'Print sheets' : 'Tabletop Simulator deck'}</h2><p>${
        print
          ? 'Pick cards from your library. Spellforge makes a PDF with 9 real-size cards (63 x 88 mm) per page and cut marks. Print at 100% / actual size.'
          : "Pick cards from your library. Spellforge lays them out as deck sheets ready for Tabletop Simulator's Custom Deck."
      }</p>
        <button type="button" class="sf-picker-close" aria-label="Close"></button></div>
      <div class="sf-tts-bar">
        <label class="sf-tts-search"><input type="search" placeholder="Search your cards" aria-label="Search your cards"></label>
        <button type="button" class="sf-tts-link" data-all>Add all</button>
        <button type="button" class="sf-tts-link" data-none>Clear</button>
      </div>
      <ul class="sf-tts-list"></ul>
      <p class="sf-tts-empty" hidden>Save some cards to your library first (Save in the top bar).</p>
      ${print ? `<div class="sf-tts-opts">
        <div><h3>Paper</h3>
          <label class="sf-tts-q"><input type="radio" name="sf-paper" value="letter"${paper === 'letter' ? ' checked' : ''}><span><b>Letter</b> 8.5 x 11 in</span></label>
          <label class="sf-tts-q"><input type="radio" name="sf-paper" value="a4"${paper === 'a4' ? ' checked' : ''}><span><b>A4</b> 210 x 297 mm</span></label></div>
        <div><h3>Cutting</h3>
          <label class="sf-tts-q"><input type="checkbox" name="sf-cut" checked><span><b>Cut marks</b> Short lines in the margins at every card edge.</span></label></div>
      </div>` : `<div class="sf-tts-opts">
        <div><h3>Card back</h3>
          <div class="sf-tts-back"><img alt="Card back" src="${MAGIC_BACK}"><div>
            <button type="button" class="sf-tts-link" data-back-magic>Magic back</button>
            <button type="button" class="sf-tts-link" data-back-default>Blank frame back</button>
            <button type="button" class="sf-tts-link" data-back-upload>Upload my own…</button>
          </div></div></div>
        ${canObject ? `<div><h3>Send to</h3>
          <label class="sf-tts-q"><input type="radio" name="sf-tts-out" value="object" checked><span><b>Tabletop Simulator</b> Straight into Objects &gt; Saved Objects &gt; Spellforge, with every card named.</span></label>
          <label class="sf-tts-q"><input type="radio" name="sf-tts-out" value="zip"><span><b>Zip file</b> Deck sheets to import by hand or send to a friend.</span></label>
          <label class="sf-tts-name"><span>Deck name</span><input type="text" maxlength="60" data-deck-name></label></div>` : ''}
        <div><h3>Picture quality</h3>
          ${Object.entries(QUALITY)
            .map(([k, q]) => `<label class="sf-tts-q"><input type="radio" name="sf-tts-q" value="${k}"${k === quality ? ' checked' : ''}><span><b>${q.label}</b> ${q.note}</span></label>`)
            .join('')}
        </div>
      </div>`}
      <div class="sf-tts-foot"><span class="sf-tts-total"></span><button type="button" class="sf-choose-btn sf-choose-primary" data-make>${print ? 'Make PDF' : 'Make deck'}</button></div>
      <div class="sf-tts-progress" hidden><div class="sf-tts-bar-fill"><span></span></div><p></p></div>
    </div>`;
    document.body.appendChild(dialog);
    const $ = (s) => dialog.querySelector(s);
    if (canObject) $('[data-deck-name]').value = preset?.name || 'Spellforge deck';
    const list = $('.sf-tts-list');
    $('.sf-tts-empty').hidden = rows.length > 0;

    function total() {
      let cards = 0;
      for (const n of counts.values()) cards += n;
      return cards;
    }
    function updateTotal() {
      const n = total();
      const per = print ? 9 : PER_SHEET;
      const sheets = Math.max(1, Math.ceil(n / per));
      $('.sf-tts-total').textContent = n ? `${n} card${n === 1 ? '' : 's'}${print ? ` · ${sheets} page${sheets === 1 ? '' : 's'}` : n > PER_SHEET ? ` · ${sheets} sheets` : ''}` : 'No cards picked yet';
      $('[data-make]').disabled = !n;
    }
    function render() {
      const q = $('.sf-tts-search input').value.trim().toLowerCase();
      list.textContent = '';
      for (const r of rows) {
        if (q && !r.key.toLowerCase().includes(q)) continue;
        const n = counts.get(r.key) || 0;
        const li = document.createElement('li');
        li.className = n ? 'sf-on' : '';
        li.innerHTML = `${r.thumb ? `<img alt="" loading="lazy" src="${r.thumb}">` : '<span class="sf-tts-nopic"></span>'}
          <span class="sf-tts-name">${esc(r.key)}</span>
          <span class="sf-tts-count"><button type="button" data-d="-1" aria-label="One fewer">−</button><b>${n}</b><button type="button" data-d="1" aria-label="One more">+</button></span>`;
        li.addEventListener('click', (e) => {
          const d = Number(e.target.closest('[data-d]')?.dataset.d || 0);
          const cur = counts.get(r.key) || 0;
          const next = d ? Math.max(0, Math.min(99, cur + d)) : cur ? 0 : 1;
          if (next) counts.set(r.key, next);
          else counts.delete(r.key);
          render();
        });
        list.appendChild(li);
      }
      updateTotal();
    }
    render();
    $('.sf-tts-search input').addEventListener('input', render);
    $('[data-all]').onclick = () => {
      for (const r of rows) if (!counts.get(r.key)) counts.set(r.key, 1);
      render();
    };
    $('[data-none]').onclick = () => {
      counts.clear();
      render();
    };
    if (!print) $('[data-back-default]').onclick = () => {
      backSrc = DEFAULT_BACK;
      $('.sf-tts-back img').src = backSrc;
    };
    if (!print) {
      $('[data-back-magic]').onclick = () => {
        backSrc = MAGIC_BACK;
        $('.sf-tts-back img').src = backSrc;
      };
      // Offline before the Magic back was ever downloaded: fall back to the blank frame back.
      $('.sf-tts-back img').addEventListener('error', (e) => {
        if (backSrc !== MAGIC_BACK) return;
        backSrc = DEFAULT_BACK;
        e.target.src = DEFAULT_BACK;
      });
    }
    if (!print) $('[data-back-upload]').onclick = () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.onchange = () => {
        const f = input.files[0];
        if (!f) return;
        const r = new FileReader();
        r.onload = () => {
          backSrc = r.result;
          $('.sf-tts-back img').src = backSrc;
        };
        r.readAsDataURL(f);
      };
      input.click();
    };
    dialog.addEventListener('change', (e) => {
      if (e.target.name === 'sf-tts-q') quality = e.target.value;
      if (e.target.name === 'sf-tts-out') output = e.target.value;
      if (e.target.name === 'sf-paper') paper = e.target.value;
      if (e.target.name === 'sf-cut') cutMarks = e.target.checked;
    });
    const close = () => {
      if (busy) return;
      dialog.remove();
      dialog = null;
    };
    let busy = false;
    $('.sf-picker-close').onclick = close;
    dialog.addEventListener('click', (e) => e.target === dialog && close());
    dialog.addEventListener('keydown', (e) => e.key === 'Escape' && close());
    $('[data-make]').onclick = async () => {
      if (busy || !total()) return;
      busy = true;
      $('[data-make]').disabled = true;
      $('.sf-tts-progress').hidden = false;
      const say = (text, frac) => {
        $('.sf-tts-progress p').textContent = text;
        if (frac != null) $('.sf-tts-bar-fill span').style.width = `${Math.round(frac * 100)}%`;
      };
      try {
        const picked = rows.filter((r) => counts.get(r.key)).map((r) => ({ key: r.key, copies: counts.get(r.key) }));
        if (print) {
          const res = await makePrintPdf(picked, { paper, cutMarks, onProgress: say });
          if (res) {
            busy = false;
            close();
            sf().toast(`PDF saved: ${res.cards} cards on ${res.pages} page${res.pages === 1 ? '' : 's'}. Print at 100% (actual size), not "fit to page".`);
          }
        } else {
          if (output === 'object') {
            const name = $('[data-deck-name]').value.trim() || 'Spellforge deck';
            const res = await makeSavedObject(picked, { quality, backSrc, name, onProgress: say });
            busy = false;
            close();
            sf().toast(`"${name}" is in Tabletop Simulator: Objects > Saved Objects > Spellforge (${res.cards} cards).${res.ttsFound ? '' : " Tabletop Simulator's folder wasn't found, so it was made for it."} Playing with friends: after placing it, use Modding > Cloud Manager > Upload All so they see the cards.`);
            if (res.jsonPath && host.showItemInFolder && !res.ttsFound) host.showItemInFolder(res.jsonPath);
            return;
          }
          const res = await makeDeck(picked, { quality, backSrc, onProgress: say });
          if (res) {
            busy = false;
            close();
            sf().toast(`Deck saved: ${res.cards} cards on ${res.sheets} sheet${res.sheets === 1 ? '' : 's'}. Open "How to load" in the zip for the Tabletop Simulator steps.`);
          }
        }
      } catch (err) {
        console.error('Spellforge: export', err);
        sf().toast(`Couldn't make the ${print ? 'PDF' : 'deck'}: ${err.message || err}`, true);
      } finally {
        busy = false;
        if (dialog) {
          $('[data-make]').disabled = !total();
          $('.sf-tts-progress').hidden = true;
        }
      }
    };
  }

  // ------------------------------------------------------------------ the deck itself
  async function makeDeck(picked, { quality = 'sharp', backSrc = DEFAULT_BACK, onProgress } = {}) {
    const JSZip = window.JSZip;
    if (typeof JSZip === 'undefined') throw new Error('the zip maker is still loading, try again in a moment');
    // Ask where to save first, while the click still counts (browsers need that for the picker).
    const save = await sf().pickSaveTarget('Tabletop Simulator deck.zip', 'Zip file', 'application/zip', '.zip');
    if (!save) return null;
    const { w, h } = QUALITY[quality] || QUALITY.sharp;
    const back = await loadImage(backSrc).catch(() => loadImage(DEFAULT_BACK));

    // Draw every face once, small, as it goes into the sheet.
    const faces = []; // { name, canvas }
    const keys = picked.map((p) => p.key);
    const copies = new Map(picked.map((p) => [p.key, p.copies]));
    await sf().forEachLibraryCard(keys, async ({ key, name, canvas }) => {
      const cell = document.createElement('canvas');
      cell.width = w;
      cell.height = h;
      const ctx = cell.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
      drawCell(ctx, canvas, 0, 0, w, h);
      for (let i = 0; i < copies.get(key); i++) faces.push({ name, canvas: cell });
    }, { onProgress: (i, n, key) => onProgress?.(`Drawing ${key} (${i + 1} of ${n})`, (i / n) * 0.8) });
    if (!faces.length) throw new Error('none of the cards could be drawn');

    const zip = new JSZip();
    const sheets = [];
    for (let s = 0; s * PER_SHEET < faces.length; s++) {
      const part = faces.slice(s * PER_SHEET, (s + 1) * PER_SHEET);
      const { cols, rows } = grid(part.length);
      onProgress?.(`Building sheet ${s + 1}…`, 0.8 + (0.15 * s) / Math.ceil(faces.length / PER_SHEET));
      const sheet = document.createElement('canvas');
      sheet.width = cols * w;
      sheet.height = rows * h;
      const ctx = sheet.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, sheet.width, sheet.height);
      part.forEach((f, i) => ctx.drawImage(f.canvas, (i % cols) * w, Math.floor(i / cols) * h));
      const last = cols * rows - 1;
      drawCell(ctx, back, (last % cols) * w, Math.floor(last / cols) * h, w, h);
      const file = `Deck sheet ${s + 1}.jpg`;
      zip.file(file, await canvasBlob(sheet));
      sheets.push({ file, cols, rows, count: part.length, names: part.map((f) => f.name) });
      sheet.width = sheet.height = 0; // free the memory now (phones)
    }
    const backCanvas = document.createElement('canvas');
    backCanvas.width = w;
    backCanvas.height = h;
    drawCell(backCanvas.getContext('2d'), back, 0, 0, w, h);
    zip.file('Card back.jpg', await canvasBlob(backCanvas));
    zip.file('How to load in Tabletop Simulator.txt', instructions(sheets));
    onProgress?.('Saving the zip…', 0.97);
    await save(await zip.generateAsync({ type: 'blob' }));
    return { cards: faces.length, sheets: sheets.length };
  }

  /**
   * Windows app: the deck as a Tabletop Simulator saved object. Each card face is drawn once
   * (copies share it), every card keeps its name, and two-sided cards become one card with a
   * second state (flip with the number keys or the state menu in TTS).
   */
  async function makeSavedObject(picked, { quality = 'sharp', backSrc = DEFAULT_BACK, name, onProgress } = {}) {
    const { w, h } = QUALITY[quality] || QUALITY.sharp;
    const back = await loadImage(backSrc).catch(() => loadImage(DEFAULT_BACK));
    const byKey = new Map(); // key -> [{ name, side, canvas }]
    const keys = picked.map((p) => p.key);
    await sf().forEachLibraryCard(keys, async ({ key, name: faceName, side, canvas }) => {
      const cell = document.createElement('canvas');
      cell.width = w;
      cell.height = h;
      const ctx = cell.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
      drawCell(ctx, canvas, 0, 0, w, h);
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push({ name: side ? faceName.replace(/ \((front|back)\)$/, '') : faceName, side, canvas: cell });
    }, { onProgress: (i, n, key) => onProgress?.(`Drawing ${key} (${i + 1} of ${n})`, (i / n) * 0.8) });
    if (!byKey.size) throw new Error('none of the cards could be drawn');
    // Every face once, in order; ids are sheet * 100 + cell (TTS's numbering, sheets from 1).
    const cells = [];
    const idOf = (face) => {
      const i = cells.push(face) - 1;
      return (Math.floor(i / PER_SHEET) + 1) * 100 + (i % PER_SHEET);
    };
    const cards = [];
    for (const p of picked) {
      const faces = byKey.get(p.key);
      if (!faces) continue;
      const front = faces.find((f) => f.side !== 'back') || faces[0];
      const backFace = faces.find((f) => f.side === 'back');
      const card = { name: front.name, id: idOf(front) };
      if (backFace) {
        const backName = (() => {
          // The back face's own title, when the library has it.
          try {
            const c = JSON.parse(window.localStorage.getItem(p.key));
            return c?.sfDFC?.other?.text?.title?.text?.replace(/\{[^}]*\}/g, '').trim() || null;
          } catch {
            return null;
          }
        })();
        card.back = { name: backName || `${front.name} (back)`, id: idOf(backFace) };
      }
      for (let i = 0; i < p.copies; i++) cards.push(card);
    }
    const sheets = [];
    for (let s = 0; s * PER_SHEET < cells.length; s++) {
      const part = cells.slice(s * PER_SHEET, (s + 1) * PER_SHEET);
      const { cols, rows } = grid(part.length);
      onProgress?.(`Building sheet ${s + 1}…`, 0.8 + (0.15 * s) / Math.ceil(cells.length / PER_SHEET));
      const sheet = document.createElement('canvas');
      sheet.width = cols * w;
      sheet.height = rows * h;
      const ctx = sheet.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, sheet.width, sheet.height);
      part.forEach((f, i) => ctx.drawImage(f.canvas, (i % cols) * w, Math.floor(i / cols) * h));
      const last = cols * rows - 1;
      drawCell(ctx, back, (last % cols) * w, Math.floor(last / cols) * h, w, h);
      sheets.push({ bytes: new Uint8Array(await (await canvasBlob(sheet)).arrayBuffer()), cols, rows });
      sheet.width = sheet.height = 0;
    }
    const backCanvas = document.createElement('canvas');
    backCanvas.width = w;
    backCanvas.height = h;
    drawCell(backCanvas.getContext('2d'), back, 0, 0, w, h);
    const thumb = document.createElement('canvas');
    thumb.width = 256;
    thumb.height = 256;
    const tctx = thumb.getContext('2d');
    tctx.fillStyle = '#1b1d24';
    tctx.fillRect(0, 0, 256, 256);
    drawCell(tctx, cells[0].canvas, 36, 0, 184, 256);
    onProgress?.('Saving into Tabletop Simulator…', 0.97);
    const res = await window.spellforgeHost.ttsSaveObject({
      name,
      sheets,
      back: new Uint8Array(await (await canvasBlob(backCanvas)).arrayBuffer()),
      thumb: new Uint8Array(await (await canvasBlob(thumb, 'image/png')).arrayBuffer()),
      cards,
    });
    if (res?.jsonPath) window.spellforge?.logExport?.({ name, format: 'Tabletop Simulator saved object', path: res.jsonPath, where: 'file', count: cards.length });
    return { ...res, cards: cards.length };
  }

  function instructions(sheets) {
    const lines = [
      'Loading this deck in Tabletop Simulator',
      '=======================================',
      '',
      '1. Unzip this folder.',
      '2. In Tabletop Simulator: Objects > Components > Custom > Deck. Click on the table to place it.',
      '3. Fill in the Custom Deck box for each sheet below:',
      '     Face:  click the folder icon and pick the sheet picture',
      '     Back:  click the folder icon and pick "Card back.jpg"',
      '     Unique backs: off.  Back is hidden: on.  Sideways: off.',
      '     Width, Height and Number: as listed below.',
      '   When it asks, choose "Cloud" so your friends can see the cards in multiplayer.',
      '4. Click Import. Repeat for each sheet, then drop the decks on each other to make one deck.',
      '',
    ];
    for (const s of sheets) {
      lines.push(`${s.file}:  Width ${s.cols}   Height ${s.rows}   Number ${s.count}`);
      lines.push(`  Cards: ${s.names.join(', ')}`);
      lines.push('');
    }
    lines.push('The last cell of each sheet is the card back; Tabletop Simulator shows it for cards hidden in a hand.');
    lines.push('Two-sided cards are included as two cards (front and back).');
    return lines.join('\r\n');
  }

  // ------------------------------------------------------------------ print sheets (PDF)
  // Real cards are 63 x 88 mm. Nine to a page, centred, edge to edge so one cut serves two
  // cards, with short cut marks in the margins. Pictures are 300 dpi JPEGs; each card face
  // is stored once in the PDF however many copies you print.
  const MM = 72 / 25.4;
  const PAPER = { letter: [215.9, 279.4], a4: [210, 297] };
  const CARD_MM = [63, 88];
  const DPI_W = 744; // 63 mm at 300 dpi
  const DPI_H = 1039;

  async function makePrintPdf(picked, { paper = 'letter', cutMarks = true, onProgress } = {}) {
    const save = await sf().pickSaveTarget('Spellforge print sheets.pdf', 'PDF document', 'application/pdf', '.pdf');
    if (!save) return null;
    const images = []; // { bytes } per unique face
    const faces = []; // index into images, one per printed card
    const copies = new Map(picked.map((p) => [p.key, p.copies]));
    await sf().forEachLibraryCard(picked.map((p) => p.key), async ({ key, canvas }) => {
      const cell = document.createElement('canvas');
      cell.width = DPI_W;
      cell.height = DPI_H;
      const ctx = cell.getContext('2d');
      ctx.fillStyle = '#000'; // the rounded corners print black, so straight cuts look clean
      ctx.fillRect(0, 0, DPI_W, DPI_H);
      drawCell(ctx, canvas, 0, 0, DPI_W, DPI_H);
      const blob = await canvasBlob(cell, 'image/jpeg', 0.92);
      images.push({ bytes: new Uint8Array(await blob.arrayBuffer()) });
      for (let i = 0; i < copies.get(key); i++) faces.push(images.length - 1);
    }, { onProgress: (i, n, key) => onProgress?.(`Drawing ${key} (${i + 1} of ${n})`, (i / n) * 0.9) });
    if (!faces.length) throw new Error('none of the cards could be drawn');
    onProgress?.('Writing the PDF…', 0.95);
    const pdf = buildPdf(faces, images, PAPER[paper] || PAPER.letter, cutMarks);
    await save(new Blob([pdf], { type: 'application/pdf' }));
    return { cards: faces.length, pages: Math.ceil(faces.length / 9) };
  }

  /** A small PDF: one JPEG image object per face, pages of 3 x 3 cards with cut marks. */
  function buildPdf(faces, images, [pw, ph], cutMarks) {
    const enc = new TextEncoder();
    const parts = [];
    const offsets = [];
    let size = 0;
    const push = (x) => {
      const b = typeof x === 'string' ? enc.encode(x) : x;
      parts.push(b);
      size += b.length;
    };
    const pages = [];
    for (let i = 0; i < faces.length; i += 9) pages.push(faces.slice(i, i + 9));
    // Object numbers: 1 catalog, 2 pages, then images, then (page, content) pairs.
    const imgObj = (i) => 3 + i;
    const pageObj = (p) => 3 + images.length + p * 2;
    const total = 2 + images.length + pages.length * 2;
    const obj = (n, body) => {
      offsets[n] = size;
      push(`${n} 0 obj\n`);
      for (const b of [].concat(body)) push(b);
      push('\nendobj\n');
    };
    push('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n');
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, p) => `${pageObj(p)} 0 R`).join(' ')}] >>`);
    images.forEach((im, i) =>
      obj(imgObj(i), [`<< /Type /XObject /Subtype /Image /Width ${DPI_W} /Height ${DPI_H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.bytes.length} >>\nstream\n`, im.bytes, '\nendstream']),
    );
    const W = pw * MM;
    const H = ph * MM;
    const cw = CARD_MM[0] * MM;
    const chh = CARD_MM[1] * MM;
    const x0 = (W - 3 * cw) / 2;
    const y0 = (H - 3 * chh) / 2;
    const f = (n) => n.toFixed(2);
    pages.forEach((list, p) => {
      let c = '';
      const used = new Set();
      list.forEach((img, i) => {
        used.add(img);
        const col = i % 3;
        const row = Math.floor(i / 3);
        const x = x0 + col * cw;
        const y = H - y0 - (row + 1) * chh; // PDF y runs upwards
        c += `q ${f(cw)} 0 0 ${f(chh)} ${f(x)} ${f(y)} cm /Im${img} Do Q\n`;
      });
      if (cutMarks) {
        const rows = Math.ceil(list.length / 3);
        const cols = Math.min(3, list.length);
        const len = Math.min(x0, y0, 8 * MM) - 1.5 * MM;
        c += '0.4 w 0 G\n';
        for (let k = 0; k <= cols; k++) {
          const x = x0 + k * cw;
          const top = H - y0;
          const bottom = H - y0 - rows * chh;
          c += `${f(x)} ${f(top + 1.5 * MM)} m ${f(x)} ${f(top + 1.5 * MM + len)} l S\n${f(x)} ${f(bottom - 1.5 * MM)} m ${f(x)} ${f(bottom - 1.5 * MM - len)} l S\n`;
        }
        for (let k = 0; k <= rows; k++) {
          const y = H - y0 - k * chh;
          const left = x0;
          const right = x0 + cols * cw;
          c += `${f(left - 1.5 * MM)} ${f(y)} m ${f(left - 1.5 * MM - len)} ${f(y)} l S\n${f(right + 1.5 * MM)} ${f(y)} m ${f(right + 1.5 * MM + len)} ${f(y)} l S\n`;
        }
      }
      const xobjs = [...used].map((i) => `/Im${i} ${imgObj(i)} 0 R`).join(' ');
      obj(pageObj(p), `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(W)} ${f(H)}] /Resources << /XObject << ${xobjs} >> >> /Contents ${pageObj(p) + 1} 0 R >>`);
      const bytes = enc.encode(c);
      obj(pageObj(p) + 1, [`<< /Length ${bytes.length} >>\nstream\n`, bytes, '\nendstream']);
    });
    const xref = size;
    let x = `xref\n0 ${total + 1}\n0000000000 65535 f \n`;
    for (let n = 1; n <= total; n++) x += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
    push(x);
    push(`trailer\n<< /Size ${total + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    const out = new Uint8Array(size);
    let o = 0;
    for (const b of parts) {
      out.set(b, o);
      o += b.length;
    }
    return out;
  }

  // ------------------------------------------------------------------ a whole deck
  // Everything Tabletop Simulator needs for one deck, in one dialog: the commander face up,
  // the deck and (if you tick it) the sideboard as their own piles, every card with its own
  // art, two-sided cards as one card with two states, and your card back. On Windows it can
  // go straight into Saved Objects; everywhere it can be a zip that works with every way of
  // loading cards into Tabletop Simulator (saved object, Custom Deck sheets, single cards,
  // plain deck list).
  const core = window.SpellforgeTTSCore;
  const backTitle = (key) => {
    try {
      const c = JSON.parse(window.localStorage.getItem(key));
      return c?.sfDFC?.other?.text?.title?.text?.replace(/\{[^}]*\}/g, '').trim() || null;
    } catch {
      return null;
    }
  };
  const decodeBlob = (blob) => (window.createImageBitmap ? createImageBitmap(blob) : loadImage(URL.createObjectURL(blob)));

  /**
   * Draws every unique face once, as a JPEG of w x h (copies and piles share it).
   * Returns Map key -> { name, front: { name, blob }, back?: { name, blob } }.
   */
  async function drawFaces(keys, w, h, onProgress) {
    const out = new Map();
    const cell = document.createElement('canvas');
    cell.width = w;
    cell.height = h;
    const ctx = cell.getContext('2d');
    await sf().forEachLibraryCard(keys, async ({ key, name, side, canvas }) => {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
      drawCell(ctx, canvas, 0, 0, w, h);
      const blob = await canvasBlob(cell, 'image/jpeg', 0.95);
      // forEachLibraryCard draws the front of a two-sided card first, then its back.
      const e = out.get(key) || {};
      if (side === 'back') e.back = { name: backTitle(key) || `${e.name || key} (back)`, blob };
      else {
        e.name = side ? name.replace(/ \((front|back)\)$/, '') : name;
        e.front = { name: e.name, blob };
      }
      out.set(key, e);
    }, { onProgress });
    for (const [k, e] of out) if (!e.front) out.delete(k);
    return out;
  }

  /** Lays faces out on sheets (69 per sheet + the back in the last cell). Returns [{ blob, cols, rows, count }]. */
  async function buildSheets(faceBlobs, back, w, h, onSheet) {
    const out = [];
    for (let s = 0; s * PER_SHEET < faceBlobs.length; s++) {
      const part = faceBlobs.slice(s * PER_SHEET, (s + 1) * PER_SHEET);
      const { cols, rows } = grid(part.length);
      onSheet?.(s);
      const sheet = document.createElement('canvas');
      sheet.width = cols * w;
      sheet.height = rows * h;
      const ctx = sheet.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, sheet.width, sheet.height);
      const decoded = new Map(); // copies of one face decode once
      for (const [i, b] of part.entries()) {
        if (!decoded.has(b)) decoded.set(b, await decodeBlob(b));
        ctx.drawImage(decoded.get(b), (i % cols) * w, Math.floor(i / cols) * h, w, h);
      }
      for (const bmp of decoded.values()) bmp.close?.();
      const last = cols * rows - 1;
      drawCell(ctx, back, (last % cols) * w, Math.floor(last / cols) * h, w, h);
      out.push({ blob: await canvasBlob(sheet, 'image/jpeg', 0.9), cols, rows, count: part.length });
      sheet.width = sheet.height = 0; // free the memory now (phones)
    }
    return out;
  }

  /**
   * Makes the deck. opts: { name, piles (core.deckPiles), quality, backSrc, output: 'object'|'zip',
   * parts: { object, sheets, singles }, onProgress }. Returns a summary, or null if the save was cancelled.
   */
  async function makeWholeDeck(opts) {
    const { name, piles, quality = 'sharp', backSrc = MAGIC_BACK, output = 'zip', parts = { object: true, sheets: true, singles: true }, onProgress } = opts;
    const host = window.spellforgeHost || {};
    const toZip = output !== 'object';
    let save = null;
    if (toZip) {
      if (typeof window.JSZip === 'undefined') throw new Error('the zip maker is still loading, try again in a moment');
      save = await sf().pickSaveTarget(`${core.safeName(name)} - Tabletop Simulator.zip`, 'Zip file', 'application/zip', '.zip');
      if (!save) return null;
    }
    const { w, h } = QUALITY[quality] || QUALITY.sharp;
    const back = await loadImage(backSrc).catch(() => loadImage(DEFAULT_BACK));
    const keys = [...new Set(piles.flatMap((p) => p.counts.map((c) => c.key)))];
    const faces = await drawFaces(keys, w, h, (i, n, key) => onProgress?.(`Drawing ${key} (${i + 1} of ${n})`, (i / n) * 0.7));
    if (!faces.size) throw new Error('none of the cards could be drawn');
    const missed = keys.filter((k) => !faces.has(k));

    // Unique faces in table order; ids follow TTS's sheet numbering.
    const cells = [];
    const ids = new Map(); // key -> { name, id, back? }
    for (const k of keys) {
      const f = faces.get(k);
      if (!f) continue;
      const card = { name: f.name, id: core.cardId(cells.push(f.front.blob) - 1) };
      if (f.back) card.back = { name: f.back.name, id: core.cardId(cells.push(f.back.blob) - 1) };
      ids.set(k, card);
    }
    const tablePiles = piles
      .map((p) => ({ ...p, cards: p.counts.flatMap((c) => (ids.has(c.key) ? Array(c.count).fill(ids.get(c.key)) : [])) }))
      .filter((p) => p.cards.length);
    const total = tablePiles.reduce((n, p) => n + p.cards.length, 0);
    const lines = tablePiles.map((p) => ({ ...p, lines: p.counts.filter((c) => ids.has(c.key)).map((c) => ({ count: c.count, name: ids.get(c.key).back ? `${ids.get(c.key).name} // ${ids.get(c.key).back.name}` : ids.get(c.key).name })) }));

    const backCanvas = document.createElement('canvas');
    backCanvas.width = w;
    backCanvas.height = h;
    drawCell(backCanvas.getContext('2d'), back, 0, 0, w, h);
    const backBlob = await canvasBlob(backCanvas, 'image/jpeg', 0.92);
    const thumbBlob = async () => {
      const t = document.createElement('canvas');
      t.width = t.height = 256;
      const c = t.getContext('2d');
      c.fillStyle = '#1b1d24';
      c.fillRect(0, 0, 256, 256);
      const first = await decodeBlob(cells[0]);
      drawCell(c, first, 36, 0, 184, 256);
      first.close?.();
      return canvasBlob(t, 'image/png');
    };
    const needObject = !toZip || parts.object;
    let uniqueSheets = [];
    if (needObject) {
      uniqueSheets = await buildSheets(cells, back, w, h, (s) => onProgress?.(`Building sheet ${s + 1}…`, 0.72 + 0.08 * s));
    }
    const object = needObject
      ? core.buildSavedObject({ name, sheets: uniqueSheets.map((s, i) => ({ url: core.IMG.sheet(i + 1), cols: s.cols, rows: s.rows })), backUrl: core.IMG.back, piles: tablePiles })
      : null;
    const bytes = async (b) => new Uint8Array(await b.arrayBuffer());

    if (!toZip) {
      onProgress?.('Saving into Tabletop Simulator…', 0.95);
      const sheets = [];
      for (const s of uniqueSheets) sheets.push({ bytes: await bytes(s.blob), cols: s.cols, rows: s.rows });
      const res = await host.ttsSaveObject({ name, sheets, back: await bytes(backBlob), thumb: await bytes(await thumbBlob()), cards: [], object });
      if (res?.jsonPath) sf()?.logExport?.({ name, format: 'Tabletop Simulator saved object', path: res.jsonPath, where: 'file', count: total });
      return { ...res, cards: total, piles: tablePiles.map((p) => `${p.name} ${p.cards.length}`), missed };
    }

    const zip = new window.JSZip();
    const folder = core.safeName(name);
    const stamp = Date.now().toString(36); // new file names each time, so TTS never shows an older cached picture
    const steps = [];
    zip.file('Deck list.txt', core.deckListText(lines));
    if (parts.object) {
      const files = uniqueSheets.map((_, i) => `sheet ${i + 1} ${stamp}.jpg`);
      uniqueSheets.forEach((s, i) => zip.file(`Spellforge TTS/${folder}/${files[i]}`, s.blob));
      zip.file(`Spellforge TTS/${folder}/back ${stamp}.jpg`, backBlob);
      const filled = core.fillImages(object, (what, n) => core.publicUrl(folder, what === 'back' ? `back ${stamp}.jpg` : files[n - 1]));
      zip.file(`Saved Objects/Spellforge/${folder}.json`, JSON.stringify(filled, null, 2));
      zip.file(`Saved Objects/Spellforge/${folder}.png`, await thumbBlob());
      zip.file('Install into Tabletop Simulator (Windows).bat', core.installBat(folder));
      steps.push('object');
    }
    const manual = [];
    if (parts.sheets) {
      onProgress?.('Building Custom Deck sheets…', 0.82);
      for (const p of tablePiles) {
        // Copies take their own cells here; two-sided cards are two cards (front, then back).
        const cellOf = (id) => cells[(Math.floor(id / 100) - 1) * PER_SHEET + (id % 100)];
        const list = p.cards.flatMap((c) => (c.back ? [cellOf(c.id), cellOf(c.back.id)] : [cellOf(c.id)]));
        const names = p.cards.flatMap((c) => (c.back ? [c.name, c.back.name] : [c.name]));
        const sheets = await buildSheets(list, back, w, h);
        sheets.forEach((s, i) => {
          const file = `${p.name} sheet${sheets.length > 1 ? ` ${i + 1}` : ''}.jpg`;
          zip.file(`Custom Deck sheets/${file}`, s.blob);
          manual.push({ file, cols: s.cols, rows: s.rows, count: s.count, names: names.slice(i * PER_SHEET, (i + 1) * PER_SHEET) });
        });
      }
      zip.file('Custom Deck sheets/Card back.jpg', backBlob);
      steps.push('sheets');
    }
    if (parts.singles) {
      onProgress?.('Adding single card pictures…', 0.9);
      const used = new Set();
      const fileFor = (n) => {
        let base = core.safeName(n, 80);
        let f = `${base}.jpg`;
        for (let i = 2; used.has(f.toLowerCase()); i++) f = `${base} (${i}).jpg`;
        used.add(f.toLowerCase());
        return f;
      };
      for (const k of keys) {
        const f = faces.get(k);
        if (!f) continue;
        zip.file(`Single cards/${fileFor(f.front.name)}`, f.front.blob);
        if (f.back) zip.file(`Single cards/${fileFor(f.back.name)}`, f.back.blob);
      }
      zip.file('Single cards/~ Card back.jpg', backBlob);
      steps.push('singles');
    }
    zip.file('How to load in Tabletop Simulator.txt', deckInstructions({ name, folder, steps, manual, piles: tablePiles }));
    onProgress?.('Saving the zip…', 0.96);
    await save(await zip.generateAsync({ type: 'blob' }));
    return { cards: total, piles: tablePiles.map((p) => `${p.name} ${p.cards.length}`), missed, zip: true };
  }

  function deckInstructions({ name, folder, steps, manual, piles }) {
    const L = [`"${name}" in Tabletop Simulator`, '='.repeat(name.length + 24), ''];
    L.push(`In this zip: ${piles.map((p) => `${p.name.toLowerCase()} (${p.cards.length} card${p.cards.length === 1 ? '' : 's'})`).join(', ')}. Every card uses your own art.`);
    L.push('Pick ONE of the ways below. Unzip the whole zip first.', '');
    let n = 0;
    if (steps.includes('object')) {
      L.push(`${++n}. Saved Object (easiest, Windows: every card named, commander face up, two-sided cards flip)`);
      L.push('   a. Double-click "Install into Tabletop Simulator (Windows).bat". It only copies two folders:');
      L.push(`        "Spellforge TTS\\${folder}"   ->  C:\\Users\\Public\\Documents\\Spellforge TTS\\${folder}`);
      L.push('        "Saved Objects\\Spellforge"  ->  Documents\\My Games\\Tabletop Simulator\\Saves\\Saved Objects\\Spellforge');
      L.push('      (Or copy those two folders there yourself. The picture folder has to be exactly that path.)');
      L.push(`   b. In Tabletop Simulator: Objects > Saved Objects > Spellforge > "${folder}".`);
      L.push('   c. Two-sided cards: hover the card and press 2 for the back face, 1 for the front (or right-click > State).');
      L.push('   Playing with friends: the pictures are on your PC, so only you see them at first. After placing the');
      L.push('   deck, use Modding > Cloud Manager > Upload All, then save the object again (right-click > Save Object).');
      L.push('');
    }
    if (steps.includes('sheets')) {
      L.push(`${++n}. Custom Deck (any computer, Tabletop Simulator's own import box)`);
      L.push('   a. Objects > Components > Custom > Deck, then click on the table.');
      L.push('   b. Face: pick a sheet from "Custom Deck sheets". Back: pick "Card back.jpg".');
      L.push('      Unique backs: off. Back is hidden: on. Sideways: off. Width, Height and Number as listed below.');
      L.push('      When it asks, choose Cloud so your friends see the cards too.');
      L.push('   c. Import. Do this once per sheet. Two-sided cards come in as two cards (front, then back).');
      for (const s of manual) {
        L.push(`      ${s.file}:  Width ${s.cols}   Height ${s.rows}   Number ${s.count}`);
      }
      L.push('');
    }
    if (steps.includes('singles')) {
      L.push(`${++n}. Single cards (one picture per card face, in "Single cards")`);
      L.push('   For Objects > Components > Custom > Card (Face: the card, Back: "~ Card back.jpg"), and for deck tools');
      L.push('   and mods that take a list of card pictures. "Deck list.txt" has how many copies of each.');
      L.push('');
    }
    L.push(`${++n}. Deck list.txt`);
    L.push('   The plain list (Moxfield / Arena style). Card importer mods and deck sites read it, but they');
    L.push('   fetch the printed Magic cards, so custom cards and your own art only come through ways 1 to 3.');
    L.push('');
    if (manual.length) {
      L.push('Cards on each Custom Deck sheet, in order:');
      for (const s of manual) L.push(`  ${s.file}: ${s.names.join(', ')}`);
    }
    return L.join('\r\n') + '\r\n';
  }

  let deckDialog = null;
  /** Opens the whole-deck export for a deck (or its id). opts.sideboard ticks the sideboard box. */
  async function exportDeck(deckOrId, opts = {}) {
    const deck = typeof deckOrId === 'string' ? window.spellforgeDecks?.get(deckOrId) : deckOrId;
    if (!deck) {
      sf().toast("That deck couldn't be found.", true);
      return;
    }
    if (dialog || deckDialog) return;
    const rows = (await sf().libraryList().catch(() => [])) || [];
    const thumbs = new Map(rows.map((r) => [r.key, r.thumb]));
    const hasSide = (deck.cards || []).some((c) => c.board === 'side' && c.count > 0);
    let withSide = !!opts.sideboard && hasSide;
    const host = window.spellforgeHost || {};
    const canObject = typeof host.ttsSaveObject === 'function';
    let output = canObject ? 'object' : 'zip';
    const parts = { object: true, sheets: true, singles: true };
    let quality = matchMedia('(pointer: coarse)').matches ? 'standard' : 'sharp';
    let backSrc = MAGIC_BACK;
    let busy = false;
    const piles = () => core.deckPiles(deck, { sideboard: withSide }).map((p) => ({ ...p, counts: p.counts.filter((c) => thumbs.has(c.key)) })).filter((p) => p.counts.length);
    const missing = () => [...new Set(core.deckPiles(deck, { sideboard: withSide }).flatMap((p) => p.counts.filter((c) => !thumbs.has(c.key)).map((c) => c.key)))];

    deckDialog = document.createElement('div');
    deckDialog.className = 'sf-picker sf-tts sf-tts-deck';
    deckDialog.setAttribute('role', 'dialog');
    deckDialog.setAttribute('aria-label', 'Export deck to Tabletop Simulator');
    deckDialog.innerHTML = `<div class="sf-picker-panel">
      <div class="sf-picker-head"><h2>Tabletop Simulator</h2><p><b>${esc(deck.name || 'Deck')}</b>, with your art on every card, both faces of two-sided cards and your card back.</p>
        <button type="button" class="sf-picker-close" aria-label="Close"></button></div>
      <div class="sf-tts-piles"></div>
      ${hasSide ? '<label class="sf-tts-q sf-tts-side"><input type="checkbox" data-side><span><b>Include the sideboard</b> as its own pile next to the deck.</span></label>' : ''}
      <p class="sf-tts-missing" hidden></p>
      <ul class="sf-tts-list sf-tts-list-ro"></ul>
      <div class="sf-tts-opts">
        <div><h3>Card back</h3>
          <div class="sf-tts-back"><img alt="Card back" src="${MAGIC_BACK}"><div>
            <button type="button" class="sf-tts-link" data-back-magic>Magic back</button>
            <button type="button" class="sf-tts-link" data-back-default>Blank frame back</button>
            <button type="button" class="sf-tts-link" data-back-upload>Upload my own…</button>
          </div></div>
          <h3 class="sf-tts-h3gap">Picture quality</h3>
          ${Object.entries(QUALITY).map(([k, q]) => `<label class="sf-tts-q"><input type="radio" name="sf-tts-q" value="${k}"${k === quality ? ' checked' : ''}><span><b>${q.label}</b> ${q.note}</span></label>`).join('')}
        </div>
        <div>${canObject ? `<h3>Send to</h3>
          <label class="sf-tts-q"><input type="radio" name="sf-tts-out" value="object" checked><span><b>Tabletop Simulator</b> Straight into Objects &gt; Saved Objects &gt; Spellforge: commander face up, deck${hasSide ? ', sideboard' : ''}, every card named.</span></label>
          <label class="sf-tts-q"><input type="radio" name="sf-tts-out" value="zip"><span><b>Zip file</b> Everything below, to load by hand, on another PC or for a friend.</span></label>` : ''}
          <div class="sf-tts-parts"${canObject ? ' hidden' : ''}><h3>${canObject ? 'In the zip' : 'Zip file with'}</h3>
          <label class="sf-tts-q"><input type="checkbox" data-part="object" checked><span><b>Saved Object</b> Drops into Saved Objects with names and piles. Comes with a one-click Windows installer.</span></label>
          <label class="sf-tts-q"><input type="checkbox" data-part="sheets" checked><span><b>Custom Deck sheets</b> For Objects &gt; Components &gt; Custom &gt; Deck, with the Width, Height and Number to type.</span></label>
          <label class="sf-tts-q"><input type="checkbox" data-part="singles" checked><span><b>Single cards</b> One picture per card face, for Custom Card and importers that take card pictures.</span></label>
          <p class="sf-tts-note">Always included: the deck list as text, and step-by-step instructions.</p></div>
        </div>
      </div>
      <div class="sf-tts-foot"><span class="sf-tts-total"></span><button type="button" class="sf-choose-btn sf-choose-primary" data-make></button></div>
      <div class="sf-tts-progress" hidden><div class="sf-tts-bar-fill"><span></span></div><p></p></div>
    </div>`;
    document.body.appendChild(deckDialog);
    const d = deckDialog;
    const $ = (s) => d.querySelector(s);

    function render() {
      const ps = piles();
      const n = ps.reduce((t, p) => t + p.counts.reduce((a, c) => a + c.count, 0), 0);
      $('.sf-tts-piles').innerHTML = ps.length
        ? ps.map((p) => `<span class="sf-tts-pile"><b>${p.counts.reduce((a, c) => a + c.count, 0)}</b> ${esc(p.name === 'Deck' ? 'Main deck' : p.name)}</span>`).join('')
        : '<span class="sf-tts-pile">No cards from this deck are in your library yet.</span>';
      const miss = missing();
      $('.sf-tts-missing').hidden = !miss.length;
      $('.sf-tts-missing').textContent = miss.length ? `Not in your library, so left out: ${miss.slice(0, 6).join(', ')}${miss.length > 6 ? ` and ${miss.length - 6} more` : ''}.` : '';
      const list = $('.sf-tts-list');
      list.textContent = '';
      for (const p of ps) {
        for (const c of p.counts) {
          const li = document.createElement('li');
          li.className = 'sf-on';
          const t = thumbs.get(c.key);
          li.innerHTML = `${t ? `<img alt="" loading="lazy" src="${esc(t)}">` : '<span class="sf-tts-nopic"></span>'}<span class="sf-tts-name">${esc(c.key)}</span><span class="sf-tts-tag">${c.count > 1 ? `${c.count}x ` : ''}${p.board === 'main' ? '' : esc(p.name)}</span>`;
          list.appendChild(li);
        }
      }
      $('.sf-tts-total').textContent = n ? `${n} card${n === 1 ? '' : 's'}` : 'No cards to export';
      $('[data-make]').textContent = output === 'object' ? 'Send to Tabletop Simulator' : 'Make zip';
      $('[data-make]').disabled = !n || busy;
      $('.sf-tts-parts').hidden = output === 'object';
    }
    render();
    if (hasSide) {
      $('[data-side]').checked = withSide;
      $('[data-side]').addEventListener('change', (e) => {
        withSide = e.target.checked;
        render();
      });
    }
    const setBack = (src) => {
      backSrc = src;
      $('.sf-tts-back img').src = src;
    };
    $('[data-back-magic]').onclick = () => setBack(MAGIC_BACK);
    $('[data-back-default]').onclick = () => setBack(DEFAULT_BACK);
    $('.sf-tts-back img').addEventListener('error', (e) => {
      if (backSrc !== MAGIC_BACK) return;
      backSrc = DEFAULT_BACK; // offline before the Magic back was ever downloaded
      e.target.src = DEFAULT_BACK;
    });
    $('[data-back-upload]').onclick = () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.onchange = () => {
        const f = input.files[0];
        if (!f) return;
        const r = new FileReader();
        r.onload = () => setBack(r.result);
        r.readAsDataURL(f);
      };
      input.click();
    };
    d.addEventListener('change', (e) => {
      if (e.target.name === 'sf-tts-q') quality = e.target.value;
      if (e.target.name === 'sf-tts-out') (output = e.target.value), render();
      if (e.target.dataset.part) parts[e.target.dataset.part] = e.target.checked;
    });
    const close = () => {
      if (busy) return;
      d.remove();
      deckDialog = null;
    };
    $('.sf-picker-close').onclick = close;
    d.addEventListener('click', (e) => e.target === d && close());
    d.addEventListener('keydown', (e) => e.key === 'Escape' && close());
    $('[data-make]').onclick = async () => {
      const ps = piles();
      if (busy || !ps.length) return;
      busy = true;
      $('[data-make]').disabled = true;
      $('.sf-tts-progress').hidden = false;
      const say = (text, frac) => {
        $('.sf-tts-progress p').textContent = text;
        if (frac != null) $('.sf-tts-bar-fill span').style.width = `${Math.round(frac * 100)}%`;
      };
      try {
        const res = await makeWholeDeck({ name: deck.name || 'Deck', piles: ps, quality, backSrc, output, parts, onProgress: say });
        if (!res) return;
        busy = false;
        close();
        const skipped = res.missed?.length ? ` ${res.missed.length} card${res.missed.length === 1 ? " couldn't" : "s couldn't"} be drawn and ${res.missed.length === 1 ? 'was' : 'were'} left out.` : '';
        if (res.zip) sf().toast(`Zip saved: ${res.piles.join(', ')}. Open "How to load in Tabletop Simulator" inside it for the steps.${skipped}`);
        else {
          sf().toast(`"${deck.name}" is in Tabletop Simulator: Objects > Saved Objects > Spellforge (${res.piles.join(', ')}).${res.ttsFound ? '' : " Tabletop Simulator's folder wasn't found, so it was made for it."} Playing with friends: after placing it, use Modding > Cloud Manager > Upload All so they see the cards.${skipped}`);
          if (res.jsonPath && host.showItemInFolder && !res.ttsFound) host.showItemInFolder(res.jsonPath);
        }
      } catch (err) {
        console.error('Spellforge: deck export', err);
        sf().toast(`Couldn't export the deck: ${err.message || err}`, true);
      } finally {
        busy = false;
        if (deckDialog) {
          $('.sf-tts-progress').hidden = true;
          render();
        }
      }
    };
  }

  window.spellforgeTTS = { open, exportDeck, makeWholeDeck, makeDeck, grid, makePrintPdf, buildPdf };
  window.spellforgePrint = { open: () => open('print') };
})();

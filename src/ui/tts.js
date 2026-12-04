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
  if (typeof window.card === 'undefined' || !document.querySelector('#previewCanvas')) return;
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
        <button type="button" class="sf-picker-close" aria-label="Close">×</button></div>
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
      '     Unique backs: off.  Back is hidden: off.  Sideways: off.',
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

  window.spellforgeTTS = { open, makeDeck, grid, makePrintPdf, buildPdf };
  window.spellforgePrint = { open: () => open('print') };
})();

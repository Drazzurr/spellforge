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
  const DEFAULT_BACK = '/img/frames/cardbacks/cardback.png';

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
  async function open() {
    if (dialog) return;
    const rows = ((await sf().libraryList().catch(() => [])) || []).sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true, sensitivity: 'base' }));
    const counts = new Map(); // key -> copies (0 = not in the deck)
    let backSrc = DEFAULT_BACK;
    const coarse = matchMedia('(pointer: coarse)').matches;
    let quality = coarse ? 'standard' : 'sharp';

    dialog = document.createElement('div');
    dialog.className = 'sf-picker sf-tts';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-label', 'Tabletop Simulator deck');
    dialog.innerHTML = `<div class="sf-picker-panel">
      <div class="sf-picker-head"><h2>Tabletop Simulator deck</h2><p>Pick cards from your library. Spellforge lays them out as deck sheets ready for Tabletop Simulator's Custom Deck.</p>
        <button type="button" class="sf-picker-close" aria-label="Close">×</button></div>
      <div class="sf-tts-bar">
        <label class="sf-tts-search"><input type="search" placeholder="Search your cards" aria-label="Search your cards"></label>
        <button type="button" class="sf-tts-link" data-all>Add all</button>
        <button type="button" class="sf-tts-link" data-none>Clear</button>
      </div>
      <ul class="sf-tts-list"></ul>
      <p class="sf-tts-empty" hidden>Save some cards to your library first (Save in the top bar).</p>
      <div class="sf-tts-opts">
        <div><h3>Card back</h3>
          <div class="sf-tts-back"><img alt="Card back" src="${DEFAULT_BACK}"><div>
            <button type="button" class="sf-tts-link" data-back-default>Default back</button>
            <button type="button" class="sf-tts-link" data-back-upload>Upload my own…</button>
          </div></div></div>
        <div><h3>Picture quality</h3>
          ${Object.entries(QUALITY)
            .map(([k, q]) => `<label class="sf-tts-q"><input type="radio" name="sf-tts-q" value="${k}"${k === quality ? ' checked' : ''}><span><b>${q.label}</b> ${q.note}</span></label>`)
            .join('')}
        </div>
      </div>
      <div class="sf-tts-foot"><span class="sf-tts-total"></span><button type="button" class="sf-choose-btn sf-choose-primary" data-make>Make deck</button></div>
      <div class="sf-tts-progress" hidden><div class="sf-tts-bar-fill"><span></span></div><p></p></div>
    </div>`;
    document.body.appendChild(dialog);
    const $ = (s) => dialog.querySelector(s);
    const list = $('.sf-tts-list');
    $('.sf-tts-empty').hidden = rows.length > 0;

    function total() {
      let cards = 0;
      for (const n of counts.values()) cards += n;
      return cards;
    }
    function updateTotal() {
      const n = total();
      const sheets = Math.max(1, Math.ceil(n / PER_SHEET));
      $('.sf-tts-total').textContent = n ? `${n} card${n === 1 ? '' : 's'}${n > PER_SHEET ? ` · ${sheets} sheets` : ''}` : 'No cards picked yet';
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
    $('[data-back-default]').onclick = () => {
      backSrc = DEFAULT_BACK;
      $('.sf-tts-back img').src = backSrc;
    };
    $('[data-back-upload]').onclick = () => {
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
        const res = await makeDeck(picked, { quality, backSrc, onProgress: say });
        if (res) {
          busy = false;
          close();
          sf().toast(`Deck saved: ${res.cards} cards on ${res.sheets} sheet${res.sheets === 1 ? '' : 's'}. Open "How to load" in the zip for the Tabletop Simulator steps.`);
        }
      } catch (err) {
        console.error('Spellforge: TTS deck', err);
        sf().toast(`Couldn't make the deck: ${err.message || err}`, true);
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

  window.spellforgeTTS = { open, makeDeck, grid };
  document.addEventListener('spellforge:command', (e) => e.detail === 'tts-deck' && open());
})();

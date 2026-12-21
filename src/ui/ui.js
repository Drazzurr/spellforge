/*
 * Spellforge editor UI.
 *
 * Card Conjurer's creator page is loaded inside Spellforge's own page shell (no site
 * header, menu, footer or other tools). This script then rebuilds the layout: a top bar,
 * a section rail, one panel at a time, and a card stage. Card Conjurer's own controls are
 * moved (not copied) into our panels, so every one of its features keeps working with its
 * original event handlers, and the drawing engine is untouched.
 */
(() => {
  if (!document.querySelector('#creator-menu-sections') || !document.querySelector('#previewCanvas')) return;
  const $ = (s, el = document) => el.querySelector(s);
  const host = window.spellforgeHost || {};
  const isWeb = host.platform === 'web';
  const BASE = window.__SF_BASE__ || '/';

  const ICONS = {
    frame: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M7 7h10M7 11h10v7H7z"/>',
    text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
    art: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 17-5-5-9 8"/>',
    setSymbol: '<path d="M12 3 4 7v6c0 4 3.5 7 8 8 4.5-1 8-4 8-8V7z"/>',
    watermark: '<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/>',
    bottomInfo: '<path d="M4 7h16M4 12h10M4 17h7"/>',
    import: '<path d="M12 3v12m0 0-4-4m4 4 4-4"/><path d="M4 17v3h16v-3"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
    redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    library: '<path d="M4 4h4v16H4zM10 4h4v16h-4z"/><path d="m16 5 3.5-1 3 15.5-3.5 1z"/>',
    save: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>',
    export: '<path d="M12 15V3m0 0L7.5 7.5M12 3l4.5 4.5"/><path d="M5 13v7h14v-7"/>',
    home: '<path d="M3 11.5 12 4l9 7.5M5.5 10v10h13V10"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
    zoomIn: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4M11 8v6M8 11h6"/>',
    zoomOut: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4M8 11h6"/>',
    fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    logo: '<path d="M12 3 5 12l7 9 7-9z"/><path d="M5 12h14M12 3v18"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 17-5-5-9 8"/>',
    deck: '<rect x="7" y="3" width="12" height="16" rx="2"/><path d="M5 6v13a2 2 0 0 0 2 2h9"/>',
    print: '<path d="M7 9V3h10v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/>',
    file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
    folder: '<path d="M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/>',
    template: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 9v12"/>',
  };
  const icon = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[k]}</svg>`;
  const el = (tag, attrs = {}, html = '') => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v);
    }
    if (html) e.innerHTML = html;
    return e;
  };
  const command = (name) => window.spellforge?.command?.(name);

  const SECTIONS = [
    ['frame', 'Frame', 'Frames, masks and layers'],
    ['text', 'Text', 'Name, type line, rules and more'],
    ['art', 'Art', 'Upload, position and credit art'],
    ['setSymbol', 'Set symbol', 'Expansion symbol and rarity', 'Symbol'],
    ['watermark', 'Watermark', 'Background watermark'],
    ['bottomInfo', 'Collector', 'Collector line, artist, serial'],
    ['import', 'Import', 'Real cards, pasted text, bulk tools'],
  ];

  // ------------------------------------------------------------------ layout
  document.body.classList.add('sf-app');
  const app = el('div', { class: 'sf-shell' });
  const top = el('header', { class: 'sf-top' });
  const rail = el('nav', { class: 'sf-rail', 'aria-label': 'Editor sections' });
  const panel = el('section', { class: 'sf-panel' });
  const panelHead = el('div', { class: 'sf-panel-head' }, '<h2></h2><p></p>');
  const panelBody = el('div', { class: 'sf-panel-body' });
  panel.append(panelHead, panelBody);
  const stage = el('main', { class: 'sf-stage' });
  const stageInner = el('div', { class: 'sf-stage-inner' });
  stage.appendChild(stageInner);
  app.append(top, rail, panel, stage);

  // Top bar
  const brand = el('div', { class: 'sf-brand' }, `${isWeb ? `<a class="sf-icon-btn sf-home" href="${BASE}" aria-label="Home" title="Home">${icon('home')}</a>` : `<button type="button" class="sf-icon-btn sf-home" aria-label="Home" title="Home" hidden>${icon('home')}</button>`}<span class="sf-logo" aria-hidden="true">${icon('logo')}</span><span class="sf-brand-name">Spellforge</span>`);
  const title = el('div', { class: 'sf-card-title', title: 'Card name' });
  const actions = el('div', { class: 'sf-actions' });
  const btn = (k, label, fn, cls = '') => {
    const b = el('button', { type: 'button', class: `sf-btn ${cls}`, title: label, 'aria-label': label, onclick: fn }, `${icon(k)}<span>${label}</span>`);
    return b;
  };
  actions.append(
    btn('undo', 'Undo', () => command('undo'), 'sf-quiet sf-hide-label'),
    btn('redo', 'Redo', () => command('redo'), 'sf-quiet sf-hide-label'),
    btn('plus', 'New', () => command('new-from-preset'), 'sf-quiet'),
    btn('library', 'Library', () => openLibrary(), 'sf-quiet'),
    btn('save', 'Save', () => command('save'), 'sf-quiet'),
    btn('export', 'Export', (e) => toggleMenu(e, exportMenu), 'sf-primary'),
  );
  const exportMenu = el('div', { class: 'sf-menu', hidden: '' });
  for (const [k, label, cmd, hint] of [
    ['image', 'Export PNG', 'export-png', 'Full size, lossless. Best for Tabletop Simulator.'],
    ['image', 'Export JPEG', 'export-jpeg', 'Smaller file.'],
    ['deck', 'Tabletop Simulator deck…', 'tts-deck', 'Deck sheets from your library, ready for Custom Deck.'],
    ['print', 'Print sheets (PDF)…', 'print-sheets', '9 real-size cards per page with cut marks.'],
    ['file', 'Save card file (.sfcard)…', 'save-file-as', 'Editable copy to share or back up.'],
    ['template', 'Save as template', 'save-template', 'Start new cards from this design.'],
    ['folder', 'Open card file…', 'open-file', ''],
  ]) {
    exportMenu.appendChild(
      el('button', { type: 'button', class: 'sf-menu-item', onclick: () => ((exportMenu.hidden = true), command(cmd)) }, `${icon(k)}<span>${label}${hint ? `<small>${hint}</small>` : ''}</span>`),
    );
  }
  actions.appendChild(exportMenu);
  top.append(brand, title, actions);
  // Phone: Home is a link to the launcher page. The card in the editor is saved to the
  // library first (and its writes allowed to land) so it is there when Home opens.
  const homeLink = isWeb && brand.querySelector('a.sf-home');
  if (homeLink) {
    homeLink.addEventListener('click', async (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
      e.preventDefault();
      try {
        await Promise.race([window.spellforge?.autoSaveToLibrary?.(), new Promise((r) => setTimeout(r, 4000))]);
      } catch {}
      location.href = homeLink.href;
    });
  }
  // Desktop: Home opens the dashboard layer over the editor (src/ui/home-desktop.js), when it is there.
  const homeBtn = !isWeb && brand.querySelector('button.sf-home');
  if (homeBtn) {
    homeBtn.addEventListener('click', () => window.spellforgeHome?.show?.());
    const showHome = () => (homeBtn.hidden = !window.spellforgeHome?.show);
    showHome();
    window.addEventListener('load', showHome);
    window.addEventListener('spellforge:home-ready', showHome);
  }
  // Desktop: the top bar is the window's title bar (drag to move, window buttons on the right),
  // and the File/Edit/View menu opens from a button at its left.
  if (!isWeb && host.showAppMenu) {
    document.body.classList.add('sf-titlebar');
    const menuBtn = el('button', { type: 'button', class: 'sf-icon-btn sf-app-menu', title: 'Menu (Alt)', 'aria-label': 'Menu' }, icon('menu'));
    const openAppMenu = () => {
      const r = menuBtn.getBoundingClientRect();
      host.showAppMenu(r.left, r.bottom + 4);
    };
    menuBtn.addEventListener('click', openAppMenu);
    brand.prepend(menuBtn);
    // Alt on its own opens the menu, as the old menu strip did.
    let altAlone = false;
    document.addEventListener('keydown', (e) => (altAlone = e.key === 'Alt' && !e.ctrlKey && !e.shiftKey && !e.metaKey), true);
    document.addEventListener('keyup', (e) => {
      if (e.key === 'Alt' && altAlone) {
        e.preventDefault();
        openAppMenu();
      }
      altAlone = false;
    }, true);
  }
  function toggleMenu(e, menu) {
    e.stopPropagation();
    menu.hidden = !menu.hidden;
  }
  document.addEventListener('click', (e) => {
    if (!exportMenu.contains(e.target)) exportMenu.hidden = true;
  });

  // Sections: Card Conjurer's whole section container moves into our panel (its card-type
  // scripts add their own sections to it later, e.g. Planeswalker, Saga, Class).
  const sectionsRoot = $('#creator-menu-sections');
  sectionsRoot.classList.remove('margin-bottom');
  panelBody.appendChild(sectionsRoot);
  const sections = new Map();
  const ICON_FOR_EXTRA = 'more';
  function register(node) {
    const id = node.id.replace(/^creator-menu-/, '');
    if (!id || sections.has(id) || id === 'tutorial') return;
    const known = SECTIONS.find((x) => x[0] === id);
    const label = known ? known[1] : id.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());
    const sub = known ? known[2] : `${label} layout options`;
    node.classList.remove('hidden');
    node.classList.add('sf-section');
    node.hidden = current !== id;
    const b = el('button', { type: 'button', class: 'sf-rail-btn', 'data-section': id, onclick: () => show(id) }, `${icon(ICONS[id] ? id : ICON_FOR_EXTRA)}<span></span>`);
    b.querySelector('span').textContent = label;
    if (known && known[3]) b.querySelector('span').dataset.short = known[3]; // shorter name on the phone tab bar
    rail.appendChild(b);
    sections.set(id, { node, button: b, label, sub });
    if (!known) b.classList.add('sf-rail-extra');
  }
  let current = null;
  for (const [id] of SECTIONS) {
    const node = document.getElementById(`creator-menu-${id}`);
    if (node) register(node);
  }
  for (const node of [...sectionsRoot.children]) if (node.id) register(node);
  new MutationObserver(() => {
    for (const node of [...sectionsRoot.children]) if (node.id && !sections.has(node.id.replace(/^creator-menu-/, ''))) register(node);
  }).observe(sectionsRoot, { childList: true });
  // The "automatically update frame" block and the download block sit outside the tabs.
  const leftovers = [...document.querySelectorAll('.creator-menu > .readable-background')];
  const auto = leftovers.find((d) => d.querySelector('#autoFrame'));
  if (auto && sections.get('frame')) {
    auto.classList.add('sf-auto-frame');
    sections.get('frame').node.prepend(auto);
  }
  // Card Conjurer's own tabs, tutorial and download links are replaced by ours.
  // (The tab strip stays in the hidden page: card-type scripts append their tabs to it.)
  $('#creator-menu-tutorial')?.remove();
  for (const d of leftovers) if (d !== auto) d.remove();

  // Card stage
  const canvas = $('#previewCanvas');
  const cardWrap = el('div', { class: 'sf-card' });
  cardWrap.appendChild(canvas);
  stageInner.appendChild(cardWrap);
  const zoomBar = el('div', { class: 'sf-zoom' });
  zoomBar.append(
    el('button', { type: 'button', class: 'sf-icon-btn', 'aria-label': 'Zoom out', onclick: () => setZoom(zoom / 1.2) }, icon('zoomOut')),
    el('button', { type: 'button', class: 'sf-zoom-label', 'aria-label': 'Fit card', onclick: () => setZoom('fit') }, 'Fit'),
    el('button', { type: 'button', class: 'sf-icon-btn', 'aria-label': 'Zoom in', onclick: () => setZoom(zoom * 1.2) }, icon('zoomIn')),
  );
  const hint = el('div', { class: 'sf-stage-hint' }, 'Drag the card to move art · Scroll or pinch to zoom art');
  stage.append(zoomBar, hint);

  // Popups (frame layer editor, textbox bounds) stay as dialogs.
  for (const id of ['#frame-element-editor', '#textbox-editor']) {
    const p = $(id);
    if (p) {
      p.classList.add('sf-dialog');
      document.body.appendChild(p);
    }
  }
  const notes = $('.notification-container');
  const old = $('.main-content');
  document.body.prepend(app);
  if (old) {
    old.classList.add('sf-engine'); // whatever Card Conjurer left behind stays out of sight
  }
  if (notes) document.body.appendChild(notes);

  // ------------------------------------------------------------------ polish Card Conjurer's controls
  // Number boxes without a visible caption get one from their aria-label.
  // Rows of bare number boxes (X, Y, scale...) get small captions from their aria-labels.
  for (const grid of panelBody.querySelectorAll('.input-grid')) {
    const inputs = [...grid.children].filter((c) => c.matches('input[aria-label], select[aria-label]'));
    if (inputs.length < 2) continue;
    for (const input of inputs) {
      const text = input
        .getAttribute('aria-label')
        .replace(/^Select /, '')
        .replace(/^(Art|Set Symbol|Watermark|Serial Number)\s+/i, '')
        .replace(/ Position$/, '');
      const wrap = el('label', { class: 'sf-field' });
      input.replaceWith(wrap);
      wrap.append(el('span'), input);
      wrap.firstChild.textContent = text;
    }
  }
  // The collector line's boxes only had placeholders, which vanish once they hold a value
  // (a bare "2026" and "P" said nothing about what they were). Give them captions.
  const CAPTIONS = {
    'info-number': 'Collector number',
    'info-rarity': 'Rarity (C, U, R, M)',
    'info-note': 'Note',
    'info-set': 'Set code',
    'info-language': 'Language',
    'info-artist': 'Artist',
    'info-year': 'Year',
    'set-symbol-code': 'Set code',
    'set-symbol-rarity': 'Rarity (c, u, r, m)',
  };
  for (const [id, text] of Object.entries(CAPTIONS)) {
    const input = document.getElementById(id);
    if (!input || input.closest('.sf-field')) continue;
    const wrap = el('label', { class: 'sf-field' });
    input.replaceWith(wrap);
    wrap.append(el('span'), input);
    wrap.firstChild.textContent = text;
  }
  // Card Conjurer explains its localStorage limit; Spellforge's library has none.
  for (const h of panelBody.querySelectorAll('.collapsible')) if (/How are my cards saved/i.test(h.textContent)) h.parentElement.remove();
  const ccSave = [...panelBody.querySelectorAll('#creator-menu-import > .readable-background')].find((d) => d.querySelector('#load-card-options'));
  if (ccSave) {
    const note = el('p', { class: 'sf-note' }, 'Saved cards live in your Spellforge library (no size limit). Use <b>Library</b> in the top bar to browse them.');
    ccSave.prepend(note);
  }
  // Long explanatory captions become compact hints.
  for (const h of panelBody.querySelectorAll('h5.input-description')) {
    if (h.textContent.trim().length > 110 && !h.classList.contains('collapsible')) h.classList.add('sf-hint');
  }

  // ------------------------------------------------------------------ sections
  // Each section remembers how far down you were, so switching tabs never jumps you to the top
  // (or scrolls the new section through the old one's position).
  const scrollPos = new Map();
  function show(id) {
    const s = sections.get(id);
    if (!s) return;
    if (id === current) {
      panelBody.scrollTo({ top: 0, behavior: 'smooth' }); // tapping the open tab again goes back to its top
      return;
    }
    if (current) {
      scrollPos.set(current, panelBody.scrollTop);
      sections.get(current).node.hidden = true;
      sections.get(current).button.classList.remove('active');
    }
    current = id;
    s.node.hidden = false;
    s.button.classList.add('active');
    panelHead.querySelector('h2').textContent = s.label;
    panelHead.querySelector('p').textContent = s.sub;
    panelBody.scrollTop = scrollPos.get(id) || 0;
    app.dataset.section = id;
    try {
      localStorage.setItem('sf-section', id);
    } catch {}
  }
  let start = 'frame';
  try {
    start = localStorage.getItem('sf-section') || 'frame';
  } catch {}
  show(sections.has(start) ? start : 'frame');

  // Text section: one-tap symbols. Card Conjurer needs codes like {W} or {untap} typed
  // by hand (and an em dash is hard to type on a phone); these buttons put them in at the
  // cursor, or around the selection for flavor/italic.
  const editor = $('#text-editor');
  if (editor) {
    const BASE_IMG = '/img/manaSymbols/';
    const SYMBOLS = [
      ['{W}', 'w', 'White'], ['{U}', 'u', 'Blue'], ['{B}', 'b', 'Black'], ['{R}', 'r', 'Red'], ['{G}', 'g', 'Green'], ['{C}', 'c', 'Colorless'],
      ['{X}', 'x', 'X'], ['{1}', '1', '1'], ['{2}', '2', '2'], ['{3}', '3', '3'], ['{4}', '4', '4'],
      ['{T}', 't', 'Tap'], ['{untap}', 'untap', 'Untap'], ['{E}', 'e', 'Energy'], ['{S}', 's', 'Snow'], ['{P}', 'p', 'Phyrexian'],
    ];
    const TEXT = [
      ['—', 'Em dash (type lines, "Kicker—")'],
      ['•', 'Bullet (modal spells)'],
      ['{flavor}', 'Flavor text starts here (bar + italics)'],
      ['{divider}', 'Flavor bar without italics'],
      ['{lns}', 'New line without the paragraph gap'],
    ];
    const palette = el('div', { class: 'sf-symbols', role: 'toolbar', 'aria-label': 'Insert symbol' });
    const insert = (code) => {
      const start = editor.selectionStart ?? editor.value.length;
      const end = editor.selectionEnd ?? start;
      editor.focus({ preventScroll: true });
      editor.setRangeText(code === '•' ? '• ' : code, start, end, 'end');
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    };
    for (const [code, file, label] of SYMBOLS) {
      const b = el('button', { type: 'button', class: 'sf-sym', title: `${label}  ${code}`, 'aria-label': label });
      b.appendChild(el('img', { src: `${BASE_IMG}${file}.svg`, alt: '', draggable: 'false' }));
      b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the cursor in the text box
      b.addEventListener('click', () => insert(code));
      palette.appendChild(b);
    }
    for (const [code, label] of TEXT) {
      const b = el('button', { type: 'button', class: 'sf-sym sf-sym-text', title: label, 'aria-label': label });
      b.textContent = code.startsWith('{') ? code.slice(1, -1) : code;
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => insert(code));
      palette.appendChild(b);
    }
    // Keyword reminder text (an idea from Magic Set Editor): one button adds the standard
    // italic reminder after lines that are only keywords ("Flying, vigilance"), or takes
    // it off again if every keyword line already has it.
    const reminderBtn = el('button', { type: 'button', class: 'sf-sym sf-sym-text sf-sym-reminder', title: 'Add or remove keyword reminder text (Flying, Ward {2}, Kicker…)', 'aria-label': 'Keyword reminder text' });
    reminderBtn.textContent = '(reminder)';
    reminderBtn.addEventListener('mousedown', (e) => e.preventDefault());
    reminderBtn.addEventListener('click', () => {
      const r = window.spellforgeReminders.toggle(editor.value);
      if (!r.count) {
        window.spellforge?.toast('No keyword lines found. Put keywords on their own line, like "Flying, lifelink" or "Ward {2}".');
        return;
      }
      editor.value = r.text;
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      window.spellforge?.toast(`${r.added ? 'Added' : 'Removed'} reminder text on ${r.count} line${r.count === 1 ? '' : 's'}.`);
    });
    palette.appendChild(reminderBtn);
    editor.after(palette);
  }

  // Text section: tapping a text field focuses the editor.
  $('#text-options')?.addEventListener('click', () => setTimeout(() => $('#text-editor')?.focus({ preventScroll: true }), 0));

  // ------------------------------------------------------------------ card title
  function refreshTitle() {
    let name = '';
    try {
      name = window.getCardName ? window.getCardName() : '';
    } catch {}
    title.textContent = name && name !== 'unnamed' ? name : 'Untitled card';
  }
  let titleTimer = 0;
  document.addEventListener('input', () => {
    clearTimeout(titleTimer);
    titleTimer = setTimeout(refreshTitle, 300);
  });
  document.addEventListener('spellforge:card-loaded', refreshTitle);
  document.addEventListener('spellforge:ready', refreshTitle);

  // ------------------------------------------------------------------ zoom (view only)
  // Sizes are worked out from the full card (cardCanvas), not the preview canvas: Card
  // Conjurer's preview is a fixed portrait 1005x1407, so landscape cards (battles) came out
  // squashed and the card was soft on high-DPI screens. The preview now always has the card's
  // own shape and about as many pixels as the screen shows (never more than the card has).
  // 100% zoom = half the card's full size, as before.
  let zoom = 'fit';
  const full = () => window.cardCanvas || canvas;
  const logical = () => ({ w: full().width / 2, h: full().height / 2 });
  function fitScale() {
    const r = stageInner.getBoundingClientRect();
    const { w, h } = logical();
    return Math.max(0.1, Math.min((r.width - 32) / w, (r.height - 32) / h));
  }
  function sizePreview(cssWidth) {
    const c = full();
    if (!c.width || !c.height || c === canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(Math.min(c.width, Math.max(400, Math.ceil((cssWidth * dpr) / 50) * 50)));
    const h = Math.round((w * c.height) / c.width);
    if (canvas.width === w && canvas.height === h) return;
    canvas.width = w;
    canvas.height = h;
    try {
      const ctx = window.previewContext || canvas.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(c, 0, 0, w, h);
    } catch {}
  }
  function setZoom(z) {
    zoom = z === 'fit' ? 'fit' : Math.min(4, Math.max(0.15, z));
    const s = zoom === 'fit' ? fitScale() : zoom;
    const cssWidth = Math.round(logical().w * s);
    cardWrap.style.width = `${cssWidth}px`;
    sizePreview(cssWidth);
    zoomBar.querySelector('.sf-zoom-label').textContent = zoom === 'fit' ? 'Fit' : `${Math.round(s * 100)}%`;
    stageInner.classList.toggle('sf-zoomed', zoom !== 'fit');
    if (zoom !== 'fit') zoom = s;
  }
  new ResizeObserver(() => zoom === 'fit' && setZoom('fit')).observe(stageInner);
  // A frame version can change the card's size or shape (battles are landscape, some packs
  // add bleed margins): refit when it does.
  let cardShape = '';
  document.addEventListener('spellforge:drawn', () => {
    const c = full();
    const shape = `${c.width}x${c.height}`;
    if (shape !== cardShape) {
      cardShape = shape;
      setZoom(zoom);
    }
  });
  matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`).addEventListener?.('change', () => setZoom(zoom));
  setZoom('fit');

  // ------------------------------------------------------------------ art: touch drag, wheel and pinch zoom
  // Card Conjurer drags art with the mouse only; pointer events add touch and pen.
  const target = () => ($('#drag-target-setSymbol')?.checked ? 'setSymbol' : 'art');
  const edited = () => (target() === 'art' ? window.artEdited?.() : window.setSymbolEdited?.());
  const scaleToCard = () => (window.card?.width || 2010) / canvas.getBoundingClientRect().width;
  const nudge = (id, d) => {
    const i = $(id);
    if (i) i.value = Math.round((parseFloat(i.value) || 0) + d);
  };
  const zoomBy = (factor) => {
    const i = $(`#${target()}-zoom`);
    if (!i) return;
    i.value = Math.max(0.1, Math.round((parseFloat(i.value) || 100) * factor * 10) / 10);
  };
  const pointers = new Map();
  let pinch = null;
  let raf = 0;
  // While a finger is on the art, the bridge paints a light live preview and draws the
  // full card once when the gesture ends (see artGesture in bridge.js).
  const fastArt = () => window.spellforge?.artGesture;
  let fast = false;
  const schedule = () => {
    if (fast && fastArt().move()) return;
    if (!raf) raf = requestAnimationFrame(() => ((raf = 0), edited()));
  };
  const startFast = () => {
    if (!fast && target() === 'art' && fastArt()) fast = fastArt().start();
  };
  const endFast = () => {
    if (!fast) return;
    fast = false;
    fastArt().end();
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return; // Card Conjurer's own mouse dragging handles this
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    startFast();
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = Math.hypot(a.x - b.x, a.y - b.y);
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    e.preventDefault();
    const cur = { x: e.clientX, y: e.clientY };
    pointers.set(e.pointerId, cur);
    if (pointers.size === 1) {
      const k = scaleToCard();
      let dx = (cur.x - prev.x) * k;
      let dy = (cur.y - prev.y) * k;
      // Card Conjurer shows a landscape card turned; Spellforge's own editor shows it upright.
      if (window.card?.landscape && !window.spellforgeEditor) [dx, dy] = [-dy, dx];
      nudge(`#${target()}-x`, dx);
      nudge(`#${target()}-y`, dy);
      schedule();
    } else if (pointers.size === 2 && pinch) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      zoomAround(d / pinch);
      pinch = d;
      schedule();
    }
  });
  const end = (e) => {
    if (!pointers.delete(e.pointerId)) return;
    if (pointers.size < 2) pinch = null;
    if (pointers.size === 0) endFast();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.style.touchAction = 'none';
  /** Zoom the art keeping the card's centre point steady. */
  function zoomAround(factor) {
    const t = target();
    const z = $(`#${t}-zoom`);
    const before = parseFloat(z?.value) || 100;
    zoomBy(factor);
    const after = parseFloat(z?.value) || before;
    if (t !== 'art' || !window.art) return;
    const ratio = after / before;
    const cx = (window.card?.width || 2010) / 2;
    const cy = (window.card?.height || 2814) / 2;
    const x = $('#art-x');
    const y = $('#art-y');
    x.value = Math.round(cx - (cx - (parseFloat(x.value) || 0)) * ratio);
    y.value = Math.round(cy - (cy - (parseFloat(y.value) || 0)) * ratio);
  }
  let wheelEnd = 0;
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (!pointers.size) {
        startFast();
        clearTimeout(wheelEnd);
        wheelEnd = setTimeout(() => !pointers.size && endFast(), 220);
      }
      if (e.ctrlKey && !e.deltaMode) {
        // trackpad pinch arrives as ctrl+wheel
        e.preventDefault();
        zoomAround(Math.exp(-e.deltaY / 200));
        schedule();
        return;
      }
      e.preventDefault();
      zoomAround(Math.exp(-e.deltaY / 600));
      schedule();
    },
    { passive: false },
  );

  // ------------------------------------------------------------------ library gallery
  // Every saved card as a picture, newest first, with search, sorting, duplicate and delete.
  // Pictures are made when a card is saved; cards saved before this get theirs from
  // "Make previews", which opens each one in turn.
  const drawer = el('div', { class: 'sf-drawer sf-gallery', hidden: '', role: 'dialog', 'aria-label': 'Library' });
  drawer.innerHTML = `<div class="sf-drawer-panel">
    <div class="sf-drawer-head"><h2>Library <span class="sf-lib-count"></span></h2><button type="button" class="sf-icon-btn" data-close aria-label="Close">${icon('close')}</button></div>
    <div class="sf-lib-tools">
      <label class="sf-search">${icon('search')}<input type="search" placeholder="Search your cards" aria-label="Search your cards"></label>
      <select class="sf-lib-sort" aria-label="Sort cards"><option value="recent">Recent</option><option value="name">A to Z</option><option value="set">Set order</option></select>
    </div>
    <div class="sf-lib-sets" role="tablist" aria-label="Sets"></div>
    <div class="sf-lib-setbar" hidden><div><b></b><span></span></div><div>
      <button type="button" class="sf-btn sf-quiet" data-set-edit>Edit set</button>
      <button type="button" class="sf-btn sf-primary" data-set-update title="Give every card in this set its code, symbol and collector number">Update cards</button>
    </div></div>
    <div class="sf-lib-setbar sf-lib-deckbar" hidden><div><b></b><span></span></div><div>
      <button type="button" class="sf-btn sf-quiet" data-deck-del>Delete deck</button>
      <button type="button" class="sf-btn sf-quiet" data-deck-print>Print…</button>
      <button type="button" class="sf-btn sf-primary" data-deck-tts>TTS deck…</button>
    </div></div>
    <div class="sf-lib-missing" hidden><span></span><button type="button" class="sf-btn sf-quiet" data-thumbs>Make previews</button></div>
    <ul class="sf-lib-grid"></ul>
    <p class="sf-empty" hidden>No saved cards yet. Press <b>Save</b> to add the current card.</p>
    <div class="sf-drawer-foot"><button type="button" class="sf-btn sf-quiet" data-open>Open card file…</button></div>
  </div>`;
  document.body.appendChild(drawer);
  const list = $('.sf-lib-grid', drawer);
  const search = $('input', drawer);
  const sortSel = $('.sf-lib-sort', drawer);
  try {
    sortSel.value = localStorage.getItem('sf-lib-sort') || 'recent';
  } catch {}
  let rows = [];
  drawer.addEventListener('click', (e) => {
    if (e.target === drawer || e.target.closest('[data-close]')) closeLibrary();
    if (e.target.closest('[data-open]')) {
      closeLibrary();
      command('open-file');
    }
    if (e.target.closest('[data-thumbs]')) makePreviews();
    if (!e.target.closest('.sf-lib-menu, .sf-lib-more')) closeTileMenus();
  });
  search.addEventListener('input', renderLibrary);
  // Sets: a row of chips filters the library to one set; the set bar numbers its cards.
  let setFilter = 'all';
  const Sets = () => window.spellforgeSets;
  function renderSetChips() {
    const bar = $('.sf-lib-sets', drawer);
    bar.textContent = '';
    const sets = Sets()?.list() || [];
    if (!Sets()) return;
    if (setFilter !== 'all' && setFilter !== 'none' && !setFilter.startsWith('deck:') && !sets.some((x) => x.id === setFilter)) setFilter = 'all';
    const chip = (id, label, count) => {
      const b = el('button', { type: 'button', role: 'tab', class: `sf-chip${setFilter === id ? ' active' : ''}`, 'aria-selected': String(setFilter === id) });
      b.textContent = count == null ? label : `${label} · ${count}`;
      b.onclick = () => {
        setFilter = id;
        if (id.startsWith('deck:')) sortSel.value = 'name';
        else if (id !== 'all' && id !== 'none') sortSel.value = 'set';
        renderLibrary();
      };
      bar.appendChild(b);
    };
    chip('all', 'All cards', rows.length);
    for (const x of sets) chip(x.id, x.name, rows.filter((r) => r.set === x.id).length);
    if (sets.length) chip('none', 'Not in a set', rows.filter((r) => !r.set || !sets.some((x) => x.id === r.set)).length);
    for (const d of Decks()?.list() || []) {
      const n = d.cards.filter((c) => rows.some((r) => r.key === c.key)).length;
      chip(`deck:${d.id}`, `Deck: ${d.name}`, n);
    }
    const add = el('button', { type: 'button', class: 'sf-chip sf-chip-add' }, '+ New set');
    add.onclick = async () => {
      const made = await Sets().editDialog();
      if (made && !made.deleted) {
        setFilter = made.id;
        sortSel.value = 'set';
        renderLibrary();
      }
    };
    bar.appendChild(add);
    if (Decks()) {
      const imp = el('button', { type: 'button', class: 'sf-chip sf-chip-add' }, '+ Import deck list');
      imp.onclick = async () => {
        const deck = await Decks().importDialog();
        if (deck) {
          setFilter = `deck:${deck.id}`;
          sortSel.value = 'name';
        }
        await refreshLibrary();
      };
      bar.appendChild(imp);
    }
  }
  const Decks = () => window.spellforgeDecks;
  const activeDeck = () => (setFilter.startsWith('deck:') ? Decks()?.get(setFilter.slice(5)) : null);
  const deckCounts = (d, opts) => (Decks()?.countsOf(d, opts) || d.cards).filter((c) => rows.some((r) => r.key === c.key)).map((c) => ({ key: c.key, count: c.count }));
  $('[data-deck-print]', drawer).addEventListener('click', () => {
    const d = activeDeck();
    if (!d) return;
    closeLibrary();
    window.spellforgeTTS?.open('print', { counts: deckCounts(d) });
  });
  $('[data-deck-tts]', drawer).addEventListener('click', () => {
    const d = activeDeck();
    if (!d) return;
    closeLibrary();
    window.spellforgeTTS?.open('tts', { counts: deckCounts(d), name: d.name });
  });
  $('[data-deck-del]', drawer).addEventListener('click', async () => {
    const d = activeDeck();
    if (!d) return;
    const pick = await window.spellforge.choose(`Delete the deck "${d.name}"? Its cards stay in your library.`, [
      { id: 'delete', label: 'Delete deck', primary: true },
      { id: 'cancel', label: 'Cancel' },
    ]);
    if (pick !== 'delete') return;
    Decks().remove(d.id);
    setFilter = 'all';
    renderLibrary();
  });
  document.addEventListener('spellforge:decks-changed', () => !drawer.hidden && renderLibrary());
  $('[data-set-edit]', drawer).addEventListener('click', async () => {
    const set = Sets().get(setFilter);
    if (!set) return;
    const res = await Sets().editDialog(set);
    if (res?.deleted) {
      Sets().setMembership(rows.filter((r) => r.set === res.id).map((r) => r.key), null);
      Sets().remove(res.id);
      setFilter = 'all';
    }
    await refreshLibrary();
  });
  $('[data-set-update]', drawer).addEventListener('click', async (e) => {
    const set = Sets().get(setFilter);
    const keys = rows.filter((r) => r.set === setFilter).map((r) => r.key);
    if (!set || !keys.length) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    const note = $('.sf-lib-setbar span', drawer);
    try {
      const { failed } = await Sets().updateSetCards(set, keys, (i, n, key) => (note.textContent = ` · Updating ${i + 1} of ${n}: ${key}`));
      window.spellforge.toast(`Updated ${keys.length - failed} card${keys.length - failed === 1 ? '' : 's'} in "${set.name}"${failed ? ` (${failed} could not be opened)` : ''}.`);
    } finally {
      btn.disabled = false;
      await refreshLibrary();
    }
  });
  document.addEventListener('spellforge:sets-changed', () => !drawer.hidden && renderLibrary());
  sortSel.addEventListener('change', () => {
    try {
      localStorage.setItem('sf-lib-sort', sortSel.value);
    } catch {}
    renderLibrary();
  });
  const ago = (iso) => {
    const t = Date.parse(iso || '');
    if (!t) return '';
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h} h ago`;
    const d = Math.round(h / 24);
    return d < 30 ? `${d} day${d === 1 ? '' : 's'} ago` : new Date(t).toLocaleDateString();
  };
  const closeTileMenus = () => drawer.querySelectorAll('.sf-lib-menu').forEach((m) => m.remove());
  async function loadRows() {
    try {
      rows = (await window.spellforge.libraryList()) || [];
    } catch (err) {
      console.warn('spellforge: library list', err);
      rows = [];
    }
  }
  function renderLibrary() {
    const q = search.value.trim().toLowerCase();
    renderSetChips();
    const known = new Set((Sets()?.list() || []).map((x) => x.id));
    let shown = rows.filter((r) => !q || r.key.toLowerCase().includes(q));
    const deck = activeDeck();
    if (setFilter.startsWith('deck:') && !deck) setFilter = 'all';
    if (deck) {
      const inDeck = new Set(deck.cards.map((c) => c.key));
      shown = shown.filter((r) => inDeck.has(r.key));
    } else if (setFilter === 'none') shown = shown.filter((r) => !r.set || !known.has(r.set));
    else if (setFilter !== 'all') shown = shown.filter((r) => r.set === setFilter);
    if (sortSel.value === 'name') shown.sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true, sensitivity: 'base' }));
    else if (sortSel.value === 'set' && Sets()) {
      const order = Sets().orderKeys(shown.map((r) => r.key));
      shown.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
    } else shown.sort((a, b) => (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0));
    const deckBar = $('.sf-lib-deckbar', drawer);
    deckBar.hidden = !deck;
    if (deck) {
      const have = deckCounts(deck);
      const copies = have.reduce((a, c) => a + c.count, 0);
      deckBar.querySelector('b').textContent = deck.name;
      deckBar.querySelector('span').textContent = ` · ${have.length} card${have.length === 1 ? '' : 's'}, ${copies} cop${copies === 1 ? 'y' : 'ies'} · tap ⋯ on a card to replace its art`;
    }
    const setBar = $('.sf-lib-setbar:not(.sf-lib-deckbar)', drawer);
    const activeSet = setFilter !== 'all' && setFilter !== 'none' ? Sets()?.get(setFilter) : null;
    setBar.hidden = !activeSet;
    if (activeSet) {
      const n = rows.filter((r) => r.set === activeSet.id).length;
      setBar.querySelector('b').textContent = `${activeSet.name}${activeSet.code ? ` (${activeSet.code})` : ''}`;
      setBar.querySelector('span').textContent = ` · ${n} card${n === 1 ? '' : 's'}${n ? ' · Update cards numbers them in set order' : ' · add cards from a card\'s ⋯ menu'}`;
      setBar.querySelector('[data-set-update]').disabled = !n;
    }
    list.textContent = '';
    $('.sf-lib-count', drawer).textContent = rows.length ? `(${rows.length})` : '';
    $('.sf-empty', drawer).hidden = rows.length > 0;
    const missing = rows.filter((r) => !r.thumb).length;
    const bar = $('.sf-lib-missing', drawer);
    bar.hidden = !missing || !window.spellforgeHost?.librarySetThumb;
    bar.firstChild.textContent = `${missing} card${missing === 1 ? ' has' : 's have'} no preview yet.`;
    const current = window.card?.sfKey;
    for (const r of shown) {
      const li = el('li', { class: `sf-lib-tile${r.key === current ? ' sf-current' : ''}` });
      const open = el('button', { type: 'button', class: 'sf-lib-open', title: `Open ${r.key}` });
      const pic = r.thumb ? el('img', { src: r.thumb, alt: '', loading: 'lazy', decoding: 'async' }) : el('div', { class: 'sf-lib-nopic' }, icon('library'));
      const name = el('span', { class: 'sf-lib-name' });
      name.textContent = r.key;
      const meta = el('span', { class: 'sf-lib-meta' });
      const inDeck = deck?.cards.find((c) => c.key === r.key);
      meta.textContent = [inDeck ? `${inDeck.count}x` : '', r.key === current ? 'Open now' : ago(r.updatedAt)].filter(Boolean).join(' · ');
      open.append(pic, name, meta);
      open.addEventListener('click', async () => {
        closeLibrary();
        if (r.key !== window.card?.sfKey) await window.spellforge.autoSaveToLibrary?.();
        await window.spellforge.openFromLibrary(r.key).catch((err) => window.spellforge.toast(`Couldn't open "${r.key}": ${err.message || err}`, true));
      });
      const more = el('button', { type: 'button', class: 'sf-icon-btn sf-lib-more', 'aria-label': `More for ${r.key}` }, icon('more'));
      more.addEventListener('click', (e) => {
        e.stopPropagation();
        const had = li.querySelector('.sf-lib-menu');
        closeTileMenus();
        if (had) return;
        const menu = el('div', { class: 'sf-lib-menu', role: 'menu' });
        const item = (label, fn, cls = '') => {
          const b = el('button', { type: 'button', role: 'menuitem', class: cls });
          b.textContent = label;
          b.addEventListener('click', async (ev) => {
            ev.stopPropagation();
            closeTileMenus();
            await fn();
          });
          menu.appendChild(b);
        };
        if (Decks()) item('Replace art…', async () => {
          await Decks().replaceArt(r.key);
          await refreshLibrary();
        });
        item('Duplicate', async () => {
          try {
            const copy = await window.spellforge.duplicateInLibrary(r.key);
            window.spellforge.toast(`Made a copy: "${copy}"`);
          } catch (err) {
            window.spellforge.toast(`Couldn't copy "${r.key}": ${err.message || err}`, true);
          }
        });
        if (Sets()) {
          const inSet = r.set && Sets().get(r.set);
          item(inSet ? 'Move to another set…' : 'Add to set…', async () => {
            const set = await Sets().pickDialog(`Put "${r.key}" in which set?`);
            if (set && !set.deleted) {
              Sets().setMembership([r.key], set);
              window.spellforge.toast(`"${r.key}" is in "${set.name}". Press Update cards there to number it.`);
            }
          });
          if (inSet) item(`Remove from ${inSet.name}`, () => Sets().setMembership([r.key], null));
        }
        item('Delete', async () => {
          const pick = await window.spellforge.choose(`Delete "${r.key}"? ${isWeb ? 'It moves to Recently deleted (Settings on Home) for 30 days.' : "It moves to the library's trash."}`, [
            { id: 'delete', label: 'Delete', primary: true },
            { id: 'cancel', label: 'Cancel' },
          ]);
          if (pick !== 'delete') return;
          localStorage.removeItem(r.key);
          if (window.card?.sfKey === r.key) delete window.card.sfKey;
          window.loadAvailableCards?.();
          await refreshLibrary();
        }, 'sf-danger');
        li.appendChild(menu);
      });
      li.append(open, more);
      list.appendChild(li);
    }
  }
  async function refreshLibrary() {
    await loadRows();
    renderLibrary();
  }
  document.addEventListener('spellforge:library-changed', () => !drawer.hidden && refreshLibrary());
  async function makePreviews() {
    const keys = rows.filter((r) => !r.thumb).map((r) => r.key);
    if (!keys.length) return;
    const bar = $('.sf-lib-missing', drawer);
    const btn = $('[data-thumbs]', drawer);
    btn.disabled = true;
    try {
      await window.spellforge.makeMissingThumbs(keys, (i, n) => (bar.firstChild.textContent = `Making previews… ${i + 1} of ${n}`));
    } finally {
      btn.disabled = false;
      await refreshLibrary();
    }
  }
  async function openLibrary(filter) {
    if (typeof filter === 'string' && filter) setFilter = filter; // 'deck:<id>' from Home
    search.value = '';
    list.textContent = '';
    drawer.hidden = false;
    await refreshLibrary();
    if (matchMedia('(pointer: fine)').matches) setTimeout(() => search.focus({ preventScroll: true }), 50);
  }
  function closeLibrary() {
    drawer.hidden = true;
    closeTileMenus();
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeLibrary();
      exportMenu.hidden = true;
      document.querySelectorAll('.sf-dialog.opened').forEach((d) => d.classList.remove('opened'));
    }
  });

  // ------------------------------------------------------------------ back button closes pop-ups
  // On phones the system Back gesture used to leave the editor even when a sheet or menu was
  // open. Now an open pop-up (library, export menu, card-type picker, export sheet, layer
  // editor) takes one history step, so Back closes it and keeps you in the editor.
  if (isWeb) {
    const OPEN = '.sf-drawer:not([hidden]), .sf-menu:not([hidden]), .sf-picker, .sf-sheet-backdrop, .sf-dialog.opened';
    let pushed = false;
    let ignorePop = false;
    const closeAll = () => {
      closeLibrary();
      exportMenu.hidden = true;
      document.querySelectorAll('.sf-picker').forEach((p) => p.remove());
      document.querySelectorAll('.sf-sheet-backdrop [data-a="close"]').forEach((b) => b.click());
      document.querySelectorAll('.sf-dialog.opened').forEach((d) => d.classList.remove('opened'));
    };
    const sync = () => {
      const open = !!document.querySelector(OPEN);
      if (open && !pushed) {
        history.pushState({ sfPopup: true }, '');
        pushed = true;
      } else if (!open && pushed) {
        pushed = false;
        if (history.state?.sfPopup) {
          ignorePop = true;
          history.back();
        }
      }
    };
    window.addEventListener('popstate', () => {
      if (ignorePop) return void (ignorePop = false);
      if (pushed) {
        pushed = false;
        closeAll();
      }
    });
    let syncQueued = false;
    const queueSync = () => {
      if (!syncQueued) (syncQueued = true), queueMicrotask(() => ((syncQueued = false), sync()));
    };
    new MutationObserver(queueSync).observe(document.body, { childList: true });
    const watched = [drawer, exportMenu, ...document.querySelectorAll('.sf-dialog')];
    for (const w of watched) new MutationObserver(queueSync).observe(w, { attributes: true, attributeFilter: ['hidden', 'class'] });
  }

  // ------------------------------------------------------------------ phones: on-screen keyboard
  // While typing, the keyboard takes half the screen. The tab bar hides and the card shrinks
  // to a strip above the field, so the field and the live card both stay in view instead of
  // the whole page being pushed up and down.
  // The phone app asks for interactive-widget=resizes-content, so on Android the page itself
  // gets shorter when the keyboard opens. Browsers that only pan the page (iOS) are left as they are.
  if (matchMedia('(max-width: 820px)').matches) {
    let tallest = window.innerHeight;
    const typing = () => {
      const a = document.activeElement;
      return !!a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !/^(checkbox|radio|range|color|file|button|submit)$/.test(a.type)) || a.isContentEditable);
    };
    const update = () => {
      tallest = Math.max(tallest, window.innerHeight);
      const kb = typing() && window.innerHeight < tallest * 0.78;
      if (kb !== document.body.classList.contains('sf-kb')) document.body.classList.toggle('sf-kb', kb);
      // Keep the field being typed in on screen inside the (now shorter) panel.
      if (kb) requestAnimationFrame(() => document.activeElement?.scrollIntoView?.({ block: 'nearest' }));
    };
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', () => setTimeout(() => ((tallest = window.innerHeight), update()), 300));
    document.addEventListener('focusin', () => setTimeout(update, 50));
    document.addEventListener('focusout', () => setTimeout(update, 50));
  }

  // ------------------------------------------------------------------ start-up
  // The card is drawn in several passes while frames, fonts and the last card load. Keep it
  // out of sight until it settles (at most a moment), then fade it in, instead of showing
  // half-drawn frames and text popping in.
  cardWrap.classList.add('sf-card-loading');
  const reveal = () => cardWrap.classList.remove('sf-card-loading');
  setTimeout(reveal, 2500);
  document.addEventListener('spellforge:ready', reveal, { once: true });
  // Opening a library card on the phone: show its library picture straight away, until the
  // card itself has been drawn.
  try {
    const openKey = new URLSearchParams(location.search).get('open');
    const ph = openKey && JSON.parse(sessionStorage.getItem('sf-open-thumb') || 'null');
    sessionStorage.removeItem('sf-open-thumb');
    if (ph && ph.key === openKey && /^data:image\//.test(ph.dataUrl || '')) {
      const img = el('img', { class: 'sf-card-ph', alt: '', src: ph.dataUrl });
      cardWrap.appendChild(img);
      cardWrap.classList.add('sf-has-ph');
      const drop = () => {
        cardWrap.classList.remove('sf-has-ph');
        img.remove();
      };
      document.addEventListener('spellforge:ready', () => (window.spellforge?.whenIdle ? window.spellforge.whenIdle({ timeoutMs: 3000, quietMs: 80 }).then(drop, drop) : drop()), { once: true });
      setTimeout(drop, 30000);
    }
  } catch {}
  const settle = () => (window.spellforge?.whenIdle ? window.spellforge.whenIdle({ timeoutMs: 2500, quietMs: 120 }).then(reveal, reveal) : reveal());
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', settle, { once: true });
  else setTimeout(settle, 0);

  window.spellforgeUI = { show, openLibrary, setZoom };
})();

/*
 * Two-sided cards (transform / double-faced).
 *
 * A two-sided card is one card in the library: the face you are editing is the normal
 * Card Conjurer card, and the other face rides along inside it as card.sfDFC.other (a full
 * saved card of its own). Switching faces swaps the two, so every tool works on either face,
 * and saving, auto-save, undo, .sfcard files and the library all carry both.
 *
 * Each face has card.sfFace: which side it is, its frame colours ('auto' = from the mana
 * cost, or a list like ['W','U']), card kind (artifact, colourless, land...), frame style,
 * transform icon pair and colour indicator pips. Spellforge builds the real transform frame
 * layers from those (tagged sfRole), so the colour, P/T box, legend crown, icon and pips are
 * always right for that face, and layers you add yourself are never touched. Card
 * Conjurer's auto-frame (which would rebuild a plain one-sided frame) is off for these cards.
 *
 * Export gives one image per face, named "<name> (front)" and "<name> (back)".
 */
(() => {
  if (typeof window.card === 'undefined' || !document.querySelector('#frame-picker')) return;

  const sf = () => window.spellforge;
  const toast = (t, err) => sf()?.toast?.(t, err);
  const clone = (o) => JSON.parse(JSON.stringify(o, (k, v) => (k === 'image' && v && typeof v === 'object' ? undefined : v)));
  const COLORS = ['W', 'U', 'B', 'R', 'G'];
  const COLOR_NAMES = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', M: 'Multicolored', A: 'Artifact', C: 'Colorless', L: 'Land', V: 'Vehicle' };

  // ------------------------------------------------------------------ frame geometry (Card Conjurer's transform packs)
  const STYLES = { regular: 'Regular', borderless: 'Borderless', extended: 'Extended art', nyx: 'Nyx (enchantment)', snow: 'Snow' };
  const AVAILABLE = {
    regular: { front: 'W U B R G M A V L C WL UL BL RL GL ML', back: 'W U B R G M A V L C WL UL BL RL GL ML' },
    nyx: { front: 'W U B R G M A C', back: 'W U B R G M A C' },
    snow: { front: 'W U B R G M A L WL UL BL RL GL ML', back: 'W U B R G M A L' },
    borderless: { front: 'W U B R G M A C L', back: 'W U B R G M A C L' },
    extended: { front: 'W U B R G M A L', back: 'W U B R G M A L' },
  };
  // Borderless and extended-art faces are whole-card art with their own frame images
  // (Card Conjurer's "Transform Borderless (Alt)" and "Transform Extended" packs).
  const FULL_ART = { borderless: true, extended: true };
  const ICONS = {
    arrow: ['Triangle', 'default.png', 'downArrow.png'],
    sun: ['Sun / moon', 'sun.svg', 'moon.svg'],
    compass: ['Compass / land', 'compass.svg', 'land.svg'],
    spark: ['Planeswalker', 'spark.svg', 'planeswalker.svg'],
    eldrazi: ['Full moon / Eldrazi', 'fullmoon.svg', 'emrakul.svg'],
    fan: ['Fan', 'fanClosed.svg', 'fanOpen.svg'],
    none: ['No icon'],
  };
  const PT_BOUNDS = { x: 0.7573, y: 0.8848, width: 0.188, height: 0.0733 };
  const CROWN_BOUNDS = { x: 0.0274, y: 0.0191, width: 0.9454, height: 0.1667 };
  const ICON_BOUNDS = { front: { x: 0.0594, y: 0.0505, width: 0.0734, height: 0.0524 }, back: { x: 1737 / 2010, y: 0.0505, width: 0.0734, height: 0.0524 } };
  const PIP_BASE_BOUNDS = { x: 0.0767, y: 0.5748, width: 0.0467, height: 0.0334 };
  const RIGHT_HALF = { src: '/img/frames/maskRightHalf.png', name: 'Right Half' };
  const MASKS = {
    front: {
      Pinline: '/img/frames/m15/transform/regular/maskPinlineFront.png',
      Title: '/img/frames/m15/transform/regular/maskTitle.png',
      Type: '/img/frames/m15/regular/m15MaskType.png',
      Rules: '/img/frames/m15/transform/regular/maskRulesFront.png',
      Frame: '/img/frames/m15/transform/regular/maskFrameFront.png',
      Border: '/img/frames/m15/transform/regular/maskBorderFront.png',
    },
    back: {
      Pinline: '/img/frames/m15/transform/regular/new/maskPinlineBack.png',
      Title: '/img/frames/m15/transform/regular/new/maskTitle.png',
      Type: '/img/frames/m15/regular/m15MaskType.png',
      Rules: '/img/frames/m15/regular/m15MaskRules.png',
      Frame: '/img/frames/m15/transform/regular/new/maskFrameBack.png',
      Border: '/img/frames/m15/regular/m15MaskBorder.png',
    },
  };
  const MANA = { name: 'Mana Cost', text: '', y: 0.0613, width: 0.9292, height: 71 / 2100, oneLine: true, size: 71 / 1638, align: 'right', shadowX: -0.001, shadowY: 0.0029, manaCost: true, manaSpacing: 0 };
  const TEXT = {
    front: {
      mana: MANA,
      title: { name: 'Title', text: '', x: 0.16, y: 0.0522, width: 0.7547, height: 0.0543, oneLine: true, font: 'belerenb', size: 0.0381 },
      type: { name: 'Type', text: '', x: 0.0854, y: 0.5664, width: 0.8292, height: 0.0543, oneLine: true, font: 'belerenb', size: 0.0324 },
      rules: { name: 'Rules Text', text: '', x: 0.086, y: 0.6303, width: 0.828, height: 0.2875, size: 0.0362 },
      reminder: { name: 'Reverse PT', text: '', x: 0.086, y: 0.842, width: 0.838, height: 0.0362, size: 0.0291, oneLine: true, color: '#666', align: 'right', font: 'belerenbsc' },
      pt: { name: 'Power/Toughness', text: '', x: 0.7928, y: 0.902, width: 0.1367, height: 0.0372, size: 0.0372, font: 'belerenbsc', oneLine: true, align: 'center' },
    },
    back: {
      mana: MANA,
      title: { name: 'Title', text: '', x: 0.0854, y: 0.0522, width: 0.7547, height: 0.0543, oneLine: true, font: 'belerenb', size: 0.0381, color: 'white' },
      type: { name: 'Type', text: '', x: 0.0854, y: 0.5664, width: 0.8292, height: 0.0543, oneLine: true, font: 'belerenb', size: 0.0324, color: 'white' },
      rules: { name: 'Rules Text', text: '', x: 0.086, y: 0.6303, width: 0.828, height: 0.2875, size: 0.0362 },
      pt: { name: 'Power/Toughness', text: '', x: 0.7928, y: 0.902, width: 0.1367, height: 0.0372, size: 0.0372, font: 'belerenbsc', oneLine: true, align: 'center', color: 'white' },
    },
  };
  // Where each style differs from the regular transform layout: art window, card version,
  // text box positions and colours (borderless boxes are dark, so their text is white).
  const WHITE = { color: 'white' };
  const LAYOUT = {
    regular: { art: { x: 0.0767, y: 0.1129, width: 0.8476, height: 0.4429 }, version: { front: 'm15TransformFront', back: 'm15TransformBackNew' }, text: {} },
    borderless: {
      art: { x: 0, y: 0, width: 1, height: 0.9224 },
      version: { front: 'transformBorderlessAltFront', back: 'transformBorderlessAltBack' },
      text: { front: { title: WHITE, type: WHITE, rules: WHITE, pt: WHITE, reminder: { color: '#aaa' } }, back: { title: WHITE, type: WHITE, rules: WHITE, pt: WHITE } },
    },
    extended: {
      art: { x: 0, y: 0.081, width: 1, height: 0.531 },
      version: { front: 'transformExtendedFront', back: 'transformExtendedBack' },
      // The extended back face has its icon circle on the left of the name bar (so the icon goes
      // there too) and a colour dot built into its type bar, so its title and type line start further right.
      text: { front: { type: { color: 'white', shadowX: 0.0014, shadowY: 0.001 } }, back: { title: { x: 0.16 }, type: { x: 0.1294, width: 0.7854, color: 'white', shadowX: 0.0014, shadowY: 0.001 } } },
    },
  };
  const layoutOf = (style) => LAYOUT[style] || LAYOUT.regular;
  /** The text boxes of one face in one style. */
  function textFor(side, style) {
    const extra = layoutOf(style).text[side] || {};
    const out = {};
    for (const [k, box] of Object.entries(TEXT[side])) out[k] = { ...box, ...(extra[k] || {}) };
    return out;
  }
  const BORDERLESS_PT_BOUNDS = { x: 1146 / 1500, y: 1861 / 2100, width: 274 / 1500, height: 140 / 2100 };
  const FLOATING_CROWN_BOUNDS = { x: 0.0307, y: 0.0191, width: 0.9387, height: 0.1024 };
  const FLOATING_OUTLINE = { name: 'Legend Crown Outline', src: '/img/frames/m15/crowns/m15CrownFloatingOutline.png', masks: [], bounds: { x: 0.028, y: 0.0172, width: 0.944, height: 0.1062 } };

  // The type line moves right to make room for colour indicator pips (Card Conjurer's advice).
  const PIP_SHIFT = { front: 66 / 2010, back: 88 / 2010 };

  const strip = (s) => String(s || '').replace(/\{[^}]*\}/g, (m) => (/^\{[wubrgcxs\d/p]+\}$/i.test(m) ? m : ''));
  const manaColors = (mana) => COLORS.filter((c) => new RegExp(`\\{[^}]*${c}[^}]*\\}`, 'i').test(String(mana || '')));
  const textOf = (c, k) => c?.text?.[k]?.text || '';

  /** The colours and kind a face is drawn with. */
  function resolve(c) {
    const f = c.sfFace;
    const type = strip(textOf(c, 'type')).toLowerCase();
    let colors = f.colors === 'auto' ? manaColors(textOf(c, 'mana')) : f.colors.filter((x) => COLORS.includes(x));
    let kind = f.kind === 'auto' ? (type.includes('vehicle') ? 'V' : type.includes('artifact') ? 'A' : type.includes('land') ? 'L' : '') : f.kind || '';
    return { colors, kind };
  }

  function letterPath(side, style, letter) {
    const ok = (st) => AVAILABLE[st][side].split(' ').includes(letter);
    if (FULL_ART[style]) {
      // No coloured-land or vehicle versions: coloured lands use their colour, vehicles the artifact frame.
      let L = letter;
      if (!ok(style)) L = /^[WUBRGM]L$/.test(L) ? L[0] : 'A';
      if (style === 'borderless') return `/img/frames/m15/transform/borderlessAlt/${side === 'back' ? 'back/' : ''}${L === 'L' ? 'L' : L.toLowerCase()}.png`;
      return `/img/frames/m15/transform/extended/${L.toLowerCase()}${side === 'front' ? 'f' : 'b'}.png`;
    }
    const st = ok(style) ? style : 'regular';
    return side === 'front' ? `/img/frames/m15/transform/${st}/front${letter}.png` : `/img/frames/m15/transform/${st}/new/back${letter}.png`;
  }

  function masksFor(side, style) {
    if (style === 'borderless') {
      const S = side === 'front' ? 'Front' : 'Back';
      const m = (n) => `/img/frames/m15/transform/borderlessAlt/masks/mask${n}.png`;
      return { Pinline: m(`Pinline${S}`), Title: m(`Title${S}`), Type: m('Type'), Rules: m(`Rules${S}`), Frame: m(`TextBoxes${S}`), Border: m(`Border${S}`) };
    }
    if (style === 'extended') return { ...MASKS[side], Pinline: `/img/frames/m15/transform/extended/pinline${side === 'front' ? 'Front' : 'Back'}.svg` };
    return MASKS[side];
  }

  /** Spellforge's frame layers for one face, top layer first. */
  function buildLayers(c) {
    const f = c.sfFace;
    const side = f.side;
    const style = STYLES[f.style] ? f.style : 'regular';
    const { colors, kind } = resolve(c);
    const n = colors.length;
    const land = kind === 'L';
    const out = [];
    const tag = (o, role) => Object.assign(o, { sfRole: role });

    // Frame letters: pinline (1 or 2 colours), body (title/type/frame/border), rules box.
    let pins;
    if (n === 0) pins = [land ? 'L' : kind === 'A' || kind === 'V' ? kind : 'C'];
    else if (n === 1) pins = [colors[0] + (land ? 'L' : '')];
    else if (n === 2) pins = colors.map((x) => x + (land ? 'L' : ''));
    else pins = [land ? 'ML' : 'M'];
    let body;
    if (kind === 'A' || kind === 'V') body = kind;
    else if (land) body = n === 1 ? colors[0] + 'L' : 'L';
    else body = n === 0 ? 'C' : n === 1 ? colors[0] : 'M';
    const rules = kind === 'A' || kind === 'V' ? [body] : pins;

    // Icon, crown, P/T sit above the frame.
    const icon = ICONS[f.icon] && f.icon !== 'none' ? ICONS[f.icon][side === 'front' ? 1 : 2] : null;
    if (icon) out.push(tag({ name: `${ICONS[f.icon][0]} Transform Icon`, src: `/img/frames/m15/transform/icons/${icon}`, masks: [], bounds: { ...ICON_BOUNDS[style === 'extended' ? 'front' : side] } }, 'icon'));

    if (/\blegendary\b/i.test(strip(textOf(c, 'type')))) {
      const crownLetters = n === 2 ? colors : [n === 0 ? (land ? 'L' : kind === 'A' || kind === 'V' ? 'A' : 'C') : n === 1 ? colors[0] : 'M'];
      if (style === 'borderless') {
        // Floating crowns, as on one-sided borderless legends (the back face's crown leaves room for the icon on the right).
        crownLetters.forEach((L, i) => {
          const file = side === 'front' ? (L === 'C' ? 'a' : L.toLowerCase()) : L === 'L' ? 'L' : L.toLowerCase();
          const src = `/img/frames/m15/transform/crowns/floating/${side === 'back' ? 'backRight/' : ''}${file}.png`;
          out.push(tag({ name: `${COLOR_NAMES[L]} Legend Crown`, src, masks: i === 0 && crownLetters.length === 2 ? [{ ...RIGHT_HALF }] : [], bounds: side === 'front' ? { ...FLOATING_CROWN_BOUNDS } : { x: 0, y: 0, width: 1, height: 1 } }, 'crown'));
        });
        out.push(tag(JSON.parse(JSON.stringify(FLOATING_OUTLINE)), 'crown'));
      } else crownLetters.forEach((L, i) => {
        // Regular back faces put the icon on the right ("new" crowns); extended-art backs keep it on the left.
        const nu = side === 'back' && style !== 'extended' ? 'new/' : '';
        const src = L === 'C' ? `/img/frames/m15/transform/crowns/ub/regular/${nu}a.png` : `/img/frames/m15/transform/crowns/regular/${nu}${L.toLowerCase()}.png`;
        out.push(tag({ name: `${COLOR_NAMES[L]} Legend Crown`, src, masks: i === 0 && crownLetters.length === 2 ? [{ ...RIGHT_HALF }] : [], bounds: { ...CROWN_BOUNDS } }, 'crown'));
      });
      if (style !== 'borderless') out.push(tag({ name: 'Legend Crown Border Cover', src: '/img/black.png', masks: [], bounds: { x: 0.0394, y: 0.0277, width: 0.9214, height: 0.0177 } }, 'crown'));
    }

    if (strip(textOf(c, 'pt')).trim()) {
      let L = kind === 'V' ? 'V' : n === 0 ? 'A' : n === 1 ? colors[0] : 'M';
      if (style === 'nyx' && L === 'V') L = 'A';
      if (style === 'borderless') out.push(tag({ name: `${COLOR_NAMES[L]} Power/Toughness`, src: `/img/frames/m15/borderless/pt/${L.toLowerCase()}.png`, masks: [], bounds: { ...BORDERLESS_PT_BOUNDS } }, 'pt'));
      else {
        const src = side === 'front' ? `/img/frames/m15/regular/m15PT${L}.png` : `/img/frames/m15/transform/regular/pt${L}.png`;
        out.push(tag({ name: `${COLOR_NAMES[L]} Power/Toughness`, src, masks: [], bounds: { ...PT_BOUNDS } }, 'pt'));
      }
    }

    const mask = (name) => ({ src: masksFor(side, style)[name], name });
    const layer = (L, maskName, half) => tag({ name: `${COLOR_NAMES[L.replace(/L$/, '')] || COLOR_NAMES[L]}${L.length === 2 ? ' Land' : ''} Frame`, src: letterPath(side, style, L), masks: [mask(maskName), ...(half ? [{ ...RIGHT_HALF }] : [])] }, 'frame');
    const same = pins.length === 1 && rules.length === 1 && pins[0] === body && rules[0] === body;
    if (same) out.push(tag({ name: `${COLOR_NAMES[body.replace(/L$/, '')] || COLOR_NAMES[body]}${body.length === 2 ? ' Land' : ''} Frame`, src: letterPath(side, style, body), masks: [] }, 'frame'));
    else {
      pins.forEach((L, i) => out.push(layer(L, 'Pinline', pins.length === 2 && i === 0)));
      out.push(layer(body, 'Type'), layer(body, 'Title'));
      rules.forEach((L, i) => out.push(layer(L, 'Rules', rules.length === 2 && i === 0)));
      out.push(layer(body, 'Frame'), layer(body, 'Border'));
    }
    return out;
  }

  /** Colour indicator pips (Card Conjurer's "Color Identity Pips"), split into equal wedges. */
  function pipLayers(c) {
    const pips = (c.sfFace.pips || []).filter((x) => COLORS.includes(x));
    if (!pips.length) return [];
    const n = pips.length;
    // The pip art is drawn on a 1500x2100 card: circle at (150, 1242), radius 22. Wedges start at 12 o'clock.
    const wedge = (i) => {
      if (n === 1) return [];
      const cx = 150, cy = 1242, r = 40;
      const a0 = ((-90 + (i * 360) / n) * Math.PI) / 180;
      const a1 = ((-90 + ((i + 1) * 360) / n) * Math.PI) / 180;
      const p = (a) => `${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1500" height="2100" viewBox="0 0 1500 2100"><path d="M${cx},${cy}L${p(a0)}A${r},${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${p(a1)}Z" fill="#000"/></svg>`;
      return [{ src: `data:image/svg+xml,${encodeURIComponent(svg)}`, name: `Pip ${i + 1} of ${n}` }];
    };
    const out = pips.map((x, i) => ({ name: `${COLOR_NAMES[x]} Pip`, src: `/img/frames/m15/ciPips/${x.toLowerCase()}.svg`, masks: wedge(i), sfRole: 'pip' }));
    out.push({ name: 'Color Identity Pip Base', src: '/img/frames/m15/ciPips/base.png', masks: [], bounds: { ...PIP_BASE_BOUNDS }, sfRole: 'pip' });
    return out;
  }

  /** Moves the type line right while pips are shown, and back when they are not. */
  function placeTypeLine(c) {
    const t = c.text?.type;
    if (!t) return;
    const base = textFor(c.sfFace.side, c.sfFace.style).type;
    const shift = (c.sfFace.pips || []).length ? PIP_SHIFT[c.sfFace.side] : 0;
    const want = Math.round((base.x + shift) * 1e6) / 1e6;
    // Only move a type line that is where Spellforge put it (a hand-moved one stays put).
    const known = [];
    for (const st of Object.keys(STYLES)) {
      const x = textFor(c.sfFace.side, st).type.x;
      known.push(x, Math.round((x + PIP_SHIFT[c.sfFace.side]) * 1e6) / 1e6);
    }
    if (t.x == null || known.some((k) => Math.abs((t.x || 0) - k) < 1e-6)) {
      t.x = want;
      t.width = Math.round((base.width - shift) * 1e6) / 1e6;
    }
  }

  /**
   * Puts a face's art area, card version and text box colours/positions in line with its
   * frame style (after the style changes). The text itself is kept.
   */
  function applyLayout(c) {
    const side = c.sfFace.side;
    const lay = layoutOf(c.sfFace.style);
    c.version = lay.version[side];
    c.artBounds = { ...lay.art };
    const want = textFor(side, c.sfFace.style);
    for (const [k, box] of Object.entries(want)) {
      const t = c.text?.[k];
      if (!t) continue;
      for (const prop of ['color', 'shadowX', 'shadowY'].concat(k === 'title' ? ['x'] : [])) {
        if (prop in box) t[prop] = box[prop];
        else delete t[prop];
      }
    }
    placeTypeLine(c);
  }

  /** The whole frame for a saved face object (not the one on screen). */
  function framesFor(c) {
    const own = (c.frames || []).filter((f) => !f.sfRole);
    return [...own, ...pipLayers(c), ...buildLayers(c)];
  }

  // ------------------------------------------------------------------ the card on screen
  const isTwoSided = () => !!(window.card?.sfDFC?.other && window.card.sfFace);
  let rebuilding = false;
  /** Rebuilds Spellforge's layers on the open face; layers you added stay on top. */
  function rebuildOnScreen() {
    const c = window.card;
    if (!c.sfFace) return;
    rebuilding = true;
    try {
      placeTypeLine(c);
      const next = framesFor(c);
      const sig = (fs) => JSON.stringify(fs.map((f) => [f.src, f.masks?.map((m) => m.src), f.bounds]));
      if (sig(next) === sig(c.frames || [])) return false;
      c.frames = next;
      document.querySelector('#frame-list').innerHTML = '';
      c.frames.reverse();
      c.frames.forEach((f) => window.addFrame([], f));
      c.frames.reverse();
      window.drawFrames();
      window.drawTextBuffer?.();
      return true;
    } finally {
      rebuilding = false;
    }
  }

  // Card Conjurer's auto-frame would put a plain one-sided frame on a face. For two-sided cards
  // Spellforge follows the text instead: mana cost colours (when set to match it), P/T box, crown.
  const rawAutoFrame = window.autoFrame;
  if (typeof rawAutoFrame === 'function') {
    window.autoFrame = function autoFrame(...args) {
      const c = window.card;
      if (c?.sfFace) {
        if (!c.sfFace.manual) rebuildOnScreen();
        syncReminder();
        return;
      }
      return rawAutoFrame.apply(this, args);
    };
  }
  // Hand edits to a face's layers: stop rebuilding it from the text until a colour is picked again.
  document.addEventListener('spellforge:frame-hand-edit', () => {
    if (rebuilding || !window.card?.sfFace || window.card.sfFace.manual) return;
    window.card.sfFace.manual = true;
    renderPanel();
  });

  /** Front face: the small grey P/T at the bottom right shows the back face's P/T. */
  function syncReminder() {
    const c = window.card;
    if (!c?.sfFace || c.sfFace.side !== 'front' || !c.text?.reminder || !c.sfDFC?.other) return;
    const backPT = textOf(c.sfDFC.other, 'pt');
    const last = c.sfFace.reminderSynced;
    if (c.text.reminder.text === (last ?? '') && backPT !== c.text.reminder.text) {
      c.text.reminder.text = backPT;
      window.drawTextBuffer?.();
    }
    c.sfFace.reminderSynced = backPT;
  }

  // ------------------------------------------------------------------ making and switching faces
  function newFace(base, side, settings) {
    const c = clone(base);
    delete c.sfDFC;
    delete c.sfFrameStyle;
    c.sfAutoFrame = 'false';
    c.sfFace = { side, style: settings.style || 'regular', colors: settings.colors ?? 'auto', kind: settings.kind ?? 'auto', icon: settings.icon || 'arrow', pips: settings.pips || [] };
    const lay = layoutOf(c.sfFace.style);
    c.version = lay.version[side];
    c.artBounds = { ...lay.art };
    c.setSymbolBounds = { x: 0.9213, y: 0.591, width: 0.12, height: 0.041, vertical: 'center', horizontal: 'right' };
    c.watermarkBounds = { x: 0.5, y: 0.7762, width: 0.75, height: 0.2305 };
    const old = c.text || {};
    const text = {};
    for (const [k, box] of Object.entries(textFor(side, c.sfFace.style))) {
      text[k] = { ...box, text: settings.text?.[k] ?? old[k]?.text ?? '' };
      if (old[k]?.fontSize) text[k].fontSize = old[k].fontSize;
    }
    // Any extra boxes the card had (nickname, flavour...) come along unchanged.
    for (const [k, box] of Object.entries(old)) if (!(k in text) && k !== 'reminder') text[k] = box;
    c.text = text;
    c.frames = (c.frames || []).filter((f) => !f.sfRole && /\/stamp\//.test(f.src || '')); // keep holo stamps only
    placeTypeLine(c);
    c.frames = framesFor(c);
    return c;
  }

  async function makeTwoSided(opts = {}) {
    if (isTwoSided()) return;
    const cur = sf().getCard();
    const colors = opts.colors ?? 'auto';
    // Colour pips the card already had (added from Card Conjurer's pip pack) carry over.
    const pips = COLORS.filter((x) => (cur.frames || []).some((f) => f.name === `${COLOR_NAMES[x]} Pip`));
    const front = newFace(cur, 'front', { colors, style: opts.style, icon: opts.icon, pips });
    const frontColors = resolve(front);
    const back = newFace(cur, 'back', {
      style: opts.style,
      icon: opts.icon,
      colors: frontColors.colors,
      kind: frontColors.kind || 'auto',
      text: opts.backText || { mana: '', title: '', type: textOf(cur, 'type'), rules: '', pt: '' },
    });
    front.text.reminder.text = textOf(back, 'pt');
    front.sfFace.reminderSynced = front.text.reminder.text;
    front.sfDFC = { other: back };
    await sf().loadCard(front);
    document.dispatchEvent(new Event('change')); // undo step + auto-save
    renderPanel();
  }

  let switching = null;
  async function showSide(side) {
    if (!isTwoSided() || window.card.sfFace.side === side) return;
    if (switching) return switching;
    switching = (async () => {
      const cur = sf().getCard();
      const other = cur.sfDFC.other;
      delete cur.sfDFC;
      other.sfDFC = { other: cur };
      if (other.sfFace?.side === 'front' && other.text?.reminder) {
        const backPT = textOf(cur, 'pt');
        if ((other.text.reminder.text || '') === (other.sfFace.reminderSynced ?? '')) other.text.reminder.text = backPT;
        other.sfFace.reminderSynced = backPT;
      }
      await sf().loadCard(other);
      if (window.card.sfFace?.refitArt) {
        delete window.card.sfFace.refitArt;
        if (window.art?.width && typeof window.autoFitArt === 'function') window.autoFitArt();
      }
      document.dispatchEvent(new Event('change'));
      renderPanel();
    })().finally(() => (switching = null));
    return switching;
  }

  async function makeOneSided() {
    if (!isTwoSided()) return;
    if (!window.confirm('Remove the back face? This card becomes a normal one-sided transform front. (Undo brings it back.)')) return;
    if (window.card.sfFace.side === 'back') await showSide('front');
    delete window.card.sfDFC;
    document.dispatchEvent(new Event('change'));
    renderPanel();
  }

  /** Changes a setting of the open face and redraws its frame. */
  function setFace(changes) {
    Object.assign(window.card.sfFace, changes, { manual: false });
    rebuildOnScreen();
    document.dispatchEvent(new Event('change'));
    renderPanel();
  }

  async function exportBoth(exportCanvas, jpeg) {
    const startSide = window.card.sfFace.side;
    const frontTitle = startSide === 'front' ? textOf(window.card, 'title') : textOf(window.card.sfDFC.other, 'title');
    const name = strip(frontTitle).replace(/\{[^}]*\}/g, '').trim() || 'unnamed';
    const done = [];
    try {
      for (const side of ['front', 'back']) {
        await showSide(side);
        const res = await exportCanvas(`${name} (${side})`, jpeg);
        if (res?.path) done.push(res.path);
        else if (side === 'front' && host().platform !== 'web') break; // cancelled the first save dialog
      }
    } finally {
      await showSide(startSide);
    }
    if (done.length) toast(`Exported ${done.join(' and ')}`);
  }
  const host = () => window.spellforgeHost || {};

  // Library and file names come from the front face, whichever face is open.
  const rawGetCardName = window.getCardName;
  if (typeof rawGetCardName === 'function') {
    window.getCardName = function getCardName(...args) {
      const c = window.card;
      if (c?.sfFace?.side === 'back' && c.sfDFC?.other?.text?.title) {
        const front = c.sfDFC.other;
        let n = front.text.title.text || 'unnamed';
        if (front.text.nickname) n += ` (${front.text.nickname.text})`;
        return n.replace(/\{[^}]+\}/g, '');
      }
      return rawGetCardName.apply(this, args);
    };
  }

  // "Transform" in the New card picker starts as a two-sided card.
  document.addEventListener('spellforge:preset-applied', (e) => {
    if (e.detail?.id !== 'transform-front') return;
    makeTwoSided({
      backText: { mana: '', title: 'Moonrise Ravager', type: 'Creature — Werewolf', rules: 'At the beginning of each upkeep, if a player cast two or more spells last turn, transform this creature.', pt: '4/3' },
    }).catch((err) => toast(`Couldn't set up the back face: ${err.message || err}`, true));
  });

  // ------------------------------------------------------------------ panel (Frame tab) and face switch (card stage)
  const panel = document.createElement('div');
  panel.className = 'readable-background sf-faces';
  const switcher = document.createElement('div');
  switcher.className = 'sf-face-switch';
  switcher.setAttribute('role', 'group');
  switcher.setAttribute('aria-label', 'Card face');
  switcher.hidden = true;

  const chip = (label, on, onclick, title, cls = '') => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `sf-chip ${cls}${on ? ' on' : ''}`;
    b.textContent = label;
    if (title) b.title = title;
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.onclick = onclick;
    return b;
  };
  const row = (label, ...kids) => {
    const r = document.createElement('div');
    r.className = 'sf-faces-row';
    const h = document.createElement('span');
    h.className = 'sf-faces-label';
    h.textContent = label;
    const box = document.createElement('div');
    box.className = 'sf-chips';
    box.append(...kids);
    r.append(h, box);
    return r;
  };

  function renderSwitcher() {
    switcher.hidden = !isTwoSided();
    if (switcher.hidden) return;
    const side = window.card.sfFace.side;
    switcher.innerHTML = '';
    for (const s of ['front', 'back']) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = s === 'front' ? 'Front' : 'Back';
      b.className = s === side ? 'on' : '';
      b.setAttribute('aria-pressed', s === side ? 'true' : 'false');
      b.onclick = () => showSide(s);
      switcher.appendChild(b);
    }
  }

  function renderPanel() {
    renderSwitcher();
    panel.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'sf-faces-head';
    head.innerHTML = '<h5 class="input-description">Two-sided card</h5>';
    panel.appendChild(head);
    if (!isTwoSided()) {
      const hint = document.createElement('h5');
      hint.className = 'input-description sf-hint';
      hint.textContent = 'For transform cards (front and back). Spellforge keeps both faces in one card, draws the right transform frames, icons and back-face P/T, and exports both faces for Tabletop Simulator.';
      const go = document.createElement('button');
      go.type = 'button';
      go.className = 'sf-btn sf-primary sf-faces-make';
      go.textContent = 'Make this card two-sided';
      go.onclick = () => makeTwoSided().catch((err) => toast(`Couldn't make it two-sided: ${err.message || err}`, true));
      panel.append(hint, go);
      return;
    }
    const c = window.card;
    const f = c.sfFace;
    const side = f.side;
    const sideRow = row(
      'Editing',
      chip('Front', side === 'front', () => showSide('front')),
      chip('Back', side === 'back', () => showSide('back')),
    );
    panel.appendChild(sideRow);

    // Frame colour
    const cur = f.colors === 'auto' ? null : f.colors;
    const colorChips = [];
    if (side === 'front' || f.colors === 'auto') colorChips.push(chip('Match mana cost', f.colors === 'auto', () => setFace({ colors: 'auto' }), 'Colour the frame from the mana cost'));
    for (const x of COLORS) {
      colorChips.push(
        chip(x, !!cur && cur.includes(x), () => {
          const now = f.colors === 'auto' ? [] : [...f.colors];
          const next = now.includes(x) ? now.filter((y) => y !== x) : [...now, x].sort((a, b) => COLORS.indexOf(a) - COLORS.indexOf(b));
          setFace({ colors: next });
        }, COLOR_NAMES[x], `sf-mana sf-mana-${x.toLowerCase()}`),
      );
    }
    panel.appendChild(row('Frame colour', ...colorChips));
    const kinds = [['auto', 'From type line'], ['', 'Normal'], ['A', 'Artifact'], ['V', 'Vehicle'], ['L', 'Land']];
    panel.appendChild(row('Frame kind', ...kinds.map(([k, label]) => chip(label, (f.kind ?? 'auto') === k, () => setFace({ kind: k })))));

    // Colour indicator pips
    const pips = f.pips || [];
    panel.appendChild(
      row(
        'Colour pips',
        ...COLORS.map((x) =>
          chip(x, pips.includes(x), () => {
            const next = pips.includes(x) ? pips.filter((y) => y !== x) : [...pips, x].sort((a, b) => COLORS.indexOf(a) - COLORS.indexOf(b));
            setFace({ pips: next });
          }, `${COLOR_NAMES[x]} colour indicator`, `sf-mana sf-mana-${x.toLowerCase()}`),
        ),
      ),
    );

    // Style and icon apply to both faces.
    const both = (changes) => {
      const restyle = changes.style && changes.style !== (f.style || 'regular');
      if (window.card.sfDFC?.other?.sfFace) {
        const o = window.card.sfDFC.other;
        Object.assign(o.sfFace, changes, { manual: false });
        if (restyle) {
          applyLayout(o);
          o.sfFace.refitArt = true; // fit its art to the new art area when it is next shown
        }
        o.frames = framesFor(o);
      }
      if (restyle) {
        window.card.sfFace.style = changes.style;
        applyLayout(window.card);
        if (window.art?.width && typeof window.autoFitArt === 'function') window.autoFitArt();
      }
      setFace(changes);
    };
    const sel = (options, value, onchange, label) => {
      const s = document.createElement('select');
      s.className = 'input';
      s.setAttribute('aria-label', label);
      for (const [v, t] of options) {
        const o = document.createElement('option');
        o.value = v;
        o.textContent = t;
        s.appendChild(o);
      }
      s.value = value;
      s.onchange = () => onchange(s.value);
      return s;
    };
    panel.appendChild(row('Transform icon', sel(Object.entries(ICONS).map(([k, v]) => [k, v[0]]), f.icon || 'arrow', (v) => both({ icon: v }), 'Transform icon')));
    panel.appendChild(row('Frame style', sel(Object.entries(STYLES), f.style || 'regular', (v) => both({ style: v }), 'Frame style')));

    const note = document.createElement('h5');
    note.className = 'input-description sf-hint';
    note.textContent = f.manual
      ? 'You edited this face\'s layers by hand, so Spellforge leaves them alone. Pick a colour above to rebuild the frame.'
      : side === 'front'
        ? 'The grey P/T above the box shows the back face\'s P/T. Export saves both faces.'
        : 'Back faces have no mana cost: pick the frame colour and colour pips here. They stay put.';
    panel.appendChild(note);
    const off = document.createElement('button');
    off.type = 'button';
    off.className = 'sf-btn sf-quiet sf-faces-off';
    off.textContent = 'Remove back face';
    off.onclick = makeOneSided;
    panel.appendChild(off);
  }

  function mount() {
    const section = document.querySelector('#creator-menu-frame');
    const anchor = document.querySelector('.sf-myframes') || document.querySelector('.sf-auto-frame');
    if (anchor?.parentElement) anchor.after(panel);
    else if (section) section.prepend(panel);
    else return false;
    const stage = document.querySelector('.sf-stage');
    if (stage) stage.appendChild(switcher);
    renderPanel();
    return true;
  }
  if (!mount()) document.addEventListener('DOMContentLoaded', mount, { once: true });
  document.addEventListener('spellforge:card-loaded', () => renderPanel());

  window.spellforgeFaces = { isTwoSided, makeTwoSided, showSide, makeOneSided, exportBoth, side: () => window.card?.sfFace?.side || null };
})();

/*
 * Spellforge bridge: runs inside Card Conjurer's creator page after its scripts.
 *
 * Exposes window.spellforge, a small stable API over Card Conjurer's globals
 * (card, loadCard, importCard, cardCanvas...). Everything Spellforge builds
 * (menus, auto-save, undo, automation) talks to this API, never to Card
 * Conjurer's internals directly, so the internals can change or be replaced
 * later without breaking the rest of the app.
 */
(() => {
  const host = window.spellforgeHost;
  if (!host || typeof window.card === 'undefined' || !document.querySelector('#load-card-options')) return;
  // Spellforge's own editor (editor/, test build) draws with engine/ and already does what the
  // Card Conjurer fixes below do (missing frames, art size, P/T baseline, text sizes, batched and
  // per-box redraws, auto-frame per card). Those wraps are skipped there; the library, undo,
  // auto-save, presets and commands below work the same with either page.
  const editor = window.spellforgeEditor || null;
  const NEW_EDITOR = !!editor;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const TEMP_KEY = '__spellforge_temp__';

  // Card Conjurer's auto-frame refers to a few frame files its repository doesn't have, and one
  // broken image stops the whole card drawing. Point those at the closest file that exists:
  //  - Borderless vehicles: m15GenericShowcaseFrameV.png -> the artifact frame (the brown vehicle
  //    P/T box still marks it as a vehicle).
  //  - Full-art legendary enchantments: innerCrowns/new/fullart/ -> the Nyx inner crowns.
  const MISSING_FRAMES = [
    [/\/borderless\/m15GenericShowcaseFrameV\.png$/, '/borderless/m15GenericShowcaseFrameA.png'],
    [/\/innerCrowns\/new\/fullart\/([a-z]+)\.png$/, '/innerCrowns/new/nyx/$1.png'],
  ];
  if (!NEW_EDITOR && typeof window.fixUri === 'function') {
    const ccFixUri = window.fixUri;
    window.fixUri = (input) => {
      if (typeof input === 'string' && input.includes('/img/frames/')) for (const [re, to] of MISSING_FRAMES) input = input.replace(re, to);
      return ccFixUri(input);
    };
  }

  // ---------------------------------------------------------------- uploaded art, stored compactly
  // Card Conjurer keeps uploaded art inside the card as the original file (a phone photo is
  // 5-15 MB as text), and every save, history step and editor open carries it. Big pictures
  // are stored at up to 3000 px on the long side (the card itself is 2010 x 2814), as JPEG,
  // or PNG when the picture has see-through parts. Small ones are kept exactly as uploaded.
  // "Paste from clipboard" gave the card a blob: address that is gone after a reload, so the
  // art vanished when the card was opened again; pasted art is now stored the same way.
  const ART_KEEP_CHARS = 1_500_000;
  const ART_MAX_SIDE = 3000;
  let artPending = 0;
  async function compactArt(src) {
    if (typeof src !== 'string') return src;
    const isBlob = src.startsWith('blob:');
    if (!isBlob && !(src.startsWith('data:image/') && !src.startsWith('data:image/svg') && src.length > ART_KEEP_CHARS)) return src;
    const img = new Image();
    img.src = src;
    await img.decode();
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    const k = Math.min(1, ART_MAX_SIDE / Math.max(nw, nh));
    const w = Math.max(1, Math.round(nw * k));
    const h = Math.max(1, Math.round(nh * k));
    const probe = document.createElement('canvas');
    probe.width = Math.min(w, 256);
    probe.height = Math.max(1, Math.round((h * probe.width) / w));
    const pg = probe.getContext('2d', { willReadFrequently: true });
    pg.drawImage(img, 0, 0, probe.width, probe.height);
    const px = pg.getImageData(0, 0, probe.width, probe.height).data;
    let seeThrough = false;
    for (let i = 3; i < px.length; i += 4) if (px[i] < 250) (seeThrough = true), (i = px.length);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, w, h);
    const out = seeThrough ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.92);
    return isBlob || out.length < src.length ? out : src;
  }
  if (!NEW_EDITOR && typeof window.uploadArt === 'function') {
    const ccUploadArt = window.uploadArt;
    window.uploadArt = function uploadArt(src, ...rest) {
      if (typeof src !== 'string' || !(src.startsWith('blob:') || (src.startsWith('data:image/') && src.length > ART_KEEP_CHARS))) return ccUploadArt(src, ...rest);
      artPending++;
      compactArt(src)
        .catch((err) => (console.warn('[spellforge] art kept as uploaded:', err), src))
        .then((s) => ccUploadArt(s, ...rest))
        .finally(() => artPending--);
    };
  }

  // ---------------------------------------------------------------- serialisation
  // Same result as Card Conjurer's own saveCard() (decoded <img> objects dropped), in one pass.
  // Card Conjurer stores a set symbol, watermark or art picked from its own folders as the
  // full address the image loaded from (cc://app/img/..., https://drazzurr.github.io/img/...,
  // cardconjurer.app/img/...). That address only works in the app that saved it, so a card
  // shared between the desktop and phone apps lost its set symbol. Cards are saved, and
  // opened, with those addresses written as /img/..., which every Spellforge app serves.
  const OWN_ASSET = new RegExp(
    `"(?:https?|cc)://(?:app|${location.host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|drazzurr\\.github\\.io|(?:www\\.)?cardconjurer\\.(?:app|com)|localhost(?::\\d+)?|127\\.0\\.0\\.1(?::\\d+)?)(?:/spellforge-phone)?/(img/[^"]+)"`,
    'gi',
  );
  const portableAssets = (json) => (typeof json === 'string' && json.includes('/img/') ? json.replace(OWN_ASSET, '"/$1"') : json);
  // Per value, so a multi-MB uploaded picture is never scanned for asset addresses.
  const portableValue = (k, v) => {
    if (k === 'image' && v && typeof v === 'object') return undefined;
    if (typeof v === 'string' && v.length < 4096 && v.includes('/img/')) {
      const q = JSON.stringify(v);
      const p = portableAssets(q);
      if (p !== q) return JSON.parse(p);
    }
    return v;
  };
  const cardJSON = () => JSON.stringify(window.card, portableValue);
  const serializeCard = () => JSON.parse(cardJSON());

  // Undo snapshots and auto-save comparisons share big strings (uploaded art is a multi-MB
  // data: URL) through a table, so 60 undo steps cost kilobytes instead of hundreds of MB.
  const BIG = 4096;
  const bigToToken = new Map();
  const tokenToBig = new Map();
  let bigSeq = 0;
  function packedCardJSON() {
    return JSON.stringify(window.card, (k, v) => {
      if (k === 'image' && v && typeof v === 'object') return undefined;
      if (typeof v === 'string' && v.length > BIG) {
        let t = bigToToken.get(v);
        if (!t) {
          t = `\u0000sf${++bigSeq}`;
          bigToToken.set(v, t);
          tokenToBig.set(t, v);
        }
        return t;
      }
      return v;
    });
  }
  const unpack = (packed) => JSON.parse(packed, (k, v) => (typeof v === 'string' && v.charCodeAt(0) === 0 && tokenToBig.has(v) ? tokenToBig.get(v) : v));
  /** Forget big strings no snapshot refers to any more. */
  function pruneBigStrings(live) {
    const used = new Set();
    for (const s of live) if (s) for (const m of s.matchAll(/\\u0000sf\d+/g)) used.add(m[0].replace('\\u0000', '\u0000'));
    for (const [t, v] of tokenToBig) {
      if (!used.has(t)) {
        tokenToBig.delete(t);
        bigToToken.delete(v);
      }
    }
  }

  /** Loads a Card Conjurer card object using Card Conjurer's own loader. */
  async function loadCardObject(obj) {
    restoring = true;
    try {
      // loadCard() reads from localStorage by key; give it a temporary in-memory entry.
      const json = typeof obj === 'string' ? obj : JSON.stringify(obj);
      tempEntry = json;
      await window.loadCard(TEMP_KEY);
      await whenIdle();
    } finally {
      tempEntry = null;
      restoring = false;
    }
    document.dispatchEvent(new CustomEvent('spellforge:card-loaded'));
  }
  // Serve the temporary entry through the localStorage shim without touching disk.
  let tempEntry = null;
  const shim = window.localStorage;
  const origGet = shim.getItem.bind(shim);
  shim.getItem = (k) => {
    const v = String(k) === TEMP_KEY && tempEntry != null ? tempEntry : origGet(k);
    return typeof v === 'string' && v[0] === '{' ? portableAssets(v) : v;
  };

  // ---------------------------------------------------------------- smoother rendering
  // Card Conjurer redraws every frame layer at full size (2010x2814) each time any frame or
  // mask image finishes loading, so switching to a card with 6 frames used to redraw all
  // layers a dozen or more times in a row. Here those redraws are merged into one per
  // screen refresh. Anything that reads the finished card (export, getImageData, a direct
  // drawCard call) first runs a pending redraw, so results are identical.
  const render = { lastDrawAt: performance.now(), framesPending: false, cardPending: false, textOnlyPending: false, textPending: false, scripts: 0, textMs: 80 };
  const rawDrawFrames = window.drawFrames;
  const rawDrawCard = window.drawCard;
  let drawRaf = 0;
  let drawTimer = 0;
  let inFlush = false;
  // When a redraw is slow (a big card on a phone can take most of a second), drawing once per
  // screen refresh is not enough: every tap, keystroke and frame image that finished loading
  // got its own full redraw, and those ran one after another long after the tapping stopped.
  // So a slow card waits for the burst to end (and for the images it is loading) and is then
  // drawn once, with everything in it. Never longer than about a second after the first ask.
  let firstAskAt = 0;
  let lastAskAt = 0;
  let drawCost = 0; // how long recent redraws took, ms
  const loading = () => render.scripts > 0 || (window.__spellforgePendingImages ? window.__spellforgePendingImages() > 0 : false);
  function drawDue() {
    const now = performance.now();
    if (now - firstAskAt >= Math.min(1000, 250 + drawCost)) return true;
    if (loading()) return false;
    if (drawCost > 60 && now - lastAskAt < Math.min(200, drawCost / 2)) return false;
    return true;
  }
  // What Card Conjurer's drawFrames() draws from: every layer's settings and whether its
  // pictures have loaded. Card Conjurer redraws all layers (each a full-size masked
  // composite, seconds on a phone for a 12-layer legendary frame) after many changes that
  // leave them as they were, such as opening a card or its text settling.
  let lastFramesSig = null;
  const imgState = (im) => (im ? `${im.src}#${im.complete ? im.naturalWidth : 'loading'}` : '-');
  function framesSig() {
    try {
      const c = window.card;
      const fc = window.frameCanvas;
      if (!c || !fc || window.drawTextBetweenFrames) return null;
      const parts = [fc.width, fc.height, c.width, c.height, c.marginX, c.marginY, imgState(window.black)];
      for (const f of c.frames || []) {
        parts.push(
          JSON.stringify(f, (k, v) => (k === 'image' || (k === 'masks' && Array.isArray(v)) ? undefined : v)),
          imgState(f.image),
          (f.masks || []).map((m) => `${m.name}|${imgState(m.image)}`).join(','),
        );
      }
      return parts.join('\u0001');
    } catch {
      return null;
    }
  }
  const anyPending = () => render.framesPending || render.cardPending || render.textOnlyPending;
  /** Runs a pending redraw now. Returns true if there was one. */
  function flushDraw() {
    cancelAnimationFrame(drawRaf);
    clearTimeout(drawTimer);
    drawRaf = drawTimer = 0;
    if (!anyPending()) return false;
    const frames = render.framesPending;
    const full = frames || render.cardPending;
    render.framesPending = render.cardPending = render.textOnlyPending = false;
    firstAskAt = 0;
    inFlush = true;
    const t = performance.now();
    try {
      // A frame redraw that would draw exactly the layers already on the frame canvas only
      // needs the card drawn.
      const fsig = frames ? framesSig() : null;
      const sameFrames = frames && fsig && fsig === lastFramesSig;
      if (frames && !sameFrames) lastFramesSig = null;
      if (sameFrames) {
        if (typing()) drawCardLayered('capture');
        else {
          underlay.ok = false;
          rawDrawCard();
        }
      } else if (!full && underlay.ok && drawCardLayered('reuse')) {
        // only the text changed: everything under it came from the last full draw
      } else if (typing()) {
        // keep what sits under the text, so the next keystroke can skip redrawing it
        if (frames) withUnderlayCapture(rawDrawFrames);
        else drawCardLayered('capture');
      } else {
        underlay.ok = false;
        if (frames) rawDrawFrames(); // ends by drawing the card
        else rawDrawCard();
      }
      if (frames && !sameFrames) lastFramesSig = fsig;
    } finally {
      inFlush = false;
      const ms = performance.now() - t;
      drawCost = drawCost ? drawCost * 0.5 + ms * 0.5 : ms;
      render.lastDrawAt = performance.now();
      document.dispatchEvent(new CustomEvent('spellforge:drawn'));
    }
    return true;
  }
  // Opening a card (from the library, a preset, a template or blank) starts Card Conjurer
  // with its own default card first. Drawing that card, only to replace it a moment later,
  // cost about a second and a half on a phone, so those draws wait and merge into the
  // opened card's first draw.
  const startParams = new URLSearchParams(location.search);
  let holdDraws = !NEW_EDITOR && !startParams.has('automation') && ['open', 'template', 'blank', 'frame', 'preset'].some((p) => startParams.has(p));
  function releaseDraws() {
    if (!holdDraws) return;
    holdDraws = false;
    if (anyPending()) scheduleDraw();
  }
  if (holdDraws) setTimeout(releaseDraws, 20000);
  function drawTick() {
    cancelAnimationFrame(drawRaf);
    clearTimeout(drawTimer);
    drawRaf = drawTimer = 0;
    if (!anyPending() || holdDraws) return;
    if (drawDue()) flushDraw();
    else armDraw();
  }
  function armDraw() {
    drawRaf = requestAnimationFrame(drawTick);
    drawTimer = setTimeout(drawTick, 50); // hidden windows get no animation frames
  }
  function scheduleDraw() {
    const now = performance.now();
    render.lastDrawAt = lastAskAt = now;
    if (!firstAskAt) firstAskAt = now;
    if (!drawRaf && !drawTimer) armDraw();
  }
  // Typing redraws only the text, but Card Conjurer then rebuilds the whole card: the art,
  // every frame layer, the watermark, each one a full-size (2010x2814) picture. While you
  // type, the card as it stands just under the text is kept from the last full draw, and a
  // text-only redraw starts from it. Anything else that changes the card (art, frames,
  // watermark, set symbol, settings) asks for a full draw, which takes a fresh copy, so the
  // finished card is pixel for pixel the same.
  const underlay = { ok: false, canvas: null, lastTextAt: -1e9, sig: null };
  // A second check on top of the full-draw rule: what the layers under the text depend on.
  const checked = (id) => !!document.querySelector(id)?.checked;
  function underSig() {
    const c = window.card || {};
    const v = [window.art?.src, c.artX, c.artY, c.artZoom, c.artRotate, c.version, c.width, c.height, c.marginX, c.marginY, (c.frames || []).length, window.watermark?.src, c.watermarkX, c.watermarkY, c.watermarkZoom, c.watermarkOpacity, c.watermarkLeft, c.watermarkRight, checked('#show-guidelines'), checked('#grayscale-art')];
    return v;
  }
  const sameSig = (a, b) => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);
  const typing = () => performance.now() - underlay.lastTextAt < 20000;
  /** Runs Card Conjurer's drawCard(), either keeping a copy of the card under the text ('capture') or starting from that copy ('reuse'). */
  function drawCardLayered(mode) {
    const ctx = window.cardContext;
    const cv = window.cardCanvas;
    const tc = window.textCanvas;
    if (!ctx || !cv || !tc) {
      underlay.ok = false;
      rawDrawCard();
      return mode === 'capture';
    }
    if (mode === 'reuse' && (!underlay.canvas || underlay.canvas.width !== cv.width || underlay.canvas.height !== cv.height || !sameSig(underlay.sig, underSig()))) return (underlay.ok = false);
    const had = Object.prototype.hasOwnProperty.call(ctx, 'drawImage');
    const prev = ctx.drawImage;
    let reached = false;
    ctx.drawImage = function drawImage(img, ...rest) {
      if (!reached && img === tc) {
        reached = true;
        const t = this.getTransform();
        if (mode === 'capture') {
          const u = underlay.canvas || (underlay.canvas = document.createElement('canvas'));
          if (u.width !== cv.width || u.height !== cv.height) {
            u.width = cv.width;
            u.height = cv.height;
          }
          const ux = u.getContext('2d');
          ux.clearRect(0, 0, u.width, u.height);
          ux.drawImage(cv, 0, 0);
          underlay.ok = t.isIdentity && this.globalCompositeOperation === 'source-over' && this.globalAlpha === 1;
          underlay.sig = underSig();
        } else {
          this.save();
          this.setTransform(1, 0, 0, 1, 0, 0);
          this.globalCompositeOperation = 'source-over';
          this.globalAlpha = 1;
          this.filter = 'none';
          prev.call(this, underlay.canvas, 0, 0);
          this.restore();
        }
      } else if (mode === 'reuse' && !reached) {
        return undefined; // art, frames, watermark...: already in the copy
      }
      return prev.call(this, img, ...rest);
    };
    try {
      rawDrawCard();
    } finally {
      if (had) ctx.drawImage = prev;
      else delete ctx.drawImage;
    }
    if (!reached) {
      underlay.ok = false;
      if (mode === 'reuse') {
        rawDrawCard();
        return true;
      }
    }
    return true;
  }
  /** Runs a full frame redraw, keeping the copy under the text from the drawCard() it ends with. */
  function withUnderlayCapture(fn) {
    const raw = window.drawCard;
    window.drawCard = function drawCard() {
      return drawCardLayered('capture');
    };
    try {
      fn();
    } finally {
      window.drawCard = raw;
    }
  }
  /** A redraw for a text change only. */
  function requestTextDraw() {
    underlay.lastTextAt = performance.now();
    if (inFlush) return rawDrawCard();
    render.textOnlyPending = true;
    scheduleDraw();
  }

  if (!NEW_EDITOR && typeof rawDrawFrames === 'function' && typeof rawDrawCard === 'function') {
    window.drawFrames = function drawFrames() {
      if (inFlush) return rawDrawFrames();
      render.framesPending = true;
      scheduleDraw();
    };
    window.drawCard = function drawCard() {
      if (inFlush) return rawDrawCard();
      render.cardPending = true;
      scheduleDraw();
    };
    const c = window.cardCanvas;
    for (const m of ['toDataURL', 'toBlob']) {
      const f = c[m].bind(c);
      c[m] = (...a) => (flushDraw(), f(...a));
    }
  }

  // ---------------------------------------------------------------- big art, drawn fast
  // Card Conjurer draws the art straight from the uploaded picture on every redraw. A phone
  // photo (4000x5000 or more) is then shrunk from full size each time, which took about half a
  // second per change on a phone, so quick taps after an upload piled up and ran late. The
  // shrunk picture is kept instead, at the nearest step of a half-octave ladder at or above
  // the size it is drawn at, so redraws (and zooming within a step) reuse it. Drawing never
  // goes above the picture's own size, so a card exported from it is as sharp as before.
  const artCache = { img: null, src: '', step: 0, canvas: null };
  function artFor(img, dw, dh) {
    const nw = img.naturalWidth || img.width;
    const nh = img.naturalHeight || img.height;
    if (!img.complete || !nw || !nh || !(dw > 0) || !(dh > 0)) return img;
    const need = Math.max(dw / nw, dh / nh);
    if (nw * nh < 2e6 || need > 0.7) return img; // small picture or barely shrunk: nothing to gain
    const step = Math.min(1, 2 ** (Math.ceil(Math.log2(need) * 2) / 2));
    if (step >= 1) return img;
    if (artCache.img === img && artCache.src === img.src && artCache.step === step) return artCache.canvas;
    const c = artCache.canvas && artCache.img === img ? artCache.canvas : document.createElement('canvas');
    c.width = Math.max(1, Math.round(nw * step));
    c.height = Math.max(1, Math.round(nh * step));
    const x = c.getContext('2d');
    x.imageSmoothingEnabled = true;
    x.imageSmoothingQuality = 'high';
    x.drawImage(img, 0, 0, c.width, c.height);
    Object.assign(artCache, { img, src: img.src, step, canvas: c });
    return c;
  }
  /** drawImage(img, dx, dy, dw, dh) that swaps the uploaded art for its cached, shrunk copy. */
  function fastArtDraw(ctx) {
    if (!ctx || ctx.sfFastArt) return;
    const raw = ctx.drawImage;
    ctx.drawImage = function drawImage(img, ...rest) {
      if (rest.length === 4 && img && img === window.art) {
        try {
          return raw.call(this, artFor(img, Math.abs(rest[2]), Math.abs(rest[3])), ...rest);
        } catch {}
      }
      return raw.call(this, img, ...rest);
    };
    ctx.sfFastArt = true;
  }
  if (!NEW_EDITOR) {
    try {
      fastArtDraw(window.cardCanvas?.getContext('2d'));
      fastArtDraw(window.previewContext);
    } catch {}
  }

  // ---------------------------------------------------------------- live art dragging
  // Moving or pinching the art redraws the whole full-size card (art, every frame layer,
  // text, symbols, collector line) for each finger movement, which lags badly on phones.
  // During a gesture the preview is painted from two pieces instead: the art, and one
  // cached picture of everything that sits above it. When the finger lifts, the card is
  // drawn properly once, so the finished card and exports are exactly as before.
  const gesture = { on: false, overlay: null, raf: 0 };
  // Card Conjurer declares its corner image with const: a global binding, not a window property.
  const cornerImage = () => {
    try {
      return corner; // eslint-disable-line no-undef
    } catch {
      return null;
    }
  };
  const canFastArt = () =>
    !NEW_EDITOR &&
    typeof rawDrawCard === 'function' && window.previewContext && window.cardCanvas && window.art && typeof window.scaleX === 'function' && !window.card?.landscape;
  function artGestureStart() {
    if (gesture.on || !canFastArt()) return false;
    flushDraw();
    const c = window.card;
    const zoom = c.artZoom;
    c.artZoom = 0; // the card with no art: everything that is drawn on top of it
    inFlush = true;
    try {
      rawDrawCard();
    } finally {
      inFlush = false;
      c.artZoom = zoom;
    }
    const pc = window.previewCanvas;
    const ov = gesture.overlay || (gesture.overlay = document.createElement('canvas'));
    ov.width = pc.width;
    ov.height = pc.height;
    ov.getContext('2d').drawImage(window.cardCanvas, 0, 0, pc.width, pc.height);
    gesture.on = true;
    paintArtGesture();
    return true;
  }
  function paintArtGesture() {
    gesture.raf = 0;
    if (!gesture.on) return;
    const c = window.card;
    const val = (id) => parseFloat(document.querySelector(id)?.value) || 0;
    // Same fields artEdited() sets, without its full redraw.
    c.artX = val('#art-x') / c.width;
    c.artY = val('#art-y') / c.height;
    c.artZoom = (parseFloat(document.querySelector('#art-zoom')?.value) || 100) / 100;
    c.artRotate = document.querySelector('#art-rotate')?.value ?? c.artRotate;
    const pc = window.previewCanvas;
    const ctx = window.previewContext;
    const s = pc.width / window.cardCanvas.width;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, pc.width, pc.height);
    ctx.scale(s, s);
    ctx.save();
    ctx.translate(window.scaleX(c.artX), window.scaleY(c.artY));
    ctx.rotate((Math.PI / 180) * (c.artRotate || 0));
    if (document.querySelector('#grayscale-art')?.checked) ctx.filter = 'grayscale(1)';
    ctx.drawImage(window.art, 0, 0, window.art.width * c.artZoom, window.art.height * c.artZoom);
    ctx.restore();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(gesture.overlay, 0, 0);
    // Rounded corners, cut the same way drawCard() cuts them.
    const corner = cornerImage();
    if (corner && corner.complete && !c.noCorners && c.marginX == 0 && c.marginY == 0 && typeof window.getStandardWidth === 'function') {
      const w = c.version == 'battle' ? 2100 : window.getStandardWidth();
      const r = window.scaleWidth(59 / w);
      ctx.scale(s, s);
      ctx.globalCompositeOperation = 'destination-out';
      ctx.drawImage(corner, 0, 0, r, r);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(corner, 0, -c.width, r, r);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(corner, -c.width, -c.height, r, r);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(corner, -c.height, 0, r, r);
    }
    ctx.restore();
  }
  function artGestureMove() {
    if (!gesture.on) return false;
    if (!gesture.raf) gesture.raf = requestAnimationFrame(paintArtGesture);
    return true;
  }
  function artGestureEnd() {
    if (!gesture.on) return;
    gesture.on = false;
    cancelAnimationFrame(gesture.raf);
    gesture.raf = 0;
    window.artEdited(); // the real, full-quality redraw
    document.dispatchEvent(new CustomEvent('spellforge:art-moved'));
  }

  // ---------------------------------------------------------------- power/toughness baseline
  // Card Conjurer centres P/T text in its box, which prints a little higher than on real
  // cards (real P/T digits sit closer to the box's lower bevel). Every frame pack hands its
  // text boxes to loadTextOptions(), so the default P/T position is lowered there, once per
  // text box. The box is marked so it is never lowered twice (undo, reload, frame changes),
  // and a position the user set by hand is left alone: Card Conjurer's own defaults are
  // written with at most 4 decimals, hand-set positions (pixels / card height) are not.
  const PT_LOWER = 0.003; // of card height (about 8 px on a full-size 2010x2814 card)
  const isPtKey = (k) => /^pt\d*$/.test(k);
  const isPackDefault = (v) => typeof v === 'number' && Math.abs(v * 1e4 - Math.round(v * 1e4)) < 1e-6;
  function lowerDefaultPT(textObject) {
    if (!textObject || typeof textObject !== 'object') return;
    for (const [key, t] of Object.entries(textObject)) {
      if (!isPtKey(key) || !t || typeof t !== 'object' || t.sfPtBaseline) continue;
      // Only the standard P/T box: one line of Beleren small caps, box-sized, upright or
      // upside down (flip cards), not the wide battle/split/aftermath layouts.
      const rot = Number(t.rotation) || 0;
      const standard = t.font === 'belerenbsc' && t.oneLine && (rot === 0 || rot === 180) && t.height >= 0.035 && t.height <= 0.047 && t.width <= 0.17;
      if (!standard) continue;
      // Upside-down text is drawn rotated about (x, y), so "lower" on it means a smaller y.
      if (isPackDefault(t.y)) t.y = Math.round((t.y + (rot === 180 ? -PT_LOWER : PT_LOWER)) * 1e6) / 1e6;
      t.sfPtBaseline = 1;
    }
  }
  if (!NEW_EDITOR && typeof window.loadTextOptions === 'function') {
    const rawLoadTextOptions = window.loadTextOptions;
    window.loadTextOptions = function loadTextOptions(textObject, ...rest) {
      try {
        lowerDefaultPT(textObject);
      } catch (e) {
        console.warn('spellforge: P/T baseline', e);
      }
      return rawLoadTextOptions.call(this, textObject, ...rest);
    };
  }

  // ---------------------------------------------------------------- keep hand-set text sizes
  // Card Conjurer stores a text box's size change (fontSize) on the box object itself. Each
  // time a frame pack or frame version loads, including when auto-frame switches packs while
  // you type a mana cost or type line, loadTextOptions() gets fresh box objects: Card
  // Conjurer copies the text across but not the size, so a size set by hand snaps back.
  // Carry sizes across the same way Card Conjurer carries text, including for a box one
  // frame drops and a later frame brings back. Opening, undoing or importing a card starts
  // fresh, because that card brings its own sizes.
  const savedFontSizes = new Map();
  const hasSize = (v) => v != null && v !== '' && Number(v) !== 0 && !Number.isNaN(Number(v));
  function carryFontSizes(textObject) {
    if (!textObject || typeof textObject !== 'object') return;
    const current = window.card && window.card.text;
    if (textObject === current) {
      savedFontSizes.clear();
      return;
    }
    if (current && typeof current === 'object') {
      for (const [key, t] of Object.entries(current)) if (t && typeof t === 'object') savedFontSizes.set(key, t.fontSize);
    }
    for (const [key, t] of Object.entries(textObject)) {
      if (!t || typeof t !== 'object' || hasSize(t.fontSize)) continue;
      const size = savedFontSizes.get(key);
      if (hasSize(size)) t.fontSize = size;
    }
  }
  if (!NEW_EDITOR && typeof window.loadTextOptions === 'function') {
    const rawLoadTextOptions = window.loadTextOptions;
    window.loadTextOptions = function loadTextOptions(textObject, ...rest) {
      try {
        carryFontSizes(textObject);
      } catch (e) {
        console.warn('spellforge: text sizes', e);
      }
      return rawLoadTextOptions.call(this, textObject, ...rest);
    };
  }
  // ---------------------------------------------------------------- keep the text box you are typing in
  // Every frame load (including auto-frame, which runs a moment after you stop typing a
  // mana cost or type line) rebuilds the text box list and selects the FIRST box. You
  // could be typing rules text, pause, and the next keys went into the mana cost. The box
  // you had selected now stays selected, with the cursor where it was.
  if (!NEW_EDITOR && typeof window.loadTextOptions === 'function') {
    const rawLoadTextOptions = window.loadTextOptions;
    window.loadTextOptions = function loadTextOptions(...args) {
      const editor = document.querySelector('#text-editor');
      let key = null;
      try {
        key = Object.keys(window.card?.text || {})[window.selectedTextIndex] ?? null;
      } catch {}
      const typing = editor && document.activeElement === editor;
      const sel = editor ? [editor.selectionStart, editor.selectionEnd] : null;
      const out = rawLoadTextOptions.apply(this, args);
      try {
        const keys = Object.keys(window.card?.text || {});
        const i = key == null ? -1 : keys.indexOf(key);
        if (i > 0) document.querySelector('#text-options')?.children[i]?.click();
        if (typing && i >= 0) {
          editor.focus({ preventScroll: true });
          const len = editor.value.length;
          editor.setSelectionRange(Math.min(sel[0], len), Math.min(sel[1], len));
        }
      } catch (e) {
        console.warn('spellforge: keep text box', e);
      }
      return out;
    };
  }
  // Card Conjurer shows a box's font size in a number field, which complains about the
  // value "undefined" for boxes with no size set.
  const sizeField = NEW_EDITOR ? null : document.querySelector('#text-editor-font-size');
  if (sizeField) {
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    Object.defineProperty(sizeField, 'value', {
      configurable: true,
      get() {
        return desc.get.call(this);
      },
      set(v) {
        desc.set.call(this, v == null || v === 'undefined' ? '' : v);
      },
    });
  }

  if (!NEW_EDITOR && typeof window.importCard === 'function') {
    const rawImportCard = window.importCard;
    window.importCard = function importCard(...args) {
      savedFontSizes.clear();
      return rawImportCard.apply(this, args);
    };
  }

  // ---------------------------------------------------------------- auto-frame that respects your choices
  // Card Conjurer's "Automatically update frame" is one global setting, and while it is on,
  // every text edit throws away all frame layers and rebuilds them from the mana cost (an
  // empty mana cost, as on a back face, gives a colourless frame), dropping colour identity
  // pips and transform icons on the way. Starting a new card from a regular card type also
  // switched it back on for every card. So:
  //  - the setting now belongs to each card (card.sfAutoFrame) and comes back with the card;
  //  - adding, removing or editing a frame layer by hand turns it off for that card, so hand
  //    edits are never overwritten;
  //  - when it does rebuild, pips, transform icons and holo stamps are kept.
  const autoSel = () => document.querySelector('#autoFrame');
  const SPECIAL_LAYOUT = /transform|modal|dfc|saga|planeswalker|battle|split|fuse|aftermath|flip|room|class|case|level|mutate|token|emblem|meld/i;
  const HAND_LAYER = /\/ciPips\/|\/transform\/icons\/|\/stamp\//;
  const isKeptLayer = (f) => !!f && (HAND_LAYER.test(f.src || '') || /\bPip\b|Pip Base|Holo Stamp|Transform Icon/.test(f.name || ''));
  function showAutoFrame(value) {
    const sel = autoSel();
    if (!sel || ![...sel.options].some((o) => o.value === value)) return;
    sel.value = value;
    if (NEW_EDITOR) return; // the new editor keeps the style on the card (and its own settings)
    try {
      window.localStorage.setItem('autoFrame', value);
    } catch {}
  }
  /** After a card opens: show (and use) that card's own auto-frame setting. */
  function syncAutoFrameToCard() {
    const c = window.card;
    if (!c) return;
    if (typeof c.sfAutoFrame === 'string') return showAutoFrame(c.sfAutoFrame);
    // Cards saved before this: special layouts and hand-built frames never want auto-frame.
    const handBuilt = (c.frames || []).some((f) => /\/transform\/|\/modal\/|\/ciPips\//.test(f.src || ''));
    if (SPECIAL_LAYOUT.test(c.version || '') || handBuilt || c.sfFrameStyle || c.sfDFC) {
      c.sfAutoFrame = 'false';
      showAutoFrame('false');
    }
  }
  if (!NEW_EDITOR) document.addEventListener('spellforge:card-loaded', syncAutoFrameToCard);
  let handEditNoticeAt = 0;
  function frameEditedByHand() {
    if (restoring || !window.card) return;
    document.dispatchEvent(new CustomEvent('spellforge:frame-hand-edit'));
    const sel = autoSel();
    if (!sel || sel.value === 'false' || window.card.sfFrameStyle) return;
    clearTimeout(window.autoFrameTimer); // a rebuild queued by the last keystroke
    window.card.sfAutoFrame = 'false';
    showAutoFrame('false');
    if (Date.now() - handEditNoticeAt > 20000) {
      handEditNoticeAt = Date.now();
      toast('Auto-frame is now off for this card, so your frame changes stay. Turn it back on under "Automatically update frame".');
    }
  }
  if (!NEW_EDITOR && typeof window.addFrame === 'function') {
    const rawAddFrame = window.addFrame;
    window.addFrame = function addFrame(additionalMasks = [], loadingFrame = false) {
      if (!loadingFrame) frameEditedByHand(); // loadingFrame = a card or auto-frame restoring its layers
      return rawAddFrame.call(this, additionalMasks, loadingFrame);
    };
  }
  if (!NEW_EDITOR && typeof window.removeFrame === 'function') {
    const rawRemoveFrame = window.removeFrame;
    window.removeFrame = function removeFrame(...args) {
      frameEditedByHand();
      return rawRemoveFrame.apply(this, args);
    };
  }
  const layerEditor = () => document.querySelector('#frame-element-editor');
  if (!NEW_EDITOR) {
    for (const ev of ['change', 'input']) {
      document.addEventListener(ev, (e) => layerEditor()?.contains(e.target) && frameEditedByHand(), true);
    }
  }
  if (!NEW_EDITOR && typeof window.setAutoFrame === 'function') {
    const rawSetAutoFrame = window.setAutoFrame;
    window.setAutoFrame = function setAutoFrame(...args) {
      if (window.card) window.card.sfAutoFrame = autoSel()?.value ?? 'false';
      return rawSetAutoFrame.apply(this, args);
    };
  }
  const frameSig = (frames) => JSON.stringify(frames, (k, v) => (k === 'image' ? undefined : v));
  /** True when auto-frame would rebuild exactly the layers the card already has. */
  function autoFrameUnchanged([frameType, colors, manaCost, typeLine, power], keep) {
    try {
      const c = window.card;
      if (typeof window.getFrameTypeConfig !== 'function' || typeof window.buildAutoFrames !== 'function') return false;
      if (c.text?.pt && String(typeLine).includes('Vehicle') && !String(c.text.pt.text).includes('fff')) return false;
      const config = window.getFrameTypeConfig(frameType);
      if (!config || typeof config.filterFrames !== 'function') return false;
      const preserved = c.frames.filter(config.filterFrames);
      const built = window.buildAutoFrames(frameType, colors, manaCost, typeLine, power, c.text?.mana2 ? c.text.mana2.text : '');
      if (!Array.isArray(built) || !built.length) return false;
      const want = [...keep.filter((f) => !preserved.includes(f)), ...preserved, ...built];
      return frameSig(want) === frameSig(c.frames);
    } catch {
      return false;
    }
  }
  // After that, Card Conjurer's autoFrame() also loads the frame pack's script the first time
  // it runs, and the pack script reloads the whole frame version (text boxes, art fit, frame
  // thumbnails), which made the first keystroke on a card the slowest of all. When the frame
  // stays as it is, nothing from the pack is needed.
  let skipPackLoad = false;
  if (!NEW_EDITOR && typeof window.autoFrame === 'function') {
    const rawAutoFrame = window.autoFrame;
    window.autoFrame = function autoFrame(...args) {
      skipPackLoad = false;
      try {
        return rawAutoFrame.apply(this, args);
      } finally {
        skipPackLoad = false;
      }
    };
  }
  if (!NEW_EDITOR && typeof window.autoFrameUnified === 'function') {
    const rawUnified = window.autoFrameUnified;
    window.autoFrameUnified = async function autoFrameUnified(...args) {
      const keep = (window.card.frames || []).filter(isKeptLayer);
      // Auto-frame runs after every text edit and used to reload every layer (and redraw the
      // whole card several times) even when the frame it picks is the one already on the card.
      if (autoFrameUnchanged(args, keep)) {
        skipPackLoad = true; // see window.autoFrame below
        return;
      }
      await rawUnified.apply(this, args);
      const missing = keep.filter((f) => !window.card.frames.includes(f));
      if (!missing.length) return;
      // Put them back on top, in the same order (the layer list shows card.frames top-first).
      for (let i = missing.length - 1; i >= 0; i--) {
        window.card.frames.unshift(missing[i]);
        window.addFrame([], missing[i]);
      }
      window.drawFrames();
    };
  }

  // Text, one box at a time. Card Conjurer typesets every text box again (title, type line,
  // mana cost, rules, P/T: each a full layout pass that may retry at smaller sizes until the
  // text fits) whenever any one of them changes, so a keystroke in the rules text also
  // re-laid out the four boxes you weren't touching. Each box now keeps its finished
  // paragraph picture and reuses it while nothing it depends on has changed.
  const boxCache = new Map(); // box key -> { key, canvas, ctx, draws: [[transform, x, y]], shrink }
  const boxShrink = new Map(); // box key -> how many pixels its last layout shrank the text to fit (null: unknown)
  let fontGen = 0;
  if (document.fonts) document.fonts.addEventListener('loadingdone', () => fontGen++);
  const val = (id) => document.querySelector(id)?.value ?? '';
  function boxSig(name, obj) {
    const c = window.card;
    let json;
    try {
      json = JSON.stringify(obj);
    } catch {
      return null;
    }
    return [
      name,
      json,
      c.width,
      c.height,
      c.marginX,
      c.marginY,
      c.version,
      (c.frames || []).map((f) => f.name).join('|'),
      JSON.stringify(c.bottomInfo || null),
      JSON.stringify(c.margins || null),
      c.hideBottomInfoBorder,
      c.showsFlavorBar,
      !!c.sfEngraved,
      JSON.stringify(c.sfFonts?.[name] || null),
      checked('#hide-reminder-text'),
      checked('#italicize-reminder-text'),
      val('#info-set'),
      val('#info-language'),
      val('#info-artist'),
      fontGen,
      document.fonts?.size,
    ].join('\u0001');
  }
  const settled = () => (!document.fonts || document.fonts.status === 'loaded') && !(window.__spellforgePendingImages && window.__spellforgePendingImages() > 0);
  async function drawTextBox(name, obj, target) {
    const sig = boxSig(name, obj);
    const hit = sig && boxCache.get(name);
    if (hit && hit.key === sig) {
      boxShrink.set(name, hit.shrink ?? null);
      target.save();
      for (const [t, x, y] of hit.draws) {
        target.setTransform(t);
        target.drawImage(hit.canvas, x, y);
      }
      target.restore();
      return;
    }
    if (!sig || typeof window.paragraphCanvas === 'undefined') {
      boxShrink.delete(name);
      return window.writeText(obj, target);
    }
    // Lay this box out on its own paragraph canvas, so the picture stays for next time.
    const entry = hit || { key: null, canvas: document.createElement('canvas'), draws: [] };
    entry.key = null;
    entry.ctx = entry.ctx || entry.canvas.getContext('2d');
    const draws = [];
    const own = Object.prototype.hasOwnProperty.call(target, 'drawImage');
    const prevDraw = target.drawImage;
    target.drawImage = function drawImage(img, ...rest) {
      if (img === entry.canvas && rest.length === 2) draws.push([this.getTransform(), rest[0], rest[1]]);
      else draws.push(null);
      return prevDraw.call(this, img, ...rest);
    };
    const saved = [window.paragraphCanvas, window.paragraphContext];
    window.paragraphCanvas = entry.canvas;
    window.paragraphContext = entry.ctx;
    const betweenBefore = window.drawTextBetweenFrames;
    // Card Conjurer clears the paragraph once per layout attempt, and each retry is the text
    // one pixel smaller because it didn't fit: count them (see "text size that does something").
    let attempts = 0;
    const ownClear = Object.prototype.hasOwnProperty.call(entry.ctx, 'clearRect');
    const prevClear = entry.ctx.clearRect;
    entry.ctx.clearRect = function clearRect(...a) {
      attempts++;
      return prevClear.apply(this, a);
    };
    let sync = true;
    try {
      const out = window.writeText(obj, target);
      if (out && typeof out.then === 'function') {
        sync = false;
        await out;
      }
    } finally {
      if (own) target.drawImage = prevDraw;
      else delete target.drawImage;
      if (ownClear) entry.ctx.clearRect = prevClear;
      else delete entry.ctx.clearRect;
      if (window.paragraphCanvas === entry.canvas) [window.paragraphCanvas, window.paragraphContext] = saved;
    }
    entry.shrink = sync && attempts > 0 ? attempts - 1 : null;
    boxShrink.set(name, entry.shrink);
    const ok = sync && draws.length === 1 && draws[0] && window.drawTextBetweenFrames === betweenBefore && settled() && boxSig(name, obj) === sig;
    if (ok) {
      entry.key = sig;
      entry.draws = draws;
      boxCache.set(name, entry);
    } else {
      boxCache.delete(name);
    }
  }
  if (!NEW_EDITOR && typeof window.drawText === 'function' && typeof window.writeText === 'function') {
    const rawDrawText = window.drawText;
    window.drawText = async function drawText() {
      const tc = window.textContext;
      const pc = window.prePTContext;
      if (!tc || !pc || !window.card?.text) return rawDrawText.apply(this, arguments);
      // Same steps as Card Conjurer's drawText(), with boxes that didn't change reused.
      tc.clearRect(0, 0, window.textCanvas.width, window.textCanvas.height);
      pc.clearRect(0, 0, window.prePTCanvas.width, window.prePTCanvas.height);
      window.drawTextBetweenFrames = false;
      const live = new Set();
      for (const [name, obj] of Object.entries(window.card.text)) {
        live.add(name);
        await drawTextBox(name, obj, tc);
      }
      for (const k of boxCache.keys()) if (!live.has(k)) boxCache.delete(k);
      for (const k of boxShrink.keys()) if (!live.has(k)) boxShrink.delete(k);
      afterSizeLayout();
      if (window.drawTextBetweenFrames || window.redrawFrames) {
        window.drawFrames();
        if (!window.drawTextBetweenFrames) window.redrawFrames = false;
      } else {
        requestTextDraw();
      }
    };
  }

  // ---------------------------------------------------------------- text size that does something
  // The size field adds pixels to a box's normal size, but Card Conjurer then shrinks text
  // that doesn't fit its box one pixel at a time until it does. So once a box was full,
  // raising the size changed nothing (and quietly stored a bigger number), and lowering it
  // again changed nothing either until it got back under what actually fit: the field
  // looked broken. Long rules text that already shrank by itself had the same dead clicks
  // going down. Now:
  //  - a step down (arrow, spinner) always makes the text smaller, from the size it is drawn at;
  //  - a box that is as big as fits keeps the size it is drawn at, the field shows that
  //    number, and a short note says why it didn't grow.
  let sizeEdit = null; // { key, up } after a size change, until the box is drawn
  const num = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
  function selectedTextKey() {
    try {
      return Object.keys(window.card?.text || {})[window.selectedTextIndex] ?? null;
    } catch {
      return null;
    }
  }
  if (!NEW_EDITOR && typeof window.fontSizedEdited === 'function') {
    const rawFontSizedEdited = window.fontSizedEdited;
    window.fontSizedEdited = function fontSizedEdited(...args) {
      const key = selectedTextKey();
      const box = key != null ? window.card?.text?.[key] : null;
      const field = document.querySelector('#text-editor-font-size');
      const before = num(box?.fontSize) ?? 0;
      const want = num(field?.value);
      const shrink = key != null ? boxShrink.get(key) : null;
      // Typing (desktop or a phone keyboard) sends an input event with an inputType; the
      // spinner and arrow keys don't. A typed number is always kept exactly as typed:
      // rewriting it mid-typing turned a typed 1 into 0 on phones.
      const typed = typeof window.event?.inputType === 'string' && window.event.inputType !== '';
      if (!typed && box && field && want != null && shrink > 0 && before - want === 1) {
        // One step down (arrow key, spinner, phone -): count from the size the text is
        // really drawn at. A number typed in is used as typed.
        field.value = String(before - shrink - 1);
      }
      sizeEdit = box ? { key, up: want != null && want > before, typed } : null;
      return rawFontSizedEdited.apply(this, args);
    };
  }
  /** After text is drawn: settle a size the box can't show on the one it does. */
  function afterSizeLayout() {
    const edit = sizeEdit;
    sizeEdit = null;
    if (!edit) return;
    const box = window.card?.text?.[edit.key];
    const shrink = boxShrink.get(edit.key);
    const size = num(box?.fontSize);
    if (!box || !(shrink > 0) || size == null) return;
    if (edit.up) toast(`${box.name || 'This text'} is already as big as fits in its box. Shorten the text or make the box bigger to go larger.`);
    if (edit.typed || size <= 0) return; // a typed size stays as typed
    const fits = Math.max(0, size - shrink); // the same picture, as a number that means it
    box.fontSize = String(fits);
    boxShrink.set(edit.key, shrink - (size - fits));
    if (selectedTextKey() === edit.key) {
      const field = document.querySelector('#text-editor-font-size');
      if (field) field.value = String(fits);
    }
  }


  // Typing: Card Conjurer waits a fixed 500 ms after each keystroke before redrawing text.
  // Use the time the last text redraw actually took instead, so fast machines feel instant
  // and slow phones don't redraw on every key.
  if (!NEW_EDITOR && typeof window.drawText === 'function') {
    window.drawTextBuffer = function drawTextBuffer() {
      clearTimeout(window.writingText);
      render.textPending = true;
      const delay = Math.min(450, Math.max(90, render.textMs * 1.5));
      window.writingText = setTimeout(async () => {
        const t = performance.now();
        try {
          await window.drawText();
        } finally {
          render.textMs = performance.now() - t;
          render.textPending = false;
          render.lastDrawAt = performance.now();
        }
      }, delay);
    };
  }

  // The collector line is redrawn once per frame added; merge overlapping redraws into one.
  if (!NEW_EDITOR && typeof window.bottomInfoEdited === 'function') {
    const rawBottom = window.bottomInfoEdited;
    let running = null;
    let again = false;
    window.bottomInfoEdited = function bottomInfoEdited() {
      if (running) {
        again = true;
        return running;
      }
      running = (async () => {
        do {
          again = false;
          await rawBottom();
        } while (again);
      })().finally(() => (running = null));
      return running;
    };
  }

  // Frame packs and versions arrive as <script> tags; count the ones still loading.
  if (!NEW_EDITOR && typeof window.loadScript === 'function') {
    const rawLoadScript = window.loadScript;
    window.loadScript = function loadScript(src) {
      if (skipPackLoad && /\/js\/frames\/pack/.test(String(src))) return Promise.resolve();
      render.scripts++;
      const p = rawLoadScript(src);
      p.then(
        () => render.scripts--,
        () => render.scripts--,
      );
      return p;
    };
  }

  // The new editor draws on its own; its finished drawings count as the last draw.
  if (NEW_EDITOR) document.addEventListener('spellforge:drawn', () => (render.lastDrawAt = performance.now()));
  /** Resolves when images, scripts and text have loaded and nothing has drawn for a moment. */
  async function whenIdle({ timeoutMs = 20000, quietMs = 200 } = {}) {
    const start = Date.now();
    if (document.fonts?.ready) await document.fonts.ready;
    while (Date.now() - start < timeoutMs) {
      await sleep(40);
      const busy =
        artPending > 0 ||
        (anyPending() && !holdDraws) ||
        render.textPending ||
        render.scripts > 0 ||
        // The new editor loads every picture a drawing needs inside that drawing, so its own
        // state says it all (thumbnails in the menus, some never loading while hidden, don't count).
        (NEW_EDITOR ? editor.store.busy || !!editor.store.renderBusy?.() : window.__spellforgePendingImages && window.__spellforgePendingImages() > 0);
      if (busy) continue;
      if (performance.now() - render.lastDrawAt >= quietMs) return true;
    }
    flushDraw();
    return false;
  }

  /**
   * Simple card spec (see docs/card-spec.md) -> Card Conjurer, via its own Scryfall
   * import path, so its auto-frame logic picks frames from colours and type.
   */
  async function importSpec(spec, { frame } = {}) {
    if (frame) {
      const sel = document.querySelector('#autoFrame');
      if (sel && [...sel.options].some((o) => o.value === frame)) {
        sel.value = frame;
        window.setAutoFrame();
        await whenIdle();
      }
    }
    const s = spec || {};
    const pt = s.power != null || s.toughness != null;
    const scry = {
      object: 'card',
      layout: 'normal',
      lang: (s.language || 'en').toLowerCase(),
      name: s.name || 'Untitled',
      mana_cost: s.manaCost || '',
      type_line: s.typeLine || '',
      oracle_text: s.rules || '',
      flavor_text: s.flavor || undefined,
      power: pt ? String(s.power ?? '') : undefined,
      toughness: pt ? String(s.toughness ?? '') : undefined,
      loyalty: s.loyalty != null ? String(s.loyalty) : undefined,
      colors: colorsOf(s.manaCost || ''),
      color_identity: colorsOf(`${s.manaCost || ''} ${s.rules || ''}`),
      artist: s.artist || '',
      set: (s.setCode || 'cus').toLowerCase(),
      rarity: s.rarity || 'common',
      collector_number: s.collectorNumber || '',
      image_uris: s.art ? { art_crop: s.art } : undefined,
    };
    restoring = true;
    try {
      window.importCard([scry]);
      await whenIdle();
      // Card Conjurer's auto-frame can finish after the import and reset the art; apply it last.
      if (s.art && window.card.artSource !== s.art) {
        await new Promise((resolve) => {
          window.uploadArt(s.art, 'autoFit');
          const img = window.art;
          if (img.complete && img.src === s.art) resolve();
          else img.addEventListener('load', resolve, { once: true });
          setTimeout(resolve, 10000);
        });
        await whenIdle();
      }
      if (s.artist) window.artistEdited(s.artist);
      // Collector line (bottom left): number, rarity letter, set code, language.
      const setVal = (sel, v) => {
        const el = document.querySelector(sel);
        if (el && v != null && v !== '') el.value = v;
      };
      setVal('#info-number', s.collectorNumber);
      setVal('#info-rarity', s.rarity ? String(s.rarity)[0].toUpperCase() : '');
      setVal('#info-set', s.setCode ? String(s.setCode).toUpperCase() : '');
      setVal('#info-language', s.language ? String(s.language).toUpperCase() : '');
      if (typeof window.bottomInfoEdited === 'function') await window.bottomInfoEdited();
      await whenIdle();
    } finally {
      restoring = false;
    }
    return serializeCard();
  }

  function colorsOf(text) {
    const out = [];
    for (const c of ['W', 'U', 'B', 'R', 'G']) if (new RegExp(`\\{[^}]*${c}[^}]*\\}`).test(text)) out.push(c);
    return out;
  }

  async function exportPNG({ type = 'image/png', quality } = {}) {
    await whenIdle();
    return window.cardCanvas.toDataURL(type, quality);
  }

  // ---------------------------------------------------------------- card-type presets
  // Ready-made starting points for every card type (src/presets/presets.json):
  // pick one, then edit it like any other card.
  let presetCache = null;
  async function presets() {
    if (!presetCache) {
      const res = await fetch(`${window.__SF_BASE__ || '/'}__spellforge/presets.json`);
      if (!res.ok) throw new Error(`Couldn't load card types (HTTP ${res.status})`);
      presetCache = (await res.json()).presets;
    }
    return presetCache;
  }
  async function applyPreset(id) {
    const preset = (await presets()).find((p) => p.id === id);
    if (!preset) throw new Error(`Unknown card type "${id}"`);
    // Regular frames keep auto-frame on (recolours as you edit); special layouts turn it off
    // so it can't replace their frame.
    const sel = document.querySelector('#autoFrame');
    if (sel && [...sel.options].some((o) => o.value === preset.autoFrame)) {
      sel.value = preset.autoFrame;
      try {
        window.localStorage.setItem('autoFrame', preset.autoFrame);
      } catch {}
    }
    // The new editor's frame tab shows the opened card's own auto-frame style, so the card
    // carries it from the start.
    await loadCardObject(NEW_EDITOR ? { ...preset.card, sfAutoFrame: preset.autoFrame || 'false' } : preset.card);
    window.card.sfAutoFrame = preset.autoFrame || 'false';
    document.dispatchEvent(new CustomEvent('spellforge:preset-applied', { detail: { id: preset.id } }));
    await whenIdle();
    takeSnapshot();
    markPristine();
    return preset;
  }
  async function openPresetPicker() {
    if (document.querySelector('.sf-picker')) return;
    const list = await presets();
    const el = document.createElement('div');
    el.className = 'sf-picker';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'New card');
    const panel = document.createElement('div');
    panel.className = 'sf-picker-panel';
    const head = document.createElement('div');
    head.className = 'sf-picker-head';
    head.innerHTML = '<h2>New card</h2><p>Pick a card type, then change anything you like.</p>';
    const close = document.createElement('button');
    close.className = 'sf-picker-close';
    close.setAttribute('aria-label', 'Close');
    close.type = 'button';
    close.onclick = () => el.remove();
    head.appendChild(close);
    panel.appendChild(head);
    const cats = [...new Set(list.map((p) => p.category))];
    for (const cat of cats) {
      const h = document.createElement('h3');
      h.textContent = cat;
      const grid = document.createElement('div');
      grid.className = 'sf-picker-grid';
      for (const p of list.filter((x) => x.category === cat)) {
        const b = document.createElement('button');
        b.className = 'sf-picker-item';
        if (p.card?.sfDFC?.other) b.dataset.twoSided = p.card.sfDFC.other.sfFace?.style || 'regular';
        const name = document.createElement('span');
        name.className = 'sf-picker-name';
        name.textContent = p.name;
        const type = document.createElement('span');
        type.className = 'sf-picker-type';
        type.textContent = p.card?.text?.type?.text || '';
        b.append(name, type);
        b.onclick = async () => {
          el.remove();
          try {
            await autoSaveToLibrary();
            await applyPreset(p.id);
            toast(`${p.name} ready. Change the text, frame and art in the tabs below.`);
          } catch (err) {
            toast(`Spellforge: ${err.message || err}`, true);
          }
        };
        grid.appendChild(b);
      }
      panel.append(h, grid);
    }
    el.appendChild(panel);
    el.addEventListener('click', (e) => e.target === el && el.remove());
    document.body.appendChild(el);
  }

  // ---------------------------------------------------------------- undo / redo
  // Basic history: snapshots of the serialised card, restored with loadCard().
  const undoStack = [];
  const redoStack = [];
  let restoring = false;
  let lastSnapshot = null;
  let snapTimer = null;
  function scheduleSnapshot() {
    if (restoring) return;
    clearTimeout(snapTimer);
    snapTimer = setTimeout(() => (window.requestIdleCallback ? requestIdleCallback(takeSnapshot, { timeout: 1000 }) : takeSnapshot()), 700);
  }
  let snapCount = 0;
  function takeSnapshot() {
    if (restoring) return;
    let json;
    try {
      json = packedCardJSON();
    } catch {
      return;
    }
    if (json === lastSnapshot) return;
    if (lastSnapshot) {
      undoStack.push(lastSnapshot);
      if (undoStack.length > 60) undoStack.shift();
      redoStack.length = 0;
      if (++snapCount % 20 === 0) pruneBigStrings([...undoStack, ...redoStack, json, lastSaved]);
    }
    lastSnapshot = json;
  }
  async function undo() {
    takeSnapshot();
    if (!undoStack.length) return toast('Nothing to undo');
    redoStack.push(lastSnapshot);
    lastSnapshot = undoStack.pop();
    await loadCardObject(unpack(lastSnapshot));
    toast('Undone');
  }
  async function redo() {
    if (!redoStack.length) return toast('Nothing to redo');
    undoStack.push(lastSnapshot);
    lastSnapshot = redoStack.pop();
    await loadCardObject(unpack(lastSnapshot));
    toast('Redone');
  }
  // spellforge:edited: the new editor's changes that come from no input event (dragging the art,
  // automatic frame changes, a tab's buttons).
  ['input', 'change', 'mouseup', 'drop', 'spellforge:art-moved', 'spellforge:edited'].forEach((ev) => document.addEventListener(ev, scheduleSnapshot, true));

  document.addEventListener(
    'keydown',
    (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const inText = e.target && (e.target.tagName === 'TEXTAREA' || (e.target.tagName === 'INPUT' && /text|search|url|number/.test(e.target.type)));
      const k = e.key.toLowerCase();
      // In a text box, let the browser's own text undo work.
      if (inText && (k === 'z' || k === 'y')) return;
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
        e.preventDefault();
        redo();
      }
    },
    true,
  );

  // ---------------------------------------------------------------- auto-save
  const automation = new URLSearchParams(location.search).has('automation');
  let lastSaved = null;
  // The card as it was when it was last opened, started or saved. Anything else is work the
  // library does not have yet (the Home screen asks before replacing it).
  let pristine = null;
  const markPristine = () => {
    try {
      pristine = packedCardJSON();
    } catch {}
  };
  function hasUnsavedWork() {
    try {
      if (packedCardJSON() === pristine) return false;
      const key = window.card?.sfKey;
      if (key && libraryHas(key) && cardJSON() === window.localStorage.getItem(key)) return false;
      return true;
    } catch {
      return false;
    }
  }
  /** Records an export for the Recent exports screen. */
  const logExport = (entry) => {
    try {
      window.SpellforgeStudio?.logExport(entry);
    } catch {}
  };
  let autosaveEnabled = false; // starts after the recovery check, so it can't overwrite the file being offered
  function autosaveNow() {
    if (restoring || automation || !autosaveEnabled) return;
    let packed;
    try {
      packed = packedCardJSON();
    } catch {
      return;
    }
    if (packed === lastSaved) return;
    lastSaved = packed;
    host.autosave(cardJSON());
  }
  // Writing a card with big pictures in it takes a moment, so it waits for a pause in your
  // taps and typing instead of landing in the middle of them.
  let lastInputAt = 0;
  ['pointerdown', 'keydown', 'input', 'wheel'].forEach((ev) => document.addEventListener(ev, () => (lastInputAt = performance.now()), { capture: true, passive: true }));
  function autosaveWhenQuiet() {
    const wait = 2500 - (performance.now() - lastInputAt);
    if (wait > 0) return void setTimeout(autosaveWhenQuiet, wait);
    if (window.requestIdleCallback) requestIdleCallback(autosaveNow, { timeout: 3000 });
    else autosaveNow();
  }
  setInterval(autosaveWhenQuiet, 10000);
  // Leaving the page (closing the window, reloading): save the very latest state.
  window.addEventListener('pagehide', () => {
    autoSaveToLibrary({ quick: true });
    if (host.autosaveSync && autosaveEnabled && !automation && !restoring) {
      try {
        const packed = packedCardJSON();
        if (packed !== lastSaved) host.autosaveSync(cardJSON());
      } catch {}
    } else autosaveNow();
    host.persistPending?.(); // phone: keep writes the closing page can't finish
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    autoSaveToLibrary({ quick: true });
    autosaveNow();
    host.persistPending?.();
  });

  /** Reopens the card you were last working on (auto-saved), so closing the app never loses work. */
  let recoveredUnsaved = false;
  async function offerRecovery() {
    let rec = null;
    try {
      rec = await host.getRecovery();
    } catch {}
    if (rec && rec.json) {
      try {
        await loadCardObject(rec.json);
        // Collection changes made on the Home screen since this was auto-saved.
        const key = window.card?.sfKey;
        if (key && libraryHas(key)) {
          await libraryLoad([key]);
          try {
            const saved = JSON.parse(window.localStorage.getItem(key));
            if (saved.sfSet) window.card.sfSet = saved.sfSet;
            else delete window.card.sfSet;
          } catch {}
        }
        lastSaved = packedCardJSON();
        takeSnapshot();
        const t = window.card?.text || {};
        recoveredUnsaved = key && libraryHas(key) ? cardJSON() !== window.localStorage.getItem(key) : ['title', 'rules', 'flavor'].some((k) => String(t[k]?.text || '').trim());
        toast(rec.afterCrash ? `Recovered your unsaved card${rec.name ? ` "${rec.name}"` : ''}.` : `Picked up where you left off${rec.name ? `: ${rec.name}` : ''}.`);
      } catch (err) {
        toast(`Couldn't reopen your last card: ${err.message || err}`, true);
      }
    } else {
      // First run: start from a finished-looking card rather than an empty canvas.
      try {
        await applyPreset('creature');
      } catch {}
    }
    autosaveEnabled = true;
  }

  // ---------------------------------------------------------------- "Download All Images"
  // Card Conjurer's bulk export opens each saved card with its bare loadCard() and grabs the
  // canvas after a fixed 50 ms, so cards could come out drawn half-way (art or frames still
  // placed for the card before, parts cut off). Here every card is opened exactly the way
  // the library opens it, and saved exactly the way Export PNG saves it, so each picture in
  // the zip matches what you see when you open that card. Two-sided cards give both faces.
  async function bulkDownloadZip() {
    const notify = (msg, s) => (typeof window.notify === 'function' ? window.notify(msg, s) : toast(msg));
    const JSZip = window.JSZip;
    if (typeof JSZip === 'undefined') return notify('The zip maker is still loading. Wait a moment and try again.', 5);
    let keys = [];
    try {
      keys = JSON.parse(window.localStorage.getItem('cardKeys')) || [];
    } catch {}
    await libraryLoad(keys);
    keys = keys.filter((k) => k !== TEMP_KEY);
    if (!keys.length) return notify('No saved cards found to download.', 3);

    // Ask where to save first, while the click still counts as a user gesture.
    let fileHandle = null;
    if (window.showSaveFilePicker) {
      try {
        fileHandle = await window.showSaveFilePicker({ suggestedName: 'Spellforge cards.zip', types: [{ description: 'ZIP file', accept: { 'application/zip': ['.zip'] } }] });
      } catch (err) {
        if (err?.name === 'AbortError') return notify('Download cancelled.', 3);
      }
    }

    flushDraw();
    const current = cardJSON();
    const wasAutosaving = autosaveEnabled;
    autosaveEnabled = false;
    const zip = new JSZip();
    const used = new Set();
    const fileName = (name) => {
      const base = String(name || 'unnamed').replace(/[\\/:*?"<>|]+/g, '').trim() || 'unnamed';
      let n = `${base}.png`;
      for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base} (${i}).png`;
      used.add(n.toLowerCase());
      return n;
    };
    const capture = async (name) => {
      await whenIdle();
      const blob = await new Promise((r) => window.cardCanvas.toBlob(r, 'image/png'));
      if (blob) zip.file(fileName(name), blob);
      return { path: name };
    };
    let failed = 0;
    try {
      for (const [i, key] of keys.entries()) {
        notify(`Drawing card ${i + 1} of ${keys.length}: ${key}`, 2);
        try {
          const json = window.localStorage.getItem(key);
          if (!json) throw new Error('not found');
          await loadCardObject(json);
          const faces = window.spellforgeFaces;
          if (faces?.isTwoSided()) {
            const front = faces.side() === 'front' ? window.card : window.card.sfDFC.other;
            const title = String(front?.text?.title?.text || key).replace(/\{[^}]*\}/g, '').trim() || key;
            for (const side of ['front', 'back']) {
              await faces.showSide(side);
              await capture(`${title} (${side})`);
            }
          } else await capture(window.getCardName() || key);
        } catch (err) {
          failed++;
          console.error(`Spellforge: could not draw "${key}"`, err);
        }
      }
      notify('Saving the zip…', 10);
      if (fileHandle) {
        const writable = await fileHandle.createWritable();
        await writable.write(await zip.generateAsync({ type: 'blob' }));
        await writable.close();
      } else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(await zip.generateAsync({ type: 'blob' }));
        a.download = 'Spellforge cards.zip';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      }
      notify(`Saved ${keys.length - failed} card${keys.length - failed === 1 ? '' : 's'}${failed ? ` (${failed} could not be drawn)` : ''}.`, 5);
    } catch (err) {
      console.error('Spellforge: bulk download failed', err);
      notify(`Couldn't save the zip: ${err.message || err}`, 5);
    } finally {
      await loadCardObject(current).catch(() => {});
      lastSnapshot = packedCardJSON();
      autosaveEnabled = wasAutosaving;
    }
  }
  if (typeof window.bulkDownloadZip === 'function') window.bulkDownloadZip = bulkDownloadZip;

  // ---------------------------------------------------------------- library saves
  // A card is saved under its name. Saving used to replace whatever library card had that
  // name without a word, so two different cards that shared a name (two new cards from the
  // same card type, say) silently overwrote each other. Each card now remembers which
  // library entry it came from (card.sfKey); saving over a *different* card asks first.
  /** Phone: makes sure these library cards have been read (the editor reads most of them later). */
  function libraryLoad(keys) {
    return host.libraryLoad ? host.libraryLoad(keys) : Promise.resolve();
  }
  const libraryHas = (key) => {
    try {
      return (JSON.parse(window.localStorage.getItem('cardKeys')) || []).includes(key);
    } catch {
      return false;
    }
  };
  function freeName(base) {
    for (let i = 2; ; i++) if (!libraryHas(`${base} (${i})`)) return `${base} (${i})`;
  }
  async function saveToLibrary() {
    let key = window.getCardName();
    // A card saved as "Name (2)" keeps saving there while its name stays "Name".
    const own = window.card.sfKey;
    if (own && own !== key && own.startsWith(`${key} (`) && /\(\d+\)$/.test(own) && libraryHas(own)) key = own;
    // The card's name changed since it was saved: rename it, or keep both.
    let renameFrom = null;
    if (own && own !== key && libraryHas(own) && !libraryHas(key)) {
      const pick = await choose(`This card was saved as "${own}". Its name is now "${key}".`, [
        { id: 'rename', label: `Rename it to "${key}"`, primary: true },
        { id: 'new', label: `Keep "${own}" and save a new card` },
        { id: 'cancel', label: 'Cancel' },
      ]);
      if (pick === 'cancel' || !pick) return null;
      if (pick === 'rename') renameFrom = own;
    }
    if (libraryHas(key) && own !== key) {
      const copy = freeName(key);
      const pick = await choose(`A different card called "${key}" is already in your library.`, [
        { id: 'copy', label: `Save as "${copy}"`, primary: true },
        { id: 'replace', label: `Replace the saved "${key}"` },
        { id: 'cancel', label: 'Cancel' },
      ]);
      if (pick === 'cancel' || !pick) return null;
      if (pick === 'copy') key = copy;
    }
    takeSnapshot();
    window.card.sfKey = key;
    window.localStorage.setItem(key, cardJSON());
    if (renameFrom) window.localStorage.removeItem(renameFrom);
    window.loadAvailableCards?.();
    lastSnapshot = packedCardJSON(); // the key change is not an undo step
    autosaveNow(); // the "continue unsaved card" record now matches what was saved
    markPristine();
    await saveThumb(key);
    toast(renameFrom ? `Renamed "${renameFrom}" to "${key}" and saved` : `Saved "${key}" to your library`);
    document.dispatchEvent(new CustomEvent('spellforge:saved', { detail: { key } }));
    return key;
  }
  /**
   * Auto-save: the card in the editor goes into the library, as it is, whenever you leave it
   * (Home, opening or starting another card, closing or backgrounding the app). It never asks:
   * a card already in the library is updated (and follows a name change when that name is
   * free), a card that was never saved gets its name, or "Name (2)" when another card has it.
   * Cards nobody changed since they were opened or started are left alone, so an untouched
   * new card never turns into a library entry. quick = no preview picture (leaving the page).
   */
  function autoSaveTarget(own, name) {
    name = String(name || '').trim();
    if (!name || name === 'unnamed') name = 'Untitled card';
    if (own && libraryHas(own)) {
      if (own === name) return { key: own };
      if (own.startsWith(`${name} (`) && /\(\d+\)$/.test(own)) return { key: own };
      if (!libraryHas(name)) return { key: name, renameFrom: own };
      return { key: own }; // another card has the new name: keep updating this one
    }
    return { key: libraryHas(name) ? freeName(name) : name };
  }
  let autoSaving = null;
  function needsAutoSave() {
    if (restoring || automation || !autosaveEnabled || !window.card) return false;
    return hasUnsavedWork();
  }
  function autoSaveToLibrary({ quick = false } = {}) {
    if (autoSaving && !quick) return autoSaving;
    let out = null;
    try {
      if (!needsAutoSave()) return Promise.resolve(null);
      if (!quick) flushDraw();
      const { key, renameFrom } = autoSaveTarget(window.card.sfKey, window.getCardName?.());
      window.card.sfKey = key;
      window.localStorage.setItem(key, cardJSON());
      if (renameFrom) {
        window.localStorage.removeItem(renameFrom);
        try {
          if (window.SpellforgeStudio?.renameFavorite) window.SpellforgeStudio.renameFavorite(renameFrom, key);
          else {
            const favs = JSON.parse(window.localStorage.getItem('sf-favorites') || '[]');
            const i = Array.isArray(favs) ? favs.indexOf(renameFrom) : -1;
            if (i >= 0) (favs[i] = key), window.localStorage.setItem('sf-favorites', JSON.stringify(favs));
          }
        } catch {}
      }
      lastSnapshot = packedCardJSON(); // the key change is not an undo step
      autosaveNow();
      markPristine();
      out = key;
    } catch (err) {
      console.error('spellforge: auto-save to library failed', err);
      return Promise.resolve(null);
    }
    if (quick) return Promise.resolve(out);
    window.loadAvailableCards?.();
    autoSaving = (async () => {
      try {
        await saveThumb(out);
        await host.flush?.();
        document.dispatchEvent(new CustomEvent('spellforge:saved', { detail: { key: out, auto: true } }));
      } finally {
        autoSaving = null;
      }
      return out;
    })();
    return autoSaving;
  }
  /** A small JPEG of the card as drawn now, for the library gallery. */
  async function thumbnail(width = 300) {
    await whenIdle({ timeoutMs: 5000 });
    flushDraw();
    const src = window.cardCanvas;
    const c = document.createElement('canvas');
    c.width = width;
    c.height = Math.round((width * src.height) / src.width);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#111';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.82);
  }
  async function saveThumb(key) {
    if (!host.librarySetThumb) return;
    try {
      await host.librarySetThumb(key, await thumbnail());
      document.dispatchEvent(new CustomEvent('spellforge:library-changed'));
    } catch (err) {
      console.warn('spellforge: preview picture', err);
    }
  }
  /**
   * Draws preview pictures for library cards that have none (saved before the gallery
   * existed). Opens each card like the library does, then reopens the card you had.
   */
  async function makeMissingThumbs(keys, onProgress) {
    if (!keys.length || !host.librarySetThumb) return 0;
    await libraryLoad(keys);
    flushDraw();
    const current = cardJSON();
    const currentKey = window.card.sfKey;
    const wasAutosaving = autosaveEnabled;
    autosaveEnabled = false;
    let done = 0;
    try {
      for (const key of keys) {
        onProgress?.(done, keys.length, key);
        try {
          const json = window.localStorage.getItem(key);
          if (!json) continue;
          await loadCardObject(json);
          if (window.spellforgeFaces?.isTwoSided() && window.spellforgeFaces.side() !== 'front') await window.spellforgeFaces.showSide('front');
          await host.librarySetThumb(key, await thumbnail());
          done++;
        } catch (err) {
          console.warn(`spellforge: preview for "${key}"`, err);
        }
      }
    } finally {
      await loadCardObject(current).catch(() => {});
      if (currentKey) window.card.sfKey = currentKey;
      lastSnapshot = packedCardJSON();
      autosaveEnabled = wasAutosaving;
      document.dispatchEvent(new CustomEvent('spellforge:library-changed'));
    }
    return done;
  }
  /**
   * Opens each library card in turn (both faces of a two-sided card) and calls
   * fn({ key, name, side, canvas }) with the finished full-size card, then reopens the card
   * you had. Auto-save is paused meanwhile.
   */
  async function forEachLibraryCard(keys, fn, { onProgress } = {}) {
    await libraryLoad(keys);
    flushDraw();
    const current = cardJSON();
    const currentKey = window.card.sfKey;
    const wasAutosaving = autosaveEnabled;
    autosaveEnabled = false;
    let failed = 0;
    try {
      for (const [i, key] of keys.entries()) {
        onProgress?.(i, keys.length, key);
        try {
          const json = window.localStorage.getItem(key);
          if (!json) throw new Error('not found');
          await loadCardObject(json);
          const faces = window.spellforgeFaces;
          if (faces?.isTwoSided()) {
            for (const side of ['front', 'back']) {
              await faces.showSide(side);
              await whenIdle();
              flushDraw();
              await fn({ key, name: `${window.getCardName() || key} (${side})`, side, canvas: window.cardCanvas });
            }
          } else {
            await whenIdle();
            flushDraw();
            await fn({ key, name: window.getCardName() || key, side: null, canvas: window.cardCanvas });
          }
        } catch (err) {
          failed++;
          console.error(`Spellforge: could not draw "${key}"`, err);
        }
      }
    } finally {
      await loadCardObject(current).catch(() => {});
      if (currentKey) window.card.sfKey = currentKey;
      lastSnapshot = packedCardJSON();
      autosaveEnabled = wasAutosaving;
    }
    return { failed };
  }
  /**
   * Opens each library card, lets fn({ key, index }) change it with the normal editor
   * tools, then saves it back (front face showing) with a new preview picture. If the card
   * you have open is one of them, it is saved first and reopened afterwards with the changes.
   */
  async function editLibraryCards(keys, fn, { onProgress } = {}) {
    await libraryLoad(keys);
    flushDraw();
    const currentKey = window.card.sfKey;
    const touchesCurrent = !!currentKey && keys.includes(currentKey) && libraryHas(currentKey);
    if (touchesCurrent) window.localStorage.setItem(currentKey, cardJSON());
    const current = cardJSON();
    const wasAutosaving = autosaveEnabled;
    autosaveEnabled = false;
    let failed = 0;
    try {
      for (const [index, key] of keys.entries()) {
        onProgress?.(index, keys.length, key);
        try {
          const json = window.localStorage.getItem(key);
          if (!json) throw new Error('not found');
          await loadCardObject(json);
          window.card.sfKey = key;
          await fn({ key, index });
          const faces = window.spellforgeFaces;
          if (faces?.isTwoSided() && faces.side() !== 'front') await faces.showSide('front');
          await whenIdle();
          window.localStorage.setItem(key, cardJSON());
          if (host.librarySetThumb) await host.librarySetThumb(key, await thumbnail());
        } catch (err) {
          failed++;
          console.error(`Spellforge: could not update "${key}"`, err);
        }
      }
    } finally {
      if (touchesCurrent) await openFromLibrary(currentKey).catch(() => {});
      else {
        await loadCardObject(current).catch(() => {});
        if (currentKey) window.card.sfKey = currentKey;
        lastSnapshot = packedCardJSON();
      }
      autosaveEnabled = wasAutosaving;
      window.loadAvailableCards?.();
      document.dispatchEvent(new CustomEvent('spellforge:library-changed'));
    }
    return { failed };
  }
  /**
   * Runs fn with the editor free to build other cards (auto-save off), then puts back the
   * card you had open, saved or not. Cards fn stores with storeCurrent() land in the library.
   */
  async function inBatch(fn) {
    flushDraw();
    const currentKey = window.card.sfKey;
    const current = cardJSON();
    const wasAutosaving = autosaveEnabled;
    autosaveEnabled = false;
    try {
      return await fn();
    } finally {
      await loadCardObject(current).catch(() => {});
      if (currentKey) window.card.sfKey = currentKey;
      else delete window.card.sfKey;
      lastSnapshot = packedCardJSON();
      autosaveEnabled = wasAutosaving;
      window.loadAvailableCards?.();
      document.dispatchEvent(new CustomEvent('spellforge:library-changed'));
    }
  }
  /** Saves the card in the editor to the library as key (no questions), with its preview. */
  async function storeCurrent(key) {
    const faces = window.spellforgeFaces;
    if (faces?.isTwoSided() && faces.side() !== 'front') await faces.showSide('front');
    await whenIdle();
    window.card.sfKey = key;
    window.localStorage.setItem(key, cardJSON());
    if (host.librarySetThumb) await host.librarySetThumb(key, await thumbnail());
    return key;
  }
  /** Waits until the card's art picture is src (or it fails, or 15 s pass), then for the draw. */
  async function artLoaded(src) {
    const img = window.art;
    await new Promise((resolve) => {
      if (!img || (img.src === src && img.complete)) return resolve();
      const done = () => resolve();
      img.addEventListener('load', done, { once: true });
      img.addEventListener('error', done, { once: true });
      setTimeout(done, 15000);
    });
    await whenIdle();
  }
  /**
   * Builds a real card in the editor from Scryfall card data (faces as Card Conjurer's own
   * import makes them), on a preset's frame. Normal cards use auto-frame in the given style,
   * so the frame matches the card's colours and type.
   */
  async function importScryfall(faces, { preset = 'creature', frame = 'M15Regular-1' } = {}) {
    await autoSaveToLibrary();
    const p = await applyPreset(preset);
    const sel = document.querySelector('#autoFrame');
    if (p.autoFrame && p.autoFrame !== 'false' && frame && sel && [...sel.options].some((o) => o.value === frame)) {
      showAutoFrame(frame);
      window.setAutoFrame?.();
      window.card.sfAutoFrame = frame;
      await whenIdle();
    }
    restoring = true;
    try {
      window.importCard(faces);
      await whenIdle();
      // Card Conjurer's auto-frame can finish after the import and reset the art; apply it last.
      const art = faces[0]?.image_uris?.art_crop;
      if (art && window.card.artSource !== art) window.uploadArt(art, 'autoFit');
      if (art) await artLoaded(art);
      if (faces[0]?.artist) window.artistEdited?.(faces[0].artist);
      await whenIdle();
    } finally {
      restoring = false;
    }
  }
  /**
   * Asks where to save a file (call it straight from a click), then returns a function that
   * writes the blob there. Falls back to a normal download where there is no save picker
   * (phones). Returns null if the person cancels.
   */
  async function pickSaveTarget(suggestedName, description, mime, ext) {
    if (window.showSaveFilePicker) {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName, types: [{ description, accept: { [mime]: [ext] } }] });
        return async (blob) => {
          const w = await handle.createWritable();
          await w.write(blob);
          await w.close();
          logExport({ name: handle.name || suggestedName, format: description, path: handle.name || suggestedName, where: 'picked', bytes: blob.size });
        };
      } catch (err) {
        if (err?.name === 'AbortError') return null;
      }
    }
    return async (blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = suggestedName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      logExport({ name: suggestedName, format: description, path: suggestedName, where: host.platform === 'web' ? 'phone' : 'download', bytes: blob.size });
    };
  }
  /** Copies a library card under a free name ("Name (2)"). Returns the new name. */
  async function duplicateInLibrary(key) {
    await libraryLoad([key]);
    const json = window.localStorage.getItem(key);
    if (!json) throw new Error(`"${key}" is not in your library`);
    const copy = freeName(key.replace(/ \(\d+\)$/, ''));
    const card = JSON.parse(json);
    card.sfKey = copy;
    window.localStorage.setItem(copy, JSON.stringify(card));
    try {
      const thumb = (await host.libraryList?.())?.find((r) => r.key === key)?.thumb;
      if (thumb) await host.librarySetThumb(copy, thumb);
    } catch {}
    window.loadAvailableCards?.();
    document.dispatchEvent(new CustomEvent('spellforge:library-changed'));
    return copy;
  }

  /** Opens a library card and remembers it as the card's library entry. */
  async function openFromLibrary(key, { makeThumb = false } = {}) {
    await libraryLoad([key]);
    const json = window.localStorage.getItem(key);
    if (!json) throw new Error(`"${key}" is not in your library`);
    await loadCardObject(json);
    window.card.sfKey = key;
    lastSaved = packedCardJSON();
    takeSnapshot();
    markPristine();
    // A card without a preview picture (imported, renamed, or saved before previews existed)
    // gets one now that it is drawn anyway.
    if (makeThumb) {
      if (window.spellforgeFaces?.isTwoSided() && window.spellforgeFaces.side() !== 'front') await window.spellforgeFaces.showSide('front');
      await saveThumb(key);
    }
  }
  /** Collection page > Number cards: set code, symbol and collector numbers for every card in the set. */
  async function numberSetCards(id) {
    const set = window.spellforgeSets?.get(id);
    if (!set) return;
    const keys = ((await window.spellforge.libraryList()) || []).filter((r) => r.set === set.id).map((r) => r.key);
    if (!keys.length) return toast(`"${set.name}" has no cards yet.`);
    const { failed } = await window.spellforgeSets.updateSetCards(set, keys, (i, n, key) => toast(`Numbering ${i + 1} of ${n}: ${key}`));
    toast(`Numbered ${keys.length - failed} card${keys.length - failed === 1 ? '' : 's'} in "${set.name}"${failed ? ` (${failed} could not be opened)` : ''}.`);
  }
  /** Starts a new card from a card type with its sample text and art cleared. */
  async function newBlankCard(presetId = 'creature') {
    const preset = (await presets()).find((p) => p.id === presetId);
    if (!preset) throw new Error(`Unknown card type "${presetId}"`);
    await applyPreset(presetId);
    const t = window.card.text || {};
    const typeWord = String(t.type?.text || '').split(/\s+[—-]\s+/)[0];
    for (const [k, v] of Object.entries({ title: '', mana: '', rules: '', flavor: '', pt: '', type: typeWord })) if (t[k]) t[k].text = v;
    await loadCardObject(cardJSON());
    window.card.sfAutoFrame = preset.autoFrame || 'false';
    takeSnapshot();
    markPristine();
  }
  /** Starts a new card from a saved template (the template itself is untouched). */
  async function useTemplate(id) {
    const t = await window.SpellforgeStudio?.getTemplate(id);
    if (!t) throw new Error('That template is gone');
    const c = JSON.parse(JSON.stringify(t.card));
    delete c.sfKey;
    await loadCardObject(c);
    delete window.card.sfKey;
    takeSnapshot();
    markPristine();
    return t;
  }
  /** Saves the open card as a reusable template. */
  async function saveAsTemplate() {
    const studio = window.SpellforgeStudio;
    if (!studio) return null;
    const suggested = window.getCardName?.() && window.getCardName() !== 'unnamed' ? window.getCardName() : 'My template';
    const name = window.prompt('Name this template:', suggested);
    if (name == null || !name.trim()) return null;
    flushDraw();
    const t = await studio.saveTemplate({ name: name.trim(), card: JSON.parse(cardJSON()), thumb: await thumbnail(240) });
    toast(`Saved "${t.name}" to My templates. Start new cards from it in Templates.`);
    return t;
  }
  // Card Conjurer's own "Load a saved card" list opens cards with loadCard(key).
  if (typeof window.loadCard === 'function') {
    const rawLoadCard = window.loadCard;
    window.loadCard = async function loadCard(key, ...rest) {
      // Card Conjurer reads the selected text box of the NEW card by the old box's position
      // before anything else. A planeswalker with "Ability 3" or "Loyalty" selected has more
      // boxes than a creature, so opening a smaller card threw "Cannot read properties of
      // undefined (reading 'text')" half-way through: the new card never drew and the old
      // one stayed on screen. Fall back to the first box when the new card has fewer.
      try {
        const json = key === TEMP_KEY && tempEntry != null ? tempEntry : origGet(key);
        const count = json ? Object.keys(JSON.parse(json)?.text || {}).length : 0;
        if (!(window.selectedTextIndex < count)) window.selectedTextIndex = 0;
      } catch {
        window.selectedTextIndex = 0;
      }
      const out = await rawLoadCard.call(this, key, ...rest);
      if (key !== TEMP_KEY && window.card && libraryHas(key)) window.card.sfKey = key;
      return out;
    };
  }

  /** A small question with buttons. Resolves with the chosen id, or null if dismissed. */
  function choose(text, options) {
    return new Promise((resolve) => {
      const el = document.createElement('div');
      el.className = 'sf-picker sf-choose';
      el.setAttribute('role', 'dialog');
      const panel = document.createElement('div');
      panel.className = 'sf-picker-panel sf-choose-panel';
      const p = document.createElement('p');
      p.textContent = text;
      panel.appendChild(p);
      const done = (v) => {
        el.remove();
        document.removeEventListener('keydown', onKey, true);
        resolve(v);
      };
      const onKey = (e) => e.key === 'Escape' && (e.stopPropagation(), done(null));
      for (const o of options) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `sf-choose-btn${o.primary ? ' sf-choose-primary' : ''}`;
        b.textContent = o.label;
        b.onclick = () => done(o.id);
        panel.appendChild(b);
      }
      el.appendChild(panel);
      el.addEventListener('click', (e) => e.target === el && done(null));
      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(el);
      panel.querySelector('.sf-choose-primary')?.focus();
    });
  }

  // ---------------------------------------------------------------- menu commands
  let currentFile = null;
  /** Saves the card as it is drawn now, through the host's save dialog or share sheet. */
  async function exportCanvas(name, jpeg) {
    await whenIdle();
    const blob = await new Promise((r) => window.cardCanvas.toBlob(r, jpeg ? 'image/jpeg' : 'image/png', jpeg ? 0.92 : undefined));
    const payload = { name, type: blob.type };
    const res = host.platform === 'web' ? await host.savePng({ ...payload, blob }) : await host.savePng({ ...payload, bytes: await blob.arrayBuffer() });
    if (res?.path) logExport({ name, format: jpeg ? 'JPEG' : 'PNG', path: res.path, where: host.platform === 'web' ? 'phone' : 'file', bytes: blob.size });
    return res;
  }
  async function runCommand(name) {
    try {
      if (name === 'save') {
        await saveToLibrary();
      } else if (name === 'save-file' || name === 'save-file-as') {
        const res = await host.saveCardFile({ name: window.getCardName(), card: serializeCard(), path: name === 'save-file' ? currentFile : null });
        if (res?.path) {
          currentFile = res.path;
          toast(`Saved ${res.path}`);
          logExport({ name: window.getCardName(), format: 'Card file (.sfcard)', path: res.path, where: host.platform === 'web' ? 'phone' : 'file' });
        }
      } else if (name === 'open-file') {
        const res = await host.openCardFile();
        if (res?.card) {
          await autoSaveToLibrary();
          currentFile = res.path;
          await loadCardObject(res.card);
          toast(`Opened ${res.path}`);
        }
      } else if (name === 'export-png' || name === 'export-jpeg') {
        const jpeg = name === 'export-jpeg';
        // A two-sided card exports both faces, one file each (what Tabletop Simulator wants).
        if (window.spellforgeFaces?.isTwoSided()) return void (await window.spellforgeFaces.exportBoth(exportCanvas, jpeg));
        const res = await exportCanvas(window.getCardName(), jpeg);
        if (res?.path) toast(`Exported ${res.path}`);
      } else if (name === 'tts-deck') {
        if (window.spellforgeTTS) await window.spellforgeTTS.open();
      } else if (name === 'import-deck') {
        if (window.spellforgeDecks) await window.spellforgeDecks.importDialog();
      } else if (name === 'print-sheets') {
        if (window.spellforgeTTS) await window.spellforgeTTS.open('print');
      } else if (name === 'new-from-preset') {
        await openPresetPicker();
      } else if (name === 'save-template') {
        await saveAsTemplate();
      } else if (name === 'home') {
        window.spellforgeHome?.show();
      } else if (name === 'undo') undo();
      else if (name === 'redo') redo();
    } catch (err) {
      toast(`Spellforge: ${err.message || err}`, true);
    }
  }
  host.onCommand(runCommand);

  // ---------------------------------------------------------------- tiny UI helpers
  function toast(text, isError) {
    document.querySelectorAll('.sf-toast').forEach((t) => t.remove()); // one at a time, never stacked
    const el = document.createElement('div');
    el.className = 'sf-toast' + (isError ? ' sf-error' : '');
    el.textContent = text;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }
  window.spellforge = {
    version: 1,
    getCard: serializeCard,
    loadCard: loadCardObject,
    openFromLibrary,
    saveToLibrary,
    hasUnsavedWork,
    autoSaveToLibrary,
    newBlankCard,
    useTemplate,
    saveAsTemplate,
    logExport,
    numberSetCards,
    thumbnail,
    makeMissingThumbs,
    duplicateInLibrary,
    forEachLibraryCard,
    libraryLoad,
    editLibraryCards,
    inBatch,
    storeCurrent,
    importScryfall,
    artLoaded,
    libraryHas: (key) => libraryHas(key),
    pickSaveTarget,
    libraryList: async () => (host.libraryList ? host.libraryList() : (JSON.parse(window.localStorage.getItem('cardKeys') || '[]') || []).map((key) => ({ key, thumb: null }))),
    choose,
    importSpec,
    whenIdle,
    exportPNG,
    undo,
    redo,
    presets,
    applyPreset,
    openPresetPicker,
    command: runCommand,
    toast,
    artGesture: NEW_EDITOR ? editor.artGesture : { start: artGestureStart, move: artGestureMove, end: artGestureEnd },
    /** Forget the drawing shortcuts (reused text boxes, frame layers, card under the text) and redraw everything. */
    redrawAll: () => {
      if (NEW_EDITOR) return Promise.resolve(editor.redrawAll()).then(() => whenIdle());
      boxCache.clear();
      lastFramesSig = null;
      underlay.ok = false;
      window.drawText?.();
      window.drawFrames?.();
      return whenIdle();
    },
    frameStyles: () => [...document.querySelectorAll('#autoFrame option')].map((o) => ({ value: o.value, label: o.textContent.trim() })),
  };

  // Let Card Conjurer finish its own start-up first (it loads the default frame version asynchronously).
  // Card fonts load on first use, so text drawn a moment earlier comes out in a fallback
  // font. Start the common ones now, and redraw text whenever more fonts finish loading.
  if (document.fonts && !NEW_EDITOR) {
    let fontTimer = 0;
    document.fonts.addEventListener('loadingdone', () => {
      clearTimeout(fontTimer);
      fontTimer = setTimeout(() => {
        if (!window.card?.text) return;
        window.drawTextBuffer?.();
        window.bottomInfoEdited?.();
      }, 30);
    });
  }
  // Card Conjurer bug: on the very first run it stores these settings as on but leaves the
  // checkboxes unticked, so new users get cards without a collector line.
  for (const [id, key] of NEW_EDITOR ? [] : [['#enableCollectorInfo', 'enableCollectorInfo'], ['#art-update-autofit', 'autoFit']]) {
    const box = document.querySelector(id);
    try {
      if (box && !box.checked && window.localStorage.getItem(key) === 'true') box.checked = true;
    } catch {}
  }
  // Extra watermarks (basic lands, color pie, events, crossovers...) from openly licensed
  // community sets, listed under Card Conjurer's own ones. Files download on first use.
  (async () => {
    const select = document.querySelector('#creator-menu-watermark select[aria-label="Select lore-based watermarks"]');
    if (!select || select.dataset.sfExtras) return;
    select.dataset.sfExtras = '1';
    try {
      const res = await fetch('/sfx/catalog.json');
      if (!res.ok) return;
      const { watermarks } = await res.json();
      for (const { group, items } of watermarks) {
        const head = document.createElement('option');
        head.disabled = true;
        head.textContent = `${group} (Spellforge extras)`;
        select.appendChild(head);
        for (const [name, src] of items) {
          const o = document.createElement('option');
          o.value = src;
          o.textContent = name;
          select.appendChild(o);
        }
      }
    } catch {}
  })();
  const warmFonts = () =>
    document.fonts
      ? Promise.race([Promise.all(['belerenb', 'belerenbsc', 'mplantin', 'mplantini', 'matrix', 'matrixb', 'gothammedium', 'plantinsemibold'].map((f) => document.fonts.load(`32px ${f}`).catch(() => {}))), sleep(8000)])
      : Promise.resolve();
  (async () => {
    await warmFonts();
    const start = Date.now();
    if (NEW_EDITOR) {
      // The editor's fonts are loaded and its first card drawn (it has no default frame to wait for).
      await Promise.race([editor.ready, sleep(15000)]).catch(() => {});
      return;
    }
    while (!window.card.version && Date.now() - start < 15000) await sleep(30);
    // Opening a card: Card Conjurer's default card is never drawn (holdDraws), so don't wait
    // for its pictures to load and settle, only for its scripts. The opened card's own load
    // waits for everything it needs.
    if (holdDraws) while (render.scripts > 0 && Date.now() - start < 15000) await sleep(30);
    else await whenIdle();
  })().then(async () => {
    releaseDraws();
    takeSnapshot();
    const params = new URLSearchParams(location.search);
    const startPreset = params.get('preset');
    const openKey = params.get('open'); // phone launcher: creator/?open=<library key>
    const template = params.get('template');
    const frameStyle = params.get('frame');
    const fail = (err) => toast(`Spellforge: ${err.message || err}`, true);
    let started = true;
    if (automation) {
      autosaveEnabled = false;
      started = false;
    } else if (openKey && host.libraryHas?.(openKey)) {
      await openFromLibrary(openKey, { makeThumb: params.has('thumb') }).catch(fail);
    } else if (template) {
      await useTemplate(template).catch(fail);
    } else if (params.has('blank') || frameStyle) {
      await newBlankCard().catch(fail);
      if (frameStyle) {
        try {
          const style = (await window.spellforgeFrames?.list())?.find((s) => s.id === frameStyle);
          if (style) await window.spellforgeFrames.apply(style);
          markPristine();
        } catch (err) {
          fail(err);
        }
      }
    } else if (startPreset) {
      await applyPreset(startPreset).catch(fail);
    } else {
      started = false;
      await offerRecovery();
      // A recovered card that isn't in the library is still unsaved work (auto-save keeps it).
      if (recoveredUnsaved) pristine = null;
      else markPristine();
      if (params.has('new')) openPresetPicker().catch(fail);
    }
    if (started) autosaveEnabled = true;
    // A new card started from a collection's page joins that collection.
    const setId = params.get('set');
    const set = setId && window.spellforgeSets?.get(setId);
    if (set && !openKey && !automation) {
      await window.spellforgeSets.applyToOpenCard(set).catch(fail);
      markPristine();
    }
    const cmd = params.get('cmd');
    const deck = params.get('deck');
    const numberSet = params.get('numberSet');
    for (const p of ['preset', 'new', 'open', 'thumb', 'template', 'blank', 'frame', 'set', 'cmd', 'deck', 'numberSet']) params.delete(p);
    if (location.search && !automation) history.replaceState(null, '', location.pathname + (params.toString() ? `?${params}` : ''));
    document.dispatchEvent(new CustomEvent('spellforge:ready'));
    window.__spellforgeReady = true;
    // Home screen shortcuts that need the editor (export a card, import a deck list...).
    if (cmd === 'library' && !automation) setTimeout(() => window.spellforgeUI?.openLibrary?.(deck ? `deck:${deck}` : undefined), 200);
    // Home > collection > Number cards: code, symbol and collector numbers for every card in the set.
    if (numberSet && !automation) setTimeout(() => numberSetCards(numberSet), 300);
    // Home > deck page > Tabletop Simulator / Print: that export, for the deck.
    if (deck && !automation && (cmd === 'tts-deck' || cmd === 'print-sheets')) setTimeout(() => window.spellforgeDeckExport?.(deck, cmd === 'print-sheets' ? 'print' : 'tts'), 200);
    else if (cmd && !automation && /^(export-png|export-jpeg|save-file-as|tts-deck|print-sheets|import-deck|open-file|new-from-preset|save-template)$/.test(cmd)) setTimeout(() => runCommand(cmd), 200);
  });
})();

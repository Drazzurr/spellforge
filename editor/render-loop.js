/**
 * Redraw scheduling for the editor preview.
 *
 * - Every change asks for a redraw; asks are merged and drawn at the next animation frame.
 * - Only one render runs at a time. Changes made while it runs are drawn right after it, in one
 *   render (the engine caches frame layers and each text box, so a render after typing one letter
 *   only lays out the box that changed).
 * - On a slow device (a render takes more than ~60 ms) a burst of changes waits for a short pause,
 *   never longer than about a second after the first change, instead of drawing every keystroke.
 * - Opening another card cancels a render of the card before it.
 *
 * createScheduler() is the pure part (tested in node with stubs); createPreviewRenderer() draws
 * with the engine into the full-size card canvas and paints the on-screen preview from it.
 */
import { fieldPosition, fieldZoom } from '../engine/render.js';
import { cloneCard } from './state.js';

const SLOW_MS = 60;

/**
 * @param {object} o
 * @param {(signal:AbortSignal|null)=>Promise<any>} o.run   draws the current card
 * @param {(fn:Function)=>any} [o.raf]  requestAnimationFrame
 * @param {(id:any)=>void} [o.caf]
 * @param {(fn:Function, ms:number)=>any} [o.setTimeout]
 * @param {(id:any)=>void} [o.clearTimeout]
 * @param {()=>number} [o.now]
 * @param {(err:any)=>void} [o.onError]
 */
export function createScheduler(o) {
  const raf = o.raf || ((fn) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(fn, 16)));
  const caf = o.caf || ((id) => (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(id) : clearTimeout(id)));
  const setT = o.setTimeout || ((fn, ms) => setTimeout(fn, ms));
  const clearT = o.clearTimeout || ((id) => clearTimeout(id));
  const now = o.now || (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const onError = o.onError || ((e) => console.error('[spellforge editor] render failed', e));

  let dirty = false;
  let running = false;
  let armed = false;
  let rafId = null;
  let timerId = null;
  let firstAsk = 0;
  let lastAsk = 0;
  let cost = 0; // recent render time, ms (moving average)
  let controller = null;
  let runs = 0;
  let waiters = [];

  function settle() {
    if (dirty || running || armed) return;
    const w = waiters;
    waiters = [];
    for (const fn of w) fn();
  }
  function disarm() {
    if (rafId != null) caf(rafId);
    if (timerId != null) clearT(timerId);
    rafId = timerId = null;
    armed = false;
  }
  function arm() {
    if (armed || running) return;
    armed = true;
    rafId = raf(tick);
    // Hidden windows get no animation frames: a timer makes sure the card still gets drawn.
    timerId = setT(tick, 50);
  }
  function due() {
    const t = now();
    if (t - firstAsk >= Math.min(1000, 250 + cost)) return true;
    if (cost > SLOW_MS && t - lastAsk < Math.min(200, cost / 2)) return false;
    return true;
  }
  function tick() {
    if (!armed) return;
    disarm();
    if (running) return;
    if (!dirty) return settle();
    if (!due()) return arm();
    run();
  }
  async function run() {
    dirty = false;
    firstAsk = 0;
    running = true;
    runs++;
    const started = now();
    controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    try {
      await o.run(controller ? controller.signal : null);
    } catch (e) {
      if (!(e && e.name === 'AbortError')) onError(e);
    } finally {
      controller = null;
      running = false;
      const ms = now() - started;
      cost = cost ? cost * 0.5 + ms * 0.5 : ms;
      if (dirty) arm();
      else settle();
    }
  }

  return {
    /** Ask for a redraw. restart: cancel a render that is drawing an older card. */
    request({ restart = false, immediate = false } = {}) {
      const t = now();
      dirty = true;
      lastAsk = t;
      if (!firstAsk) firstAsk = t;
      if (immediate) firstAsk = t - 1e6;
      if (restart && controller) controller.abort();
      arm();
    },
    /** Resolves once nothing is waiting to be drawn. */
    idle() {
      if (!dirty && !running && !armed) return Promise.resolve();
      return new Promise((res) => waiters.push(res));
    },
    get busy() {
      return dirty || running || armed;
    },
    get running() {
      return running;
    },
    get cost() {
      return cost;
    },
    get runs() {
      return runs;
    },
  };
}

/** What the editor's switches mean for a render. */
export function renderOptions(settings = {}, view = {}, copyright = null) {
  return {
    options: {
      hideReminderText: !!settings.hideReminderText,
      italicizeReminderText: !!settings.italicizeReminderText,
      collectorInfo: settings.enableCollectorInfo !== false,
      copyright,
    },
    grayscaleArt: !!view.grayscaleArt,
    guidelines: !!settings.showGuidelines,
    highlight: !!settings.highlightTransparencies,
  };
}

const CORNER = '/img/frames/cornerCutout.png';

/**
 * Draws the store's card with the engine: the full-size card into `cardCanvas` (what exports and
 * thumbnails read), then the preview canvas from it, scaled to whatever size the preview has
 * (Spellforge's ui.js sizes the preview to the screen; without it the preview is half size).
 *
 * @param {object} o
 * @param {object} o.store
 * @param {object} o.engine
 * @param {HTMLCanvasElement} o.cardCanvas
 * @param {HTMLCanvasElement} o.previewCanvas
 * @param {()=>object} o.options          renderOptions(...)
 * @param {()=>boolean} [o.previewSized]  true when another module sizes the preview
 * @param {(info:{warnings:string[]})=>void} [o.onDrawn]
 */
export function createPreviewRenderer(o) {
  const { store, engine, cardCanvas, previewCanvas } = o;
  let guideCanvas = null;
  let shown = cardCanvas;
  let lastWarnings = [];
  const gesture = { on: false, overlay: null, art: null, corner: null, raf: 0, token: 0, read: null };

  function paintPreview() {
    if (gesture.on && gesture.overlay) return; // the live art drag owns the preview meanwhile
    const pc = previewCanvas;
    if (!pc) return;
    const src = shown;
    if (!(o.previewSized && o.previewSized())) {
      const w = Math.max(1, Math.round(src.width / 2));
      const h = Math.max(1, Math.round(src.height / 2));
      if (pc.width !== w || pc.height !== h) {
        pc.width = w;
        pc.height = h;
      }
    }
    const ctx = pc.getContext('2d');
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, pc.width, pc.height);
    if (o.options().highlight) {
      ctx.fillStyle = '#ff00ff';
      ctx.fillRect(0, 0, pc.width, pc.height);
    }
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, pc.width, pc.height);
    ctx.restore();
  }

  async function draw(signal) {
    const card = cloneCard(store.card);
    const opts = o.options();
    const base = { signal, options: opts.options, grayscaleArt: opts.grayscaleArt };
    const drawn = await engine.render(card, { ...base, canvas: cardCanvas });
    let warnings = (drawn && drawn.warnings) || [];
    if (opts.guidelines) {
      if (!guideCanvas) guideCanvas = document.createElement('canvas');
      const guides = await engine.render(card, { ...base, canvas: guideCanvas, guidelines: true });
      if (guides && guides.warnings) warnings = [...new Set([...warnings, ...guides.warnings])];
      shown = guideCanvas;
    } else shown = cardCanvas;
    lastWarnings = warnings;
    paintPreview();
    if (o.onDrawn) o.onDrawn({ warnings });
  }

  // ------------------------------------------------------------------ live art dragging
  // While a finger or the mouse moves the art, the preview is painted from two pieces: the art,
  // and one picture of everything drawn on top of it (the card rendered without art). When the
  // gesture ends the card is rendered properly once, so the finished card is exactly as before.
  const num = (sel, d) => {
    const el = document.querySelector(sel);
    const v = el ? parseFloat(el.value) : NaN;
    return Number.isFinite(v) ? v : d;
  };
  function readFields() {
    const c = store.card;
    c.artX = num('#art-x', 0) / c.width;
    c.artY = num('#art-y', 0) / c.height;
    c.artZoom = num('#art-zoom', 100) / 100;
    const r = document.querySelector('#art-rotate');
    if (r) c.artRotate = r.value;
  }
  function paintGesture() {
    gesture.raf = 0;
    if (!gesture.on || !gesture.overlay) return;
    readFields();
    const c = store.card;
    const pc = previewCanvas;
    const ctx = pc.getContext('2d');
    const W = Math.round(c.width * (1 + 2 * (c.marginX || 0)));
    const s = pc.width / W;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, pc.width, pc.height);
    ctx.scale(s, s);
    ctx.save();
    const H = Math.round(c.height * (1 + 2 * (c.marginY || 0)));
    ctx.translate(fieldPosition(c.artX, c.marginX || 0, c.width), fieldPosition(c.artY, c.marginY || 0, c.height));
    ctx.rotate((Math.PI / 180) * (Number(c.artRotate) || 0));
    if (o.options().grayscaleArt) ctx.filter = 'grayscale(1)';
    const z = fieldZoom(c.artZoom);
    ctx.drawImage(gesture.art, 0, 0, gesture.art.width * z, gesture.art.height * z);
    ctx.restore();
    ctx.drawImage(gesture.overlay, 0, 0, W, H);
    if (gesture.corner && !c.noCorners && !c.marginX && !c.marginY) {
      const size = Math.round((59 / (c.version === 'battle' ? 2100 : 2010)) * c.width);
      ctx.globalCompositeOperation = 'destination-out';
      ctx.drawImage(gesture.corner, 0, 0, size, size);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(gesture.corner, 0, -c.width, size, size);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(gesture.corner, -c.width, -c.height, size, size);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(gesture.corner, -c.height, 0, size, size);
    }
    ctx.restore();
  }
  const artGesture = {
    /** True when the fast path can be used (the art picture is loaded). */
    start() {
      if (gesture.on) return true;
      const c = store.card;
      const art = engine.assets.peekImage ? engine.assets.peekImage(c.artSource) : null;
      if (!art || !previewCanvas) return false;
      gesture.on = true;
      gesture.art = art;
      gesture.overlay = null;
      const token = ++gesture.token;
      const opts = o.options();
      const bare = cloneCard(c);
      bare.artZoom = 0; // everything that is drawn over the art
      Promise.all([
        engine.render(bare, { options: opts.options, guidelines: opts.guidelines }),
        engine.assets.image(CORNER).catch(() => null),
      ])
        .then(([drawn, corner]) => {
          if (gesture.token !== token || !gesture.on) return;
          gesture.overlay = drawn.canvas;
          gesture.corner = corner;
          paintGesture();
        })
        .catch(() => {});
      return true;
    },
    /** Paints the moved art; false when the fast picture isn't ready (the caller then redraws normally). */
    move() {
      if (!gesture.on || !gesture.overlay) return false;
      if (!gesture.raf) gesture.raf = requestAnimationFrame(paintGesture);
      return true;
    },
    end() {
      if (!gesture.on) return;
      gesture.on = false;
      gesture.token++;
      if (gesture.raf) cancelAnimationFrame(gesture.raf);
      gesture.raf = 0;
      gesture.overlay = null;
      gesture.art = null;
      if (typeof window.artEdited === 'function') window.artEdited();
      document.dispatchEvent(new CustomEvent('spellforge:art-moved'));
    },
    get active() {
      return gesture.on;
    },
  };

  return {
    draw,
    paintPreview,
    artGesture,
    get shownCanvas() {
      return shown;
    },
    /** Warnings of the last finished preview render (missing pictures, fonts, ...). */
    get warnings() {
      return lastWarnings;
    },
  };
}

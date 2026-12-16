/** Canvas helpers for the text engine (browser only; tests pass their own stubs). */

/** Canvas sizes are whole pixels: fractions are dropped, as the canvas width/height setters do. */
export function whole(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 32767) : 0;
}

let factory = null;
/** Replaces how canvases are made (tests, or a host without a DOM). null restores the default. */
export function setCanvasFactory(fn) {
  factory = typeof fn === 'function' ? fn : null;
}

/**
 * A new canvas. A page canvas when a document exists (the same kind Card Conjurer draws
 * text on), otherwise an OffscreenCanvas.
 */
export function newCanvas(w, h) {
  if (factory) return factory(whole(w), whole(h));
  if (typeof document !== 'undefined' && document && typeof document.createElement === 'function') {
    const c = document.createElement('canvas');
    c.width = whole(w);
    c.height = whole(h);
    return c;
  }
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(whole(w), whole(h));
  throw new Error('text engine: no canvas available');
}

/** Resizes a canvas (which also resets its 2D context state). */
export function resize(canvas, w, h) {
  const W = whole(w);
  const H = whole(h);
  if (canvas.width === W && canvas.height === H && resetContext(canvas)) return;
  canvas.width = W;
  canvas.height = H;
}

/**
 * Clears a canvas and puts its 2D drawing state back to the defaults, as setting its size does,
 * but without the browser throwing the pixel memory away and allocating it again (much quicker
 * for card-sized canvases). False when the context can't do it (then set the size instead).
 */
export function resetContext(canvas) {
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof ctx.reset !== 'function') return false;
    ctx.reset();
    return true;
  } catch {
    return false;
  }
}

/** Card Conjurer's named-colour substitutions for tinted symbols (first occurrence of each). */
export function symbolTint(color) {
  return String(color)
    .replace('white', '#fcfeff')
    .replace('blue', '#0075be')
    .replace('black', '#272624')
    .replace('red', '#ef3827')
    .replace('green', '#007b43');
}

/** Safari draws SVG images with a shadow differently; Card Conjurer works around it there. */
export function isSafariBrowser() {
  if (typeof navigator === 'undefined' || !navigator || typeof navigator.userAgent !== 'string') return false;
  const ua = navigator.userAgent.toLowerCase();
  const at = ua.indexOf('safari');
  if (at < 0) return false;
  const before = ua.slice(0, at);
  return !before.includes('chrome') && !before.includes('android');
}

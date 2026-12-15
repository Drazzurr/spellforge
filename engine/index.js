/**
 * Spellforge card engine: public entry point. See docs/engine/ENGINE.md.
 * Card data in, canvas / PNG out. No Card Conjurer code; assets are resolved through resolveAsset().
 *
 * Every call returns its own warnings with its result ({ canvas, warnings }, { png, warnings },
 * { ...layout, warnings }), so two renders running at the same time never mix up their warnings.
 */
import { createAssets } from './assets.js';
import { renderCard, makeEnv } from './render.js';
import { layoutTextBox } from './text/index.js';
import { normalizeCard } from './card-model.js';
import { withPtBaseline } from './pt-baseline.js';
import { getCore } from './core-wasm.js';
import { getLayout, clearLayoutCaches, layoutOptions } from './layouts/index.js';
import { withText } from './layouts/common.js';

export const ENGINE_NAME = 'spellforge';
export const ENGINE_VERSION = '1.0.0-dev';

/**
 * @param {object} opts
 * @param {(path:string)=>string} opts.resolveAsset  maps a card path ('/img/..', '/fonts/..', data:, https:) to a loadable URL
 * @param {string} [opts.fontCss]  CSS with @font-face rules (Card Conjurer's css/style-N.css); fetched when omitted
 * @param {string} [opts.fontCssPath='/css/style-9.css']
 * @param {Array<{family:string,url:string}|FontFace>} [opts.extraFonts]
 * @param {'load'|'saved'} [opts.layoutMode]  how layout extras read the card (engine/layouts/index.js):
 *        'saved' (the editor: layouts take their data from the card) or 'load' (what the old engine
 *        shows when it opens a saved card; parity tooling). Default: the layouts module's default ('load').
 *        A render or layoutText call can override it with its own `layoutMode`.
 */
export { startCore, getCore, loadCore } from './core-wasm.js';

export function createEngine(opts = {}) {
  const assets = createAssets(opts);
  const layoutMode = opts.layoutMode === 'saved' || opts.layoutMode === 'load' ? opts.layoutMode : undefined;
  const modeOf = (o) => (o && (o.layoutMode === 'saved' || o.layoutMode === 'load') ? o.layoutMode : layoutMode);

  /** Draws a card. Never mutates `card`. Resolves to { canvas, warnings }. */
  async function render(card, renderOpts = {}) {
    await assets.ready();
    const warnings = [];
    const canvas = await renderCard(normalizeCard(card), {
      ...renderOpts,
      layoutMode: modeOf(renderOpts),
      assets,
      warn: (m) => warnings.push(String(m)),
    });
    return { canvas, warnings };
  }

  /** Draws a card and encodes it. Resolves to { png: Blob, warnings }. */
  async function renderPNG(card, renderOpts = {}) {
    const { canvas, warnings } = await render(card, renderOpts);
    const png = canvas.convertToBlob ? await canvas.convertToBlob({ type: 'image/png' }) : await new Promise((res) => canvas.toBlob(res, 'image/png'));
    return { png, warnings };
  }

  /**
   * Text layout for one box, for the editor's size feedback: { fits, fontSizeUsed, lines, shrink,
   * startSize, warnings }, or null when the card has no such box. `box` is a key of card.text (or
   * a box object of card.text). The box is taken where the card's layout puts it (planeswalker
   * abilities restacked, saga chapters, class levels, station abilities, dungeon rooms), as a
   * render draws it. renderOpts.options: the editor's text switches (hideReminderText, ...).
   */
  async function layoutText(card, box, renderOpts = {}) {
    await assets.ready();
    const warnings = [];
    const warn = (m) => warnings.push(String(m));
    const c0 = normalizeCard(card);
    const c = renderOpts.ptBaseline !== false && (modeOf(renderOpts) || layoutOptions.mode) !== 'saved' ? withPtBaseline(c0) : c0;
    let text = c.text || {};
    try {
      const l = getLayout(c, { mode: modeOf(renderOpts) });
      if (l && l.text && typeof l.text === 'object') text = l.text;
    } catch (e) {
      warn('layout: ' + (e && e.message ? e.message : e));
    }
    let target = null;
    if (typeof box === 'string') target = text[box] || null;
    else if (box && typeof box === 'object') {
      // a box object of the saved card: the same key where the layout moved it
      const key = Object.keys(c0.text || {}).find((k) => c0.text[k] === box);
      target = key != null && text[key] ? text[key] : box;
    }
    if (!target) return null;
    const textCard = text === c.text ? c : withText(c, text);
    const env = makeEnv(textCard, assets, { warn, options: renderOpts.options }); // same env as a render (W, H, x(), fieldValues, ...)
    const info = await layoutTextBox(textCard, target, env);
    return info ? { ...info, warnings } : null;
  }

  return {
    name: ENGINE_NAME,
    version: ENGINE_VERSION,
    assets,
    /** The layout mode this engine draws in when a call names none. */
    get layoutMode() {
      return layoutMode || layoutOptions.mode;
    },
    ready: () => assets.ready(),
    /** The Rust core (WebAssembly) once it has loaded (startCore), else its JS fallback. */
    get core() {
      return getCore();
    },
    render,
    renderPNG,
    layoutText,
    /** Drops cached images (all, or one path) and every cached layout layer. */
    invalidate(path) {
      const r = assets.invalidate(path);
      clearLayoutCaches();
      return r;
    },
    addFont: (family, url) => assets.addFont(family, url),
  };
}

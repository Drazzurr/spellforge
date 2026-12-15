/**
 * Spellforge card engine: public entry point. See docs/engine/ENGINE.md.
 * Card data in, canvas / PNG out. No Card Conjurer code; assets are resolved through resolveAsset().
 */
import { createAssets } from './assets.js';
import { renderCard, makeEnv } from './render.js';
import { layoutTextBox } from './text/index.js';
import { normalizeCard } from './card-model.js';

export const ENGINE_NAME = 'spellforge';
export const ENGINE_VERSION = '1.0.0-dev';

/**
 * @param {object} opts
 * @param {(path:string)=>string} opts.resolveAsset  maps a card path ('/img/..', '/fonts/..', data:, https:) to a loadable URL
 * @param {string} [opts.fontCss]  CSS with @font-face rules (Card Conjurer's css/style-N.css); fetched when omitted
 * @param {string} [opts.fontCssPath='/css/style-9.css']
 * @param {Array<{family:string,url:string}|FontFace>} [opts.extraFonts]
 */
export function createEngine(opts = {}) {
  const assets = createAssets(opts);
  const engine = {
    name: ENGINE_NAME,
    version: ENGINE_VERSION,
    assets,
    lastWarnings: [],
    ready: () => assets.ready(),
    /** Draws a card. Never mutates `card`. Resolves to the canvas drawn into. */
    async render(card, renderOpts = {}) {
      await assets.ready();
      const warnings = [];
      const canvas = await renderCard(normalizeCard(card), { ...renderOpts, assets, warn: (m) => warnings.push(String(m)) });
      engine.lastWarnings = warnings;
      return canvas;
    },
    async renderPNG(card, renderOpts = {}) {
      const canvas = await engine.render(card, renderOpts);
      if (canvas.convertToBlob) return canvas.convertToBlob({ type: 'image/png' });
      return new Promise((res) => canvas.toBlob(res, 'image/png'));
    },
    /** Text layout for one box, for the editor's size feedback. */
    async layoutText(card, boxKey) {
      await assets.ready();
      const c = normalizeCard(card);
      const box = (c.text || {})[boxKey];
      if (!box) return null;
      return layoutTextBox(c, box, makeEnv(c, assets)); // same env as a render (W, H, x(), fieldValues, ...)
    },
    invalidate: (path) => assets.invalidate(path),
    addFont: (family, url) => assets.addFont(family, url),
  };
  return engine;
}

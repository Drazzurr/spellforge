/**
 * Starts the editor: the engine, the card store, the preview, the legacy globals Spellforge's
 * modules call, and every tab. Runs as a module script at the end of creator.html, so it runs
 * before Spellforge's deferred scripts (ui.js, faces.js, myframes.js, ..., bridge.js): everything
 * those scripts look for at load (window.card, the tab sections, #frame-picker, the globals) is
 * set up here synchronously. The engine's fonts and the frame catalog load afterwards.
 *
 * Configuration (all optional): window.__SF_EDITOR__ = {
 *   resolveAsset(path) -> URL      default: window.__SF_BASE__ + path ('/img/x.png' -> '<base>img/x.png')
 *   fontCss, fontCssPath           the @font-face CSS (default: the engine's, '/css/style-9.css')
 *   ccRef                          Card Conjurer data revision (catalog cache key)
 *   catalog                        a ready catalog object (skips building one)
 *   settingsPrefix                 default 'sfn:' (must start with 'sfn:'; every key the editor writes does)
 * }
 * window.spellforgeHost.resolveAsset is used when the config gives none.
 */
import { createEngine, startCore, getCore } from '../engine/index.js';
import { loadOrBuildCatalog, indexedDBStore, buildCatalog } from '../engine/catalog/index.js';
import { clearTextCache } from '../engine/text/index.js';
import { store } from './state.js';
import { createScheduler, createPreviewRenderer, renderOptions } from './render-loop.js';
import { installCompat } from './compat.js';
import { mountTextTab } from './tab-text.js';
import { mountArtTab } from './tab-art.js';
import { mountImportTab } from './tab-import.js';
import * as frameTab from './tab-frame.js';
import * as setSymbolTab from './tab-setsymbol.js';
import * as watermarkTab from './tab-watermark.js';
import * as collectorTab from './tab-collector.js';
import * as layoutsTab from './tab-layouts.js';
import * as popups from './popups.js';

(() => {
  if (window.spellforgeEditor) return;
  const doc = document;
  const $ = (s) => doc.querySelector(s);
  const cfg = (window.__SF_EDITOR__ && typeof window.__SF_EDITOR__ === 'object' && window.__SF_EDITOR__) || {};
  const host = window.spellforgeHost || null;
  const base = window.__SF_BASE__ || '/';
  const resolveAsset =
    typeof cfg.resolveAsset === 'function'
      ? cfg.resolveAsset
      : host && typeof host.resolveAsset === 'function'
        ? (p) => host.resolveAsset(p)
        : (p) => (/^\//.test(p) ? base + p.slice(1) : p);
  const log = (...a) => console.info('[spellforge editor]', ...a);

  // ------------------------------------------------------------------ engine and canvases
  // Layouts in 'saved' mode: the editor draws planeswalker colours, saga chapter heights, station
  // badges, QR codes and dungeon plans from the card's own data, as the card was made. ('load'
  // mode, what Card Conjurer shows on reopening a card, stays the engine default for parity tools.)
  const engine = createEngine({
    layoutMode: 'saved',
    resolveAsset,
    ...(cfg.fontCss ? { fontCss: cfg.fontCss } : {}),
    ...(cfg.fontCssPath ? { fontCssPath: cfg.fontCssPath } : {}),
  });
  store.engine = engine;
  // The Rust core (WebAssembly): loaded once, in the background. Until it is in (or when it can't
  // load within the timeout) the same functions run in JS; getCore() always answers at once.
  startCore({ timeout: Number.isFinite(cfg.coreTimeout) ? cfg.coreTimeout : 3000, ...(cfg.coreWasm ? { wasm: cfg.coreWasm } : {}) }).then((c) =>
    log(c.wasm ? `Rust core ${c.version} (WebAssembly)` : `Rust core not loaded, using the JS core (${c.loadError ? c.loadError.message || c.loadError : 'disabled'})`),
  );
  const cardCanvas = doc.createElement('canvas');
  cardCanvas.width = 2010;
  cardCanvas.height = 2814;
  const previewCanvas = $('#previewCanvas');
  const view = { grayscaleArt: false }; // display options that are not part of the card or settings
  const copyright = new URLSearchParams(location.search).get('copyright');
  const options = () => renderOptions(store.settings, view, copyright);

  // ------------------------------------------------------------------ preview
  const renderer = createPreviewRenderer({
    store,
    engine,
    cardCanvas,
    previewCanvas,
    options,
    previewSized: () => !!window.spellforgeUI,
    onDrawn(info) {
      const before = previewCanvas ? `${previewCanvas.width}x${previewCanvas.height}` : '';
      store.emit('rendered', { warnings: (info && info.warnings) || [] });
      doc.dispatchEvent(new CustomEvent('spellforge:drawn'));
      // Spellforge's ui.js resizes the preview when the card's shape changes and copies the
      // plain card into it; paint the shown picture (guidelines included) at the new size.
      const after = previewCanvas ? `${previewCanvas.width}x${previewCanvas.height}` : '';
      if (after !== before) renderer.paintPreview();
    },
  });
  const loop = createScheduler({ run: (signal) => renderer.draw(signal) });
  store.requestRender = ({ restart } = {}) => loop.request({ restart });
  store.renderIdle = () => loop.idle();
  store.renderBusy = () => loop.busy;

  // ------------------------------------------------------------------ legacy globals, then tabs
  const tabs = {};
  const modules = { frame: frameTab, setSymbol: setSymbolTab, watermark: watermarkTab, collector: collectorTab, layouts: layoutsTab, popups };
  const compat = installCompat({ store, engine, cardCanvas, previewCanvas, renderer, tabs, modules, renderOptions: options });

  const mountB = (name, mod, container) => {
    try {
      if (mod && typeof mod.mount === 'function') mod.mount(container, store);
    } catch (e) {
      console.error(`[spellforge editor] the ${name} tab could not start`, e);
    }
  };
  mountB('popups', popups, null);
  mountB('Frame', frameTab, $('#creator-menu-frame'));
  mountB('Set Symbol', setSymbolTab, $('#creator-menu-setSymbol'));
  mountB('Watermark', watermarkTab, $('#creator-menu-watermark'));
  mountB('Collector', collectorTab, $('#creator-menu-bottomInfo'));
  mountB('layout', layoutsTab, $('#creator-menu-sections'));
  const notify = (m) => window.notify(m, 5);
  try {
    tabs.text = mountTextTab(store, { engine, notify, renderOptions: options, frameTabWatchesText: typeof frameTab.runAutoFrame === 'function' });
  } catch (e) {
    console.error('[spellforge editor] the Text tab could not start', e);
  }
  try {
    tabs.art = mountArtTab(store, { view, artGesture: renderer.artGesture });
  } catch (e) {
    console.error('[spellforge editor] the Art tab could not start', e);
  }
  try {
    tabs.import = mountImportTab(store);
  } catch (e) {
    console.error('[spellforge editor] the Import tab could not start', e);
  }

  // ------------------------------------------------------------------ section switching without ui.js
  window.toggleCreatorTabs = (event, id) => {
    for (const s of doc.querySelectorAll('#creator-menu-sections > [id^="creator-menu-"]')) s.classList.toggle('hidden', s.id !== `creator-menu-${id}`);
    for (const t of doc.querySelectorAll('#creator-menu-tabs > .selected')) t.classList.remove('selected');
    if (event && event.currentTarget && event.currentTarget.classList) event.currentTarget.classList.add('selected');
  };

  // ------------------------------------------------------------------ undo / redo
  // Inside Spellforge, bridge.js keeps the history (and its Ctrl+Z); on its own the store does.
  store.historyDelegate = () => (window.spellforge && typeof window.spellforge.undo === 'function' ? window.spellforge : null);
  doc.addEventListener('keydown', (e) => {
    if (window.spellforge || !(e.ctrlKey || e.metaKey)) return;
    const t = e.target;
    if (t && (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && /text|search|url|number/.test(t.type)))) return;
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) {
      e.preventDefault();
      store.undo();
    } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
      e.preventDefault();
      store.redo();
    }
  });

  // ------------------------------------------------------------------ zip maker (Download All Images, TTS decks, frame zips)
  if (!window.JSZip) {
    const s = doc.createElement('script');
    s.src = new URL('../vendor/jszip.min.js', import.meta.url).href;
    s.async = true;
    s.onerror = () => console.warn('[spellforge editor] the zip maker could not be loaded');
    doc.head.appendChild(s);
  }

  // ------------------------------------------------------------------ fonts and frame catalog
  const fetchText = async (p) => {
    const res = await fetch(resolveAsset('/' + String(p).replace(/^\/+/, '')));
    if (!res.ok) throw new Error(`${p}: HTTP ${res.status}`);
    return res.text();
  };
  const catalogPromise = cfg.catalog
    ? Promise.resolve(cfg.catalog)
    : loadOrBuildCatalog({
        store: typeof indexedDB !== 'undefined' ? indexedDBStore() : null,
        ccRef: cfg.ccRef || null,
        build: () => buildCatalog({ fetchText, ccRef: cfg.ccRef || null }),
      }).then((r) => {
        log(`frame catalog ${r.fromCache ? 'from cache' : 'built'}`);
        return r.catalog;
      });
  store.setCatalog(catalogPromise);
  catalogPromise.catch((e) => {
    console.error('[spellforge editor] the frame catalog could not be loaded', e);
    window.notify('Frames could not be loaded. Check your connection and reopen the editor.', 8);
  });

  const ready = (async () => {
    try {
      await engine.ready();
    } catch (e) {
      console.error('[spellforge editor] fonts', e);
    }
    loop.request({ immediate: true });
    await loop.idle();
  })();

  /** Forget cached drawings and draw everything again (after fonts or frame pictures change). */
  function redrawAll() {
    if (typeof engine.invalidate === 'function') engine.invalidate();
    clearTextCache();
    loop.request({ restart: true, immediate: true });
    return store.idle();
  }

  // Fonts from Spellforge's Fonts panel (fonts.js) can finish loading after a card using them was
  // laid out in a stand-in font: lay the text out again when one the card uses arrives.
  if (doc.fonts && typeof doc.fonts.addEventListener === 'function') {
    let fontTimer = 0;
    const bare = (f) => String(f || '').replace(/^["']|["']$/g, '');
    doc.fonts.addEventListener('loadingdone', (e) => {
      const used = new Set(Object.values((store.card && store.card.sfFonts) || {}).map((p) => bare(p && p.f)).filter(Boolean));
      if (!used.size) return;
      const faces = e && e.fontfaces ? [...e.fontfaces] : [];
      if (faces.length && !faces.some((f) => used.has(bare(f.family)))) return;
      clearTimeout(fontTimer);
      fontTimer = setTimeout(() => {
        clearTextCache();
        loop.request({ restart: true });
      }, 30);
    });
  }

  window.spellforgeEditor = {
    store,
    engine,
    loop,
    view,
    ready,
    artGesture: renderer.artGesture,
    idle: (o) => store.idle(o),
    redrawAll,
    ...compat,
  };
  Object.defineProperty(window.spellforgeEditor, 'core', { enumerable: true, get: getCore });
  doc.dispatchEvent(new CustomEvent('spellforge:editor-ready'));
  loop.request({ immediate: true });
})();

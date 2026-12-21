/**
 * Spellforge frame catalog: the stand-in environment the downloaded Card Conjurer data files run in.
 *
 * Card Conjurer's frame data (js/frames/group*.js, pack*.js, version*.js, manaSymbols*.js) is
 * written as small scripts that call page globals. To read the data without running any of it
 * against a real page, each file is evaluated in an isolated global (a Worker, or a Node `vm`
 * context in tests) where those globals are replaced by recorders. Only the recorded data leaves
 * the sandbox, as JSON.
 *
 * `installSandbox` is serialised with Function.prototype.toString and evaluated inside the
 * sandbox, so it must stay self-contained: no imports, no references to anything outside its body.
 */

/* eslint-disable no-new-func */
export function installSandbox(G, config) {
  'use strict';
  const cfg = config || {};
  const realObjectProto = Object.prototype;
  const realArrayProto = Array.prototype;

  // ------------------------------------------------------------------ helpers
  // A value that accepts any use (property, call, `new`, arithmetic) and does nothing.
  const hole = new Proxy(function sfHole() {}, {
    get(t, k) {
      if (k === Symbol.toPrimitive) return () => '';
      if (k === 'then') return undefined; // never look like a promise
      if (k === 'length') return 0;
      if (k === Symbol.iterator) return function* none() {};
      if (k === 'toString' || k === 'valueOf') return () => '';
      return hole;
    },
    set() {
      return true;
    },
    apply() {
      return hole;
    },
    construct() {
      return hole;
    },
  });
  const isPlain = (v) => {
    if (v === null || typeof v !== 'object') return false;
    const p = Object.getPrototypeOf(v);
    return p === null || p === realObjectProto || p === realArrayProto;
  };
  /** JSON-safe deep copy of plain data; functions, holes and class instances are dropped. */
  function clone(v, depth) {
    const d = depth || 0;
    if (d > 40) return undefined;
    if (v === null) return null;
    const t = typeof v;
    if (t === 'number') return Number.isFinite(v) ? v : null;
    if (t === 'string' || t === 'boolean') return v;
    if (t !== 'object') return undefined;
    if (Array.isArray(v)) {
      const out = [];
      for (let i = 0; i < v.length; i++) {
        const c = clone(v[i], d + 1);
        out.push(c === undefined ? null : c);
      }
      return out;
    }
    if (!isPlain(v) || elements.has(v)) return undefined;
    const out = {};
    for (const k of Object.keys(v)) {
      const c = clone(v[k], d + 1);
      if (c !== undefined) out[k] = c;
    }
    return out;
  }
  const noop = function () {};
  const resolved = () => Promise.resolve();

  // ------------------------------------------------------------------ per-file state
  let S = null; // recording state of the file being evaluated

  const elements = new WeakSet();
  function makeElement(id) {
    const store = {
      id: id || '',
      value: '',
      checked: false,
      disabled: false,
      innerHTML: '',
      textContent: '',
      style: {},
      children: [],
      options: [],
      dataset: {},
      onclick: null,
      onchange: null,
      oninput: null,
      onload: null,
      classList: { add: noop, remove: noop, toggle: noop, contains: () => false, replace: noop },
    };
    const el = new Proxy(store, {
      get(t, k) {
        if (k in t) return t[k];
        if (typeof k === 'symbol') return undefined;
        return hole;
      },
      set(t, k, v) {
        t[k] = v;
        if (k === 'id' && typeof v === 'string' && v.indexOf('creator-menu-') === 0 && S) {
          const tab = v.slice('creator-menu-'.length);
          if (tab && tab !== 'tabs' && tab !== 'sections' && S.rec.tabs.indexOf(tab) < 0) S.rec.tabs.push(tab);
        }
        return true;
      },
    });
    elements.add(el);
    return el;
  }
  function elementFor(selector) {
    let key = String(selector || '');
    if (key[0] === '#' && /^#[\w-]+$/.test(key)) key = key.slice(1);
    if (!S.elements[key]) S.elements[key] = makeElement(key);
    return S.elements[key];
  }

  const STANDARD_W = 2010;
  const STANDARD_H = 2814;
  function freshCard(extra) {
    return Object.assign(
      {
        width: STANDARD_W,
        height: STANDARD_H,
        marginX: 0,
        marginY: 0,
        frames: [],
        artSource: '/img/blank.png',
        artX: 0,
        artY: 0,
        artZoom: 1,
        artRotate: 0,
        setSymbolSource: '/img/blank.png',
        setSymbolX: 0,
        setSymbolY: 0,
        setSymbolZoom: 1,
        watermarkSource: '/img/blank.png',
        watermarkX: 0,
        watermarkY: 0,
        watermarkZoom: 1,
        watermarkLeft: 'none',
        watermarkRight: 'none',
        watermarkOpacity: 0.4,
        version: '',
        manaSymbols: [],
        artBounds: { x: 0, y: 0, width: 1, height: 1 },
        setSymbolBounds: { x: 0, y: 0, width: 1, height: 1 },
        watermarkBounds: { x: 0, y: 0, width: 1, height: 1 },
        bottomInfo: {},
        text: {},
      },
      extra || {},
    );
  }

  /** The card the scripts see. Top-level assignments are recorded as `set` operations. */
  function wrapCard(target) {
    return new Proxy(target, {
      set(t, k, v) {
        t[k] = v;
        if (S && !S.internal && typeof k === 'string') {
          if (S.mode === 'handler') S.rec.ops.push({ op: 'set', key: k, value: clone(v) });
          if (!(k in S.rec.cardSets)) S.rec.cardSets[k] = clone(v);
        }
        return true;
      },
    });
  }
  /** A text box; writes to its `text` after the box was created are recorded. */
  function wrapBox(key, box) {
    return new Proxy(box, {
      set(t, k, v) {
        t[k] = v;
        if (S && !S.internal && S.mode === 'handler' && k === 'text') {
          const value = typeof v === 'string' ? v : String(v);
          S.rec.textWrites.push({ key, value });
          S.rec.ops.push({ op: 'setText', key, value });
        }
        return true;
      },
    });
  }

  function internal(fn) {
    const was = S.internal;
    S.internal = true;
    try {
      return fn();
    } finally {
      S.internal = was;
    }
  }

  // ------------------------------------------------------------------ the stand-ins
  function installGlobals() {
    const scaleX = (v) => Math.round((v + G.card.marginX) * G.card.width);
    const scaleY = (v) => Math.round((v + G.card.marginY) * G.card.height);
    const scaleWidth = (v) => Math.round(v * G.card.width);
    const scaleHeight = (v) => Math.round(v * G.card.height);
    const doc = {
      querySelector: (s) => elementFor(s),
      querySelectorAll: () => [],
      getElementById: (id) => elementFor(id),
      getElementsByClassName: () => [],
      getElementsByTagName: () => [],
      createElement: () => makeElement(''),
      createElementNS: () => makeElement(''),
      addEventListener: noop,
      removeEventListener: noop,
      body: makeElement('body'),
      head: makeElement('head'),
      documentElement: makeElement('html'),
      fonts: { load: resolved, ready: Promise.resolve(), add: noop, check: () => true, addEventListener: noop },
    };
    const store = cfg.localStorage || {};
    const defs = {
      window: G,
      document: doc,
      console: { log: noop, warn: noop, error: noop, info: noop, debug: noop },
      localStorage: { getItem: (k) => (k in store ? String(store[k]) : null), setItem: noop, removeItem: noop },
      navigator: { userAgent: 'spellforge-catalog', clipboard: hole },
      params: { get: () => null, has: () => false },
      setTimeout: () => 0,
      clearTimeout: noop,
      setInterval: () => 0,
      clearInterval: noop,
      requestAnimationFrame: () => 0,
      Image: function SandboxImage() {
        this.src = '';
        this.width = 1;
        this.height = 1;
        this.complete = true;
      },
      fixUri: (s) => s,
      setImageUrl: noop,
      notify: noop,
      // canvases and drawing
      sizeCanvas: noop,
      sizeCanvasAll: noop,
      previewContext: hole,
      previewCanvas: { width: STANDARD_W, height: STANDARD_H },
      drawFrames: noop,
      drawCard: noop,
      drawText: resolved,
      drawTextBuffer: noop,
      drawNewGuidelines: noop,
      stretchSVG: noop,
      // editors the scripts poke after changing things
      textEdited: noop,
      artEdited: noop,
      setSymbolEdited: noop,
      watermarkEdited: noop,
      bottomInfoEdited: resolved,
      planeswalkerEdited: noop,
      sagaEdited: noop,
      classEdited: noop,
      dungeonEdited: noop,
      stationEdited: noop,
      initializeStationFrame: noop,
      toggleCreatorTabs: noop,
      textOptionClicked: noop,
      // measurements
      getStandardWidth: () => STANDARD_W,
      getStandardHeight: () => STANDARD_H,
      scaleX,
      scaleY,
      scaleWidth,
      scaleHeight,
      // state the scripts read or replace
      replacementMasks: {},
      loadedVersions: [],
      availableFrames: [],
      canvasList: [],
      mana: new Map(),
      // recorders
      loadFramePacks(list) {
        S.rec.groupPacks = clone(list) || [];
      },
      loadFramePack(list) {
        S.rec.loadFramePackCalls++;
        if (list !== undefined && list !== G.availableFrames) S.rec.framePackList = clone(list);
      },
      loadScript(path) {
        const p = String(path);
        S.rec.scripts.push(p);
        if (S.mode === 'handler') S.rec.ops.push({ op: 'script', path: p });
        return Promise.resolve();
      },
      loadManaSymbols(a, b, c) {
        S.rec.manaCalls.push(clone([a, b, c]));
      },
      async resetCardIrregularities(opts) {
        const o = opts || {};
        const canvas = Array.isArray(o.canvas) ? o.canvas.slice(0, 4).map(Number) : null;
        const resetOthers = o.resetOthers !== false;
        if (S.mode === 'handler') S.rec.ops.push({ op: 'reset', canvas, resetOthers });
        internal(() => {
          const c = G.card;
          const size = canvas || [STANDARD_W, STANDARD_H, 0, 0];
          c.margins = false;
          c.bottomInfoTranslate = { x: 0, y: 0 };
          c.bottomInfoRotate = 0;
          c.bottomInfoZoom = 1;
          c.bottomInfoColor = 'white';
          c.landscape = false;
          c.width = size[0];
          c.height = size[1];
          c.marginX = size[2];
          c.marginY = size[3];
          if (resetOthers) {
            c.onload = null;
            c.hideBottomInfoBorder = false;
            c.showsFlavorBar = true;
          }
        });
        G.replacementMasks = {};
      },
      async setBottomInfoStyle() {
        if (S.mode === 'handler') S.rec.ops.push({ op: 'bottomInfoStyle' });
      },
      autoFitArt() {
        if (S.mode === 'handler') S.rec.ops.push({ op: 'fitArt' });
      },
      centerArtX: noop,
      centerArtY: noop,
      resetSetSymbol() {
        if (S.mode === 'handler') S.rec.ops.push({ op: 'fitSetSymbol' });
      },
      resetWatermark() {
        if (S.mode === 'handler') S.rec.ops.push({ op: 'fitWatermark' });
      },
      loadTextOptions(boxes, replace) {
        const rep = replace === undefined ? true : !!replace;
        if (S.mode === 'handler') S.rec.ops.push({ op: 'text', boxes: clone(boxes) || {}, replace: rep });
        internal(() => {
          const c = G.card;
          const old = c.text || {};
          for (const k of Object.keys(old)) S.savedText[k] = old[k] && old[k].text;
          // Replacing: new boxes take the old box's text (or the text last seen under that key).
          // Merging adds into the same object, so every box keeps the text it has.
          const next = rep ? {} : old;
          for (const k of Object.keys(boxes || {})) next[k] = boxes[k];
          for (const k of Object.keys(next)) {
            const box = next[k];
            if (!box || typeof box !== 'object') continue;
            if (rep) {
              if (old[k]) box.text = old[k].text;
              else if (S.savedText[k]) box.text = S.savedText[k];
            }
            next[k] = wrapBox(k, box);
          }
          c.text = next;
        });
      },
      async loadBottomInfo(boxes) {
        if (S.mode === 'handler') S.rec.ops.push({ op: 'bottomInfo', boxes: clone(boxes) || {} });
        internal(() => {
          G.card.bottomInfo = boxes;
        });
      },
      async addTextbox(type) {
        if (S.mode === 'handler') S.rec.ops.push({ op: 'addTextbox', type: String(type) });
      },
      autoFitArtIfNeeded: noop,
    };
    for (const k of Object.keys(defs)) {
      try {
        Object.defineProperty(G, k, { value: defs[k], configurable: true, writable: true, enumerable: true });
      } catch (e) {
        try {
          G[k] = defs[k];
        } catch (e2) {
          /* read-only global in this environment */
        }
      }
    }
    // No way out of the sandbox.
    for (const k of cfg.blockGlobals || []) {
      try {
        Object.defineProperty(G, k, { value: undefined, configurable: true, writable: true });
      } catch (e) {
        /* ignore */
      }
    }
  }

  // ------------------------------------------------------------------ driver API (called by the host)
  // Globals of the bare environment; whatever a data file adds is removed before the next file,
  // so one file never sees another's variables.
  let baseline = null;
  function clearFileGlobals() {
    if (!baseline) return;
    for (const k of Object.getOwnPropertyNames(G)) {
      if (baseline.has(k)) continue;
      try {
        delete G[k];
      } catch (e) {
        /* not deletable */
      }
    }
  }
  const api = {
    /** Starts a file. kind: 'group' | 'pack' | 'version' | 'symbols'. */
    begin(kind, info) {
      const i = info || {};
      clearFileGlobals();
      S = {
        kind,
        mode: 'load',
        internal: false,
        elements: {},
        savedText: {},
        rec: {
          ops: [],
          textWrites: [],
          cardSets: {},
          scripts: [],
          manaCalls: [],
          tabs: [],
          groupPacks: null,
          loadFramePackCalls: 0,
          framePackList: null,
          globals: {},
          error: null,
        },
        globalsBefore: null,
        handler: null,
        promise: null,
        status: 'idle',
        failure: null,
      };
      installGlobals();
      G.card = wrapCard(freshCard(i.card));
      if (i.watchGlobals) S.globalsBefore = new Set(Object.getOwnPropertyNames(G));
      return true;
    },
    /** After a pack file ran: what it declared. */
    packInfo() {
      const btn = S.elements.loadFrameVersion;
      const handler = btn ? btn.onclick : undefined;
      let kind = 'none';
      if (typeof handler === 'function') {
        kind = 'function';
        if (typeof G.loadMarginVersion === 'function' && handler === G.loadMarginVersion) kind = 'margin';
      }
      S.handler = typeof handler === 'function' ? handler : null;
      const out = {
        frames: clone(G.availableFrames) || [],
        framePackList: S.rec.framePackList,
        loadFramePackCalls: S.rec.loadFramePackCalls,
        versionDisabled: btn ? !!btn.disabled : null,
        handler: kind,
        replacementMasks: clone(G.replacementMasks) || {},
        scripts: S.rec.scripts.slice(),
        manaCalls: S.rec.manaCalls.slice(),
      };
      return JSON.stringify(out);
    },
    /**
     * Runs the pack's "Load Frame Version" handler against a stand-in card.
     * prefill: { key: text } text boxes the stand-in card starts with (later runs use them to
     * tell "fill this box when empty" apart from "always set this box").
     * Reading a box of the starting card is recorded as a `requireText` operation: Card Conjurer
     * stops the handler there when the card has no such box.
     */
    invokeHandler(prefill) {
      if (!S.handler) return false;
      S.mode = 'handler';
      S.rec.ops = [];
      S.rec.textWrites = [];
      S.rec.cardSets = {};
      S.rec.scripts = [];
      S.rec.missingText = [];
      S.savedText = {};
      S.status = 'running';
      S.failure = null;
      internal(() => {
        const text = {};
        const fill = prefill || {};
        for (const k of Object.keys(fill)) text[k] = wrapBox(k, { name: k, text: fill[k] });
        const seen = new Set();
        const container = new Proxy(text, {
          get(t, k) {
            if (typeof k === 'string' && S.mode === 'handler' && !S.internal && G.card && G.card.text === container) {
              if (!(k in t) && S.rec.missingText.indexOf(k) < 0) S.rec.missingText.push(k);
              if (k in t && !seen.has(k)) {
                seen.add(k);
                S.rec.ops.push({ op: 'requireText', key: k });
              }
            }
            return t[k];
          },
        });
        G.card = wrapCard(freshCard({ text: container }));
        G.replacementMasks = {};
      });
      try {
        const p = S.handler.call(elementFor('loadFrameVersion'));
        if (p && typeof p.then === 'function') {
          p.then(
            () => {
              S.status = 'done';
            },
            (e) => {
              S.status = 'failed';
              S.failure = e;
            },
          );
        } else S.status = 'done';
      } catch (e) {
        S.status = 'failed';
        S.failure = e;
      }
      return true;
    },
    /** { status, missing?: name of an undefined global, message? } */
    status() {
      const out = { status: S.status, missingText: (S.rec.missingText || []).slice() };
      if (S.failure) {
        const msg = String((S.failure && S.failure.message) || S.failure);
        out.message = msg;
        const m = /^([A-Za-z_$][\w$]*) is not defined/.exec(msg);
        if (m && S.failure && S.failure.name === 'ReferenceError') out.missing = m[1];
      }
      return JSON.stringify(out);
    },
    handlerResult() {
      return JSON.stringify({
        ops: S.rec.ops,
        textWrites: S.rec.textWrites,
        cardSets: S.rec.cardSets,
        replacementMasks: clone(G.replacementMasks) || {},
        scripts: S.rec.scripts.slice(),
      });
    },
    /** After a group, version or mana-symbol file ran. */
    fileInfo() {
      const globals = {};
      if (S.globalsBefore) {
        for (const k of Object.getOwnPropertyNames(G)) {
          if (S.globalsBefore.has(k) || k === '__sf') continue;
          let v;
          try {
            v = G[k];
          } catch (e) {
            continue;
          }
          if (typeof v === 'function') continue;
          const c = clone(v);
          if (c !== undefined && (typeof v !== 'object' || isPlain(v))) globals[k] = c;
        }
      }
      // Card fields the file set, with their values once it finished (later nested edits included).
      const cardSets = {};
      for (const k of Object.keys(S.rec.cardSets)) {
        const c = clone(G.card[k]);
        cardSets[k] = c === undefined ? null : c;
      }
      return JSON.stringify({
        groupPacks: S.rec.groupPacks,
        cardSets,
        scripts: S.rec.scripts.slice(),
        manaCalls: S.rec.manaCalls.slice(),
        tabs: S.rec.tabs.slice(),
        globals,
        functions: S.globalsBefore ? Object.getOwnPropertyNames(G).filter((k) => !S.globalsBefore.has(k) && typeof G[k] === 'function') : [],
      });
    },
    /** Defines a missing global as a do-nothing value (scripts that call helpers we don't stand in for). */
    define(name) {
      if (!(name in G)) G[name] = hole;
      return true;
    },
  };
  G.__sf = api;
  baseline = new Set(Object.getOwnPropertyNames(G));
  baseline.add('card');
  for (const k of cfg.keepGlobals || []) baseline.add(k);
  return true;
}

/** Source text that installs the sandbox when evaluated as a script inside the isolated global. */
export function sandboxBootstrapSource(config) {
  return `(${installSandbox.toString()})(globalThis, ${JSON.stringify(config || {})});`;
}

/** Globals removed inside a browser Worker so data files cannot reach the network or spawn work. */
export const BLOCKED_GLOBALS = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'importScripts',
  'Worker',
  'SharedWorker',
  'BroadcastChannel',
  'indexedDB',
  'caches',
  'Request',
  'Response',
];

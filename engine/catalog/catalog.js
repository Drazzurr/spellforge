/**
 * Spellforge frame catalog: reading, checking and caching a built catalog, and turning a picked
 * catalog frame into card frame layers.
 */
import { CATALOG_FORMAT, CATALOG_VERSION, BUILDER_VERSION } from './build.js';

/** Problems that make a catalog unusable (empty list = fine). */
export function validateCatalog(cat) {
  const problems = [];
  if (!cat || typeof cat !== 'object') return ['not an object'];
  if (cat.format !== CATALOG_FORMAT) problems.push(`format is ${JSON.stringify(cat.format)}, expected ${CATALOG_FORMAT}`);
  if (cat.version !== CATALOG_VERSION) problems.push(`version is ${JSON.stringify(cat.version)}, expected ${CATALOG_VERSION}`);
  if (!Array.isArray(cat.groups)) problems.push('groups missing');
  if (!cat.packs || typeof cat.packs !== 'object') problems.push('packs missing');
  else {
    for (const [id, p] of Object.entries(cat.packs)) {
      if (!p || !Array.isArray(p.frames)) problems.push(`pack ${id}: frames missing`);
      else if (!p.version || typeof p.version.kind !== 'string') problems.push(`pack ${id}: version missing`);
    }
  }
  return problems;
}

/** Key a built catalog is stored under: changes when the data files or the builder change. */
export function catalogCacheKey({ ccRef = null, builder = BUILDER_VERSION } = {}) {
  return `${CATALOG_FORMAT}/v${CATALOG_VERSION}/b${builder}/${ccRef || 'unversioned'}`;
}

/** A store that keeps catalogs in memory (tests, or no IndexedDB). */
export function memoryStore() {
  const m = new Map();
  return {
    async get(key) {
      return m.has(key) ? m.get(key) : null;
    },
    async set(key, value) {
      m.set(key, value);
    },
    async delete(key) {
      m.delete(key);
    },
  };
}

/** A store backed by IndexedDB (browser). Values are stored as structured clones. */
export function indexedDBStore({ dbName = 'spellforge-catalog', storeName = 'catalogs' } = {}) {
  let dbp = null;
  const open = () => {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const req = indexedDB.open(dbName, 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(storeName)) req.result.createObjectStore(storeName);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbp;
  };
  const tx = async (mode, fn) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(storeName, mode);
      const req = fn(t.objectStore(storeName));
      t.oncomplete = () => resolve(req && req.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  };
  return {
    async get(key) {
      const v = await tx('readonly', (s) => s.get(key));
      return v === undefined ? null : v;
    },
    async set(key, value) {
      await tx('readwrite', (s) => s.put(value, key));
    },
    async delete(key) {
      await tx('readwrite', (s) => s.delete(key));
    },
  };
}

/**
 * Returns the stored catalog for `ccRef`, or builds and stores one.
 * `build` is a function returning a catalog (usually `() => buildCatalog({...})`).
 * Old catalogs of other keys are left alone (call store.delete to drop them).
 */
export async function loadOrBuildCatalog({ store, ccRef = null, build, force = false }) {
  const key = catalogCacheKey({ ccRef });
  if (store && !force) {
    try {
      const cached = await store.get(key);
      if (cached && validateCatalog(cached).length === 0) return { catalog: cached, fromCache: true, key };
    } catch (e) {
      /* fall through to a fresh build */
    }
  }
  const catalog = await build();
  const problems = validateCatalog(catalog);
  if (problems.length) throw new Error(`catalog build failed: ${problems.join('; ')}`);
  if (store) {
    try {
      await store.set(key, catalog);
    } catch (e) {
      /* not cached; still usable */
    }
  }
  return { catalog, fromCache: false, key };
}

/** Pack by id, or null. */
export function getPack(cat, id) {
  return (cat && cat.packs && cat.packs[id]) || null;
}

/** Groups in menu order without headings, each with its packs (pack ids that exist). */
export function listGroups(cat) {
  return (cat.groups || []).filter((g) => !g.heading);
}

/** Packs whose Load Frame Version sets this card.version, in catalog order. */
export function packsForVersion(cat, version) {
  return Object.values(cat.packs || {}).filter((p) => p.version && p.version.summary && p.version.summary.version === version);
}

/**
 * Mana symbols a card can use: the creator's own table, then the card's extra symbol sets
 * (`card.manaSymbols`, script paths) in order; later entries replace earlier ones by name.
 * Returns a Map name -> entry.
 */
export function manaSymbolsFor(cat, card) {
  const out = new Map();
  for (const s of cat.coreManaSymbols || []) out.set(s.name, s);
  for (const p of (card && card.manaSymbols) || []) {
    const key = `/${String(p).replace(/^\/+/, '')}`;
    for (const s of (cat.manaSymbolSets || {})[key] || []) if (!out.has(s.name)) out.set(s.name, s);
  }
  return out;
}

/**
 * Card fields a version script fills in for `card.version` when the card does not have them
 * yet, e.g. `card.planeswalker`, `card.saga`. Returns {} when nothing applies.
 */
export function versionScriptDefaults(cat, scriptPath, version) {
  const key = `/${String(scriptPath || '').replace(/^\/+/, '')}`;
  const vs = (cat.versionScripts || {})[key];
  if (!vs) return {};
  return JSON.parse(JSON.stringify(vs.defaults[version] || vs.defaults[''] || Object.values(vs.defaults)[0] || {}));
}

/**
 * The card layers Card Conjurer adds when a frame of a pack is picked (its "Add Frame" button).
 *
 * @param {object[]} packFrames  the pack's frames (catalog order)
 * @param {number} index         the picked frame
 * @param {object} [o]
 * @param {number} [o.maskIndex=0]       position in the mask picker: 0 = no mask (or the first mask
 *                                       when the frame has `noDefaultMask`), n = the frame's n-th mask
 * @param {object[]} [o.extraMasks]     additional masks picked (e.g. { name:'Right Half', src })
 * @param {object} [o.replacementMasks] the pack's replacement masks by mask name
 * @returns {object[]} layers, top first, to put in front of `card.frames`
 */
export function layersForFrame(packFrames, index, o = {}) {
  const { maskIndex = 0, extraMasks = [], replacementMasks = {} } = o;
  const src = packFrames[index];
  if (!src) return [];
  const layer = JSON.parse(JSON.stringify(src));
  delete layer.thumb;
  const shift = layer.noDefaultMask ? 1 : 0;
  if (Array.isArray(layer.masks) && maskIndex + shift > 0) layer.masks = layer.masks.slice(maskIndex - 1 + shift, maskIndex + shift);
  else layer.masks = [];
  for (const m0 of extraMasks) {
    const m = { ...m0 };
    if (Object.prototype.hasOwnProperty.call(replacementMasks, m.name)) {
      const r = replacementMasks[m.name];
      if (typeof r === 'string') m.src = r;
      else if (r && typeof r === 'object') Object.assign(m, r);
    }
    layer.masks.push(m);
  }
  if (layer.masks.some((m) => m.preserveAlpha)) layer.preserveAlpha = true;
  const below = [];
  if ('complementary' in layer && layer.masks.length === 0) {
    let list = layer.complementary;
    if (typeof list === 'number') list = [list];
    else if (typeof list === 'string') {
      // The last frame with that name wins, as in Card Conjurer.
      let found = list;
      packFrames.forEach((f, i) => {
        if (f.name === list) found = [i];
      });
      list = found;
    }
    layer.complementary = list;
    if (Array.isArray(list)) {
      // Each complementary frame is added with the same mask choice and no extra masks; each new
      // layer goes on top, so the last one added ends up first.
      for (const i of list) below.unshift(...layersForFrame(packFrames, i, { maskIndex, replacementMasks }));
    }
  }
  return [layer, ...below];
}

/**
 * A layer added from a pack takes the stretch that frames of the same folder on the card already
 * have: in Card Conjurer the frames of a pack share one stretch list, so a frame added after an
 * adjustment comes in adjusted. Changes `layers` in place.
 */
export function inheritStretch(card, layers) {
  const dirOf = (src) => (typeof src === 'string' ? src.slice(0, src.lastIndexOf('/') + 1) : null);
  for (const l of layers || []) {
    if (!l || !Array.isArray(l.stretch) || !l.stretch.length) continue;
    const dir = dirOf(l.src);
    const peer = (card.frames || []).find((f) => f && f !== l && Array.isArray(f.stretch) && f.stretch.length === l.stretch.length && dirOf(f.src) === dir);
    if (peer) l.stretch = l.stretch.map((e, i) => ({ ...e, change: Array.isArray(peer.stretch[i]?.change) ? peer.stretch[i].change.slice() : e.change }));
  }
  return layers;
}

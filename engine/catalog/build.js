/**
 * Spellforge frame catalog builder.
 *
 * buildCatalog({ fetchText, listFiles?, onProgress?, evaluator?, ccRef?, signal? }) reads the
 * downloaded Card Conjurer data files and returns Spellforge's own catalog as plain JSON data
 * (format 'spellforge-frame-catalog', version 1). The files are only evaluated inside an
 * isolated sandbox (a Worker in the browser, see worker-host.js; a vm context in Node, see node.js).
 */

export const CATALOG_FORMAT = 'spellforge-frame-catalog';
export const CATALOG_VERSION = 1;
export const BUILDER_VERSION = 1;

const FRAMES_DIR = 'js/frames';
const CREATOR_PAGE = 'creator/index.html';

/** Group list of the creator page, used when the page itself cannot be read. */
const FALLBACK_GROUPS = [
  { heading: true, name: 'Standard Frames' },
  { id: 'Standard-3', name: 'Regular' },
  { id: 'Token-2', name: 'Tokens' },
  { id: 'Saga-1', name: 'Sagas' },
  { id: 'Planeswalker', name: 'Planeswalkers' },
  { id: 'Modal-1', name: "Modal DFC's" },
  { id: 'DFC', name: 'Transform' },
  { heading: true, name: 'Special Frames' },
  { id: 'Showcase-5', name: 'Showcase Frames' },
  { id: 'UniversesBeyond', name: 'Universes Beyond' },
  { id: 'Promo-2', name: 'Promos (Tall Art)' },
  { id: 'Textless-4', name: 'Textless/Fullart' },
  { heading: true, name: 'Other Frames' },
  { id: 'Custom', name: 'Custom' },
  { id: 'Misc-2', name: 'Old/Misc' },
  { id: 'Accurate', name: 'Accurate Frames' },
  { id: 'Margin', name: '1/8th Inch Margin' },
  { heading: true, name: 'Other Games' },
  { id: 'FleshAndBlood', name: 'Flesh and Blood' },
];

function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Frame groups of the creator page's group select, headings included, in page order. */
export function parseGroupSelect(html) {
  const sel = /<select[^>]*id=['"]selectFrameGroup['"][^>]*>([\s\S]*?)<\/select>/i.exec(html || '');
  if (!sel) return null;
  const out = [];
  const re = /<option([^>]*)>([\s\S]*?)<\/option>/gi;
  let m;
  while ((m = re.exec(sel[1]))) {
    const attrs = m[1];
    const name = decodeEntities(m[2].replace(/<[^>]*>/g, '').trim());
    const value = /value\s*=\s*(['"])(.*?)\1/i.exec(attrs);
    if (/\bdisabled\b/i.test(attrs) || !value) out.push({ heading: true, name });
    else out.push({ id: decodeEntities(value[2]), name });
  }
  return out.length ? out : null;
}

/** The creator script the page loads (js/creator-NN.js). */
export function findCreatorScript(html) {
  const m = /(js\/creator-\d+\.js)/.exec(html || '');
  return m ? m[1] : null;
}

/** Index of the parenthesis closing the one at `open`, skipping strings and comments. */
function closingParen(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      for (i++; i < src.length && src[i] !== ch; i++) if (src[i] === '\\') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i = src.indexOf('*/', i + 2);
      if (i < 0) return -1;
      i++;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return i;
  }
  return -1;
}

/**
 * The creator script's own mana-symbol table: its top-level `loadManaSymbols(...)` statements,
 * returned as a script of those statements only (they hold nothing but literals).
 */
export function extractCoreSymbolCalls(creatorSrc) {
  const parts = [];
  const re = /^loadManaSymbols\(/gm;
  let m;
  while ((m = re.exec(creatorSrc || ''))) {
    const open = m.index + 'loadManaSymbols'.length;
    const close = closingParen(creatorSrc, open);
    if (close < 0) break;
    parts.push(`${creatorSrc.slice(m.index, close + 1)};`);
    re.lastIndex = close;
  }
  return parts.join('\n');
}

/**
 * Turns recorded loadManaSymbols calls into symbol entries, in load order:
 * { name, path, image, matchColor, width, height, back?, backs? }.
 */
export function manaSymbolsFromCalls(calls) {
  const out = [];
  const add = (args) => {
    let [matchColor, paths, size] = args;
    if (matchColor !== null && typeof matchColor === 'object') {
      size = paths || [1, 1];
      paths = matchColor;
      matchColor = false;
    }
    if (!size) size = [1, 1];
    for (const item of paths || []) {
      const p = typeof item === 'string' ? item : String(item[0]);
      let name = p.split('.')[0];
      if (name.includes('/')) name = name.slice(name.lastIndexOf('/') + 1);
      const entry = { name, path: p };
      if (typeof item !== 'string') {
        entry.back = item[1];
        entry.backs = item[2];
        for (let i = 0; i < item[2]; i++) add([[p.replace(name, `back${i}${item[1]}`)]]);
      }
      entry.matchColor = matchColor;
      entry.width = size[0];
      entry.height = size[1];
      const img = `/img/manaSymbols/${p}`;
      entry.image = img.includes('.png') ? img : `${img}.svg`;
      out.push(entry);
    }
  };
  for (const c of calls || []) if (Array.isArray(c)) add(c);
  return out;
}

/** Thumbnail path Card Conjurer shows for a frame in the frame picker. */
export function frameThumb(frame) {
  if (!frame || typeof frame.src !== 'string') return null;
  // Frames marked noThumb, and plain black layers, show their own image as the thumbnail.
  if (frame.noThumb || frame.src.includes('/img/black.png')) return frame.src;
  return frame.src.replace('.png', 'Thumb.png').replace('.svg', 'Thumb.png');
}

/** Short summary of a recorded version: what it sets, for listing and searching. */
function summarizeVersion(ops) {
  const s = { version: null, size: null, textKeys: [], scripts: [], fields: [] };
  for (const o of ops) {
    if (o.op === 'set') {
      if (o.key === 'version') s.version = o.value;
      if (!s.fields.includes(o.key)) s.fields.push(o.key);
    } else if (o.op === 'reset') {
      if (o.canvas) s.size = o.canvas;
    } else if (o.op === 'text') {
      for (const k of Object.keys(o.boxes)) if (!s.textKeys.includes(k)) s.textKeys.push(k);
    } else if (o.op === 'script') {
      s.scripts.push(o.path);
    }
  }
  return s;
}

const stripSlash = (p) => String(p).replace(/^\/+/, '');

/**
 * Runs `jobs` through the evaluator and returns results by job name.
 * The evaluator decides how many sandboxes run at once.
 */
async function runJobs(evaluator, jobs, progress, signal) {
  const results = new Map();
  if (!jobs.length) return results;
  await evaluator.run(jobs, (job, result) => {
    results.set(job.name, result);
    progress(job);
  }, { signal });
  for (const job of jobs) if (!results.has(job.name)) results.set(job.name, { errors: [`${job.name}: not evaluated`], failed: true });
  return results;
}

/**
 * @param {object} o
 * @param {(path:string)=>Promise<string>} o.fetchText  reads a Card Conjurer file by its path from the site root
 * @param {(dir:string)=>Promise<string[]>} [o.listFiles]  file names in a directory, when the source can list them
 * @param {(p:{phase:string,done:number,total:number,file?:string})=>void} [o.onProgress]
 * @param {{run(jobs, onResult, opts):Promise<void>, close?():void}} [o.evaluator]  defaults to Workers
 * @param {string} [o.ccRef]  the Card Conjurer revision the files come from (for the cache key)
 * @param {AbortSignal} [o.signal]
 */
export async function buildCatalog(o) {
  const { fetchText, listFiles, onProgress, ccRef = null, signal } = o || {};
  if (typeof fetchText !== 'function') throw new TypeError('buildCatalog: fetchText is required');
  let evaluator = o.evaluator;
  let ownEvaluator = false;
  if (!evaluator) {
    const { createWorkerEvaluator } = await import('./worker-host.js');
    evaluator = createWorkerEvaluator();
    ownEvaluator = true;
  }
  const errors = [];
  const tryText = async (p) => {
    try {
      return await fetchText(p);
    } catch (e) {
      return null;
    }
  };
  let listing = null;
  if (typeof listFiles === 'function') {
    try {
      listing = await listFiles(FRAMES_DIR);
    } catch (e) {
      listing = null;
    }
  }
  const progressState = { phase: 'start', done: 0, total: 0 };
  const progress = (phase, job) => {
    if (phase !== progressState.phase) {
      progressState.phase = phase;
    }
    progressState.done++;
    if (onProgress) onProgress({ phase, done: progressState.done, total: progressState.total, file: job && job.name });
  };
  const checkAbort = () => {
    if (signal && signal.aborted) throw signal.reason || new Error('aborted');
  };

  try {
    // ---------------------------------------------------------------- page: groups, creator script
    const page = await tryText(CREATOR_PAGE);
    let groupList = parseGroupSelect(page);
    if (!groupList && listing) {
      groupList = listing
        .filter((f) => /^group.+\.js$/.test(f))
        .map((f) => f.slice(5, -3))
        .map((id) => ({ id, name: id }));
    }
    if (!groupList) groupList = FALLBACK_GROUPS.map((g) => ({ ...g }));
    const creatorPath = findCreatorScript(page) || 'js/creator-23.js';
    const creatorSrc = await tryText(creatorPath);
    if (!creatorSrc) errors.push(`${creatorPath}: not found (core mana symbols left empty)`);

    const groupIds = groupList.filter((g) => !g.heading).map((g) => g.id);
    const groupSrc = {};
    await Promise.all(
      groupIds.map(async (id) => {
        const p = `${FRAMES_DIR}/group${id}.js`;
        groupSrc[id] = await tryText(p);
        if (groupSrc[id] == null) errors.push(`${p}: not found`);
      }),
    );
    checkAbort();

    progressState.total = groupIds.length + 1;
    progressState.done = 0;
    const firstJobs = groupIds.filter((id) => groupSrc[id] != null).map((id) => ({ kind: 'group', name: `group${id}.js`, src: groupSrc[id] }));
    if (creatorSrc) firstJobs.push({ kind: 'symbols', name: creatorPath, src: extractCoreSymbolCalls(creatorSrc) });
    const first = await runJobs(evaluator, firstJobs, (j) => progress('groups', j), signal);
    checkAbort();

    const groups = [];
    const packGroup = new Map(); // pack id -> first group id listing it
    for (const g of groupList) {
      if (g.heading) {
        groups.push({ name: g.name, heading: true });
        continue;
      }
      const r = first.get(`group${g.id}.js`);
      if (r && r.errors) errors.push(...r.errors);
      const packs = ((r && r.packs) || []).map((p) => {
        const id = p && p.value !== 'disabled' && p.value != null ? String(p.value) : null;
        if (id && !packGroup.has(id)) packGroup.set(id, g.id);
        return id ? { name: String(p.name), id } : { name: String(p && p.name), id: null };
      });
      groups.push({ id: g.id, name: g.name, file: `${FRAMES_DIR}/group${g.id}.js`, packs });
    }
    const coreResult = creatorSrc ? first.get(creatorPath) : null;
    const coreManaSymbols = coreResult ? manaSymbolsFromCalls(coreResult.calls) : [];

    // ---------------------------------------------------------------- packs
    const packIds = [...packGroup.keys()];
    if (listing) {
      for (const f of listing) {
        const m = /^pack(.+)\.js$/.exec(f);
        if (m && !packGroup.has(m[1])) packIds.push(m[1]);
      }
    }
    const packSrc = {};
    await Promise.all(
      packIds.map(async (id) => {
        packSrc[id] = await tryText(`${FRAMES_DIR}/pack${id}.js`);
      }),
    );
    checkAbort();
    const missingPacks = packIds.filter((id) => packSrc[id] == null);
    for (const id of missingPacks) errors.push(`${FRAMES_DIR}/pack${id}.js: listed in a group but not found`);
    const packJobs = packIds
      .filter((id) => packSrc[id] != null)
      .map((id) => {
        const gid = packGroup.get(id);
        return {
          kind: 'pack',
          name: `pack${id}.js`,
          id,
          src: packSrc[id],
          prelude: gid ? groupSrc[gid] : null,
          preludeName: gid ? `group${gid}.js` : null,
        };
      });
    progressState.total = packJobs.length;
    progressState.done = 0;
    const packResults = await runJobs(evaluator, packJobs, (j) => progress('packs', j), signal);
    checkAbort();

    const packs = {};
    const scriptUse = new Map(); // script path -> Map(card.version -> card the script is loaded for)
    const noteScript = (p, card) => {
      const key = `/${stripSlash(p)}`;
      if (!scriptUse.has(key)) scriptUse.set(key, new Map());
      if (card && card.version != null && !scriptUse.get(key).has(card.version)) scriptUse.get(key).set(card.version, card);
    };
    let frameCount = 0;
    for (const job of packJobs) {
      const r = packResults.get(job.name) || { errors: ['not evaluated'] };
      if (r.errors) errors.push(...r.errors);
      const frames = (r.frames || []).map((f) => {
        const thumb = frameThumb(f);
        return thumb ? { ...f, thumb } : { ...f };
      });
      frameCount += frames.length;
      const version = r.version ? { ...r.version } : { kind: 'none' };
      if (version.kind === 'recorded') {
        version.summary = summarizeVersion(version.ops);
        // Text boxes the card has once the handler finished (version scripts read them).
        let text = {};
        for (const op of version.ops) {
          if (op.op === 'text') text = op.replace ? { ...op.boxes } : { ...text, ...op.boxes };
        }
        for (const s of version.summary.scripts) noteScript(s, { version: version.summary.version || '', text });
      }
      for (const s of r.loadScripts || []) noteScript(s, null);
      packs[job.id] = {
        id: job.id,
        name: null,
        group: packGroup.get(job.id) || null,
        file: `${FRAMES_DIR}/pack${job.id}.js`,
        frames,
        replacementMasks: r.replacementMasks || {},
        versionButton: r.versionDisabled === null ? null : !r.versionDisabled,
        version,
      };
      if (r.framePackList) packs[job.id].framePackList = r.framePackList;
      if (r.failed) packs[job.id].failed = true;
    }
    for (const g of groups) for (const p of g.packs || []) if (p.id && packs[p.id] && !packs[p.id].name) packs[p.id].name = p.name;
    for (const p of Object.values(packs)) if (!p.name) p.name = p.id;

    // ---------------------------------------------------------------- version and mana-symbol scripts
    if (listing) {
      for (const f of listing) if (/^(version|manaSymbols).+\.js$/.test(f)) noteScript(`${FRAMES_DIR}/${f}`, null);
    }
    const scriptJobs = [];
    for (const [p, versions] of scriptUse) {
      const file = p.slice(p.lastIndexOf('/') + 1);
      const isSymbols = /^manaSymbols/.test(file);
      if (!isSymbols && !/^version/.test(file)) continue;
      const src = await tryText(stripSlash(p));
      if (src == null) {
        errors.push(`${stripSlash(p)}: not found`);
        continue;
      }
      const cards = [...versions.keys()].sort().map((v) => versions.get(v));
      scriptJobs.push({ kind: isSymbols ? 'symbols' : 'version', name: p, src, cards });
    }
    progressState.total = scriptJobs.length;
    progressState.done = 0;
    const scriptResults = await runJobs(evaluator, scriptJobs, (j) => progress('scripts', j), signal);
    const versionScripts = {};
    const manaSymbolSets = {};
    for (const job of scriptJobs) {
      const r = scriptResults.get(job.name) || {};
      if (job.kind === 'symbols') {
        if (r.errors) errors.push(...r.errors);
        manaSymbolSets[job.name] = manaSymbolsFromCalls(r.calls);
      } else {
        // Version scripts also build editor UI; failures past their data are kept as notes only.
        versionScripts[job.name] = { tabs: r.tabs || [], defaults: r.defaults || {}, globals: r.globals || {}, functions: r.functions || [] };
        if (r.errors && r.errors.length) versionScripts[job.name].notes = r.errors;
      }
    }

    const listedGroups = groups.filter((g) => !g.heading);
    return {
      format: CATALOG_FORMAT,
      version: CATALOG_VERSION,
      builder: BUILDER_VERSION,
      ccRef,
      builtAt: new Date().toISOString(),
      groups,
      packs,
      versionScripts,
      manaSymbolSets,
      coreManaSymbols,
      stats: {
        groups: listedGroups.length,
        packs: Object.keys(packs).length,
        frames: frameCount,
        versions: Object.values(packs).filter((p) => p.version.kind !== 'none').length,
        versionScripts: Object.keys(versionScripts).length,
        manaSymbolSets: Object.keys(manaSymbolSets).length,
        coreManaSymbols: coreManaSymbols.length,
      },
      errors: [...new Set(errors)],
    };
  } finally {
    if (ownEvaluator && evaluator.close) evaluator.close();
  }
}

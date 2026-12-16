/**
 * Spellforge frame catalog: evaluates one Card Conjurer data file inside a sandbox (see sandbox.js)
 * and returns what it declared, as plain JSON data.
 *
 * A sandbox is `{ exec(src, filename), call(expression) -> value, settle() -> Promise }`:
 *  - exec runs a script in the sandbox's global scope (throws what the script throws),
 *  - call evaluates a short expression against the sandbox API (`__sf.*`) and returns its value,
 *  - settle lets pending promise callbacks inside the sandbox run.
 * The browser Worker and the Node `vm` entry provide one each; this file is shared by both.
 */

const MAX_RETRIES = 12;
// Marker text for the second handler run (see invokeHandler in sandbox.js).
const SENTINEL = '\u0000spellforge-catalog-sentinel\u0000';

function missingName(err) {
  if (!err) return null;
  const name = String(err.name || '');
  const msg = String(err.message || err);
  const m = /^([A-Za-z_$][\w$]*) is not defined/.exec(msg);
  return name === 'ReferenceError' && m ? m[1] : null;
}

/** Runs a script; helpers it calls that the sandbox does not stand in for become no-ops. */
function execTolerant(sb, src, filename, errors) {
  for (let i = 0; i <= MAX_RETRIES; i++) {
    try {
      sb.exec(src, filename);
      return true;
    } catch (e) {
      const name = missingName(e);
      if (name && i < MAX_RETRIES) {
        sb.call(`__sf.define(${JSON.stringify(name)})`);
        continue;
      }
      errors.push(`${filename}: ${String((e && e.message) || e)}`);
      return false;
    }
  }
  return false;
}

async function runHandler(sb, prefill, errors, filename) {
  let status = { status: 'idle' };
  for (let i = 0; i <= MAX_RETRIES; i++) {
    sb.call(`__sf.invokeHandler(${JSON.stringify(prefill)})`);
    await sb.settle();
    status = JSON.parse(sb.call('__sf.status()'));
    if (status.missing && i < MAX_RETRIES) {
      sb.call(`__sf.define(${JSON.stringify(status.missing)})`);
      continue;
    }
    break;
  }
  const result = JSON.parse(sb.call('__sf.handlerResult()'));
  result.status = status.status;
  result.missingText = status.missingText || [];
  result.message = status.message;
  if (status.status === 'failed' && errors) errors.push(`${filename} (Load Frame Version): ${status.message || 'failed'}`);
  return result;
}

function unquote(lit) {
  const body = lit.slice(1, -1);
  return body.replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (m, e) => {
    if (e[0] === 'u' || e[0] === 'x') return String.fromCharCode(parseInt(e.slice(1), 16));
    return { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' }[e] ?? e;
  });
}

const STR = `(?:"(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*')`;
const TEST = `card\\.text\\.(\\w+)\\.text\\s*===?\\s*${STR}`;
const RULE_RE = new RegExp(
  `if\\s*\\(\\s*(${TEST}(?:\\s*\\|\\|\\s*${TEST})*)\\s*\\)\\s*\\{\\s*card\\.text\\.(\\w+)\\.text\\s*=\\s*(${STR})\\s*;?\\s*\\}`,
  'g',
);
const TEST_RE = new RegExp(`card\\.text\\.(\\w+)\\.text\\s*===?\\s*(${STR})`, 'g');

/**
 * "Replace this box's text when it still holds one of these texts" rules written in a handler:
 * `if (<box>.text == "a" || <box>.text == "b") { <box>.text = "c"; }`. Returns [{ key, equals, value }].
 * (Probing the handler cannot find the compared texts, so they are read from the file's literals.)
 */
export function conditionalTextRules(src) {
  const out = [];
  RULE_RE.lastIndex = 0;
  let m;
  while ((m = RULE_RE.exec(src || ''))) {
    const key = m[m.length - 2];
    const value = unquote(m[m.length - 1]);
    const equals = [];
    let same = true;
    TEST_RE.lastIndex = 0;
    let t;
    while ((t = TEST_RE.exec(m[1]))) {
      if (t[1] !== key) same = false;
      equals.push(unquote(t[2]));
    }
    if (same) out.push({ key, equals, value });
  }
  return out;
}

/** Records the handler: ordered operations, with conditional text writes marked by `when`. */
async function recordHandler(sb, src, errors, filename) {
  // Run with a bare card; boxes the handler reads before creating them are added (empty) and it runs again.
  const prefill = {};
  let a = null;
  for (let i = 0; i < 8; i++) {
    a = await runHandler(sb, prefill, null, filename);
    const add = a.status === 'failed' ? a.missingText.filter((k) => !(k in prefill)) : [];
    if (!add.length) break;
    for (const k of add) prefill[k] = '';
  }
  if (a.status === 'failed') errors.push(`${filename} (Load Frame Version): ${a.message || 'failed'}`);
  const ops = a.ops;
  const writes = ops.filter((o) => o.op === 'setText');
  if (writes.length) {
    // Run again with every box holding a marker text: writes that stop happening fill empty boxes only.
    const keys = new Set(Object.keys(prefill));
    for (const o of ops) if (o.op === 'text') for (const k of Object.keys(o.boxes || {})) keys.add(k);
    for (const w of writes) keys.add(w.key);
    const fill = {};
    for (const k of keys) fill[k] = SENTINEL;
    const b = await runHandler(sb, fill, null, filename);
    const always = new Set(b.ops.filter((o) => o.op === 'setText').map((o) => o.key));
    for (const w of writes) if (!always.has(w.key)) w.when = [''];
  }
  for (const rule of conditionalTextRules(src)) {
    const op = ops.find((o) => o.op === 'setText' && o.key === rule.key && o.value === rule.value);
    if (op) {
      if (op.when) for (const v of rule.equals) if (!op.when.includes(v)) op.when.push(v);
      continue;
    }
    let at = ops.findIndex((o) => o.op === 'requireText' && o.key === rule.key);
    if (at < 0) at = ops.findIndex((o) => o.op === 'reset');
    ops.splice(at + 1, 0, { op: 'setText', key: rule.key, value: rule.value, when: rule.equals.slice() });
  }
  if (a.replacementMasks && Object.keys(a.replacementMasks).length) {
    ops.push({ op: 'replacementMasks', value: a.replacementMasks });
  }
  const version = { kind: 'recorded', ops, complete: a.status === 'done' };
  if (a.status !== 'done') version.status = a.status;
  return version;
}

/** Group file: the packs it lists (`{ name, value }`, value 'disabled' marks a heading). */
export async function evalGroupFile(sb, src, filename) {
  const errors = [];
  sb.call(`__sf.begin('group', { watchGlobals: true })`);
  execTolerant(sb, src, filename, errors);
  const info = JSON.parse(sb.call('__sf.fileInfo()'));
  return { packs: info.groupPacks || [], functions: info.functions || [], errors };
}

/**
 * Pack file: its frame list, replacement masks and its "Load Frame Version" behaviour,
 * recorded as an ordered list of operations (see frame-version.js for their meaning).
 */
export async function evalPackFile(sb, src, filename, { prelude = null, preludeName = 'prelude' } = {}) {
  const errors = [];
  sb.call(`__sf.begin('pack', {})`);
  if (prelude) execTolerant(sb, prelude, preludeName, []);
  execTolerant(sb, src, filename, errors);
  const info = JSON.parse(sb.call('__sf.packInfo()'));
  const out = {
    frames: info.frames,
    framePackList: info.framePackList,
    loadFramePack: info.loadFramePackCalls > 0,
    versionDisabled: info.versionDisabled,
    replacementMasks: info.replacementMasks,
    loadScripts: info.scripts,
    manaCalls: info.manaCalls,
    version: null,
    errors,
  };
  if (info.handler === 'margin') {
    out.version = { kind: 'margin' };
  } else if (info.handler === 'function') {
    out.version = await recordHandler(sb, src, errors, filename);
  }
  return out;
}

/**
 * Version script (planeswalker, saga, ...): card fields it fills in when first loaded, its tab and
 * its data. `cards` are the cards it is loaded for ({ version, text } after a pack's handler ran);
 * defaults are reported per card.version.
 */
export async function evalVersionScript(sb, src, filename, cards) {
  const errors = [];
  const byVersion = {};
  let tabs = [];
  let globals = {};
  let functions = [];
  const list = cards && cards.length ? cards : [{ version: '' }];
  for (const c of list) {
    sb.call(`__sf.begin('version', { watchGlobals: true, card: ${JSON.stringify(c)} })`);
    execTolerant(sb, src, filename, errors);
    await sb.settle();
    const info = JSON.parse(sb.call('__sf.fileInfo()'));
    const defaults = {};
    for (const [k, val] of Object.entries(info.cardSets || {})) if (k !== 'version' && k !== 'text') defaults[k] = val;
    // Again with those fields already on the card: what the script does to existing values.
    // 'update' = it sets these properties on the existing object; 'replace' = it puts a new
    // object in its place.
    const onExisting = {};
    const fields = Object.keys(defaults).filter((k) => defaults[k] && typeof defaults[k] === 'object' && !Array.isArray(defaults[k]));
    if (fields.length) {
      const probe = { ...c };
      for (const f of fields) probe[f] = { __sfProbe: true };
      sb.call(`__sf.begin('version', { card: ${JSON.stringify(probe)} })`);
      execTolerant(sb, src, filename, []);
      await sb.settle();
      const seen = JSON.parse(
        sb.call(
          `JSON.stringify(${JSON.stringify(fields)}.map((f) => { const v = card[f]; if (!v || typeof v !== 'object') return null; if (v.__sfProbe !== true) return { mode: 'replace', value: v }; const set = {}; for (const k of Object.keys(v)) if (k !== '__sfProbe') set[k] = v[k]; return { mode: 'update', set }; }))`,
        ),
      );
      fields.forEach((f, i) => {
        const r = seen[i];
        if (r && (r.mode === 'replace' || Object.keys(r.set).length)) onExisting[f] = JSON.parse(JSON.stringify(r));
      });
    }
    byVersion[c.version || ''] = Object.keys(onExisting).length ? { ...defaults, __onExisting: onExisting } : defaults;
    if (!tabs.length) tabs = info.tabs || [];
    if (!functions.length) functions = info.functions || [];
    if (!Object.keys(globals).length) globals = info.globals || {};
  }
  return { tabs, defaults: byVersion, globals, functions, errors: [...new Set(errors)] };
}

/** Mana-symbol script, or the symbol table at the top of Card Conjurer's creator script. */
export async function evalManaSymbolScript(sb, src, filename) {
  const errors = [];
  sb.call(`__sf.begin('symbols', {})`);
  execTolerant(sb, src, filename, errors);
  const info = JSON.parse(sb.call('__sf.fileInfo()'));
  return { calls: info.manaCalls || [], errors };
}

/** Dispatches one job: `{ kind, name, src, prelude?, preludeName?, versions? }`. */
export async function evalJob(sb, job) {
  switch (job.kind) {
    case 'group':
      return evalGroupFile(sb, job.src, job.name);
    case 'pack':
      return evalPackFile(sb, job.src, job.name, { prelude: job.prelude, preludeName: job.preludeName });
    case 'version':
      return evalVersionScript(sb, job.src, job.name, job.cards);
    case 'symbols':
      return evalManaSymbolScript(sb, job.src, job.name);
    default:
      throw new Error(`unknown catalog job kind ${job.kind}`);
  }
}

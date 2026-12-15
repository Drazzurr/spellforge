// Unit tests of EDITOR-A's store and redraw scheduling (node --test editor/test/).
import test from 'node:test';
import assert from 'node:assert/strict';

import { createStore, createPacker, cloneCard, blankCard, SETTING_DEFAULTS, MAX_UNDO } from '../state.js';
import { createScheduler, renderOptions } from '../render-loop.js';

// ------------------------------------------------------------------------------- stubs

function memoryStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    map: m,
  };
}
/** Timers that run only when told to. */
function fakeTimers() {
  let seq = 0;
  const q = new Map();
  return {
    setTimeout: (fn, ms) => (q.set(++seq, { fn, ms }), seq),
    clearTimeout: (id) => q.delete(id),
    flush() {
      for (const [id, t] of [...q]) {
        q.delete(id);
        t.fn();
      }
    },
    get size() {
      return q.size;
    },
  };
}
const card = (title = 'Bear', extra = {}) => ({ width: 2010, height: 2814, frames: [], text: { title: { name: 'Title', text: title }, rules: { name: 'Rules', text: '' } }, ...extra });
const mkStore = (o = {}) => {
  const timers = fakeTimers();
  const storage = o.storage || memoryStorage();
  const store = createStore({ storage, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, document: null, card: o.card, settingsPrefix: o.settingsPrefix });
  return { store, timers, storage };
};

// ------------------------------------------------------------------------------- cloning and packing

test('cloneCard copies plain data and drops decoded images', () => {
  const img = { naturalWidth: 10, src: 'x.png' };
  const c = { frames: [{ src: '/a.png', image: img, masks: [{ src: '/m.png', image: img }] }], text: { a: { text: 'hi' } }, art: img };
  const out = cloneCard(c);
  assert.deepEqual(out, { frames: [{ src: '/a.png', masks: [{ src: '/m.png' }] }], text: { a: { text: 'hi' } }, art: undefined });
  out.text.a.text = 'changed';
  assert.equal(c.text.a.text, 'hi');
});

test('packer shares big strings and unpacks them exactly', () => {
  const p = createPacker();
  const big = 'data:image/png;base64,' + 'A'.repeat(10000);
  const a = p.pack({ artSource: big, n: 1 });
  const b = p.pack({ artSource: big, n: 2 });
  assert.ok(a.length < 200 && b.length < 200, 'snapshots stay small');
  assert.equal(p.unpack(a).artSource, big);
  assert.equal(p.unpack(b).n, 2);
});

test('blankCard is a usable empty card', () => {
  const c = blankCard();
  assert.ok(Array.isArray(c.frames));
  assert.equal(typeof c.text, 'object');
  assert.equal(c.width, 2010);
  assert.equal(c.height, 2814);
});

// ------------------------------------------------------------------------------- settings

test('settings: defaults, persistence under the editor prefix, never Card Conjurer names', () => {
  const storage = memoryStorage();
  const { store } = mkStore({ storage });
  assert.equal(store.settings.autoFit, SETTING_DEFAULTS.autoFit);
  store.settings.hideReminderText = true;
  store.settings.lockSetSymbolCode = 'ABC';
  const saved = JSON.parse(storage.getItem('sfn:settings'));
  assert.equal(saved.hideReminderText, true);
  assert.equal(saved.lockSetSymbolCode, 'ABC');
  assert.equal(storage.getItem('hideReminderText'), null);
  assert.equal(storage.getItem('lockSetSymbolCode'), null);
  // a new store reads them back
  const again = mkStore({ storage }).store;
  assert.equal(again.settings.hideReminderText, true);
  assert.equal(again.settings.lockSetSymbolCode, 'ABC');
});

test('settings: Card Conjurer choices are read once on first start', () => {
  const storage = memoryStorage({ autoFrame: 'M15Regular-1', autoFit: 'false', enableImportCollectorInfo: 'true', lockSetSymbolCode: 'XYZ' });
  const { store } = mkStore({ storage });
  assert.equal(store.settings.autoFrame, 'M15Regular-1');
  assert.equal(store.settings.autoFit, false);
  assert.equal(store.settings.enableImportCollectorInfo, true);
  assert.equal(store.settings.lockSetSymbolCode, 'XYZ');
  // later changes to Card Conjurer's names don't leak in
  storage.setItem('autoFit', 'true');
  assert.equal(mkStore({ storage }).store.settings.autoFit, false);
});

test('settings: only sfn: keys are ever written, never sfn:migrate-hold; old names stay untouched', () => {
  const init = { autoFrame: 'M15Regular-1', autoFit: 'false', 'sfn:migrate-hold': 'x' };
  const storage = memoryStorage(init);
  const written = [];
  const setItem = storage.setItem;
  storage.setItem = (k, v) => (written.push(k), setItem(k, v));
  for (const prefix of [undefined, 'sfn-', 'other', 'sfn:', 'sfn:t:']) {
    const { store } = mkStore({ storage, settingsPrefix: prefix });
    store.settings.hideReminderText = !store.settings.hideReminderText;
  }
  assert.ok(written.length > 0);
  for (const k of written) assert.ok(k.startsWith('sfn:') && k !== 'sfn:migrate-hold', `wrote ${k}`);
  assert.deepEqual(new Set(written), new Set(['sfn:settings', 'sfn:t:settings']));
  assert.equal(storage.getItem('autoFrame'), 'M15Regular-1');
  assert.equal(storage.getItem('autoFit'), 'false');
  assert.equal(storage.getItem('sfn:migrate-hold'), 'x');
});

test('settings: the test build\'s old sfn-settings value is read once (never written)', () => {
  const storage = memoryStorage({ 'sfn-settings': JSON.stringify({ hideReminderText: true, autoFit: 'nope', bogus: 1 }), autoFrame: 'M15Regular-1' });
  const { store } = mkStore({ storage });
  assert.equal(store.settings.hideReminderText, true);
  assert.equal(store.settings.autoFit, SETTING_DEFAULTS.autoFit, 'a value of the wrong type is ignored');
  assert.equal(store.settings.autoFrame, SETTING_DEFAULTS.autoFrame, 'the newer value wins over Card Conjurer names');
  assert.equal('bogus' in JSON.parse(storage.getItem('sfn:settings')), false);
  store.settings.hideReminderText = false;
  assert.equal(JSON.parse(storage.getItem('sfn-settings')).hideReminderText, true, 'old key untouched');
});

// ------------------------------------------------------------------------------- changes, parts, redraws

test('update names the parts that changed and asks for a redraw', () => {
  const { store } = mkStore({ card: card() });
  const seen = [];
  const asks = [];
  store.on('change', (i) => seen.push(i));
  store.requestRender = (r) => asks.push(r);
  store.update((c) => {
    c.text.title.text = 'Wolf';
  }, { text: true });
  assert.equal(store.card.text.title.text, 'Wolf');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].source, 'edit');
  assert.deepEqual([seen[0].parts.text, seen[0].parts.frames, seen[0].parts.art, seen[0].parts.all], [true, false, false, false]);
  assert.equal(asks.length, 1);
});

test('redraw keeps a tab\'s own part names and makes no history', () => {
  const { store, timers } = mkStore({ card: card() });
  const seen = [];
  store.on('change', (i) => seen.push(i));
  store.redraw({ setSymbol: true, history: true, source: 'x' });
  assert.equal(seen[0].source, 'redraw');
  assert.equal(seen[0].parts.setSymbol, true);
  assert.equal(seen[0].parts.history, undefined, 'option names are not parts');
  assert.equal(seen[0].parts.source, undefined);
  assert.equal(timers.size, 0, 'no undo checkpoint queued');
});

test('update may return a new card object', () => {
  const { store } = mkStore({ card: card() });
  const next = card('Elk');
  store.update(() => next, { all: true });
  assert.equal(store.card, next);
});

test('replace keeps unknown fields and fixes missing text/frames', () => {
  const { store } = mkStore();
  store.replace({ sfSomething: { a: 1 }, unknownField: 'kept' });
  assert.deepEqual(store.card.sfSomething, { a: 1 });
  assert.equal(store.card.unknownField, 'kept');
  assert.deepEqual(store.card.frames, []);
  assert.deepEqual(store.card.text, {});
});

test('the selected text box follows the card', () => {
  const { store } = mkStore({ card: card() });
  store.selectedText = 'rules';
  assert.equal(store.selectedText, 'rules');
  store.replace({ text: { title: { text: 'x' } }, frames: [] });
  assert.equal(store.selectedText, 'title', 'falls back to the first box');
});

// ------------------------------------------------------------------------------- undo / redo

test('undo and redo step through checkpoints', () => {
  const { store, timers } = mkStore({ card: card('A') });
  store.replace(card('A'));
  const set = (t) => {
    store.update((c) => {
      c.text.title.text = t;
    }, { text: true });
    timers.flush();
  };
  set('B');
  set('C');
  assert.equal(store.undo(), true);
  assert.equal(store.card.text.title.text, 'B');
  assert.equal(store.undo(), true);
  assert.equal(store.card.text.title.text, 'A');
  assert.equal(store.undo(), false, 'nothing more to undo');
  assert.equal(store.redo(), true);
  assert.equal(store.card.text.title.text, 'B');
  set('D'); // a new edit drops the redo steps
  assert.equal(store.redo(), false);
});

test('a burst of edits inside the checkpoint wait is one undo step', () => {
  const { store, timers } = mkStore({ card: card('A') });
  store.replace(card('A'));
  for (const t of ['A1', 'A12', 'A123']) {
    store.update((c) => {
      c.text.title.text = t;
    }, { text: true });
  }
  assert.equal(timers.size, 1, 'one checkpoint queued, restarted by each edit');
  timers.flush();
  store.undo();
  assert.equal(store.card.text.title.text, 'A');
});

test('undo restores big art exactly and keeps at most MAX_UNDO steps', () => {
  const { store, timers } = mkStore({ card: card('A') });
  const big = 'data:image/jpeg;base64,' + 'B'.repeat(20000);
  store.replace(card('A', { artSource: big }));
  for (let i = 0; i < MAX_UNDO + 10; i++) {
    store.update((c) => {
      c.text.title.text = 'n' + i;
    }, { text: true });
    timers.flush();
  }
  let n = 0;
  while (store.undo()) n++;
  assert.equal(n, MAX_UNDO);
  assert.equal(store.card.artSource, big);
});

test('undo is handed to Spellforge\'s history when it is there', () => {
  const { store } = mkStore({ card: card() });
  let asked = 0;
  store.historyDelegate = () => ({ undo: () => ++asked, redo: () => ++asked });
  store.undo();
  store.redo();
  assert.equal(asked, 2);
});

// ------------------------------------------------------------------------------- busy / idle

test('idle waits for tracked work', async () => {
  const { store } = mkStore();
  let release;
  const p = new Promise((r) => (release = r));
  store.track(p);
  assert.equal(store.busy, true);
  let done = false;
  const idle = store.idle().then(() => (done = true));
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(done, false);
  release();
  await idle;
  assert.equal(store.busy, false);
});

// ------------------------------------------------------------------------------- scheduler

function fakeFrames() {
  let t = 0;
  let seq = 0;
  const frames = new Map();
  const timers = new Map();
  return {
    now: () => t,
    raf: (fn) => (frames.set(++seq, fn), seq),
    caf: (id) => frames.delete(id),
    setTimeout: (fn, ms) => (timers.set(++seq, { fn, at: t + ms }), seq),
    clearTimeout: (id) => timers.delete(id),
    advance(ms) {
      t += ms;
      for (const [id, fn] of [...frames]) {
        frames.delete(id);
        fn();
      }
      for (const [id, x] of [...timers]) {
        if (x.at <= t) {
          timers.delete(id);
          x.fn();
        }
      }
    },
  };
}
const tickMicro = () => new Promise((r) => setImmediate(r));

test('scheduler: a burst of asks gives one render', async () => {
  const f = fakeFrames();
  let runs = 0;
  const s = createScheduler({ ...f, run: async () => void runs++ });
  for (let i = 0; i < 10; i++) s.request();
  f.advance(16);
  await tickMicro();
  assert.equal(runs, 1);
  assert.equal(s.busy, false);
});

test('scheduler: never two renders at once; an ask during a render draws once more after it', async () => {
  const f = fakeFrames();
  let active = 0;
  let maxActive = 0;
  let runs = 0;
  let finish;
  const s = createScheduler({
    ...f,
    run: () => {
      runs++;
      active++;
      maxActive = Math.max(maxActive, active);
      return new Promise((r) => (finish = () => (active--, r())));
    },
  });
  s.request();
  f.advance(16);
  assert.equal(runs, 1);
  s.request();
  s.request();
  f.advance(16);
  assert.equal(runs, 1, 'waits for the render in progress');
  finish();
  await tickMicro();
  f.advance(300);
  await tickMicro();
  assert.equal(runs, 2);
  finish();
  await tickMicro();
  assert.equal(maxActive, 1);
  await s.idle();
});

test('scheduler: restart aborts the render that draws an older card', async () => {
  const f = fakeFrames();
  const signals = [];
  let finish;
  const s = createScheduler({ ...f, run: (sig) => (signals.push(sig), new Promise((r) => (finish = r))) });
  s.request();
  f.advance(16);
  s.request({ restart: true });
  assert.equal(signals[0].aborted, true);
  finish();
  await tickMicro();
});

test('scheduler: render errors are reported, not thrown, and the loop keeps going', async () => {
  const f = fakeFrames();
  const errors = [];
  let n = 0;
  const s = createScheduler({ ...f, onError: (e) => errors.push(e), run: async () => { if (n++ === 0) throw new Error('boom'); } });
  s.request();
  f.advance(16);
  await tickMicro();
  assert.equal(errors.length, 1);
  s.request();
  f.advance(16);
  await tickMicro();
  assert.equal(n, 2);
});

test('scheduler: a slow card waits for typing to pause, but never more than about a second', async () => {
  const f = fakeFrames();
  let extra = 0;
  const now = () => f.now() + extra;
  let runs = 0;
  const s = createScheduler({ ...f, now, run: async () => { runs++; extra += 400; } }); // each render takes 400 ms
  s.request({ immediate: true });
  f.advance(16);
  await tickMicro();
  assert.equal(runs, 1);
  assert.equal(s.cost, 400);
  // typing: an ask every 50 ms
  let waited = 0;
  while (runs === 1 && waited < 2000) {
    s.request();
    f.advance(50);
    await tickMicro();
    waited += 50;
  }
  assert.equal(runs, 2);
  assert.ok(waited >= 600 && waited <= 1050, `drawn after ${waited} ms of typing`);
  // a pause: drawn on the next frame after the burst ends
  s.request();
  f.advance(16);
  f.advance(250);
  await tickMicro();
  assert.equal(runs, 3);
});

test('renderOptions maps settings to engine options', () => {
  const o = renderOptions({ hideReminderText: true, italicizeReminderText: false, enableCollectorInfo: false, showGuidelines: true, highlightTransparencies: true }, { grayscaleArt: true }, '2026 Me');
  assert.deepEqual(o.options, { hideReminderText: true, italicizeReminderText: false, collectorInfo: false, copyright: '2026 Me' });
  assert.equal(o.grayscaleArt, true);
  assert.equal(o.guidelines, true);
  assert.equal(o.highlight, true);
  assert.equal(renderOptions({}, {}).options.collectorInfo, true, 'collector line on by default');
});

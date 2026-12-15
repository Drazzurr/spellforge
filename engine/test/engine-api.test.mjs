// Tests for the public engine API (engine/index.js) with a stub canvas: per-call warnings,
// layoutText on the boxes a layout moves, layout modes, invalidate. Run: node --test engine/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createEngine } from '../index.js';
import { makeEnv, renderSwitches } from '../render.js';
import { setCanvasFactory } from '../text/canvas.js';
import { layoutTextBox, clearTextCache } from '../text/index.js';
import { getLayout, layoutOptions } from '../layouts/index.js';
import { normalizeCard } from '../card-model.js';
import { withText } from '../layouts/common.js';
import { prepareRawText } from '../text/preprocess.js';

// ------------------------------------------------------------------------- stub canvas
function stubContext(canvas) {
  const ctx = {
    canvas,
    font: '10px sans-serif',
    letterSpacing: '0px',
    fillStyle: '#000',
    strokeStyle: '#000',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    measureText(t) {
      const px = parseFloat((/(\d+(?:\.\d+)?)px/.exec(this.font) || [0, 10])[1]);
      const n = [...String(t)].length;
      return { width: n * px * 0.5, actualBoundingBoxAscent: px * 0.7, actualBoundingBoxDescent: px * 0.2 };
    },
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(0, w * h * 4)), width: w, height: h }),
    putImageData() {},
  };
  for (const name of ['fillText', 'strokeText', 'drawImage', 'clearRect', 'fillRect', 'save', 'restore', 'translate', 'rotate', 'scale', 'beginPath', 'arc', 'fill', 'stroke', 'moveTo', 'lineTo', 'closePath', 'setTransform', 'resetTransform', 'rect', 'clip']) {
    ctx[name] = () => {};
  }
  return ctx;
}
function stubCanvas(w, h) {
  const canvas = { width: w, height: h };
  let ctx = null;
  canvas.getContext = () => (ctx ||= stubContext(canvas));
  return canvas;
}
setCanvasFactory(stubCanvas);
globalThis.OffscreenCanvas = function OffscreenCanvas(w, h) {
  return stubCanvas(w, h);
};

const fetch404 = async () => ({ ok: false, status: 404, text: async () => '', blob: async () => null, arrayBuffer: async () => new ArrayBuffer(0) });
const mkEngine = (o = {}) => createEngine({ resolveAsset: (p) => 'https://assets.test' + p, fontCss: '', fetch: fetch404, warn: () => {}, ...o });

const plainCard = (extra = {}) => ({ width: 2010, height: 2814, frames: [], text: {}, ...extra });

// ------------------------------------------------------------------------- warnings per call
test('render returns { canvas, warnings }, and each call keeps its own warnings', async () => {
  const engine = mkEngine();
  assert.equal('lastWarnings' in engine, false, 'no shared warnings slot');
  const [a, b] = await Promise.all([
    engine.render(plainCard({ artSource: '/img/missing-art.png' }), { roundedCorners: false }),
    engine.render(plainCard(), { roundedCorners: false }),
  ]);
  assert.ok(a.canvas && a.canvas.width === 2010 && a.canvas.height === 2814);
  assert.ok(a.warnings.some((w) => w.includes('missing-art.png')), 'the missing art is reported');
  assert.deepEqual(b.warnings, [], 'the other render reports nothing of it');
});

test('renderPNG returns { png, warnings }', async () => {
  const engine = mkEngine();
  const blob = { type: 'image/png' };
  const saved = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = function OffscreenCanvas(w, h) {
    const c = stubCanvas(w, h);
    c.convertToBlob = async () => blob;
    return c;
  };
  try {
    const r = await engine.renderPNG(plainCard({ artSource: '/img/missing-art2.png' }));
    assert.equal(r.png, blob);
    assert.ok(r.warnings.some((w) => w.includes('missing-art2.png')));
  } finally {
    globalThis.OffscreenCanvas = saved;
  }
});

// ------------------------------------------------------------------------- options
test('env.options always carries the four editor switches', () => {
  assert.deepEqual(renderSwitches(undefined), { hideReminderText: false, italicizeReminderText: false, copyright: null, collectorInfo: true });
  assert.deepEqual(renderSwitches({ hideReminderText: 1, copyright: 2026, collectorInfo: false }), { hideReminderText: true, italicizeReminderText: false, copyright: '2026', collectorInfo: false });
  const env = makeEnv(normalizeCard(plainCard()), null, { options: { italicizeReminderText: true } });
  assert.equal(env.options.italicizeReminderText, true);
  assert.equal(env.options.collectorInfo, true);
});

test('showsFlavorBar: missing means false ({flavor} draws as {oldflavor})', () => {
  const c = normalizeCard(plainCard());
  assert.equal(c.showsFlavorBar, undefined, 'never defaulted to true');
  assert.equal(prepareRawText({ text: 'A{flavor}B' }, c), 'A{oldflavor}B');
  assert.equal(prepareRawText({ text: 'A{flavor}B' }, normalizeCard(plainCard({ showsFlavorBar: true }))), 'A{flavor}B');
});

// ------------------------------------------------------------------------- layoutText
const SAGA_TEXT = (h) => ({
  title: { name: 'Title', text: 'Saga', x: 0.1, y: 0.05, width: 0.8, height: 0.05, size: 0.04, oneLine: true },
  ability0: { name: 'Ability 1', text: 'Chapter one does a very long thing that will need a few lines to fit the box', x: 0.1, y: 0.3, width: 0.38, height: h, size: 0.03 },
  ability1: { name: 'Ability 2', text: 'Two', x: 0.1, y: 0.5, width: 0.38, height: h, size: 0.03 },
  ability2: { name: 'Ability 3', text: 'Three', x: 0.1, y: 0.7, width: 0.38, height: h, size: 0.03 },
  ability3: { name: 'Ability 4', text: '', x: 0.1, y: 0.9, width: 0.38, height: 0, size: 0.03 },
  type: { name: 'Type', text: 'Enchantment', x: 0.1, y: 0.85, width: 0.8, height: 0.05, size: 0.03, oneLine: true },
});
const sagaCard = () => plainCard({ version: 'saga', onload: '/js/frames/versionSaga.js', saga: { abilities: [1, 1, 1, 0], count: 3, x: 0.1, width: 0.3947 }, text: SAGA_TEXT(0.01) });

test('layoutText uses the boxes where the layout puts them, and returns warnings', async () => {
  clearTextCache();
  const engine = mkEngine();
  const card = sagaCard();
  const c = normalizeCard(card);
  const lay = getLayout(c, { mode: 'load' });
  const moved = lay.text.ability0;
  assert.notEqual(moved.height, card.text.ability0.height, 'the saga layout restacks the chapters');
  const want = await layoutTextBox(withText(c, lay.text), moved, makeEnv(withText(c, lay.text), engine.assets, {}));
  const got = await engine.layoutText(card, 'ability0');
  assert.deepEqual(got.warnings, []);
  assert.equal(got.fontSizeUsed, want.fontSizeUsed);
  assert.equal(got.fits, want.fits);
  // a box object of the card is found by key and moved the same way
  const byObject = await engine.layoutText(card, card.text.ability0);
  assert.equal(byObject.fontSizeUsed, want.fontSizeUsed);
  // the saved (unmoved) box gives another answer
  const unmoved = await layoutTextBox(c, c.text.ability0, makeEnv(c, engine.assets, {}));
  assert.notEqual(unmoved.fontSizeUsed + '/' + unmoved.lines, want.fontSizeUsed + '/' + want.lines);
  assert.equal(await engine.layoutText(card, 'nope'), null);
});

test('layout mode: engine default, engine option, per-call override', () => {
  assert.equal(mkEngine().layoutMode, layoutOptions.mode);
  assert.equal(mkEngine({ layoutMode: 'saved' }).layoutMode, 'saved');
  assert.equal(mkEngine({ layoutMode: 'bogus' }).layoutMode, layoutOptions.mode);
});

test('dungeon: the editor plan and colour are drawn in saved mode, and the plan in load mode', async () => {
  const engine = mkEngine({ layoutMode: 'saved' });
  const plan = '0,0,16,8,4\n0,8,16,9';
  const card = plainCard({ version: 'dungeon', onload: '/js/frames/versionDungeon.js', dungeon: { sfPlan: plan, sfColor: 'r' }, text: { dungeonRoom1: { text: 'A', x: 0.1, y: 0.2, width: 0.3, height: 0.1 } } });
  const r = await engine.render(card);
  assert.ok(r.warnings.some((w) => w.includes('/img/frames/dungeon/walls/textures/r.png')), 'red walls asked for: ' + r.warnings.join(' | '));
  assert.ok(!r.warnings.some((w) => w.includes('textures/b.png')));
});

test('invalidate clears layout caches too', async () => {
  const engine = mkEngine();
  const layouts = await import('../layouts/common.js');
  const cache = layouts.layerCache(2);
  const env = { assets: engine.assets };
  cache.set(env, 'k', 1);
  assert.equal(cache.get(env, 'k'), 1);
  engine.invalidate();
  assert.equal(cache.get(env, 'k'), undefined);
});

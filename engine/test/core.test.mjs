// Unit tests for the engine core's pure parts: paths, fonts table, card defaults, envelopes,
// frame geometry and signatures, SVG stretching, HSL. Run: node --test engine/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { normalizePath, parseFontFaces, fontUrlToPath, fontKey, isBlankPath, createAssets } from '../assets.js';
import {
  normalizeCard,
  readEnvelope,
  writeEnvelope,
  envelopeToJSON,
  isCardLike,
  CARD_DEFAULTS,
  toNumber,
} from '../card-model.js';
import {
  frameGeometry,
  layerRect,
  maskRect,
  cropRect,
  layerSignature,
  stackSignature,
  prePTIndex,
  applySvgStretch,
  adjustHSL,
  makeInterner,
  hasHSL,
} from '../frames.js';

// ------------------------------------------------------------------------------------- paths
test('normalizePath: own absolute addresses become /img/...', () => {
  const want = '/img/frames/m15/regular/m15FrameW.png';
  for (const p of [
    'cc://app/img/frames/m15/regular/m15FrameW.png',
    'https://drazzurr.github.io/spellforge-phone/img/frames/m15/regular/m15FrameW.png',
    'https://drazzurr.github.io/img/frames/m15/regular/m15FrameW.png',
    'https://cardconjurer.com/img/frames/m15/regular/m15FrameW.png',
    'https://www.cardconjurer.app/img/frames/m15/regular/m15FrameW.png',
    '//cardconjurer.com/img/frames/m15/regular/m15FrameW.png',
    'http://localhost:8080/__ref/img/frames/m15/regular/m15FrameW.png',
    'http://127.0.0.1:5000/img/frames/m15/regular/m15FrameW.png',
    'https://raw.githubusercontent.com/joshbirnholz/cardconjurer/50961f6/img/frames/m15/regular/m15FrameW.png',
    'https://cdn.jsdelivr.net/gh/joshbirnholz/cardconjurer@50961f6/img/frames/m15/regular/m15FrameW.png',
    'img/frames/m15/regular/m15FrameW.png',
    './img/frames/m15/regular/m15FrameW.png',
    '../../img/frames/m15/regular/m15FrameW.png',
    '/img/frames/m15/regular/m15FrameW.png',
    '  /img/frames/m15/regular/m15FrameW.png  ',
    'https://drazzurr.github.io/spellforge-phone/img/frames/m15/regular/m15FrameW.png?v=3',
  ]) {
    assert.equal(normalizePath(p), want, p);
  }
});

test('normalizePath: fonts, foreign URLs, data/blob, other own paths', () => {
  assert.equal(normalizePath('cc://app/fonts/beleren-b.ttf'), '/fonts/beleren-b.ttf');
  assert.equal(normalizePath('fonts/mplantin.ttf'), '/fonts/mplantin.ttf');
  assert.equal(normalizePath('https://example.com/img/art.png'), 'https://example.com/img/art.png');
  assert.equal(normalizePath('https://cdn.jsdelivr.net/npm/keyrune/svg/dom.svg'), 'https://cdn.jsdelivr.net/npm/keyrune/svg/dom.svg');
  assert.equal(normalizePath('data:image/png;base64,AAAA/img/x'), 'data:image/png;base64,AAAA/img/x');
  assert.equal(normalizePath('blob:https://drazzurr.github.io/1234'), 'blob:https://drazzurr.github.io/1234');
  assert.equal(normalizePath('cc://app/js/frames/versionSaga.js'), '/js/frames/versionSaga.js');
  assert.equal(normalizePath('https://drazzurr.github.io/other/page.html'), 'https://drazzurr.github.io/other/page.html');
  assert.equal(normalizePath(undefined), '');
  assert.equal(normalizePath(''), '');
  assert.equal(normalizePath('https://my.host/img/x.png', { ownHosts: ['my.host'] }), '/img/x.png');
});

test('normalizePath: missing upstream frames map to existing ones', () => {
  assert.equal(normalizePath('/img/frames/m15/borderless/m15GenericShowcaseFrameV.png'), '/img/frames/m15/borderless/m15GenericShowcaseFrameA.png');
  assert.equal(normalizePath('cc://app/img/frames/m15/innerCrowns/new/fullart/w.png'), '/img/frames/m15/innerCrowns/new/nyx/w.png');
});

test('isBlankPath', () => {
  assert.equal(isBlankPath('/img/blank.png'), true);
  assert.equal(isBlankPath('https://drazzurr.github.io/spellforge-phone/img/blank.png'), true);
  assert.equal(isBlankPath(undefined), true);
  assert.equal(isBlankPath('/img/blank2.png'), false);
  assert.equal(isBlankPath('/img/frames/x.png'), false);
});

// ------------------------------------------------------------------------------------- fonts
test('parseFontFaces reads Card Conjurer style CSS', () => {
  const css = `/* c */ @font-face {\n\tfont-family: belerenb;\n\tsrc: url("../fonts/beleren-b.ttf") format('truetype');\n}
  @font-face { font-family: 'Palatino'; src: url('../fonts/Palatino Font.ttf') format('truetype'); font-weight: 700; }
  @font-face { font-family: "x"; src: local(x), url(../fonts/x.woff2) format("woff2"), url(../fonts/x.ttf); }
  @font-face { src: url(../fonts/nofamily.ttf); }
  .a { color: red; }`;
  const f = parseFontFaces(css);
  assert.equal(f.length, 3);
  assert.deepEqual(f[0], { family: 'belerenb', urls: ['/fonts/beleren-b.ttf'], descriptors: {} });
  assert.deepEqual(f[1], { family: 'Palatino', urls: ['/fonts/Palatino Font.ttf'], descriptors: { weight: '700' } });
  assert.deepEqual(f[2].urls, ['/fonts/x.woff2', '/fonts/x.ttf']);
});

test('parseFontFaces on the real Card Conjurer stylesheet (when present)', (t) => {
  const p = '/home/claude/joshbirnholz/cardconjurer/css/style-9.css';
  if (!fs.existsSync(p)) return t.skip('no Card Conjurer copy');
  const f = parseFontFaces(fs.readFileSync(p, 'utf8'));
  assert.ok(f.length >= 50, 'found ' + f.length);
  const names = new Set(f.map((x) => x.family));
  for (const n of ['belerenb', 'belerenbsc', 'mplantin', 'mplantini', 'matrix', 'gothammedium', 'gothambold']) assert.ok(names.has(n), n);
  for (const x of f) for (const u of x.urls) assert.ok(u.startsWith('/fonts/'), u);
});

test('fontUrlToPath / fontKey', () => {
  assert.equal(fontUrlToPath('../fonts/a.ttf'), '/fonts/a.ttf');
  assert.equal(fontUrlToPath('fonts/a.ttf'), '/fonts/a.ttf');
  assert.equal(fontUrlToPath('/fonts/a.ttf'), '/fonts/a.ttf');
  assert.equal(fontUrlToPath('data:font/ttf;base64,AA'), 'data:font/ttf;base64,AA');
  assert.equal(fontKey('"Beleren B", serif'), 'beleren b');
  assert.equal(fontKey('MPlantin'), 'mplantin');
});

test('createAssets: font table from CSS, unknown fonts resolve, images cached with warnings', async () => {
  const calls = [];
  const fetchStub = async (u) => {
    calls.push(u);
    return { ok: false, status: 404, text: async () => '', blob: async () => null, arrayBuffer: async () => new ArrayBuffer(0) };
  };
  const assets = createAssets({
    resolveAsset: (p) => 'https://assets.test' + p,
    fontCss: '@font-face{font-family:belerenb;src:url("../fonts/beleren-b.ttf")}',
    fetch: fetchStub,
    warn: () => {},
  });
  await assets.ready();
  assert.equal(assets.hasFont('belerenb'), true);
  assert.equal(assets.hasFont('BelerenB'), true);
  assert.equal(assets.hasFont('nope'), false);
  await assets.ensureFont('nope'); // system font: resolves at once
  assert.equal(assets.url('cc://app/img/x.png'), 'https://assets.test/img/x.png');
  assert.equal(assets.url('data:image/png;base64,AA'), 'data:image/png;base64,AA');

  const warnings = [];
  const a = await assets.image('/img/missing.png', (m) => warnings.push(m));
  const b = await assets.image('cc://app/img/missing.png', (m) => warnings.push(m));
  assert.equal(a, null);
  assert.equal(b, null);
  assert.equal(calls.filter((u) => u.endsWith('/img/missing.png')).length, 1, 'one fetch per URL');
  assert.equal(warnings.length, 2, 'each caller is told');

  let heard;
  assets.onInvalidate((p) => (heard = p));
  assets.invalidate('cc://app/img/missing.png');
  assert.equal(heard, '/img/missing.png');
  await assets.image('/img/missing.png', () => {});
  assert.equal(calls.filter((u) => u.endsWith('/img/missing.png')).length, 2, 'refetched after invalidate');
});

test('createAssets: font CSS fetched once when not given; failure does not reject', async () => {
  let n = 0;
  const assets = createAssets({
    fetch: async () => {
      n++;
      throw new Error('offline');
    },
    warn: () => {},
  });
  await assets.ready();
  await assets.ready();
  assert.equal(n, 1);
});

// ------------------------------------------------------------------------------------- card model
test('normalizeCard: defaults, no mutation, unknown fields kept, numeric strings', () => {
  const input = { artRotate: '0', artZoom: '1.5', marginX: '', frames: [{ name: 'x', src: '/img/a.png' }], sfKey: 'k', custom: { a: 1 }, text: { title: { text: 'A' } } };
  const snapshot = JSON.stringify(input);
  const c = normalizeCard(input);
  assert.equal(JSON.stringify(input), snapshot, 'input untouched');
  assert.equal(c.artRotate, 0);
  assert.equal(c.artZoom, 1.5);
  assert.equal(c.marginX, 0);
  assert.equal(c.width, 2010);
  assert.equal(c.height, 2814);
  assert.equal(c.watermarkLeft, 'none');
  assert.equal(c.watermarkOpacity, 0.4);
  assert.equal(c.version, '');
  assert.deepEqual(c.manaSymbols, []);
  assert.equal(c.sfKey, 'k');
  assert.equal(c.custom, input.custom, 'nested objects shared, not copied');
  assert.equal(c.frames, input.frames);
  assert.equal(normalizeCard(c), c, 'idempotent');
  assert.equal(JSON.stringify(normalizeCard({ a: 1 })).includes('NORMALIZED'), false);
});

test('normalizeCard: bad values and envelopes', () => {
  const c = normalizeCard({ width: 'abc', height: -5, frames: 'nope', text: null, version: null, artRotate: 'x' });
  assert.equal(c.width, 2010);
  assert.equal(c.height, 2814);
  assert.deepEqual(c.frames, []);
  assert.deepEqual(c.text, {});
  assert.equal(c.version, '');
  assert.equal(c.artRotate, 0);
  assert.equal(normalizeCard({ format: 'spellforge-card', version: 1, card: { width: 2814, height: 2010, landscape: true } }).width, 2814);
  assert.equal(normalizeCard(null).width, 2010);
  assert.equal(toNumber(' 12.5 '), 12.5);
  assert.equal(toNumber(''), undefined);
  assert.equal(toNumber('1e3'), 1000);
});

test('readEnvelope: every file shape', () => {
  const card = { width: 2010, height: 2814, frames: [], text: {}, sfDFC: { other: { frames: [] } }, unknownField: 7 };
  const v1 = readEnvelope(JSON.stringify({ format: 'spellforge-card', version: 1, savedAt: 'x', engine: { name: 'cardconjurer', ref: 'abc' }, card }));
  assert.equal(v1.length, 1);
  assert.equal(v1[0].source, 'sfcard-v1');
  assert.deepEqual(v1[0].card, card);
  assert.equal(v1[0].engine.ref, 'abc');
  const v2 = readEnvelope({ format: 'spellforge-card', version: 2, card });
  assert.equal(v2[0].source, 'sfcard-v2');
  const cc = readEnvelope([{ key: 'A', data: card }, { key: 'B', data: { ...card, version: 'm15Regular' } }, { key: 'C', data: null }]);
  assert.deepEqual(cc.map((e) => [e.key, e.source]), [['A', 'cardconjurer'], ['B', 'cardconjurer']]);
  const bare = readEnvelope('﻿' + JSON.stringify(card));
  assert.equal(bare[0].source, 'card');
  assert.equal(bare[0].card.unknownField, 7);
  const list = readEnvelope([card, { format: 'spellforge-card', version: 2, card }]);
  assert.equal(list.length, 2);
  assert.throws(() => readEnvelope('{nope'), /invalid JSON/);
  assert.throws(() => readEnvelope({ hello: 1 }), /No card/);
  assert.throws(() => readEnvelope([]), /No card/);
});

test('writeEnvelope / envelopeToJSON', () => {
  const card = { frames: [{ name: 'a', src: '/img/a.png', image: { fake: true }, masks: [{ src: '/m.png', image: {} }] }], text: { t: { text: 'x', image: 'kept' } } };
  const env = writeEnvelope(card, { savedAt: new Date('2026-01-02T03:04:05Z') });
  assert.equal(env.format, 'spellforge-card');
  assert.equal(env.version, 2);
  assert.equal(env.engine.name, 'spellforge');
  assert.equal(env.savedAt, '2026-01-02T03:04:05.000Z');
  assert.equal(env.card, card, 'card not copied');
  const back = JSON.parse(envelopeToJSON(card, { savedAt: 'x' }));
  assert.equal('image' in back.card.frames[0], false);
  assert.equal('image' in back.card.frames[0].masks[0], false);
  assert.equal(back.card.text.t.image, 'kept', 'string fields named image kept');
  assert.equal(readEnvelope(envelopeToJSON(card))[0].source, 'sfcard-v2');
  assert.equal(isCardLike(card), true);
  assert.equal(isCardLike({ format: 'spellforge-card', card }), false);
});

test('CARD_DEFAULTS match the old editor starting card', () => {
  assert.equal(CARD_DEFAULTS.artSource, '/img/blank.png');
  assert.equal(CARD_DEFAULTS.watermarkRight, 'none');
  assert.ok(Object.isFrozen(CARD_DEFAULTS));
});

// ------------------------------------------------------------------------------------- frames
const G = frameGeometry(normalizeCard({}));

test('frameGeometry with margins', () => {
  const g = frameGeometry(normalizeCard({ marginX: 0.044, marginY: 1 / 35 }));
  assert.equal(g.W, Math.round(2010 * 1.088));
  assert.equal(g.H, Math.round(2814 * (1 + 2 / 35)));
  assert.deepEqual([G.W, G.H], [2010, 2814]);
});

test('layerRect: no bounds = whole card, zero size = whole card', () => {
  assert.deepEqual(layerRect({}, G), { x: 0, y: 0, w: 2010, h: 2814 });
  assert.deepEqual(layerRect({ bounds: { x: 0.7573, y: 0.8848, width: 0.188, height: 0.0733 } }, G), {
    x: Math.round(0.7573 * 2010),
    y: Math.round(0.8848 * 2814),
    w: Math.round(0.188 * 2010),
    h: Math.round(0.0733 * 2814),
  });
  assert.deepEqual(layerRect({ bounds: { x: 0.1, width: 0 } }, G), { x: 201, y: 0, w: 2010, h: 2814 });
  const gm = frameGeometry(normalizeCard({ marginX: 0.044, marginY: 1 / 35 }));
  assert.equal(layerRect({}, gm).x, Math.round(0.044 * 2010));
});

test('maskRect follows a moved/resized layer', () => {
  // unmoved: masks cover the card
  assert.deepEqual(maskRect({ bounds: { x: 0.2, y: 0.3, width: 0.5, height: 0.5 } }, G), { x: 0, y: 0, w: 2010, h: 2814 });
  // moved right by 0.1 from its original bounds
  const r = maskRect({ bounds: { x: 0.3, y: 0.3, width: 0.5, height: 0.5 }, ogBounds: { x: 0.2, y: 0.3, width: 0.5, height: 0.5 } }, G);
  assert.equal(r.x, Math.round(0.1 * 2010));
  assert.equal(r.y, 0);
  // scaled x2 around the original
  const s = maskRect({ bounds: { x: 0.2, y: 0.3, width: 1, height: 0.5 }, ogBounds: { x: 0.2, y: 0.3, width: 0.5, height: 0.5 } }, G);
  assert.equal(s.w, 4020);
  assert.equal(s.x, Math.round((0.2 - 0.2 - 0.2 * (2 - 1)) * 2010));
});

test('cropRect', () => {
  assert.deepEqual(cropRect({ x: -10, y: -10, w: 30, h: 30 }, 100, 100), { x: 0, y: 0, w: 20, h: 20 });
  assert.deepEqual(cropRect({ x: 50, y: 50, w: -20, h: 10 }, 100, 100), { x: 30, y: 50, w: 20, h: 10 });
  assert.equal(cropRect({ x: 200, y: 0, w: 10, h: 10 }, 100, 100), null);
  assert.equal(cropRect({ x: 0, y: 0, w: 0, h: 10 }, 100, 100), null);
});

test('layerSignature: what changes it and what does not', () => {
  const base = { name: 'White Frame', src: '/img/frames/m15/regular/m15FrameW.png', masks: [{ src: '/img/frames/m15/regular/m15MaskRules.png', name: 'Rules' }] };
  const s0 = layerSignature(base, G);
  assert.equal(layerSignature({ ...base, opacity: 50, erase: true, mode: 'multiply', name: 'Other' }, G), s0, 'draw-time options excluded');
  assert.equal(layerSignature({ ...base, src: 'cc://app/img/frames/m15/regular/m15FrameW.png' }, G), s0, 'path normalized');
  for (const changed of [
    { src: '/img/frames/m15/regular/m15FrameU.png' },
    { masks: [] },
    { masks: [{ src: '/img/frames/m15/regular/m15MaskType.png' }] },
    { bounds: { x: 0.1 } },
    { colorOverlayCheck: true, colorOverlay: '#ff0000' },
    { hslHue: '0' },
    { preserveAlpha: true },
    { stretch: [{ name: 'a', targets: [1], change: [0, 0.01] }] },
  ]) {
    assert.notEqual(layerSignature({ ...base, ...changed }, G), s0, JSON.stringify(changed));
  }
  assert.equal(layerSignature({ ...base, colorOverlay: '#ff0000' }, G), s0, 'overlay colour without the check is ignored');
  const gm = frameGeometry(normalizeCard({ width: 2814, height: 2010 }));
  assert.notEqual(layerSignature(base, gm), s0, 'card size matters');
  const longSrc = 'data:image/png;base64,' + 'A'.repeat(5000);
  const idOf = makeInterner();
  const a = layerSignature({ ...base, src: longSrc }, G, idOf);
  assert.ok(a.length < 400, 'long data URLs interned');
  assert.equal(layerSignature({ ...base, src: longSrc }, G, idOf), a);
  assert.notEqual(layerSignature({ ...base, src: longSrc + 'B' }, G, idOf), a);
});

test('stackSignature includes opacity/mode/erase and order', () => {
  const f1 = { src: '/img/a.png' };
  const f2 = { src: '/img/b.png' };
  const idOf = makeInterner();
  const s = (frames) => stackSignature(normalizeCard({ frames }), G, 0, frames.length, idOf);
  assert.notEqual(s([f1, f2]), s([f2, f1]));
  assert.notEqual(s([f1]), s([{ ...f1, opacity: 20 }]));
  assert.notEqual(s([f1]), s([{ ...f1, erase: true }]));
  assert.notEqual(s([f1]), s([{ ...f1, mode: 'color' }]));
  assert.equal(s([f1]), s([{ ...f1 }]));
});

test('prePTIndex finds the lowest-drawn Power/Toughness layer', () => {
  assert.equal(prePTIndex({ frames: [{ name: 'White Power/Toughness' }, { name: 'Frame' }, { name: 'Green Power/Toughness' }, { name: 'Border' }] }), 2);
  assert.equal(prePTIndex({ frames: [{ name: 'Frame' }, {}] }), -1);
  assert.equal(prePTIndex({}), -1);
});

test('hasHSL uses form-value truthiness', () => {
  assert.equal(hasHSL({}), false);
  assert.equal(hasHSL({ hslHue: 0, hslSaturation: 0 }), false);
  assert.equal(hasHSL({ hslHue: '0' }), true);
});

test('applySvgStretch moves the named path commands', () => {
  const svg = '<svg><path id="type" d="M10,20L30,40C1,2 3,4 5,6L50,60Z" style="fill:red"/></svg>';
  const g = { width: 1000, height: 2000 };
  const out = applySvgStretch(svg, [{ name: 'type', targets: [1, -3], change: [0.01, 0.005] }], g);
  // segment 1 (L30,40) moves +10,+10; segment 3 (L50,60) moves -10,-10; C (segment 2) untouched
  assert.equal(out, '<svg><path id="type" d="M10,20L40,50C1,2 3,4 5,6L40,50Z" style="fill:red"/></svg>');
  const c = applySvgStretch(svg, [{ name: 'type', targets: [2], change: [0.001, 0] }], g);
  assert.ok(c.includes('C2,2 4,4 6,6'), c);
  assert.equal(applySvgStretch(svg, [{ name: 'missing', targets: [1], change: [1, 1] }], g), svg);
  assert.equal(applySvgStretch(svg, [], g), svg);
});

test('adjustHSL: zero shift keeps colours, hue shift rotates, alpha untouched', () => {
  const px = new Uint8ClampedArray([255, 0, 0, 255, 12, 200, 99, 128, 0, 0, 0, 0, 255, 255, 255, 10]);
  const same = new Uint8ClampedArray(px);
  adjustHSL(same, '0', '0', '0');
  assert.deepEqual([...same], [...px]);
  const shifted = new Uint8ClampedArray(px);
  adjustHSL(shifted, 120, 0, 0);
  assert.deepEqual([...shifted.slice(0, 4)], [0, 255, 0, 255]);
  assert.equal(shifted[7], 128);
  const neg = new Uint8ClampedArray([255, 0, 0, 255]);
  adjustHSL(neg, -120, 0, 0);
  assert.deepEqual([...neg], [0, 0, 255, 255]);
  const light = new Uint8ClampedArray([100, 100, 100, 255]);
  adjustHSL(light, 0, 0, 100);
  assert.deepEqual([...light], [255, 255, 255, 255]);
  const sat = new Uint8ClampedArray([200, 100, 100, 255]);
  adjustHSL(sat, 0, -100, 0);
  assert.equal(sat[0], sat[1]);
  assert.equal(sat[1], sat[2]);
});

// ------------------------------------------------------------------------------------- render helpers
test('render field round trips (skipped until text/ and layouts/ modules exist)', async (t) => {
  let mod;
  try {
    mod = await import('../render.js');
  } catch (e) {
    return t.skip('render.js dependencies missing: ' + e.message);
  }
  const { fieldPosition, fieldZoom, makeEnv } = mod;
  assert.equal(fieldPosition(0.0767, 0, 2010), Math.round(0.0767 * 2010));
  assert.equal(fieldPosition(0.1, 0.044, 2010), Math.round((0.1 + 0.044) * 2010));
  assert.equal(fieldPosition('0.25', 0, 2814), Math.round(0.25 * 2814));
  assert.equal(fieldZoom(0.5523), (0.5523 * 100) / 100);
  assert.equal(fieldZoom('x'), 0);
  const env = makeEnv(normalizeCard({ marginX: 0.044, marginY: 1 / 35 }), { makeCanvas: () => null });
  assert.equal(env.W, Math.round(2010 * 1.088));
  assert.equal(env.x(0), Math.round(0.044 * 2010));
  assert.equal(env.w(1), 2010);
  assert.equal(env.y(0.5), Math.round((0.5 + 1 / 35) * 2814));
  assert.equal(typeof env.warn, 'function');
});

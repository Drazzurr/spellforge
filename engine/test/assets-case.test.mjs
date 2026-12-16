// Frame files that Card Conjurer's auto-frame names in upper case are found in lower case.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { caseVariants, createAssets } from '../assets.js';

test('caseVariants: file name first, then the whole path; nothing for data, URLs or lower case', () => {
  assert.deepEqual(caseVariants('/img/frames/etched/regular/holo/W.png'), ['/img/frames/etched/regular/holo/w.png']);
  assert.deepEqual(caseVariants('/img/Frames/m15/ub/pt/M.png'), ['/img/Frames/m15/ub/pt/m.png', '/img/frames/m15/ub/pt/m.png']);
  assert.deepEqual(caseVariants('/img/frames/m15/regular/m15FrameW.png'), ['/img/frames/m15/regular/m15framew.png']);
  assert.deepEqual(caseVariants('/img/frames/a.png'), []);
  assert.deepEqual(caseVariants('data:image/png;base64,AA'), []);
  assert.deepEqual(caseVariants('https://example.com/A.png'), []);
});

test('image(): a missing upper-case name loads its lower-case file, with no warning', async () => {
  const asked = [];
  const fetch = async (u) => {
    asked.push(u);
    return u.endsWith('/holo/w.png') ? { ok: true, status: 200, blob: async () => 'blob' } : { ok: false, status: 404 };
  };
  const hadImage = 'Image' in globalThis;
  const saved = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async (b) => ({ bitmap: b });
  try {
    if (hadImage) return; // node has no Image; the bitmap loader is what runs here
    const warnings = [];
    const assets = createAssets({ fetch, warn: (m) => warnings.push(m) });
    const img = await assets.image('/img/frames/etched/regular/holo/W.png', (m) => warnings.push(m));
    assert.deepEqual(img, { bitmap: 'blob' });
    assert.deepEqual(asked, ['/img/frames/etched/regular/holo/W.png', '/img/frames/etched/regular/holo/w.png']);
    assert.equal(warnings.length, 0);
    const none = await assets.image('/img/frames/nothing/X.png', (m) => warnings.push(m));
    assert.equal(none, null);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /X\.png/);
  } finally {
    globalThis.createImageBitmap = saved;
  }
});

test('text(): same fallback for reshaped SVG frames', async () => {
  const fetch = async (u) => (u.endsWith('/f.svg') ? { ok: true, status: 200, text: async () => '<svg/>' } : { ok: false, status: 404 });
  const assets = createAssets({ fetch });
  assert.equal(await assets.text('/img/frames/F.svg'), '<svg/>');
  await assert.rejects(assets.text('/img/frames/G.svg'), /404/);
});

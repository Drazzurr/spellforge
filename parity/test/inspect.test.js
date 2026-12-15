'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const png = require('../lib/png');
const { inspectGolden } = require('../lib/inspect');

function card(w, h, alpha) {
  const data = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) { data[i * 4] = 200; data[i * 4 + 3] = alpha(i % w, Math.floor(i / w)); }
  return png.encode({ width: w, height: h, data });
}

test('a blank reference is caught, a drawn one passes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parity-inspect-'));
  fs.writeFileSync(path.join(dir, 'drawn.png'), card(20, 28, (x, y) => (x === 0 && y === 0 ? 0 : 255)));
  fs.writeFileSync(path.join(dir, 'blank.png'), card(20, 28, (x, y) => (y === 0 ? 255 : 0)));
  fs.writeFileSync(path.join(dir, 'capture.json'), JSON.stringify({ cards: [{ key: 'drawn', file: 'drawn.png' }, { key: 'blank', file: 'blank.png', missingAssets: ['img/x/W.png'] }, { key: 'gone', error: 'timed out' }] }));
  const { rows } = inspectGolden(dir);
  const by = Object.fromEntries(rows.map((r) => [r.key, r]));
  assert.equal(by.drawn.status, 'ok');
  assert.equal(by.blank.status, 'blank');
  assert.deepEqual(by.blank.missingAssets, ['img/x/W.png']);
  assert.equal(by.gone.status, 'missing');
});

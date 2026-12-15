'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const { build, out } = require('../src-tauri/scripts/gen-extras');

test('src-tauri/extras.json matches src/assets/extras.js (run node src-tauri/scripts/gen-extras.js)', () => {
  assert.strictEqual(fs.readFileSync(out, 'utf8'), build());
});

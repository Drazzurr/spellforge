'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const { build, out } = require('../src-tauri/scripts/gen-extras');

test('src-tauri/extras.json matches src/assets/extras.js (run node src-tauri/scripts/gen-extras.js)', () => {
  // Compared as data: Windows checkouts can turn line endings into CRLF.
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(out, 'utf8')), JSON.parse(build()));
});

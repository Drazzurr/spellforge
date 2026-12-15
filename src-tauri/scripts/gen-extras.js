'use strict';
/** Writes src-tauri/extras.json from src/assets/extras.js, so the Rust app serves the same extra assets. */
const fs = require('node:fs');
const path = require('node:path');
const extras = require('../../src/assets/extras');

function build() {
  const sources = {};
  for (const [name, s] of Object.entries(extras.SOURCES)) sources[name] = s.files ? { files: s.files } : { mirrors: s.mirrors };
  return `${JSON.stringify({ catalog: extras.catalog(), sources }, null, 2)}\n`;
}
const out = path.join(__dirname, '..', 'extras.json');
if (require.main === module) fs.writeFileSync(out, build());
module.exports = { build, out };

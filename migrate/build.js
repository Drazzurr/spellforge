'use strict';
/**
 * Copies the migration into a web build: node migrate/build.js <folder>
 * Writes codec.js, guard.js, legacy-web.js, migrate.js, zip.js, backup.js, autorun.js and check.html there.
 * Load the five scripts in that order, then call SpellforgeMigrate.start() on launch and
 * SpellforgeMigrate.panel(element) in Settings. check.html is a standalone status page.
 */
const fs = require('node:fs');
const path = require('node:path');

const out = process.argv[2];
if (!out) {
  console.error('usage: node migrate/build.js <output folder>');
  process.exit(1);
}
fs.mkdirSync(out, { recursive: true });
const FILES = ['codec.js', 'guard.js', 'legacy-web.js', 'migrate.js', 'zip.js', 'backup.js', 'autorun.js'];
for (const f of FILES) fs.copyFileSync(path.join(__dirname, 'src', f), path.join(out, f));
fs.copyFileSync(path.join(__dirname, 'page', 'check.html'), path.join(out, 'check.html'));
console.log(`migration copied to ${out}: ${FILES.length} scripts and check.html`);
module.exports = { FILES };

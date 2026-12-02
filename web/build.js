'use strict';
/**
 * Builds the phone web app into web/dist/: Spellforge's own files only.
 * Card Conjurer is never copied here; the service worker downloads it on the phone.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PINNED_REF } = require('../src/main/cc-manager');

const root = path.join(__dirname, '..');
const src = path.join(__dirname, 'src');
const dist = path.join(__dirname, 'dist');

fs.rmSync(dist, { recursive: true, force: true });
fs.cpSync(src, dist, { recursive: true });
fs.rmSync(path.join(dist, 'inject'), { recursive: true, force: true });

const own = path.join(dist, '__spellforge');
fs.mkdirSync(path.join(own, 'vendor'), { recursive: true });
for (const f of ['bridge-early.js', 'bridge.js', 'bridge.css']) fs.copyFileSync(path.join(root, 'src', 'inject', f), path.join(own, f));
for (const f of ['host.js', 'host.css']) fs.copyFileSync(path.join(src, 'inject', f), path.join(own, f));
fs.copyFileSync(path.join(root, 'src', 'presets', 'presets.json'), path.join(own, 'presets.json'));
fs.copyFileSync(require.resolve('jszip/dist/jszip.min.js'), path.join(own, 'vendor', 'jszip.min.js'));
fs.writeFileSync(path.join(dist, '.nojekyll'), '');

const files = [];
const walk = (rel) => {
  for (const e of fs.readdirSync(path.join(dist, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(r);
    else if (r !== 'sw.js' && !r.startsWith('.')) files.push(r);
  }
};
walk('');
files.sort();
const hash = crypto.createHash('sha256');
for (const f of files) hash.update(f).update(fs.readFileSync(path.join(dist, f)));
const version = hash.digest('hex').slice(0, 12);

const swPath = path.join(dist, 'sw.js');
const sw = fs
  .readFileSync(swPath, 'utf8')
  .replace('__CC_REF__', PINNED_REF)
  .replace('__SHELL_VERSION__', version)
  .replace('__SHELL_FILES__', JSON.stringify(files));
fs.writeFileSync(swPath, sw);
console.log(`web/dist built: ${files.length} files, shell ${version}, Card Conjurer ${PINNED_REF.slice(0, 7)}`);

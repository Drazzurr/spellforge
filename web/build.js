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
fs.copyFileSync(path.join(root, 'src', 'assets', 'extras.js'), path.join(own, 'extras.js'));
for (const f of ['ui.css', 'ui.js', 'myframes.js', 'faces.js', 'tts.js', 'sets.js', 'reminders.js', 'decks.js', 'shell-head.html', 'shell-tail.html', 'theme.css', 'studio-core.js', 'studio-store.js', 'dash.js', 'dash-screens.js', 'dash.css', 'home-desktop.js', 'help.js']) {
  const from = path.join(root, 'src', 'ui', f);
  if (fs.existsSync(from)) fs.copyFileSync(from, path.join(own, f));
}
fs.mkdirSync(path.join(own, 'fonts'), { recursive: true });
for (const f of ['manrope.woff2', 'Manrope-OFL.txt']) fs.copyFileSync(path.join(root, 'src', 'ui', 'fonts', f), path.join(own, 'fonts', f));
fs.copyFileSync(require.resolve('jszip/dist/jszip.min.js'), path.join(own, 'vendor', 'jszip.min.js'));
fs.writeFileSync(path.join(dist, '.nojekyll'), '');
// Where the phone app lives now and where it used to live (see move.js). Same build for both sites.
const MOVE = { old: process.env.SF_MOVE_OLD ?? 'https://drazzurr.github.io/spellforge-phone/', new: process.env.SF_MOVE_NEW ?? '' };
fs.writeFileSync(path.join(own, 'move-config.js'), `window.SPELLFORGE_MOVE = ${JSON.stringify(MOVE)};\n`);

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

// Card Conjurer's site stylesheet holds the card fonts' @font-face rules; the service worker
// extracts just those, so it needs the stylesheet's current name.
const ccFiles = JSON.parse(fs.readFileSync(path.join(src, 'cc-index.json'), 'utf8')).files.map(([p]) => p);
const ccStyle = ccFiles.filter((p) => /^css\/style-\d+\.css$/.test(p)).sort((a, b) => parseInt(a.slice(10)) - parseInt(b.slice(10))).pop() || 'css/style-9.css';

const swPath = path.join(dist, 'sw.js');
const sw = fs
  .readFileSync(swPath, 'utf8')
  .replace('__CC_REF__', PINNED_REF)
  .replace('__SHELL_VERSION__', version)
  .replace('__CC_STYLE__', ccStyle)
  .replace('__SHELL_FILES__', JSON.stringify(files));
fs.writeFileSync(swPath, sw);
console.log(`web/dist built: ${files.length} files, shell ${version}, Card Conjurer ${PINNED_REF.slice(0, 7)}`);

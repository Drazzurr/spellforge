'use strict';
/**
 * Builds the phone web app with the new editor + new engine into web-next/dist/.
 *
 *   BASE=/spellforge-phone/next/ node web-next/build.js      the test version (default)
 *   MAIN=1 node web-next/build.js                            the main app, at /spellforge-phone/
 *
 * MAIN=1 builds it to replace the old web app at its own address (BASE defaults to
 * /spellforge-phone/): the old app's name and install id are kept, the test-version wording and
 * "Delete this version's copy" are left out, and an editor opened before the first copy from the
 * old app's storage goes to the launcher first (which makes that copy).
 *
 * BASE is the folder the site is served from; it must match where dist/ is deployed.
 * Spellforge's own files only: Card Conjurer is never copied here, the service worker
 * downloads it on the device (or reads the live app's copy of it, read-only).
 *
 * The creator page is put together the way the desktop test app does it
 * (src-tauri/src/editor_page.rs): shell-head without Card Conjurer's main-1.js, the editor's
 * configuration and stylesheet, editor/creator.html, shell-tail's deferred scripts, then
 * bridge.js last. On the web the head also gets, in this order: __SF_BASE__, sfn-env.js (the
 * test version's own corner of the shared storage), the migration's codec.js and migrate.js,
 * next-store.js, the library snapshot (inserted by the service worker), host.js, bridge-early.js.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');
const src = path.join(__dirname, 'src');
const dist = path.resolve(process.env.OUT || path.join(__dirname, 'dist'));
const MAIN = process.env.MAIN === '1';
const BASE = normalizeBase(process.env.BASE || (MAIN ? '/spellforge-phone/' : '/spellforge-phone/next/'));
// The Card Conjurer revision the apps use (read from the file, so the build needs no packages).
const PINNED_REF = /const PINNED_REF = '([0-9a-f]{40})'/.exec(fs.readFileSync(path.join(root, 'src', 'main', 'cc-manager.js'), 'utf8'))?.[1];
if (!PINNED_REF) throw new Error('src/main/cc-manager.js: PINNED_REF not found');

function normalizeBase(b) {
  b = String(b).trim();
  if (!b.startsWith('/')) b = `/${b}`;
  if (!b.endsWith('/')) b += '/';
  if (!/^\/[A-Za-z0-9._~\-/]*$/.test(b) || b.includes('//') || /\/\.\.?\//.test(b)) throw new Error(`BASE must be a plain folder path like /spellforge-next/ (got ${JSON.stringify(b)})`);
  return b;
}

/** Same exclusions as src-tauri/build.rs: no tests, dev pages, tools, notes or package files. */
function skipped(rel) {
  const first = rel.split('/')[0];
  if (['test', 'dev', 'tools', 'node_modules'].includes(first)) return true;
  const name = rel.split('/').pop().toLowerCase();
  return name.endsWith('.md') || name === 'package.json' || name.startsWith('.');
}
function copyTree(from, to, rel = '') {
  for (const e of fs.readdirSync(path.join(from, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (skipped(r)) continue;
    if (e.isDirectory()) copyTree(from, to, r);
    else {
      fs.mkdirSync(path.dirname(path.join(to, r)), { recursive: true });
      fs.copyFileSync(path.join(from, r), path.join(to, r));
    }
  }
}

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });

// ------------------------------------------------------------------ the launcher (index.html)
for (const f of ['manifest.webmanifest', 'cc-index.json', 'app.css']) fs.copyFileSync(path.join(root, 'web', 'src', f), path.join(dist, f));
fs.cpSync(path.join(root, 'web', 'src', 'icons'), path.join(dist, 'icons'), { recursive: true });
fs.copyFileSync(path.join(src, 'index.html'), path.join(dist, 'index.html'));
fs.copyFileSync(path.join(src, 'app.js'), path.join(dist, 'app.js'));
fs.copyFileSync(path.join(src, 'next.css'), path.join(dist, 'next.css'));
if (!MAIN) {
  // Its own name and id, so a phone keeps it apart from the live app when both are installed.
  const m = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.webmanifest'), 'utf8'));
  m.name = 'Spellforge Test';
  m.short_name = 'SF Test';
  m.id = BASE;
  fs.writeFileSync(path.join(dist, 'manifest.webmanifest'), `${JSON.stringify(m, null, 2)}\n`);
}

// ------------------------------------------------------------------ Spellforge's own files
const own = path.join(dist, '__spellforge');
fs.mkdirSync(path.join(own, 'vendor'), { recursive: true });
for (const f of ['bridge-early.js', 'bridge.js', 'bridge.css']) fs.copyFileSync(path.join(root, 'src', 'inject', f), path.join(own, f));
for (const f of ['host.js', 'sfn-env.js', 'next-store.js']) fs.copyFileSync(path.join(src, 'inject', f), path.join(own, f));
fs.copyFileSync(path.join(root, 'web', 'src', 'inject', 'host.css'), path.join(own, 'host.css'));
fs.copyFileSync(path.join(root, 'src', 'presets', 'presets.json'), path.join(own, 'presets.json'));
fs.copyFileSync(path.join(root, 'src', 'assets', 'extras.js'), path.join(own, 'extras.js'));
// Sync stays off in the test version (migrate/README.md): sync-core.js and sync.js are left out
// (the MAIN build adds them, below).
for (const f of ['ui.css', 'ui.js', 'myframes.js', 'faces.js', 'tts.js', 'sets.js', 'reminders.js', 'engrave.js', 'fonts.js', 'decks.js', 'deck-stats.js', 'theme.css', 'studio-core.js', 'studio-store.js', 'dash.js', 'dash-screens.js', 'deck-screens.js', 'dash.css', 'home-desktop.js', 'help.js']) {
  fs.copyFileSync(path.join(root, 'src', 'ui', f), path.join(own, f));
}
fs.mkdirSync(path.join(own, 'fonts'), { recursive: true });
for (const f of ['manrope.woff2', 'Manrope-OFL.txt']) fs.copyFileSync(path.join(root, 'src', 'ui', 'fonts', f), path.join(own, 'fonts', f));
const jszip = require.resolve('jszip/dist/jszip.min.js', { paths: [root, path.join(root, 'test', 'web-next'), process.cwd()] });
fs.copyFileSync(jszip, path.join(own, 'vendor', 'jszip.min.js'));

// The new editor and engine (as the desktop test app bundles them).
copyTree(path.join(root, 'editor'), path.join(own, 'editor'));
copyTree(path.join(root, 'engine'), path.join(own, 'engine'));
const wasm = path.join(own, 'engine', 'wasm', 'spellforge_wasm_bg.wasm');
if (!fs.existsSync(wasm) || fs.readFileSync(wasm).subarray(0, 4).toString('latin1') !== '\0asm') throw new Error('engine/wasm/spellforge_wasm_bg.wasm is missing (build it with rust/build-wasm.sh)');

// The migration (reads the live app's storage, writes only spellforge-next) and its page.
const migrateDir = path.join(own, 'migrate');
fs.mkdirSync(migrateDir, { recursive: true });
for (const f of ['codec.js', 'guard.js', 'legacy-web.js', 'migrate.js', 'zip.js', 'backup.js', 'autorun.js']) fs.copyFileSync(path.join(root, 'migrate', 'src', f), path.join(migrateDir, f));
fs.copyFileSync(path.join(root, 'migrate', 'page', 'check.html'), path.join(migrateDir, 'check.html'));
fs.copyFileSync(path.join(src, 'migrate-runner.html'), path.join(migrateDir, 'runner.html'));

// ------------------------------------------------------------------ main app wording (MAIN=1)
// The test version's sources say "test version" and "main app"; as the main app they speak of
// "Spellforge" and "the older Spellforge app" (the old app's storage it copies from). Every
// change must hit, so a reworded source fails the build instead of shipping test wording.
if (MAIN) {
  const edit = (rel, pairs) => {
    const f = path.join(dist, rel);
    let t = fs.readFileSync(f, 'utf8');
    for (const [from, to] of pairs) {
      if (!t.includes(from)) throw new Error(`MAIN build: "${from}" not found in ${rel}`);
      t = t.split(from).join(to);
    }
    fs.writeFileSync(f, t);
  };
  // Deleting "this version's copy" would delete the main app's cards: not offered.
  edit('__spellforge/migrate/autorun.js', [["\n        <button type=\"button\" data-act=\"delete\">Delete this version's copy</button>", ''], ["el.querySelector('[data-act=\"delete\"]').addEventListener(", "el.querySelector('[data-act=\"delete\"]')?.addEventListener("]]);
  edit('app.js', [
    [", Delete this version\\'s copy'", "'"],
    // As the main app, Sync is on offer again (Settings > Sync, from sync.js below): no "off" row.
    ["\n      rows.push({ icon: 'info', label: 'This is the test version', sub: 'It copies your cards from the main Spellforge app on this device and never changes them there. Sync is off here.' });", ''],
    ["`(test version, build ${pong.version})` : '(test version)'", "`(build ${pong.version})` : ''"],
    ["in the main app or the test version.", 'in Spellforge (the older app or the new one).'],
    ['in the Spellforge test version (web).', 'in Spellforge (web).'],
    ["label: 'Your cards from the main app'", "label: 'Your cards from the older Spellforge'"],
  ]);
  edit('index.html', [
    ['<title>Spellforge Test</title>', '<title>Spellforge</title>'],
    // Sync, as in the older web app (Settings > Sync). Its key stays on this device: backups
    // leave it out (migrate/src/backup.js, src/ui/backup-zip.js).
    // (no line ending in the pattern: a Windows checkout has CRLF)
    ['<script src="__spellforge/help.js"></script>', '<script src="__spellforge/help.js"></script>\n  <script src="__spellforge/sync-core.js"></script>\n  <script src="__spellforge/sync.js"></script>'],
  ]);
  for (const f of ['sync-core.js', 'sync.js']) fs.copyFileSync(path.join(root, 'src', 'ui', f), path.join(own, f));
  edit('__spellforge/migrate/check.html', [
    ['<title>Spellforge Test: your cards</title>', '<title>Spellforge: your cards</title>'],
    ['<h1>Your cards in Spellforge Test</h1>', '<h1>Your cards from the older Spellforge</h1>'],
    ['<h2>Copy into the test version</h2>', '<h2>Copy into Spellforge</h2>'],
  ]);
  const phrases = [
    ["this test version's", "Spellforge's"], ['this test version', 'Spellforge'], ['the test version', 'Spellforge'], ['Spellforge test tabs', 'Spellforge tabs'],
    ['the main Spellforge app', 'the older Spellforge app'], ["the main app's", "the older app's"], ['the main app', 'the older Spellforge app'], ['The main app', 'The older Spellforge app'],
    ["This version's", "Spellforge's"], ["this version's", "Spellforge's"], ['This version', 'Spellforge'], ['into this version', 'into Spellforge'], ['this version', 'Spellforge'],
  ];
  const visible = ['app.js', 'index.html', '__spellforge/migrate/check.html', '__spellforge/migrate/autorun.js'];
  for (const rel of visible) {
    const f = path.join(dist, rel);
    // Only quoted text and markup lines change; comments keep their wording.
    const out = fs.readFileSync(f, 'utf8').split('\n').map((line) => (/^\s*(\/\/|\*|\/\*)/.test(line) ? line : phrases.reduce((l, [a, b]) => l.split(a).join(b), line)));
    fs.writeFileSync(f, out.join('\n'));
    const left = out.filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && /test version|Spellforge Test|main app/i.test(l));
    if (left.length) throw new Error(`MAIN build: test wording left in ${rel}:\n${left.join('\n')}`);
  }
}

// ------------------------------------------------------------------ the creator page
// Card Conjurer's site stylesheet holds the card fonts' @font-face rules; the newest one is used.
const ccFiles = JSON.parse(fs.readFileSync(path.join(dist, 'cc-index.json'), 'utf8')).files.map(([p]) => p);
const ccStyle = ccFiles.filter((p) => /^css\/style-\d+\.css$/.test(p)).sort((a, b) => parseInt(a.slice(10)) - parseInt(b.slice(10))).pop() || 'css/style-9.css';

const MAIN_SCRIPT = '<script defer src="/js/main-1.js"></script>';
const CC_CREATOR_PAGE = 'cc-creator.html';
/** The inline script that sets window.__SF_EDITOR__ (editor_page.rs config_script, with the base). */
function configScript() {
  const data = JSON.stringify({ ccRef: PINNED_REF, fontCssPath: `/${ccStyle}`, settingsPrefix: 'sfn:' }).replace(/</g, '\\u003c');
  return [
    '<script>(() => {',
    `  const cfg = ${data};`,
    `  const base = ${JSON.stringify(BASE)};`,
    "  // '/img/..', '/fonts/..', '/css/..', '/js/frames/..' are Card Conjurer's files under this app's folder;",
    `  // its creator page itself is __spellforge/${CC_CREATOR_PAGE} (creator/ is this editor).`,
    `  cfg.resolveAsset = (p) => (/^\\/creator\\/(index\\.html)?$/.test(p) ? base + '__spellforge/${CC_CREATOR_PAGE}' : /^\\//.test(p) ? base + p.slice(1) : p);`,
    '  window.__SF_EDITOR__ = cfg;',
    '})();</script>',
  ].join('\n');
}
function editorPage() {
  const shellHead = fs.readFileSync(path.join(root, 'src', 'ui', 'shell-head.html'), 'utf8');
  const shellTail = fs.readFileSync(path.join(root, 'src', 'ui', 'shell-tail.html'), 'utf8');
  const fragment = fs.readFileSync(path.join(root, 'editor', 'creator.html'), 'utf8');
  if (!shellHead.includes(MAIN_SCRIPT)) throw new Error("shell-head.html no longer loads /js/main-1.js the expected way: check the editor page's assembly");
  let head = shellHead.replace(MAIN_SCRIPT, '');
  const extra = `${configScript()}\n\t<link rel="stylesheet" href="/__spellforge/editor/editor.css">\n`;
  const at = head.indexOf('</head>');
  head = at >= 0 ? head.slice(0, at) + extra + head.slice(at) : head + extra;
  let html = head + fragment + shellTail;

  // As the live web app's service worker (injectIntoHtml): its own viewport and manifest, the
  // storage and host scripts first in <head>, the bridge's styles and script last in <body>.
  html = html.replace(/<link[^>]+rel=["']manifest["'][^>]*>/gi, '').replace(/<meta[^>]+name=["']viewport["'][^>]*>/gi, '');
  const b = BASE;
  const headScripts = [
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">',
    `<meta name="theme-color" content="#14161c"><link rel="manifest" href="${b}manifest.webmanifest">`,
    `<script>window.__SF_BASE__=${JSON.stringify(b)};</script>`,
    `<script src="${b}__spellforge/sfn-env.js"></script>`,
    `<script src="${b}__spellforge/migrate/codec.js"></script>`,
    `<script src="${b}__spellforge/migrate/guard.js"></script>`,
    `<script src="${b}__spellforge/migrate/migrate.js"></script>`,
    `<script src="${b}__spellforge/next-store.js"></script>`,
    '<!--sfn:library-snapshot-->',
    `<script src="${b}__spellforge/host.js"></script>`,
    `<script src="${b}__spellforge/bridge-early.js"></script>`,
  ].join('');
  const body = `<link rel="stylesheet" href="${b}__spellforge/bridge.css"><link rel="stylesheet" href="${b}__spellforge/host.css"><script defer src="${b}__spellforge/bridge.js"></script>`;
  // The page refers to its files from the site root; the app lives in a sub-folder.
  html = html.replace(/(href|src)="\/__spellforge\//g, `$1="${b}__spellforge/`);
  const h = html.search(/<head[^>]*>/i);
  const end = html.indexOf('>', h) + 1;
  html = html.slice(0, end) + headScripts + html.slice(end);
  const bodyEnd = html.lastIndexOf('</body>');
  html = html.slice(0, bodyEnd) + body + html.slice(bodyEnd);
  return html;
}
const page = editorPage();
for (const must of ['window.__SF_EDITOR__', `${BASE}__spellforge/editor/main.js`, `${BASE}__spellforge/bridge.js`, '<!--sfn:library-snapshot-->']) if (!page.includes(must)) throw new Error(`editor page: missing ${must}`);
if (page.includes('main-1.js') || /(src|href)="\/__spellforge\//.test(page)) throw new Error('editor page: Card Conjurer main script or an unrewritten path is left');
fs.writeFileSync(path.join(own, 'editor-page.html'), page);
fs.writeFileSync(path.join(dist, '.nojekyll'), '');

// ------------------------------------------------------------------ service worker
const files = [];
const walk = (rel) => {
  for (const e of fs.readdirSync(path.join(dist, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(r);
    else if (r !== 'sw.js' && !e.name.startsWith('.')) files.push(r);
  }
};
walk('');
files.sort();
const hash = crypto.createHash('sha256');
hash.update(BASE);
// BUILD_NOTE (optional) makes a new version from the same files, e.g. to test that updates arrive.
hash.update(process.env.BUILD_NOTE || '');
for (const f of files) hash.update(f).update(fs.readFileSync(path.join(dist, f)));
const version = hash.digest('hex').slice(0, 12);

const sw = fs
  .readFileSync(path.join(src, 'sw.js'), 'utf8')
  .replace('__CC_REF__', PINNED_REF)
  .replace('__SHELL_VERSION__', version)
  .replace('__CC_STYLE__', ccStyle)
  .replace('__BUILD_BASE__', BASE)
  .replace('__MAIN__', String(MAIN))
  .replace('__SHELL_FILES__', JSON.stringify(files));
if (/__(CC_REF|SHELL_VERSION|CC_STYLE|BUILD_BASE|SHELL_FILES|MAIN)__/.test(sw)) throw new Error('sw.js: a placeholder was not filled in');
fs.writeFileSync(path.join(dist, 'sw.js'), sw);
fs.writeFileSync(path.join(dist, 'build-info.json'), `${JSON.stringify({ base: BASE, main: MAIN, shell: version, ccRef: PINNED_REF, files: files.length }, null, 2)}\n`);
console.log(`web-next/dist built ${MAIN ? 'as the MAIN app ' : ''}for ${BASE}: ${files.length} files, shell ${version}, Card Conjurer ${PINNED_REF.slice(0, 7)} (downloaded on the device)`);
module.exports = { BASE, MAIN, version };

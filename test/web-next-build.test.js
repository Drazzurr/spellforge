'use strict';
// The test version of the phone web app (web-next): its build and its storage corner.
// The browser check that it leaves the live app alone is test/web-next/s11.mjs (GitHub Actions).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const haveJszip = (() => {
  try {
    require.resolve('jszip/dist/jszip.min.js', { paths: [root, path.join(__dirname, 'web-next')] });
    return true;
  } catch {
    return false;
  }
})();

function build(base) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sfn-build-'));
  execFileSync(process.execPath, [path.join(root, 'web-next', 'build.js')], { env: { ...process.env, BASE: base, OUT: out }, stdio: 'pipe' });
  return out;
}

test('build: editor page assembled like the desktop test app, for the base', { skip: !haveJszip && 'jszip not installed' }, () => {
  for (const base of ['/spellforge-phone/next/', '/spellforge-next/']) {
    const out = build(base);
    try {
      const page = fs.readFileSync(path.join(out, '__spellforge', 'editor-page.html'), 'utf8');
      const at = (s) => {
        const i = page.indexOf(s);
        assert.ok(i >= 0, `missing ${s}`);
        return i;
      };
      assert.ok(!page.includes('main-1.js'), "Card Conjurer's main script is left out");
      assert.ok(!/(src|href)="\/__spellforge\//.test(page), 'every own path is under the base');
      // Storage corner first, then the library, host, bridge-early; config and editor styles in <head>.
      assert.ok(at(`${base}__spellforge/sfn-env.js`) < at(`${base}__spellforge/next-store.js`));
      assert.ok(at(`${base}__spellforge/next-store.js`) < at('<!--sfn:library-snapshot-->'));
      assert.ok(at('<!--sfn:library-snapshot-->') < at(`${base}__spellforge/host.js`));
      assert.ok(at(`${base}__spellforge/host.js`) < at(`${base}__spellforge/bridge-early.js`));
      assert.ok(at('window.__SF_EDITOR__') < at('</head>'));
      assert.ok(at(`${base}__spellforge/editor/editor.css`) < at('</head>'));
      assert.ok(at('</head>') < at(`${base}__spellforge/editor/main.js`));
      assert.ok(at(`${base}__spellforge/editor/main.js`) < at(`${base}__spellforge/home-desktop.js`));
      assert.ok(at(`${base}__spellforge/home-desktop.js`) < at(`${base}__spellforge/bridge.js`));
      assert.strictEqual(page.match(/__spellforge\/bridge\.js/g).length, 1);
      assert.ok(page.includes('"settingsPrefix":"sfn:"'));
      // resolveAsset: Card Conjurer's creator page and files under the base.
      const cfgSrc = /<script>\(\(\) => \{[\s\S]*?\}\)\(\);<\/script>/.exec(page)[0].replace(/^<script>|<\/script>$/g, '');
      const win = {};
      vm.runInNewContext(cfgSrc, { window: win });
      assert.strictEqual(win.__SF_EDITOR__.resolveAsset('/creator/index.html'), `${base}__spellforge/cc-creator.html`);
      assert.strictEqual(win.__SF_EDITOR__.resolveAsset('/creator/'), `${base}__spellforge/cc-creator.html`);
      assert.strictEqual(win.__SF_EDITOR__.resolveAsset('/img/frames/m15/a.png'), `${base}img/frames/m15/a.png`);
      assert.strictEqual(win.__SF_EDITOR__.resolveAsset('https://x.test/a.png'), 'https://x.test/a.png');
      assert.match(win.__SF_EDITOR__.ccRef, /^[0-9a-f]{40}$/);

      const sw = fs.readFileSync(path.join(out, 'sw.js'), 'utf8');
      assert.ok(sw.includes('`sfn-shell-${SHELL_VERSION}`') && sw.includes('`sfn-cc-${CC_REF.slice(0, 12)}`') && sw.includes("'sfn-extras'"));
      assert.ok(!/caches\.delete\((?!CC_CACHE|EXTRAS_CACHE|key\))/.test(sw), 'deletes only its own caches');
      assert.ok(!/indexedDB\.open\('spellforge'/.test(sw), 'never opens the live library');
      assert.ok(!/unregister\(/.test(sw + fs.readFileSync(path.join(out, 'app.js'), 'utf8')), 'never unregisters a worker');
      const files = JSON.parse(/const SHELL_FILES = (\[.*\]);/.exec(sw)[1]);
      for (const f of ['index.html', '__spellforge/editor-page.html', '__spellforge/engine/wasm/spellforge_wasm_bg.wasm', '__spellforge/editor/main.js', '__spellforge/migrate/runner.html', '__spellforge/vendor/jszip.min.js']) assert.ok(files.includes(f), f);
      assert.ok(!files.some((f) => /(^|\/)(test|dev|tools)\//.test(f) || f.endsWith('.md') || f.includes('sync')), 'no tests, dev pages, notes or sync');
      assert.ok(!files.some((f) => /^(img|css|js|fonts|creator)\//.test(f)), 'no Card Conjurer files shipped');
      const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.webmanifest'), 'utf8'));
      assert.strictEqual(manifest.id, base);
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  }
});

test('build: the main app offers Sync again, the test version does not', { skip: !haveJszip && 'jszip not installed' }, () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sfn-main-'));
  try {
    execFileSync(process.execPath, [path.join(root, 'web-next', 'build.js')], { env: { ...process.env, MAIN: '1', OUT: out }, stdio: 'pipe' });
    const index = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
    const at = (f) => index.indexOf(`src="__spellforge/${f}"`);
    for (const f of ['sync-core.js', 'sync.js']) {
      assert.strictEqual(fs.readFileSync(path.join(out, '__spellforge', f), 'utf8'), fs.readFileSync(path.join(root, 'src', 'ui', f), 'utf8'), f);
      assert.ok(at(f) > at('dash-screens.js') && at(f) < index.indexOf('src="app.js"'), `${f} loads after the dashboard, before the app`);
    }
    const app = fs.readFileSync(path.join(out, 'app.js'), 'utf8');
    assert.ok(!/Sync is off/.test(app), 'no "Sync is off" row');
    assert.ok(/SEED_KEYS\.concat\('sf-sync'\)/.test(app) && !/concat\('sf-sync-state'\)/.test(app), 'the key is taken, the last-sync record is not');
    const sw = fs.readFileSync(path.join(out, 'sw.js'), 'utf8');
    const files = JSON.parse(/const SHELL_FILES = (\[.*\]);/.exec(sw)[1]);
    assert.ok(files.includes('__spellforge/sync.js') && files.includes('__spellforge/sync-core.js'), 'kept for offline use');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('build: refuses a base that is not a plain folder', () => {
  for (const bad of ['/a/../b/', 'http://x/', '/a b/']) {
    assert.throws(() => execFileSync(process.execPath, [path.join(root, 'web-next', 'build.js')], { env: { ...process.env, BASE: bad, OUT: path.join(os.tmpdir(), 'sfn-bad') }, stdio: 'pipe' }));
  }
});

// ------------------------------------------------------------------ sfn-env.js in a fake window
function fakeStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    m,
    getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null),
    setItem: (k, v) => void m.set(String(k), String(v)),
    removeItem: (k) => void m.delete(String(k)),
    key: (i) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}
function loadEnv() {
  const ls = fakeStorage({ 'sf-favorites': '["A"]', autoFrame: 'true', 'sfn:mine': '1' });
  const opened = [];
  const deleted = [];
  const idb = {
    open: (name, v) => (opened.push([name, v]), { name }),
    deleteDatabase: (name) => (deleted.push(name), { name }),
    cmp: () => 0,
  };
  const win = { localStorage: ls, sessionStorage: fakeStorage(), indexedDB: idb, setTimeout, DOMException };
  win.window = win;
  vm.runInNewContext(fs.readFileSync(path.join(root, 'web-next', 'src', 'inject', 'sfn-env.js'), 'utf8'), win);
  return { win, ls, opened, deleted };
}

test('sfn-env: localStorage keys live under sfn:, live keys are never read or written', () => {
  const { win, ls } = loadEnv();
  const s = win.localStorage;
  assert.notStrictEqual(s, ls);
  assert.strictEqual(s.getItem('sf-favorites'), null, 'no fallback to the live key');
  s.setItem('sf-favorites', '["B"]');
  s.autoFrame = 'false';
  assert.strictEqual(ls.getItem('sf-favorites'), '["A"]');
  assert.strictEqual(ls.getItem('autoFrame'), 'true');
  assert.strictEqual(ls.getItem('sfn:sf-favorites'), '["B"]');
  assert.strictEqual(ls.getItem('sfn:autoFrame'), 'false');
  s.setItem('sfn:already', 'x');
  assert.strictEqual(ls.getItem('sfn:already'), 'x');
  assert.ok(!ls.m.has('sfn:sfn:already'));
  assert.strictEqual(s.length, 4); // mine, sf-favorites, autoFrame, already
  s.clear();
  assert.deepStrictEqual([...ls.m.keys()].sort(), ['autoFrame', 'sf-favorites']);
});

test('sfn-env: the live databases are never opened or deleted; the engine cache is renamed', async () => {
  const { win, opened, deleted } = loadEnv();
  const idb = win.indexedDB;
  for (const name of ['spellforge']) {
    const r = idb.open(name, 1);
    await new Promise((res) => (r.onerror = res));
    assert.strictEqual(r.error.name, 'NotAllowedError');
  }
  for (const name of ['spellforge', 'spellforge-studio', 'spellforge-frames', 'spellforge-fonts']) {
    const r = idb.deleteDatabase(name);
    await new Promise((res) => (r.onerror = res));
  }
  idb.open('spellforge-catalog', 1);
  idb.deleteDatabase('spellforge-catalog');
  idb.open('spellforge-next');
  assert.deepStrictEqual(opened, [['spellforge-next-catalog', 1], ['spellforge-next', undefined]]);
  assert.deepStrictEqual(deleted, ['spellforge-next-catalog']);
});

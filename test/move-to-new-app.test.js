'use strict';
// The old (Electron) app moves people to the new app: which release it takes and how it finds
// the installed new app. (Install and launch are checked on Windows in build-app.yml.)
const test = require('node:test');
const assert = require('node:assert');
const { pickRelease, findInstalledNewApp, parseVersion } = require('../src/main/move-to-new-app');

const rel = (tag, v, extra = {}) => ({
  tag_name: tag,
  assets: [
    { name: `Spellforge-App-Setup-${v}.exe`, browser_download_url: `https://x/${v}.exe` },
    { name: `Spellforge-App-Setup-${v}.exe.sha256`, browser_download_url: `https://x/${v}.sha` },
  ],
  ...extra,
});

test('takes the newest published app-v release, never Electron, test or draft builds', () => {
  const list = [
    { tag_name: 'v0.2.200', assets: [{ name: 'Spellforge-Setup-0.2.200.exe', browser_download_url: 'https://x/e.exe' }] },
    { tag_name: 'test-v9.9.9', assets: [{ name: 'Spellforge-Test-Setup-9.9.9.exe', browser_download_url: 'https://x/t.exe' }] },
    rel('app-v1.0.12', '1.0.12', { draft: true }),
    rel('app-v1.0.9', '1.0.9'),
    rel('app-v1.0.10', '1.0.10'),
    rel('app-v1.0.2', '1.0.2'),
  ];
  assert.deepStrictEqual(pickRelease(list), { version: '1.0.10', url: 'https://x/1.0.10.exe', shaUrl: 'https://x/1.0.10.sha' });
});

test('a release without its checksum, or no release at all, is not taken', () => {
  const noSha = rel('app-v1.0.5', '1.0.5');
  noSha.assets.pop();
  assert.strictEqual(pickRelease([noSha]), null);
  assert.strictEqual(pickRelease([]), null);
  assert.strictEqual(pickRelease(null), null);
  assert.strictEqual(pickRelease({ message: 'API rate limit exceeded' }), null);
});

test('versions', () => {
  assert.deepStrictEqual(parseVersion('1.0.3'), [1, 0, 3]);
  assert.strictEqual(parseVersion('1.0'), null);
  assert.strictEqual(parseVersion('1.0.3-engine'), null);
});

test('finds the installed new app from the registry, else its default folder', () => {
  const env = { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' };
  const has = (set) => (p) => set.includes(p);
  assert.strictEqual(
    findInstalledNewApp({ env, regQuery: () => 'D:\\Apps\\Spellforge', exists: has(['D:\\Apps\\Spellforge\\spellforge.exe']) }),
    'D:\\Apps\\Spellforge\\spellforge.exe',
  );
  assert.strictEqual(
    findInstalledNewApp({ env, regQuery: () => { throw new Error('not found'); }, exists: has(['C:\\Users\\a\\AppData\\Local\\Spellforge\\spellforge.exe']) }),
    'C:\\Users\\a\\AppData\\Local\\Spellforge\\spellforge.exe',
  );
  // The old app's own exe (Spellforge.exe under Programs\spellforge) is never taken for the new one.
  assert.strictEqual(findInstalledNewApp({ env, regQuery: () => null, exists: has(['C:\\Users\\a\\AppData\\Local\\Programs\\spellforge\\Spellforge.exe']) }), null);
});

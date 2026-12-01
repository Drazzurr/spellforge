// Copies the shared Spellforge bridge (../src/inject) into the Android web bundle.
// The same bridge runs in the Windows app and on Android; only the host differs.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'www', '__spellforge');
fs.mkdirSync(out, { recursive: true });
for (const f of ['bridge-early.js', 'bridge.js', 'bridge.css']) {
  fs.copyFileSync(path.join(root, '..', 'src', 'inject', f), path.join(out, f));
}
fs.copyFileSync(path.join(root, 'web', 'android-host.js'), path.join(out, 'android-host.js'));
fs.copyFileSync(require.resolve('jszip/dist/jszip.min.js'), path.join(out, 'jszip.min.js'));
console.log('synced web bridge into', out);

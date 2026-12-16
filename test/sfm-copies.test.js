'use strict';
// The main apps' Settings > Backup (src/ui/backup-zip.js) runs the migration's own code, copied
// into src/ui as sfm-*.js so each app can serve it. There is one safety check, not two: the copies
// must stay byte-for-byte the same as migrate/src. After changing a file there, copy it again:
//   for f in codec guard legacy-web zip backup; do cp migrate/src/$f.js src/ui/sfm-$f.js; done
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
for (const f of ['codec', 'guard', 'legacy-web', 'zip', 'backup'])
  test(`src/ui/sfm-${f}.js is the same as migrate/src/${f}.js`, () => {
    const a = fs.readFileSync(path.join(root, 'migrate', 'src', `${f}.js`));
    const b = fs.readFileSync(path.join(root, 'src', 'ui', `sfm-${f}.js`));
    assert.ok(a.equals(b), `copy it again: cp migrate/src/${f}.js src/ui/sfm-${f}.js`);
  });

'use strict';
/**
 * Writes web/src/cc-index.json: the list of Card Conjurer files (path + size) at the
 * pinned commit. Only file names and sizes; no Card Conjurer content is copied.
 * The phone app uses it for the "download for offline" packs.
 *
 *   node web/scripts/cc-index.js <card-conjurer-checkout>   (from a local copy)
 *   node web/scripts/cc-index.js --github                    (from the GitHub tree API)
 */
const fs = require('node:fs');
const path = require('node:path');
const { PINNED_REF } = require('../../src/main/cc-manager');

const ROOTS = ['creator', 'css', 'js', 'img', 'data', 'fonts', 'globalHTML', 'core', 'print', 'converter', 'phyrexian', 'theme', 'legal', 'about', 'tutorial'];

async function fromGithub() {
  const res = await fetch(`https://api.github.com/repos/joshbirnholz/cardconjurer/git/trees/${PINNED_REF}?recursive=1`, { headers: { 'user-agent': 'spellforge-build' } });
  const json = await res.json();
  if (json.truncated) throw new Error('GitHub tree listing was truncated; use a local checkout instead');
  return json.tree.filter((t) => t.type === 'blob').map((t) => [t.path, t.size]);
}

function fromDir(dir) {
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) out.push([r, fs.statSync(path.join(dir, r)).size]);
    }
  };
  walk('');
  return out;
}

(async () => {
  const arg = process.argv[2];
  if (!arg) throw new Error('usage: cc-index.js <checkout> | --github');
  const files = (arg === '--github' ? await fromGithub() : fromDir(path.resolve(arg)))
    .filter(([p]) => ROOTS.includes(p.split('/')[0]))
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const out = path.join(__dirname, '..', 'src', 'cc-index.json');
  fs.writeFileSync(out, JSON.stringify({ ref: PINNED_REF, files }));
  const total = files.reduce((n, [, s]) => n + s, 0);
  console.log(`${files.length} files, ${(total / 1e9).toFixed(2)} GB -> ${out}`);
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
